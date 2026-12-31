import { type PayloadAction, createSlice, isAnyOf } from "@reduxjs/toolkit"

import { logger } from "@/logger"
import {
  type ReadiumLocator,
  type StorytellerTrack,
} from "@/modules/readium/src/Readium.types"
import {
  bookClosed,
  bookDoubleTapped,
  bookmarkPressed,
  clearReturnPosition,
  navItemPressed,
  playerChapterJumped,
  playerPositionSeeked,
  returnToPreviousPosition,
  seekReturnDismissed,
  seekReturnPressed,
  serverPositionUpdated,
  syncPromptShown,
} from "@/store/actions"
import { localApi } from "@/store/localApi"
import {
  type AudioPlace,
  type SeekReturn,
  recordSeek,
} from "@/store/seekReturn"
import { type UUID } from "@/uuid"

export type ReturnToPosition = {
  locator: ReadiumLocator
  /** "sync" when a server position moved the book, offered as "Take me back" */
  source?: "navigation" | "sync"
  /** When the jump happened */
  at?: number
}

export type BookshelfState = {
  currentlyPlayingBookUuid: UUID | null
  currentlyPlayingFormat: "readaloud" | "ebook" | "audiobook" | null
  playbackSpeedContext: "listening" | "reading"
  isAudioLoading: boolean
  tracks: StorytellerTrack[]
  position: number
  isPlaying: boolean
  readerOpen: boolean
  readerLocator: ReadiumLocator | null
  currentTrack: StorytellerTrack | null
  currentTrackIndex: number
  currentSearchQuery: string | null
  returnToPositions: Record<UUID, ReturnToPosition>
  /** Before the latest slider drag or chapter button, whether far or not */
  seekReturn: SeekReturn | null
  footnoteContent: string | null
}

const initialState: BookshelfState = {
  currentlyPlayingBookUuid: null,
  currentlyPlayingFormat: null,
  playbackSpeedContext: "listening",
  isAudioLoading: false,
  tracks: [],
  position: 0,
  isPlaying: false,
  readerOpen: false,
  readerLocator: null,
  currentTrack: null,
  currentTrackIndex: 0,
  currentSearchQuery: null,
  returnToPositions: {},
  seekReturn: null,
  footnoteContent: null,
}

function noteSeek(state: BookshelfState, to: AudioPlace, at: number) {
  if (!state.currentlyPlayingBookUuid || !state.currentTrack) return
  state.seekReturn = recordSeek(state.seekReturn, {
    bookUuid: state.currentlyPlayingBookUuid,
    from: { trackIndex: state.currentTrackIndex, position: state.position },
    to,
    at,
  })
}

export const bookshelfSlice = createSlice({
  name: "bookshelf",
  initialState,
  reducers: {
    bookOpened(
      state,
      action: PayloadAction<{
        bookUuid: UUID
        format: "readaloud" | "ebook" | "audiobook"
        /**
         * Load the audio again even if this book is already the current
         * one, then start playing. Used when the playback session went away
         * underneath the app (e.g. after Android Auto disconnected).
         */
        reloadAndPlay?: boolean
        readerOpen?: boolean
      }>,
    ) {
      const { bookUuid, format, reloadAndPlay } = action.payload
      if (action.payload.readerOpen !== undefined) {
        state.readerOpen = action.payload.readerOpen
      }

      const openingSameBookFormat =
        !reloadAndPlay &&
        state.currentlyPlayingBookUuid === bookUuid &&
        state.currentlyPlayingFormat === format
      if (action.payload.readerOpen === true || !openingSameBookFormat) {
        state.readerLocator = null
      }

      state.isAudioLoading = !openingSameBookFormat
      state.currentlyPlayingBookUuid = bookUuid
      state.currentlyPlayingFormat = format

      if (!openingSameBookFormat) {
        state.tracks = []
        state.position = 0
        state.currentTrack = null
        state.currentTrackIndex = 0
        state.seekReturn = null
      }
    },
    readerLocatorChanged(
      state,
      action: PayloadAction<{
        bookUuid: UUID
        format: "readaloud" | "ebook" | "audiobook"
        locator: ReadiumLocator
      }>,
    ) {
      if (
        state.currentlyPlayingBookUuid === action.payload.bookUuid &&
        state.currentlyPlayingFormat === action.payload.format
      ) {
        state.readerLocator = action.payload.locator
      }
    },
    playerQueued(state, action: PayloadAction<{ tracks: StorytellerTrack[] }>) {
      const hasTracksFromAnotherBook = action.payload.tracks.some(
        (track) => track.bookUuid !== state.currentlyPlayingBookUuid,
      )
      if (hasTracksFromAnotherBook) {
        logger.debug(
          `playerQueued: ignoring tracks for a different book while ${state.currentlyPlayingBookUuid ?? "none"} is open`,
        )
        return
      }

      state.isAudioLoading = false
      state.tracks = action.payload.tracks
    },
    playbackSpeedContextChanged(
      state,
      action: PayloadAction<{ context: "listening" | "reading" }>,
    ) {
      state.playbackSpeedContext = action.payload.context
    },
    // Seeds the currently-playing book + tracks when attaching to a session that
    // was started outside the app (e.g. Android Auto). Unlike bookOpened, this
    // has no listener side-effects: the native session is already playing, so we
    // only mirror its state into the store, never (re)load or seek the player.
    playerAttached(
      state,
      action: PayloadAction<{
        bookUuid: UUID
        format: "readaloud" | "audiobook"
        tracks: StorytellerTrack[]
      }>,
    ) {
      state.currentlyPlayingBookUuid = action.payload.bookUuid
      state.currentlyPlayingFormat = action.payload.format
      state.tracks = action.payload.tracks
      state.isAudioLoading = false
      state.readerOpen = false
      state.readerLocator = null
      state.playbackSpeedContext = "listening"
      state.seekReturn = null
    },
    audioPositionChanged(state, action: PayloadAction<{ position: number }>) {
      state.position = action.payload.position
    },
    audioTrackChanged(
      state,
      action: PayloadAction<{
        track: StorytellerTrack
        position: number
        index: number
      }>,
    ) {
      if (action.payload.track.bookUuid !== state.currentlyPlayingBookUuid) {
        logger.debug(
          `audioTrackChanged: ignoring track for ${action.payload.track.bookUuid} while ${state.currentlyPlayingBookUuid ?? "none"} is open`,
        )
        return
      }

      const trackFromState = state.tracks[action.payload.index]
      if (!trackFromState) {
        logger.debug(
          `audioTrackChanged: index ${action.payload.index} out of bounds (${state.tracks.length} tracks)`,
        )
      }
      state.currentTrack = trackFromState ?? action.payload.track
      state.position = action.payload.position
      state.currentTrackIndex = action.payload.index
    },
    isPlayingChanged(state, action: PayloadAction<{ isPlaying: boolean }>) {
      state.isPlaying = action.payload.isPlaying
    },
    bookDeleted(state, action: PayloadAction<{ bookUuid: UUID }>) {
      const { bookUuid } = action.payload

      if (state.currentlyPlayingBookUuid === bookUuid) {
        state.currentlyPlayingBookUuid = null
        state.currentlyPlayingFormat = null
        state.playbackSpeedContext = "listening"
        state.isAudioLoading = false
        state.tracks = []
        state.position = 0
        state.isPlaying = false
        state.readerOpen = false
        state.readerLocator = null
        state.currentTrack = null
        state.currentTrackIndex = 0
        state.seekReturn = null
      }

      // Clean up return position for deleted book
      delete state.returnToPositions[bookUuid]
    },
    miniPlayerWidgetSwiped(state) {
      state.isAudioLoading = false
      state.tracks = []
      state.position = 0
      state.isPlaying = false
      state.readerOpen = false
      state.readerLocator = null
      state.currentlyPlayingBookUuid = null
      state.currentlyPlayingFormat = null
      state.playbackSpeedContext = "listening"
      state.currentTrack = null
      state.currentTrackIndex = 0
      state.seekReturn = null
    },
    searchQueryChanged(state, action: PayloadAction<{ query: string }>) {
      state.currentSearchQuery = action.payload.query
    },
    footnoteOpened(state, action: PayloadAction<{ content: string }>) {
      state.footnoteContent = action.payload.content
    },
    footnoteClosed(state) {
      state.footnoteContent = null
    },
  },
  extraReducers: (builder) => {
    builder.addCase(bookClosed, (state, action) => {
      if (action.payload.reader) {
        state.readerOpen = false
        state.readerLocator = null
      }
    })
    builder.addMatcher(
      localApi.endpoints.deleteBook.matchFulfilled,
      (state, action) => {
        if (
          state.currentlyPlayingBookUuid ===
          action.meta.arg.originalArgs.bookUuid
        ) {
          state.isAudioLoading = false
          state.currentlyPlayingBookUuid = null
          state.currentlyPlayingFormat = null
          state.playbackSpeedContext = "listening"
          state.tracks = []
          state.position = 0
          state.isPlaying = false
          state.readerOpen = false
          state.readerLocator = null
          state.currentTrack = null
          state.currentTrackIndex = 0
          state.seekReturn = null
        }
      },
    )
    builder.addMatcher(playerPositionSeeked.match, (state, action) => {
      const { progress, timestamp } = action.payload
      noteSeek(
        state,
        { trackIndex: state.currentTrackIndex, position: progress },
        timestamp,
      )
      // A paused player doesn't report the new position, and the next jump
      // has to start from here
      state.position = progress
    })
    builder.addMatcher(playerChapterJumped.match, (state, action) => {
      noteSeek(state, action.payload.to, action.payload.timestamp)
    })
    // The book was moved some other way, or the offer was answered
    builder.addMatcher(
      isAnyOf(
        seekReturnPressed,
        seekReturnDismissed,
        returnToPreviousPosition,
        navItemPressed,
        bookmarkPressed,
        bookDoubleTapped,
      ),
      (state) => {
        state.seekReturn = null
      },
    )
    builder.addMatcher(
      isAnyOf(bookmarkPressed, navItemPressed),
      (state, action) => {
        const { bookUuid, currentLocator } = action.payload
        if (!currentLocator) return
        state.returnToPositions[bookUuid] = {
          locator: currentLocator,
          source: "navigation",
          at: action.payload.timestamp,
        }
      },
    )
    builder.addMatcher(serverPositionUpdated.match, (state, action) => {
      const { bookUuid, previousLocator, movedAt, chosen } = action.payload
      if (!previousLocator) return
      if (state.seekReturn?.bookUuid === bookUuid) state.seekReturn = null
      state.returnToPositions[bookUuid] = {
        locator: previousLocator,
        source: chosen ? "navigation" : "sync",
        at: movedAt ?? action.payload.timestamp,
      }
    })
    builder.addMatcher(syncPromptShown.match, (state, action) => {
      const returnPosition = state.returnToPositions[action.payload.bookUuid]
      if (returnPosition?.source === "sync") {
        returnPosition.source = "navigation"
      }
    })
    builder.addMatcher(
      isAnyOf(clearReturnPosition, returnToPreviousPosition),
      (state, action) => {
        const { bookUuid } = action.payload
        delete state.returnToPositions[bookUuid]
      },
    )
  },
})
