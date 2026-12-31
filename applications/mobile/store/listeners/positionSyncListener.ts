import { Alert, AppState } from "react-native"

import { getBook } from "@/database/books"
import { getPreference } from "@/database/preferences"
import { type PositionSyncPreferences } from "@/database/preferencesTypes"
import { getBookPosition, getDownloadedPositions } from "@/database/positions"
import {
  getDirtyStatuses,
  isNoStatus,
  setBookStatusClean,
} from "@/database/statuses"
import { logger } from "@/logger"
import { areLocatorsEqual } from "@/modules/readium"
import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"
import {
  databaseReady,
  serverPositionUpdated,
  syncPromptShown,
} from "@/store/actions"
import { type AppDispatch } from "@/store/appState"
import { localApi } from "@/store/localApi"
import {
  describePosition,
  isNotablePositionChange,
} from "@/store/locatorFormat"
import { getPlaceFormat } from "@/store/placeFormat"
import {
  formatPercent,
  totalProgressionOf,
} from "@/store/positionHistoryFormat"
import {
  decideServerPosition,
  serverPositionDirection,
  serverPositionPrompt,
} from "@/store/positionSyncDecision"
import {
  getCurrentlyPlayingBookUuid,
  getIsPlaying,
} from "@/store/selectors/bookshelfSelectors"
import { serverApi } from "@/store/serverApi"
import { bookshelfSlice } from "@/store/slices/bookshelfSlice"
import {
  type BookSyncState,
  bookSyncChecked,
} from "@/store/slices/syncStatusSlice"
import { syncFailureState } from "@/store/syncStatusFormat"
import { type UUID } from "@/uuid"

import { startAppListening } from "./listenerMiddleware"

// The last position written to the server per book, so that only notable
// writes (another resource, or backwards) are logged at info level.
const lastWrittenLocators = new Map<UUID, ReadiumLocator>()

type SyncedPosition = { locator: ReadiumLocator; timestamp: number }

// Server positions the person turned down (or a "Never" setting skipped), by
// server timestamp, so the same one is not offered again every few seconds.
// The next local change is newer and replaces it on the server.
// Until the local position changes, it isn't pushed again either.
const declinedServerPositions = new Map<
  UUID,
  { serverTimestamp: number; localTimestamp: number }
>()

function decline(
  bookUuid: UUID,
  local: SyncedPosition,
  server: SyncedPosition,
) {
  declinedServerPositions.set(bookUuid, {
    serverTimestamp: server.timestamp,
    localTimestamp: local.timestamp,
  })
}

// Books with a server position prompt on screen
const openPrompts = new Set<UUID>()

// Books whose reader or player screen is on screen. An automatic "Prompt"
// waits until its book is open, so the question is about the book in front
// of the person rather than one they aren't looking at.
const openReaders = new Map<UUID, number>()

export function isReaderOpen(bookUuid: UUID) {
  return (openReaders.get(bookUuid) ?? 0) > 0
}

/**
 * The reader for this book came on screen: check the server now so a
 * waiting prompt shows straight away. Returns the matching close.
 */
export function readerOpened(dispatch: AppDispatch, bookUuid: UUID) {
  openReaders.set(bookUuid, (openReaders.get(bookUuid) ?? 0) + 1)
  void requestPositionSync(dispatch)
  return () => {
    const count = (openReaders.get(bookUuid) ?? 1) - 1
    if (count > 0) openReaders.set(bookUuid, count)
    else openReaders.delete(bookUuid)
  }
}

// The server timestamp last adopted per book. The local copy is written by
// another listener a moment later, so a check right after adopting can't
// rely on the local position having caught up yet.
const adoptedServerTimestamps = new Map<UUID, number>()

// When the server last answered about a place, by book. The loop below runs
// every few seconds, and sending the same place of every downloaded book each
// time only costs battery and data.
const RECHECK_AFTER_MS = 3 * 60_000
const lastChecks = new Map<UUID, { timestamp: number; at: number }>()

/** Ask the server about every book again at the next sync. */
export function forgetPositionChecks() {
  lastChecks.clear()
}

/**
 * True if this place was checked a moment ago. Never for the open or loaded
 * book: sending its place is also how the phone hears that another device
 * moved on.
 */
function wasJustChecked(
  dispatch: AppDispatch,
  bookUuid: UUID,
  timestamp: number,
) {
  const last = lastChecks.get(bookUuid)
  if (last?.timestamp !== timestamp) return false
  if (Date.now() - last.at >= RECHECK_AFTER_MS) return false
  if (isReaderOpen(bookUuid)) return false
  const playing = dispatch((_, getState) =>
    getCurrentlyPlayingBookUuid(getState()),
  )
  return playing !== bookUuid
}

function reportSyncState(
  dispatch: AppDispatch,
  bookUuid: UUID,
  state: BookSyncState,
  locator?: ReadiumLocator,
) {
  dispatch(
    bookSyncChecked({
      bookUuid,
      state,
      at: Date.now(),
      progress: locator ? totalProgressionOf(locator) : null,
    }),
  )
}

function adoptServerPosition(
  dispatch: AppDispatch,
  bookUuid: UUID,
  local: SyncedPosition,
  server: SyncedPosition,
  { chosen = false }: { chosen?: boolean } = {},
) {
  logger.info(
    `Adopting server position for ${bookUuid}. Local: ${describePosition(local.locator, local.timestamp)}; server: ${describePosition(server.locator, server.timestamp)}`,
  )
  const moved = !areLocatorsEqual(local.locator, server.locator)
  adoptedServerTimestamps.set(bookUuid, server.timestamp)
  dispatch(
    serverPositionUpdated({
      bookUuid,
      locator: server.locator,
      timestamp: server.timestamp,
      // Offered as "Take me back" in the reader; when the person picked
      // "Use server" themselves, only in the Contents sheet, not as a banner
      ...(moved && {
        previousLocator: local.locator,
        movedAt: Date.now(),
        ...(chosen && { chosen }),
      }),
    }),
  )
  reportSyncState(dispatch, bookUuid, "synced", server.locator)
}

/**
 * Saves the current local position again with a fresh timestamp and pushes
 * it, so it replaces whatever the server has.
 */
async function pushLocalPosition(
  dispatch: AppDispatch,
  bookUuid: UUID,
  cause: "keep-local" | "push",
): Promise<SyncedPosition | null> {
  const current = await getBookPosition(bookUuid)
  if (!current) return null

  const pushed = { locator: current.locator, timestamp: Date.now() }
  const format = await dispatch((_, getState) =>
    getPlaceFormat(getState(), bookUuid, current.locator),
  )
  await dispatch(
    localApi.endpoints.updatePosition.initiate(
      { bookUuid, format, ...pushed, cause },
      { track: false },
    ),
  ).unwrap()
  return pushed
}

/**
 * Decides what to do with a server position that differs from the local one,
 * following the forward/backward settings (Silently, Prompt or Never), like
 * KOReader's progress sync. The reader's position is never moved without the
 * person's say-so unless they chose "Silently".
 */
async function handleServerPosition(
  dispatch: AppDispatch,
  {
    bookUuid,
    local,
    server,
    manual,
  }: {
    bookUuid: UUID
    local: SyncedPosition
    server: SyncedPosition
    manual: boolean
  },
) {
  if (
    !manual &&
    declinedServerPositions.get(bookUuid)?.serverTimestamp === server.timestamp
  ) {
    logger.debug("Server position already declined, keeping local")
    reportSyncState(dispatch, bookUuid, "kept-local")
    return
  }
  if (openPrompts.has(bookUuid)) {
    reportSyncState(dispatch, bookUuid, "waiting")
    return
  }

  // Same place, only the time differs: nothing to ask about
  if (areLocatorsEqual(local.locator, server.locator)) {
    adoptServerPosition(dispatch, bookUuid, local, server)
    return
  }

  const direction = serverPositionDirection(local.locator, server.locator)
  let preferences: PositionSyncPreferences | null = null
  try {
    preferences = await getPreference("positionSync")
  } catch {
    // Missing before the migration runs; the default is to ask
  }
  const decision = decideServerPosition(preferences, direction, manual)

  logger.info(
    `Server has a different position for ${bookUuid} (${direction}, ${decision}). Local: ${describePosition(local.locator, local.timestamp)}; server: ${describePosition(server.locator, server.timestamp)}`,
  )

  if (decision === "silent") {
    adoptServerPosition(dispatch, bookUuid, local, server)
    return
  }

  if (decision === "never") {
    decline(bookUuid, local, server)
    reportSyncState(dispatch, bookUuid, "kept-local")
    return
  }

  reportSyncState(dispatch, bookUuid, "waiting")
  // A dialog can't be shown from the background; ask when the app is back
  if (AppState.currentState !== "active") return
  // Ask about a book only once it's open, unless the person asked to check
  if (!manual && !isReaderOpen(bookUuid)) {
    logger.debug(`Waiting for ${bookUuid} to be opened before asking`)
    return
  }

  openPrompts.add(bookUuid)
  // One question at a time: an earlier "Take me back" banner goes (the way
  // back stays in the Contents sheet) while this one is on screen
  dispatch(syncPromptShown({ bookUuid }))
  const title = await getBookTitle(bookUuid)
  const answered = (keepLocal: boolean) => {
    openPrompts.delete(bookUuid)
    if (keepLocal) {
      logger.info(`Keeping local position of ${bookUuid} and pushing it`)
      void pushLocalPosition(dispatch, bookUuid, "keep-local").then(() =>
        requestPositionSync(dispatch),
      )
    } else {
      adoptServerPosition(dispatch, bookUuid, local, server, { chosen: true })
    }
  }

  Alert.alert(
    "Sync reading position",
    serverPositionPrompt(local.locator, server.locator, title),
    [
      { text: "Keep local and sync", onPress: () => answered(true) },
      { text: "Use server", onPress: () => answered(false) },
    ],
    { cancelable: false },
  )
}

async function getBookTitle(bookUuid: UUID) {
  try {
    return (await getBook(bookUuid))?.title ?? null
  } catch {
    return null
  }
}

async function getSyncableBook(dispatch: AppDispatch, bookUuid: UUID) {
  const book = await dispatch(
    localApi.endpoints.getBook.initiate(
      { uuid: bookUuid },
      { forceRefetch: true, subscribe: false },
    ),
  ).unwrap()
  if (!book?.serverUuid || !book.position) return null
  return { serverUuid: book.serverUuid, position: book.position }
}

/**
 * "Fetch sync status": gets the server position now and, if it differs,
 * asks which one to keep, whatever the automatic settings are.
 */
export async function fetchSyncStatus(dispatch: AppDispatch, bookUuid: UUID) {
  const book = await getSyncableBook(dispatch, bookUuid)
  if (!book) {
    Alert.alert("Fetch sync status", "This book isn't linked to a server.")
    return
  }

  let server: SyncedPosition
  try {
    const { locator, timestamp } = await dispatch(
      serverApi.endpoints.getPosition.initiate(
        { bookUuid, serverUuid: book.serverUuid },
        { forceRefetch: true, subscribe: false },
      ),
    ).unwrap()
    server = { locator, timestamp }
  } catch (e) {
    logger.info(`Fetch sync status for ${bookUuid} failed`)
    logger.info(e)
    reportSyncState(dispatch, bookUuid, syncFailureState(e))
    const notFound = isNotFound(e)
    Alert.alert(
      "Fetch sync status",
      notFound
        ? "The server has no position for this book yet."
        : "Couldn't reach the server.",
    )
    return
  }

  const local = {
    locator: book.position.locator,
    timestamp: book.position.timestamp,
  }
  if (areLocatorsEqual(local.locator, server.locator)) {
    reportSyncState(dispatch, bookUuid, "synced", local.locator)
    Alert.alert(
      "Fetch sync status",
      `Already in sync at ${formatPercent(totalProgressionOf(local.locator))}.`,
    )
    return
  }

  await handleServerPosition(dispatch, {
    bookUuid,
    local,
    server,
    manual: true,
  })
}

function isNotFound(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    error.status === 404
  )
}

/**
 * "Sync now" for one book: pushes pending changes, then checks the server
 * position right away. A different server position is always asked about,
 * even one turned down earlier or covered by a "Never" setting, since the
 * person asked for it. The outcome shows in the book's sync status line.
 *
 * Uses only the position endpoints every Storyteller server has.
 */
export async function syncBookNow(dispatch: AppDispatch, bookUuid: UUID) {
  const linked = await getSyncableBook(dispatch, bookUuid)
  if (!linked) {
    Alert.alert("Sync now", "This book isn't linked to a server.")
    return
  }

  declinedServerPositions.delete(bookUuid)
  adoptedServerTimestamps.delete(bookUuid)
  lastChecks.delete(bookUuid)
  await requestPositionSync(dispatch)
  if (openPrompts.has(bookUuid)) return

  // Re-read: the sync above may have moved the local position
  const book = await getSyncableBook(dispatch, bookUuid)
  if (!book) return
  const local = {
    locator: book.position.locator,
    timestamp: book.position.timestamp,
  }

  let server: SyncedPosition
  try {
    const { locator, timestamp } = await dispatch(
      serverApi.endpoints.getPosition.initiate(
        { bookUuid, serverUuid: book.serverUuid },
        { forceRefetch: true, subscribe: false },
      ),
    ).unwrap()
    server = { locator, timestamp }
  } catch (e) {
    if (!isNotFound(e)) {
      logger.info(`Sync now for ${bookUuid} failed`)
      logger.info(e)
      reportSyncState(dispatch, bookUuid, syncFailureState(e))
      return
    }
    // The server has nothing for this book yet (e.g. not downloaded here, so
    // the regular sync skips it): give it this device's position
    try {
      await dispatch(
        serverApi.endpoints.updatePosition.initiate(
          { bookUuid, serverUuid: book.serverUuid, ...local },
          { track: false },
        ),
      ).unwrap()
      logger.info(`Sync now sent the first position of ${bookUuid}`)
      reportSyncState(dispatch, bookUuid, "synced", local.locator)
    } catch (pushError) {
      logger.info(`Sync now for ${bookUuid} failed`)
      logger.info(pushError)
      reportSyncState(dispatch, bookUuid, syncFailureState(pushError))
    }
    return
  }

  if (adoptedServerTimestamps.get(bookUuid) === server.timestamp) {
    // Adopted by the sync above; the local copy may still be being saved
    reportSyncState(dispatch, bookUuid, "synced", server.locator)
    return
  }
  if (areLocatorsEqual(local.locator, server.locator)) {
    reportSyncState(dispatch, bookUuid, "synced", local.locator)
    return
  }

  await handleServerPosition(dispatch, {
    bookUuid,
    local,
    server,
    manual: true,
  })
}

/** "Push sync status": makes the local position the server's, now. */
export async function pushSyncStatus(dispatch: AppDispatch, bookUuid: UUID) {
  const book = await getSyncableBook(dispatch, bookUuid)
  if (!book) {
    Alert.alert("Push sync status", "This book isn't linked to a server.")
    return
  }

  try {
    const pushed = await pushLocalPosition(dispatch, bookUuid, "push")
    if (!pushed) return
    await dispatch(
      serverApi.endpoints.updatePosition.initiate(
        { bookUuid, serverUuid: book.serverUuid, ...pushed },
        { track: false },
      ),
    ).unwrap()
    logger.info(
      `Pushed position of ${bookUuid}: ${describePosition(pushed.locator, pushed.timestamp)}`,
    )
    reportSyncState(dispatch, bookUuid, "synced", pushed.locator)
    Alert.alert(
      "Push sync status",
      `Sent ${formatPercent(totalProgressionOf(pushed.locator))} to the server.`,
    )
  } catch (e) {
    logger.info(`Push sync status for ${bookUuid} failed`)
    logger.info(e)
    const conflict =
      typeof e === "object" && e !== null && "status" in e && e.status === 409
    // A 409 is the server answering that it has a newer position, not a
    // sync failure; the next check reports what it finds
    if (!conflict) reportSyncState(dispatch, bookUuid, syncFailureState(e))
    Alert.alert(
      "Push sync status",
      conflict
        ? "The server has a newer position (check this phone's clock). Use Fetch sync status to compare."
        : "Couldn't reach the server.",
    )
  }
}

export async function syncPositions(dispatch: AppDispatch) {
  logger.debug("Syncing positions with server")

  const positions = await getDownloadedPositions()

  for (const position of positions) {
    const { bookUuid, timestamp, locator, serverUuid } = position

    // Wait for the person's answer before overwriting either side
    if (openPrompts.has(bookUuid)) {
      reportSyncState(dispatch, bookUuid, "waiting")
      continue
    }
    // A declined server position stays until this device moves on
    if (declinedServerPositions.get(bookUuid)?.localTimestamp === timestamp) {
      reportSyncState(dispatch, bookUuid, "kept-local")
      continue
    }

    if (wasJustChecked(dispatch, bookUuid, timestamp)) continue

    // Seeded quietly with the first position seen, even if that write fails
    // (e.g. offline), so a later reset is still compared with it.
    if (!lastWrittenLocators.has(bookUuid)) {
      lastWrittenLocators.set(bookUuid, locator)
    }

    try {
      logger.debug(`Calling updatePosition`)
      logger.debug({ bookUuid, timestamp, locator })

      await dispatch(
        serverApi.endpoints.updatePosition.initiate(
          { bookUuid, serverUuid: serverUuid!, timestamp, locator },
          { track: false },
        ),
      ).unwrap()

      lastChecks.set(bookUuid, { timestamp, at: Date.now() })
      reportSyncState(dispatch, bookUuid, "synced", locator)
      const previous = lastWrittenLocators.get(bookUuid)
      lastWrittenLocators.set(bookUuid, locator)
      if (isNotablePositionChange(previous, locator)) {
        logger.info(
          `Wrote position of ${bookUuid} to server: ${describePosition(locator, timestamp)}`,
        )
      } else {
        logger.debug("Wrote position to server")
      }
    } catch (e) {
      if (
        typeof e === "object" &&
        e !== null &&
        "status" in e &&
        e.status === 409
      ) {
        try {
          logger.debug(
            "Position conflict, attempting to sync newer position from server",
          )
          const { locator: serverLocator, timestamp: serverTimestamp } =
            await dispatch(
              serverApi.endpoints.getPosition.initiate(
                {
                  bookUuid,
                  serverUuid: serverUuid!,
                },
                { forceRefetch: true, subscribe: false },
              ),
            ).unwrap()

          if (
            timestamp !== serverTimestamp ||
            !areLocatorsEqual(locator, serverLocator)
          ) {
            await handleServerPosition(dispatch, {
              bookUuid,
              local: { locator, timestamp },
              server: { locator: serverLocator, timestamp: serverTimestamp },
              manual: false,
            })
          } else {
            logger.debug("Ignoring server update, equal to local position")
            logger.debug(serverLocator)
            reportSyncState(dispatch, bookUuid, "synced", locator)
          }
          lastChecks.set(bookUuid, { timestamp, at: Date.now() })
        } catch (getError) {
          logger.debug(`Failed to get new position`)
          logger.debug(getError)
          reportSyncState(dispatch, bookUuid, syncFailureState(getError))
          // Ignore any errors here; we'll retry again at the next interval anyway
        }
      } else {
        logger.debug(`Failed to call updatePosition`)
        logger.debug(e)
        reportSyncState(dispatch, bookUuid, syncFailureState(e))
      }
    }
  }

  const statuses = await getDirtyStatuses()

  for (const status of statuses) {
    const book = await getBook(status.bookUuid)

    if (!book?.serverUuid) {
      continue
    }

    try {
      const serverStatuses = await dispatch(
        serverApi.endpoints.listStatuses.initiate(
          { serverUuid: book.serverUuid },
          { forceRefetch: false, subscribe: false },
        ),
      ).unwrap()

      const clearing = isNoStatus(status)
      const serverStatus = clearing
        ? null
        : serverStatuses.find((s) => status.name === s.name)
      if (serverStatus === undefined) continue

      await dispatch(
        serverApi.endpoints.updateStatus.initiate(
          {
            bookUuid: book.uuid,
            serverUuid: book.serverUuid,
            statusUuid: serverStatus?.uuid ?? null,
          },
          { track: false },
        ),
      ).unwrap()

      await setBookStatusClean(book.uuid)
    } catch (e) {
      logger.debug(`Failed to call updateStatus`)
      logger.debug(e)
      // Servers before v3 can't clear a status and answer with an error.
      // Stop retrying; the next library sync puts back the server's status.
      if (isNoStatus(status) && isHttpErrorResponse(e)) {
        await setBookStatusClean(book.uuid)
      }
    }
  }
}

/** The server answered with an HTTP error, as opposed to being unreachable. */
function isHttpErrorResponse(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof error.status === "number"
  )
}

let syncInFlight: Promise<void> | null = null
let syncRequestedAgain = false

/**
 * Runs syncPositions, coalescing overlapping requests: if a sync is already
 * running, one more run is queued after it instead of running two at once.
 */
export function requestPositionSync(dispatch: AppDispatch): Promise<void> {
  if (syncInFlight) {
    syncRequestedAgain = true
    return syncInFlight
  }

  syncInFlight = (async () => {
    try {
      do {
        syncRequestedAgain = false
        await syncPositions(dispatch)
      } while (syncRequestedAgain)
    } finally {
      syncInFlight = null
    }
  })()

  return syncInFlight
}

// Upstream's own sync for Storyteller 3 servers (store/progressSync.ts) is in
// the app but isn't started. It follows the server without asking, has no way
// back, and only looks at the open book.
startAppListening({
  actionCreator: databaseReady,
  effect: async (_, listenerApi) => {
    listenerApi.unsubscribe()

    // Push the latest position as soon as the app leaves the screen, and
    // catch up as soon as it comes back, rather than waiting for the loop.
    AppState.addEventListener("change", (appState) => {
      if (appState === "background" || appState === "active") {
        // Back in the app: show what the other devices did meanwhile
        if (appState === "active") forgetPositionChecks()
        void requestPositionSync(listenerApi.dispatch)
      }
    })

    const { result } = listenerApi.fork(async (forkApi) => {
      // eslint-disable-next-line no-constant-condition
      while (true) {
        if (AppState.currentState === "active") {
          try {
            await requestPositionSync(listenerApi.dispatch)
          } catch (e) {
            // On a first start the database has no tables yet. Whatever goes
            // wrong, try again in a moment: without this loop, nothing read
            // here reaches the server until the app is started again.
            logger.error("Position sync failed, trying again")
            logger.error(e)
          }
        }

        await forkApi.delay(3_000)
      }
    })

    await result
  },
})

startAppListening({
  actionCreator: bookshelfSlice.actions.isPlayingChanged,
  effect: async (action, listenerApi) => {
    if (!action.payload.isPlaying) return
    if (getIsPlaying(listenerApi.getOriginalState())) return

    // Check the server before this device records new progress. If another
    // device (e.g. an e-reader) moved further since our last sync, the server
    // answers 409 and syncPositions moves playback to that newer position.
    logger.info("Playback started, syncing positions first")
    // Starting playback is a fresh look: offer server positions turned
    // down earlier again
    declinedServerPositions.clear()
    forgetPositionChecks()
    await requestPositionSync(listenerApi.dispatch)
  },
})

startAppListening({
  matcher: localApi.endpoints.updateStatus.matchFulfilled,
  effect: async (_, listenerApi) => {
    await requestPositionSync(listenerApi.dispatch)
  },
})
