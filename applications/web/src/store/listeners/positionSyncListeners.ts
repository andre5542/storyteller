import { Locator } from "@readium/shared"

import type { Position } from "@/database/positions"
import {
  getLocatorWithClosestPositionAsync,
  translateLocator,
  withKnownPosition,
} from "@/reader/BookService"
import { isSameChapter, isSameLocator } from "@/reader/locators"
import { readerPlayer } from "@/services/AudioPlayerService"
import {
  bookLocatorChanged,
  navItemPressed,
  newerServerPositionAnswered,
  readerReturnedTo,
  serverPositionUpdated,
  syncPosition,
  userRequestedTextNavigation,
} from "@/store/actions"
import { api, selectIsReadOnly } from "@/store/api"
import { type AppDispatch, type RootState } from "@/store/appState"
import { getNavigator, getPositions } from "@/store/readerRegistry"
import { preferencesSlice } from "@/store/slices/preferencesSlice"
import {
  readingSessionSlice,
  selectCurrentBook,
  selectCurrentLocator,
  selectCurrentSyncTimeout,
  selectLastPositionUpdate,
  selectNewerServerPosition,
  selectReadingMode,
  selectSeenServerTimestamp,
} from "@/store/slices/readingSessionSlice"
import type { UUID } from "@/uuid"

import { startAppListening } from "./listenerMiddleware"

const SEND_INTERVAL_MS = 2_000

type StoreApi = { getState: () => RootState; dispatch: AppDispatch }

let sending = false

/** Timestamp of the server's position as this tab last knew it. */
async function lastSeenTimestamp(store: StoreApi, uuid: UUID) {
  const seen = selectSeenServerTimestamp(store.getState())
  if (seen !== undefined) return seen

  // The answer the reader opened the book with, also when that was "none":
  // asking again could bring a place the reader never showed
  const opened = api.endpoints.getPosition.select({ uuid })(store.getState())
  const timestamp = opened.isSuccess
    ? opened.data.timestamp
    : opened.isError
      ? null
      : await store
          .dispatch(
            api.endpoints.getPosition.initiate({ uuid }, { subscribe: false }),
          )
          .unwrap()
          .then((position) => position.timestamp)
          .catch(() => null)
  store.dispatch(readingSessionSlice.actions.serverPositionSeen(timestamp))
  return timestamp
}

/** The position in a 409 for a place this tab hasn't seen, if it is one. */
function unseenPosition(error: unknown): Position | null {
  if (typeof error !== "object" || error === null) return null
  if (!("status" in error) || error.status !== 409) return null
  const data = "data" in error ? error.data : null
  if (typeof data !== "object" || data === null) return null
  return "position" in data ? (data.position as Position) : null
}

/** Close enough that there is nothing to choose between. */
function isSamePlace(current: Locator, server: Position["locator"]) {
  const theirs = server.locations?.totalProgression
  const ours = current.locations.totalProgression
  return (
    isSameChapter(current.href, server.href) &&
    theirs !== undefined &&
    ours !== undefined &&
    Math.abs(theirs - ours) < 0.0005
  )
}

/** Sends the current position, or finds that another device moved. */
async function sendPosition(store: StoreApi): Promise<void> {
  const state = store.getState()
  const book = selectCurrentBook(state)
  const locator = selectCurrentLocator(state)
  if (!book || !locator || sending || selectIsReadOnly(state)) return
  if (selectNewerServerPosition(state) || selectCurrentSyncTimeout(state)) {
    return
  }

  sending = true
  try {
    const lastSeen = await lastSeenTimestamp(store, book.uuid)
    const position = {
      locator,
      timestamp: selectLastPositionUpdate(state) ?? Date.now(),
    }
    const send = (seen: number | null) =>
      store
        .dispatch(
          api.endpoints.updatePosition.initiate({
            uuid: book.uuid,
            position: { ...position, lastSeen: seen },
          }),
        )
        .unwrap()

    try {
      await send(lastSeen)
    } catch (error) {
      const unseen = unseenPosition(error)
      if (!unseen) throw error
      if (!isSamePlace(locator, unseen.locator)) {
        if (selectCurrentBook(store.getState())?.uuid === book.uuid) {
          store.dispatch(
            readingSessionSlice.actions.newerServerPositionFound(unseen),
          )
        }
        return
      }
      await send(unseen.timestamp)
    }

    if (selectCurrentBook(store.getState())?.uuid === book.uuid) {
      store.dispatch(
        readingSessionSlice.actions.serverPositionSeen(position.timestamp),
      )
    }
    // Opening the book again soon starts from here, not from the answer the
    // last opening got
    void store.dispatch(
      api.util.upsertQueryData("getPosition", { uuid: book.uuid }, position),
    )

    // update currently listening book id
    store.dispatch(
      preferencesSlice.actions.updatePreference({
        key: "currentlyListeningBookId",
        value: book.uuid,
        target: "global",
      }),
    )
    store.dispatch(serverPositionUpdated({ bookUuid: book.uuid, ...position }))
  } catch (error) {
    console.error("Failed to send the position", error)
    // Ignore any errors here; the next one is sent anyway
  } finally {
    sending = false
    const timeout = window.setTimeout(() => {
      store.dispatch(readingSessionSlice.actions.setCurrentSyncTimeout(null))
      // Pages turned meanwhile
      const latest = selectCurrentLocator(store.getState())
      if (latest && !isSameLocator(latest, locator)) void sendPosition(store)
    }, SEND_INTERVAL_MS)
    store.dispatch(readingSessionSlice.actions.setCurrentSyncTimeout(timeout))
  }
}

startAppListening({
  actionCreator: syncPosition,
  effect: async (action, listenerApi) => {
    const { locator, timestamp, noServer } = action.payload
    const currentLocator = selectCurrentLocator(listenerApi.getState())
    if (currentLocator && isSameLocator(locator, currentLocator)) return

    listenerApi.dispatch(
      readingSessionSlice.actions.updateLocator({ locator, timestamp }),
    )
    if (!noServer) await sendPosition(listenerApi)
  },
})

// Asks before the first page is turned from the old place
startAppListening({
  actionCreator: readerReturnedTo,
  effect: async (_action, listenerApi) => {
    const book = selectCurrentBook(listenerApi.getState())
    const locator = selectCurrentLocator(listenerApi.getState())
    if (!book || sending) return
    if (selectNewerServerPosition(listenerApi.getState())) return

    const seen = await lastSeenTimestamp(listenerApi, book.uuid)
    const server = await listenerApi
      .dispatch(api.endpoints.checkPosition.initiate({ uuid: book.uuid }))
      .unwrap()
      .catch(() => null)

    const state = listenerApi.getState()
    if (!server || server.timestamp <= (seen ?? 0)) return
    if (selectCurrentBook(state)?.uuid !== book.uuid) return
    if (selectSeenServerTimestamp(state) !== seen) return
    if (locator && isSamePlace(locator, server.locator)) {
      listenerApi.dispatch(
        readingSessionSlice.actions.serverPositionSeen(server.timestamp),
      )
      return
    }
    listenerApi.dispatch(
      readingSessionSlice.actions.newerServerPositionFound(server),
    )
  },
})

startAppListening({
  actionCreator: newerServerPositionAnswered,
  effect: async (action, listenerApi) => {
    const state = listenerApi.getState()
    const server = selectNewerServerPosition(state)
    const book = selectCurrentBook(state)
    if (!server || !book) return

    listenerApi.dispatch(
      readingSessionSlice.actions.serverPositionSeen(server.timestamp),
    )

    if (!action.payload.goThere) {
      // The place here is the newest now, so it replaces the other one
      const locator = selectCurrentLocator(state)
      if (!locator) return
      listenerApi.dispatch(
        readingSessionSlice.actions.positionConfirmed(Date.now()),
      )
      await sendPosition(listenerApi)
      return
    }

    const parsed = Locator.deserialize(server.locator)
    if (!parsed) return
    const mode = selectReadingMode(state)
    const positions = getPositions() ?? []
    let locator = translateLocator(parsed, mode)
    if (mode !== "audiobook") {
      locator = withKnownPosition(locator, positions)
      if (!locator.locations.position) {
        locator = await getLocatorWithClosestPositionAsync(locator, positions)
      }
    }

    listenerApi.dispatch(
      readingSessionSlice.actions.updateLocator({
        locator,
        timestamp: server.timestamp,
      }),
    )
    if (mode === "audiobook") {
      listenerApi.dispatch(navItemPressed({ locator }))
      return
    }
    if (mode === "readaloud" && !getNavigator()) {
      // Only the mini player is showing: the audio moves by itself
      listenerApi.dispatch(
        bookLocatorChanged({
          bookUuid: book.uuid,
          locator,
          timestamp: Date.now(),
        }),
      )
      return
    }
    listenerApi.dispatch(
      userRequestedTextNavigation({
        locator,
        resumePlayback: readerPlayer().getState().playing,
      }),
    )
  },
})
