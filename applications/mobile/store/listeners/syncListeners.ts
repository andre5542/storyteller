import { isAnyOf } from "@reduxjs/toolkit"

import { getOverlayClipsForBook } from "@/database/books"
import { type ProgressFormat } from "@/database/schema"
import { logger } from "@/logger"
import {
  Storyteller,
  buildAudiobookLocator,
  getClip,
  getFragment,
} from "@/modules/readium"
import {
  type ReadiumLocator,
  type StorytellerTrack,
} from "@/modules/readium/src/Readium.types"
import {
  backgroundPlaybackTick,
  bookDoubleTapped,
  bookLocatorChanged,
  bookmarkPressed,
  miniPlayerSliderChapterPositionChanged,
  navItemPressed,
  nextTrackPressed,
  playerClipChanged,
  playerPositionSeeked,
  playerTotalPositionSeeked,
  playerTrackChanged,
  positionRestored,
  prevTrackPressed,
  returnToPreviousPosition,
  seekReturnPressed,
  serverPositionUpdated,
} from "@/store/actions"
import { type AppDispatch, type RootState } from "@/store/appState"
import { localApi } from "@/store/localApi"
import { firstClipInResource } from "@/store/locatorFormat"
import { type PositionChangeCause } from "@/store/positionHistoryFormat"
import { getPlaceFormat } from "@/store/placeFormat"
import {
  getCurrentlyPlayingBookUuid,
  getCurrentlyPlayingFormat,
  getIsPlaying,
  getReturnToPosition,
} from "@/store/selectors/bookshelfSelectors"
import { bookshelfSlice } from "@/store/slices/bookshelfSlice"
import { type UUID } from "@/uuid"

import { startAppListening } from "./listenerMiddleware"
import { requestPositionSync } from "./positionSyncListener"

const matchReaderLocatorUpdate = isAnyOf(
  bookDoubleTapped,
  miniPlayerSliderChapterPositionChanged,
  bookLocatorChanged,
  serverPositionUpdated,
  navItemPressed,
  bookmarkPressed,
  returnToPreviousPosition,
  positionRestored,
)

const READER_LOCATOR_UPDATE_CAUSES: Record<string, PositionChangeCause> = {
  [bookDoubleTapped.type]: "tap",
  [miniPlayerSliderChapterPositionChanged.type]: "slider",
  [bookLocatorChanged.type]: "reading",
  [serverPositionUpdated.type]: "server",
  [navItemPressed.type]: "navigation",
  [bookmarkPressed.type]: "bookmark",
  [returnToPreviousPosition.type]: "return",
  [positionRestored.type]: "restore",
}

startAppListening({
  matcher: matchReaderLocatorUpdate,
  effect: async (action, listenerApi) => {
    let bookUuid: UUID
    let format: ProgressFormat
    let locator: ReadiumLocator
    let timestamp: number

    if (action.type === returnToPreviousPosition.type) {
      const {
        bookUuid: uuid,
        format: actionFormat,
        timestamp: ts,
      } = action.payload as ReturnType<
        typeof returnToPreviousPosition
      >["payload"]
      bookUuid = uuid
      format = actionFormat
      timestamp = ts
      const returnPos = getReturnToPosition(
        listenerApi.getOriginalState(),
        bookUuid,
      )
      if (!returnPos) return
      locator = returnPos.locator
    } else {
      ;({ bookUuid, locator, timestamp } = action.payload)
      // Fork addition: only the reader and the player know the format
      format =
        action.payload.format ??
        (await getPlaceFormat(listenerApi.getState(), bookUuid, locator))
    }

    const updatePositionPromise = listenerApi.dispatch(
      localApi.endpoints.updatePosition.initiate(
        {
          bookUuid,
          format,
          locator,
          timestamp,
          cause: READER_LOCATOR_UPDATE_CAUSES[action.type] ?? "reading",
        },
        { track: false },
      ),
    )

    await updatePositionPromise.unwrap()

    const book = await listenerApi
      .dispatch(
        localApi.endpoints.getBook.initiate(
          { uuid: bookUuid },
          { subscribe: false },
        ),
      )
      .unwrap()

    if (!book) return

    const currentlyPlaying = getCurrentlyPlayingBookUuid(listenerApi.getState())
    if (bookUuid !== currentlyPlaying) return

    let positions: ReadiumLocator[] | null = null
    if (format !== "audiobook") {
      positions = await listenerApi
        .dispatch(
          localApi.endpoints.getBookPositions.initiate(
            { bookUuid, format },
            { forceRefetch: false, subscribe: false },
          ),
        )
        .unwrap()
    }

    let clip: { relativeUrl: string; start: number } | null = null
    try {
      clip = await getClip(book, format, locator, positions)
    } catch (e) {
      logger.debug(`Could not resolve a clip for ${bookUuid}: ${String(e)}`)
    }

    // Positions from e-readers and restored history entries often name a
    // chapter and a progression but no sentence. Land that far into the
    // chapter rather than not moving at all.
    if (!clip && format === "readaloud") {
      clip = firstClipInResource(
        await getOverlayClipsForBook(bookUuid),
        locator.href,
        locator.locations?.progression,
      )
    }

    if (action.type === serverPositionUpdated.type) {
      logger.info(
        clip
          ? `Moving playback of ${bookUuid} to the server position, ${clip.start}s at ${clip.relativeUrl}`
          : `Could not find the server position of ${bookUuid} in the audio, playback not moved`,
      )
    }

    if (!clip) return

    if (action.type === bookDoubleTapped.type) {
      await Storyteller.seekTo(clip.relativeUrl, clip.start + 0.01, true)
      await Storyteller.play(false)
    } else {
      await Storyteller.seekTo(clip.relativeUrl, clip.start, true)
    }
  },
})

const matchPlayerPositionUpdate = isAnyOf(
  playerTotalPositionSeeked,
  playerPositionSeeked,
  playerTrackChanged,
  nextTrackPressed,
  prevTrackPressed,
)

startAppListening({
  matcher: matchPlayerPositionUpdate,
  effect: async (action, listenerApi) => {
    listenerApi.unsubscribe()

    try {
      switch (action.type) {
        // case playerTotalPositionSeeked.type: {
        // const { progress } = action.payload

        // let skipTo = progress
        // let nextTrack = null

        // const tracks = await TrackPlayer.getQueue()

        // let acc = 0
        // for (let i = 0; i < tracks.length; i++) {
        //   const track = tracks[i]!
        //   acc += track.duration ?? 0
        //   if (acc > progress) break
        //   nextTrack = i
        //   skipTo -= track.duration ?? 0
        // }
        // if (nextTrack === null) return

        // await TrackPlayer.skip(nextTrack, skipTo)
        // break
        // }
        case playerPositionSeeked.type: {
          const { progress } = action.payload

          await Storyteller.skip(progress)
          break
        }
        case playerTrackChanged.type: {
          const { relativeUri, position } = action.payload
          await Storyteller.seekTo(relativeUri, position ?? 0)
          break
        }
        case nextTrackPressed.type: {
          await Storyteller.next()
          break
        }
        case prevTrackPressed.type: {
          await Storyteller.prev()
          break
        }
      }
    } finally {
      listenerApi.subscribe()
    }
  },
})

async function getLocatorFromTrackPosition(
  bookUuid: UUID,
  format: "ebook" | "readaloud" | "audiobook",
  track: StorytellerTrack,
  position: number,
): Promise<ReadiumLocator | undefined> {
  if (format !== "audiobook") {
    const fragment = await getFragment(bookUuid, track.relativeUri, position)
    return fragment?.locator
  }

  const tracks = await Storyteller.getTracks()
  return buildAudiobookLocator(tracks, track, position)
}

/**
 * "Back to 3:12:40". The place is saved with the time of the press: newer than
 * anything saved after the jump, so it is also what the other devices get.
 */
startAppListening({
  actionCreator: seekReturnPressed,
  effect: async (_, listenerApi) => {
    // The press itself takes the offer down
    const { seekReturn, tracks, currentlyPlayingFormat } =
      listenerApi.getOriginalState().bookshelf
    const track = seekReturn && tracks[seekReturn.from.trackIndex]
    if (!track || !currentlyPlayingFormat) return

    const { bookUuid, from } = seekReturn
    await Storyteller.seekTo(track.relativeUri, from.position, true)
    // Moves the sliders when paused, when the player may not report it
    if (
      from.trackIndex === listenerApi.getState().bookshelf.currentTrackIndex
    ) {
      listenerApi.dispatch(
        bookshelfSlice.actions.audioPositionChanged({
          position: from.position,
        }),
      )
    }

    const locator = await getLocatorFromTrackPosition(
      bookUuid,
      currentlyPlayingFormat,
      track,
      from.position,
    )
    if (!locator) return

    await listenerApi
      .dispatch(
        localApi.endpoints.updatePosition.initiate(
          {
            bookUuid,
            format: currentlyPlayingFormat,
            locator,
            timestamp: Date.now(),
            cause: "return",
          },
          { track: false },
        ),
      )
      .unwrap()
  },
})

/**
 * Reads the player's current position and saves it as the local position of
 * the playing book. Returns false if nothing was saved.
 */
async function saveCurrentPlaybackPosition(
  dispatch: AppDispatch,
  getState: () => RootState,
): Promise<boolean> {
  const currentTrack = await Storyteller.getCurrentTrack()
  if (!currentTrack) return false

  const position = await Storyteller.getPosition()

  const currentBookUuid = getCurrentlyPlayingBookUuid(getState())
  if (!currentBookUuid) return false

  const format = getCurrentlyPlayingFormat(getState())
  if (!format) return false

  const locator = await getLocatorFromTrackPosition(
    currentBookUuid,
    format,
    currentTrack,
    position,
  )

  if (!locator) return false

  const payload = {
    bookUuid: currentBookUuid,
    format,
    locator: locator,
    timestamp: Date.now(),
    cause: "playback" as const,
  }

  await dispatch(
    localApi.endpoints.updatePosition.initiate(payload, { track: false }),
  ).unwrap()

  return true
}

startAppListening({
  actionCreator: bookshelfSlice.actions.isPlayingChanged,
  effect: async (action, listenerApi) => {
    if (action.payload.isPlaying) return
    if (
      getIsPlaying(listenerApi.getOriginalState()) ===
      getIsPlaying(listenerApi.getState())
    )
      return

    listenerApi.unsubscribe()
    try {
      const saved = await saveCurrentPlaybackPosition(
        listenerApi.dispatch,
        listenerApi.getState,
      )
      // Push right away: after a pause (often from headphones or the lock
      // screen) the app may stay in the background for a long time.
      if (saved) await requestPositionSync(listenerApi.dispatch)
    } finally {
      listenerApi.subscribe()
    }
  },
})

startAppListening({
  actionCreator: backgroundPlaybackTick,
  effect: async (_, listenerApi) => {
    if (!getIsPlaying(listenerApi.getState())) return

    listenerApi.unsubscribe()
    try {
      logger.debug("Background playback tick, saving and syncing position")
      const saved = await saveCurrentPlaybackPosition(
        listenerApi.dispatch,
        listenerApi.getState,
      )
      if (saved) await requestPositionSync(listenerApi.dispatch)
    } finally {
      listenerApi.subscribe()
    }
  },
})

startAppListening({
  actionCreator: playerClipChanged,
  effect: async (action, listenerApi) => {
    listenerApi.unsubscribe()
    try {
      const { clip } = action.payload
      const currentBookUuid = getCurrentlyPlayingBookUuid(
        listenerApi.getState(),
      )
      if (!currentBookUuid) return

      const format = getCurrentlyPlayingFormat(listenerApi.getState())
      if (!format) return

      const locator = clip.locator

      const payload = {
        bookUuid: currentBookUuid,
        format,
        locator: locator,
        timestamp: Date.now(),
        cause: "playback" as const,
      }

      await listenerApi
        .dispatch(
          localApi.endpoints.updatePosition.initiate(payload, { track: false }),
        )
        .unwrap()
    } finally {
      listenerApi.subscribe()
    }
  },
})
