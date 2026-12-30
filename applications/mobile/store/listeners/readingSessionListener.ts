import * as Device from "expo-device"
import { AppState } from "react-native"

import {
  getAnnotationSyncBook,
  getAnnotationSyncDeviceId,
} from "@/database/annotationSync"
import {
  getOutboxServers,
  getOutboxSessions,
  removeSentSession,
  saveOutboxSession,
} from "@/database/readingSessionOutbox"
import { logger } from "@/logger"
import { backgroundPlaybackTick, bookLocatorChanged } from "@/store/actions"
import { type AppDispatch, type RootState } from "@/store/appState"
import {
  MAX_SESSION_BATCH,
  type OpenSession,
  type ReadingFormat,
  SNAPSHOT_INTERVAL_MS,
  finishReading,
  listeningFormat,
  locatorProgression,
  openReadingSession,
  openSession,
  sessionPayload,
  settledUuids,
  tickSession,
  tracksProgression,
  turnPage,
} from "@/store/readingSessionTracker"
import { serverApi } from "@/store/serverApi"
import { bookshelfSlice } from "@/store/slices/bookshelfSlice"
import { type UUID, randomUUID } from "@/uuid"

import { startAppListening } from "./listenerMiddleware"

// Fork addition: reading and listening time for the server's reading stats
// (docs/reading-stats-sync.md on the server). A listening session runs from
// play to pause; a reading session runs while the reader is open, from page
// turn to page turn (store/readingSessionTracker.ts has the rules). Sessions
// are saved every minute while they run, so a killed app loses little, and
// sent a few seconds after they end, when the app comes back, and at
// start-up. Servers without reading stats get nothing.

const CAPABILITIES_TTL_MS = 10 * 60_000
const SEND_DEBOUNCE_MS = 5_000

let current: OpenSession | null = null
let lastSnapshotAt = 0

// The reader on screen, if any, and its reading session
type OpenReader = {
  bookUuid: UUID
  format: ReadingFormat
  session: OpenSession | null
  lastLocation: string | null
  lastSnapshotAt: number
}
let reader: OpenReader | null = null
let sendTimer: ReturnType<typeof setTimeout> | null = null
let sending: Promise<void> | null = null
let saving: Promise<void> = Promise.resolve()

const serverSupport = new Map<UUID, { supported: boolean; at: number }>()

function deviceName() {
  const model = Device.modelName
  return model ? `Storyteller app (${model})` : "Storyteller app"
}

function errorStatus(error: unknown) {
  return typeof error === "object" && error !== null && "status" in error
    ? error.status
    : null
}

async function serverKeepsStats(dispatch: AppDispatch, serverUuid: UUID) {
  const known = serverSupport.get(serverUuid)
  if (known && Date.now() - known.at < CAPABILITIES_TTL_MS) {
    return known.supported
  }
  try {
    const capabilities = await dispatch(
      serverApi.endpoints.getServerCapabilities.initiate(
        { serverUuid },
        { forceRefetch: true, subscribe: false },
      ),
    ).unwrap()
    const supported = (capabilities.stats?.version ?? 0) >= 1
    serverSupport.set(serverUuid, { supported, at: Date.now() })
    return supported
  } catch (error) {
    // A 404 is an older server. Anything else (offline) says nothing yet.
    if (errorStatus(error) === 404) {
      serverSupport.set(serverUuid, { supported: false, at: Date.now() })
    }
    return false
  }
}

/**
 * Saves the session as it stands, if it's long enough to count. Saves run one
 * after another, so an older copy can't land after a newer one.
 */
function saveSession(session: OpenSession) {
  saving = saving
    .then(() => writeSession(session))
    .catch((error: unknown) => {
      logger.error(`Saving listening time failed: ${String(error)}`)
    })
  return saving
}

async function writeSession(session: OpenSession) {
  const book = await getAnnotationSyncBook(session.bookUuid)
  // Books that only live on this device have no server to send to
  if (!book) return
  const deviceId = await getAnnotationSyncDeviceId()
  if (!deviceId) return
  const payload = sessionPayload(session, {
    id: `urn:uuid:${deviceId}`,
    name: deviceName(),
  })
  if (!payload) return
  await saveOutboxSession(book.serverUuid, payload)
}

async function sendServer(dispatch: AppDispatch, serverUuid: UUID) {
  if (!(await serverKeepsStats(dispatch, serverUuid))) return
  // Each pass sends the oldest; stop when a pass settles nothing
  for (;;) {
    const batch = await getOutboxSessions(serverUuid, MAX_SESSION_BATCH)
    if (batch.length === 0) return
    let settled: Set<string>
    try {
      const response = await dispatch(
        serverApi.endpoints.putReadingSessions.initiate(
          { serverUuid, sessions: batch.map((item) => item.payload) },
          { track: false },
        ),
      ).unwrap()
      for (const result of response.results) {
        if (result.status === "rejected") {
          logger.warn(
            `The server turned down reading session ${result.uuid}: ${result.error ?? "no reason given"}`,
          )
        }
      }
      settled = settledUuids(response.results)
    } catch {
      logger.warn(`Couldn't send listening time to server ${serverUuid}`)
      return
    }
    let removed = 0
    for (const item of batch) {
      if (!settled.has(item.uuid)) continue
      await removeSentSession(item.uuid, item.revision)
      removed++
    }
    if (removed === 0) return
  }
}

function sendSessions(dispatch: AppDispatch) {
  sending ??= (async () => {
    try {
      await saving
      for (const serverUuid of await getOutboxServers()) {
        await sendServer(dispatch, serverUuid)
      }
    } catch (error) {
      logger.error(`Sending listening time failed: ${String(error)}`)
    } finally {
      sending = null
    }
  })()
  return sending
}

function sendSoon(dispatch: AppDispatch) {
  if (sendTimer) clearTimeout(sendTimer)
  sendTimer = setTimeout(() => {
    sendTimer = null
    void sendSessions(dispatch)
  }, SEND_DEBOUNCE_MS)
}

/** Ends the open session, counting up to now and to this place */
async function endSession(
  dispatch: AppDispatch,
  now: number,
  progression: number | null,
) {
  if (!current) return
  const ended = tickSession(current, now, progression)
  current = null
  await saveSession(ended)
  sendSoon(dispatch)
}

/** Starts, keeps or ends the session to match what the player is doing */
async function followPlayer(
  dispatch: AppDispatch,
  state: RootState,
  now: number,
) {
  const { isPlaying, currentlyPlayingBookUuid, currentlyPlayingFormat } =
    state.bookshelf
  const format = listeningFormat(currentlyPlayingFormat)
  const { tracks, currentTrackIndex, position } = state.bookshelf
  const progression = tracksProgression(tracks, currentTrackIndex, position)

  if (
    current &&
    (!isPlaying ||
      current.bookUuid !== currentlyPlayingBookUuid ||
      current.format !== format)
  ) {
    // With another book in the player, its place isn't this session's
    const sameBook =
      current.bookUuid === currentlyPlayingBookUuid && current.format === format
    await endSession(dispatch, now, sameBook ? progression : null)
  }
  if (!isPlaying || !currentlyPlayingBookUuid || !format) return

  if (!current) {
    current = openSession(currentlyPlayingBookUuid, format, now, randomUUID())
    lastSnapshotAt = now
    return
  }

  current = tickSession(current, now, progression)
  if (now - lastSnapshotAt >= SNAPSHOT_INTERVAL_MS) {
    lastSnapshotAt = now
    await saveSession(current)
  }
}

/** Ends the reader's session, counting its last page */
function endReading(dispatch: AppDispatch, now: number) {
  if (!reader?.session) return
  const ended = finishReading(reader.session, now)
  reader.session = null
  void saveSession(ended)
  sendSoon(dispatch)
}

/**
 * Starts reading time for a book's reader. Returns the cleanup for its
 * screen, which ends the session.
 */
export function readingTimeReaderOpened(
  dispatch: AppDispatch,
  bookUuid: UUID,
  format: ReadingFormat,
) {
  if (reader) endReading(dispatch, Date.now())
  const opened: OpenReader = {
    bookUuid,
    format,
    session: null,
    lastLocation: null,
    lastSnapshotAt: 0,
  }
  reader = opened
  return () => {
    if (reader !== opened) return
    endReading(dispatch, Date.now())
    reader = null
  }
}

/** A page turn in the open reader */
function readerPageTurned(
  dispatch: AppDispatch,
  state: RootState,
  bookUuid: UUID,
  locator: {
    href: string
    locations?: { totalProgression?: number; progression?: number }
  },
  now: number,
) {
  if (!reader || reader.bookUuid !== bookUuid) return
  const progression = locatorProgression(locator)
  // The same spot again (the reader reporting where it opened, a re-layout)
  // isn't a page turn
  const location = `${locator.href}#${String(locator.locations?.progression ?? "")}`
  if (location === reader.lastLocation) return
  reader.lastLocation = location

  // While this book's read-along plays, its time counts as listening
  const { isPlaying, currentlyPlayingBookUuid } = state.bookshelf
  if (isPlaying && currentlyPlayingBookUuid === bookUuid) {
    if (reader.session) reader.session = { ...reader.session, lastTickAt: now }
    return
  }

  if (!reader.session) {
    reader.session = openReadingSession(
      bookUuid,
      reader.format,
      now,
      randomUUID(),
      progression,
    )
    reader.lastSnapshotAt = now
    return
  }
  const turned = turnPage(reader.session, now, progression)
  if (!turned) {
    // A long pause: the old session ends where it stopped
    endReading(dispatch, now)
    reader.session = openReadingSession(
      bookUuid,
      reader.format,
      now,
      randomUUID(),
      progression,
    )
    reader.lastSnapshotAt = now
    return
  }
  reader.session = turned
  if (now - reader.lastSnapshotAt >= SNAPSHOT_INTERVAL_MS) {
    reader.lastSnapshotAt = now
    void saveSession(turned)
  }
}

startAppListening({
  actionCreator: bookshelfSlice.actions.isPlayingChanged,
  effect: async (_action, listenerApi) => {
    await followPlayer(listenerApi.dispatch, listenerApi.getState(), Date.now())
  },
})

// Position events come every half second in the foreground and every minute
// in the background, so they serve as the session's clock
startAppListening({
  actionCreator: bookshelfSlice.actions.audioPositionChanged,
  effect: async (_action, listenerApi) => {
    await followPlayer(listenerApi.dispatch, listenerApi.getState(), Date.now())
  },
})

startAppListening({
  actionCreator: backgroundPlaybackTick,
  effect: async (_action, listenerApi) => {
    await followPlayer(listenerApi.dispatch, listenerApi.getState(), Date.now())
  },
})

startAppListening({
  actionCreator: bookLocatorChanged,
  effect: (action, listenerApi) => {
    readerPageTurned(
      listenerApi.dispatch,
      listenerApi.getState(),
      action.payload.bookUuid,
      action.payload.locator,
      Date.now(),
    )
  },
})

startAppListening({
  actionCreator: bookshelfSlice.actions.miniPlayerWidgetSwiped,
  effect: async (_action, listenerApi) => {
    await followPlayer(listenerApi.dispatch, listenerApi.getState(), Date.now())
  },
})

startAppListening({
  actionCreator: bookshelfSlice.actions.bookDeleted,
  effect: async (_action, listenerApi) => {
    await followPlayer(listenerApi.dispatch, listenerApi.getState(), Date.now())
  },
})

startAppListening({
  predicate: () => true,
  effect: (_action, listenerApi) => {
    listenerApi.unsubscribe()
    const { dispatch } = listenerApi

    AppState.addEventListener("change", (appState) => {
      if (appState === "active") {
        void sendSessions(dispatch)
        return
      }
      // Save what's been played so far before the app may be killed
      if (current) void saveSession(current)
      // Time away from the app isn't reading; the next page turn starts a
      // new session
      if (appState === "background") endReading(dispatch, Date.now())
    })

    void sendSessions(dispatch)
  },
})
