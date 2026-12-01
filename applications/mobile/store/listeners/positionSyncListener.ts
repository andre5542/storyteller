import { AppState } from "react-native"

import { getBook } from "@/database/books"
import { getDownloadedPositions } from "@/database/positions"
import { getDirtyStatuses, setBookStatusClean } from "@/database/statuses"
import { logger } from "@/logger"
import { areLocatorsEqual } from "@/modules/readium"
import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"
import { serverPositionUpdated } from "@/store/actions"
import { type AppDispatch } from "@/store/appState"
import { localApi } from "@/store/localApi"
import {
  describePosition,
  isNotablePositionChange,
} from "@/store/locatorFormat"
import { getIsPlaying } from "@/store/selectors/bookshelfSelectors"
import { serverApi } from "@/store/serverApi"
import { bookshelfSlice } from "@/store/slices/bookshelfSlice"
import { type UUID } from "@/uuid"

import { startAppListening } from "./listenerMiddleware"

// The last position written to the server per book, so that only notable
// writes (another resource, or backwards) are logged at info level.
const lastWrittenLocators = new Map<UUID, ReadiumLocator>()

export async function syncPositions(dispatch: AppDispatch) {
  logger.debug("Syncing positions with server")

  const positions = await getDownloadedPositions()

  for (const position of positions) {
    const { bookUuid, timestamp, locator, serverUuid } = position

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
            logger.info(
              `Server has a newer position for ${bookUuid}, adopting it. Local: ${describePosition(locator, timestamp)}; server: ${describePosition(serverLocator, serverTimestamp)}`,
            )
            dispatch(
              serverPositionUpdated({
                bookUuid,
                locator: serverLocator,
                timestamp: serverTimestamp,
              }),
            )
          } else {
            logger.debug("Ignoring server update, equal to local position")
            logger.debug(serverLocator)
          }
        } catch (getError) {
          logger.debug(`Failed to get new position`)
          logger.debug(getError)
          // Ignore any errors here; we'll retry again at the next interval anyway
        }
      } else {
        logger.debug(`Failed to call updatePosition`)
        logger.debug(e)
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

      const serverStatus = serverStatuses.find((s) => status.name === s.name)
      if (!serverStatus) continue

      await dispatch(
        serverApi.endpoints.updateStatus.initiate(
          {
            bookUuid: book.uuid,
            serverUuid: book.serverUuid,
            statusUuid: serverStatus.uuid,
          },
          { track: false },
        ),
      ).unwrap()

      await setBookStatusClean(book.uuid)
    } catch (e) {
      logger.debug(`Failed to call updateStatus`)
      logger.debug(e)
    }
  }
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

startAppListening({
  predicate: () => true,
  effect: async (_, listenerApi) => {
    listenerApi.unsubscribe()

    // Push the latest position as soon as the app leaves the screen, and
    // catch up as soon as it comes back, rather than waiting for the loop.
    AppState.addEventListener("change", (appState) => {
      if (appState === "background" || appState === "active") {
        void requestPositionSync(listenerApi.dispatch)
      }
    })

    const { result } = listenerApi.fork(async (forkApi) => {
      // eslint-disable-next-line no-constant-condition
      while (true) {
        if (AppState.currentState === "active") {
          await requestPositionSync(listenerApi.dispatch)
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
    await requestPositionSync(listenerApi.dispatch)
  },
})

startAppListening({
  matcher: localApi.endpoints.updateStatus.matchFulfilled,
  effect: async (_, listenerApi) => {
    await requestPositionSync(listenerApi.dispatch)
  },
})
