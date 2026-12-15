import * as Device from "expo-device"
import { AppState } from "react-native"

import {
  applyPulledAnnotations,
  forgetSentDeletion,
  getAnnotationSyncBook,
  getAnnotationSyncDeviceId,
  getAnnotationSyncState,
  getLocalAnnotations,
  markAnnotationSent,
  saveAnnotationSyncState,
} from "@/database/annotationSync"
import { logger } from "@/logger"
import {
  type AnnotationPayload,
  MAX_BATCH_SIZE,
  type ServerAnnotation,
  type SyncContext,
  bookmarkPayload,
  deletionPayload,
  highlightPayload,
  planPull,
} from "@/store/annotationSyncFormat"
import { type AppDispatch } from "@/store/appState"
import { localApi } from "@/store/localApi"
import { type AnnotationResult, serverApi } from "@/store/serverApi"
import { type UUID } from "@/uuid"

import { startAppListening } from "./listenerMiddleware"

// Fork addition: highlights and bookmarks sync with the server, for servers
// that offer it (docs/annotation-sync.md on the server). Each book syncs on
// its own: when its reader opens, a few seconds after a highlight or bookmark
// changes, when the app comes back to the screen, and every few minutes while
// the reader stays open.

/** How long to trust a server's answer about whether it syncs annotations */
const CAPABILITIES_TTL_MS = 10 * 60_000
/** Wait for more changes before sending, so a burst goes in one request */
const CHANGE_DEBOUNCE_MS = 5_000
const OPEN_READER_INTERVAL_MS = 5 * 60_000
/** Pages of changes in one sync; the rest come next time */
const MAX_PULL_PAGES = 50

const serverSupport = new Map<UUID, { supported: boolean; at: number }>()

async function serverSyncsAnnotations(
  dispatch: AppDispatch,
  serverUuid: UUID,
): Promise<boolean> {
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
    const supported = !!capabilities.annotations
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

function errorStatus(error: unknown) {
  return typeof error === "object" && error !== null && "status" in error
    ? error.status
    : null
}

function deviceName() {
  const model = Device.modelName
  return model ? `Storyteller app (${model})` : "Storyteller app"
}

/** Sends what changed here, then applies what changed elsewhere. */
async function syncBookAnnotations(dispatch: AppDispatch, bookUuid: UUID) {
  const book = await getAnnotationSyncBook(bookUuid)
  if (!book) return
  if (!(await serverSyncsAnnotations(dispatch, book.serverUuid))) return
  const deviceId = await getAnnotationSyncDeviceId()
  if (!deviceId) return

  const context: SyncContext = {
    bookUuid,
    format: book.format,
    device: { id: `urn:uuid:${deviceId}`, name: deviceName() },
  }

  // Send. Everything on the device goes the first time, since it all starts
  // out marked as changed.
  const local = await getLocalAnnotations(bookUuid)
  const outgoing: AnnotationPayload[] = [
    ...local.highlights
      .filter((highlight) => highlight.dirty === "true")
      .flatMap((highlight) => highlightPayload(highlight, context) ?? []),
    ...local.bookmarks
      .filter((bookmark) => bookmark.dirty === "true")
      .map((bookmark) => bookmarkPayload(bookmark, context)),
    ...local.deletions.map((deletion) => deletionPayload(deletion, context)),
  ]
  for (let i = 0; i < outgoing.length; i += MAX_BATCH_SIZE) {
    const batch = outgoing.slice(i, i + MAX_BATCH_SIZE)
    let results: AnnotationResult[]
    try {
      const response = await dispatch(
        serverApi.endpoints.putAnnotations.initiate(
          { serverUuid: book.serverUuid, annotations: batch },
          { track: false },
        ),
      ).unwrap()
      results = response.results
    } catch {
      logger.warn(`Couldn't send highlights and bookmarks of ${bookUuid}`)
      return
    }
    for (const [index, outcome] of results.entries()) {
      const sent = batch[index]
      if (!sent || sent.uuid !== outcome.uuid) continue
      if (outcome.status === "rejected") {
        logger.warn(
          `The server turned down annotation ${sent.uuid}: ${outcome.error ?? "no reason given"}`,
        )
        continue
      }
      if (sent.deleted) await forgetSentDeletion(sent.uuid)
      else await markAnnotationSent(sent.uuid, sent.modified)
    }
  }

  // Receive. A new copy of the book (the read-aloud arrived) starts over,
  // since its positions differ.
  const state = await getAnnotationSyncState(bookUuid)
  let cursor = state?.format === book.format ? state.cursor : "0"
  const changes: ServerAnnotation[] = []
  for (let pages = 0; pages < MAX_PULL_PAGES; pages++) {
    let page
    try {
      page = await dispatch(
        serverApi.endpoints.getAnnotationChanges.initiate(
          {
            serverUuid: book.serverUuid,
            bookUuid,
            since: cursor,
            limit: MAX_BATCH_SIZE,
          },
          { forceRefetch: true, subscribe: false },
        ),
      ).unwrap()
    } catch {
      logger.warn(`Couldn't get highlights and bookmarks of ${bookUuid}`)
      break
    }
    changes.push(...page.annotations)
    cursor = page.cursor
    if (!page.more) break
  }

  const plan = planPull(
    await getLocalAnnotations(bookUuid),
    changes,
    book.format,
  )
  await applyPulledAnnotations(bookUuid, plan)
  await saveAnnotationSyncState(bookUuid, cursor, book.format)

  if (outgoing.length || plan.length) {
    logger.info(
      `Synced highlights and bookmarks of ${bookUuid}: sent ${outgoing.length}, applied ${plan.length}`,
    )
  }
  if (plan.length) {
    dispatch(localApi.util.invalidateTags(["Highlights", "Bookmarks"]))
  }
}

const inFlight = new Map<UUID, Promise<void>>()
const requestedAgain = new Set<UUID>()

/**
 * Syncs one book's highlights and bookmarks. A request while that book is
 * already syncing runs once more after it, instead of twice at once.
 */
export function requestAnnotationSync(
  dispatch: AppDispatch,
  bookUuid: UUID,
): Promise<void> {
  const running = inFlight.get(bookUuid)
  if (running) {
    requestedAgain.add(bookUuid)
    return running
  }
  const run = (async () => {
    try {
      do {
        requestedAgain.delete(bookUuid)
        try {
          await syncBookAnnotations(dispatch, bookUuid)
        } catch (error) {
          logger.error(`Highlight and bookmark sync of ${bookUuid} failed`)
          logger.error(error)
        }
      } while (requestedAgain.has(bookUuid))
    } finally {
      inFlight.delete(bookUuid)
    }
  })()
  inFlight.set(bookUuid, run)
  return run
}

// Books whose reader is on screen
const openBooks = new Map<UUID, number>()

/** Syncs while a book's reader is open. Returns the cleanup for its screen. */
export function annotationReaderOpened(dispatch: AppDispatch, bookUuid: UUID) {
  openBooks.set(bookUuid, (openBooks.get(bookUuid) ?? 0) + 1)
  void requestAnnotationSync(dispatch, bookUuid)
  return () => {
    const count = (openBooks.get(bookUuid) ?? 1) - 1
    if (count > 0) openBooks.set(bookUuid, count)
    else openBooks.delete(bookUuid)
    // Send anything made just before closing
    void requestAnnotationSync(dispatch, bookUuid)
  }
}

const pendingChanges = new Map<UUID, ReturnType<typeof setTimeout>>()

function syncSoon(dispatch: AppDispatch, bookUuid: UUID) {
  const timer = pendingChanges.get(bookUuid)
  if (timer) clearTimeout(timer)
  pendingChanges.set(
    bookUuid,
    setTimeout(() => {
      pendingChanges.delete(bookUuid)
      void requestAnnotationSync(dispatch, bookUuid)
    }, CHANGE_DEBOUNCE_MS),
  )
}

startAppListening({
  matcher: localApi.endpoints.createHighlight.matchFulfilled,
  effect: (action, listenerApi) => {
    syncSoon(listenerApi.dispatch, action.meta.arg.originalArgs.bookUuid)
  },
})

startAppListening({
  matcher: localApi.endpoints.createBookmark.matchFulfilled,
  effect: (action, listenerApi) => {
    syncSoon(listenerApi.dispatch, action.meta.arg.originalArgs.bookUuid)
  },
})

startAppListening({
  matcher: localApi.endpoints.deleteBookmarks.matchFulfilled,
  effect: (action, listenerApi) => {
    syncSoon(listenerApi.dispatch, action.meta.arg.originalArgs.bookUuid)
  },
})

// Editing or deleting a highlight names only the highlight, so sync the
// books that are open
startAppListening({
  matcher: localApi.endpoints.updateHighlight.matchFulfilled,
  effect: (_action, listenerApi) => {
    for (const bookUuid of openBooks.keys()) {
      syncSoon(listenerApi.dispatch, bookUuid)
    }
  },
})

startAppListening({
  matcher: localApi.endpoints.deleteHighlight.matchFulfilled,
  effect: (_action, listenerApi) => {
    for (const bookUuid of openBooks.keys()) {
      syncSoon(listenerApi.dispatch, bookUuid)
    }
  },
})

startAppListening({
  predicate: () => true,
  effect: async (_, listenerApi) => {
    listenerApi.unsubscribe()

    AppState.addEventListener("change", (appState) => {
      if (appState !== "active" && appState !== "background") return
      for (const bookUuid of openBooks.keys()) {
        void requestAnnotationSync(listenerApi.dispatch, bookUuid)
      }
    })

    const { result } = listenerApi.fork(async (forkApi) => {
      // eslint-disable-next-line no-constant-condition
      while (true) {
        await forkApi.delay(OPEN_READER_INTERVAL_MS)
        if (AppState.currentState !== "active") continue
        for (const bookUuid of openBooks.keys()) {
          await requestAnnotationSync(listenerApi.dispatch, bookUuid)
        }
      }
    })

    await result
  },
})
