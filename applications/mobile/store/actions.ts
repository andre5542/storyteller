import { createAction } from "@reduxjs/toolkit"

import { type ProgressFormat } from "@/database/schema"
import {
  type ReadiumClip,
  type ReadiumLocator,
} from "@/modules/readium/src/Readium.types"
import { type AudioPlace } from "@/store/seekReturn"
import { type UUID } from "@/uuid"

/** The local database is migrated and ready for queries. */
export const databaseReady = createAction("databaseReady")

export const bookImported = createAction(
  "bookImported",
  (payload: { url: string; from: "home" | "open-with" }) => ({ payload }),
)

/** Upload a book that exists only on this phone to the user's server. */
export const bookUploadRequested = createAction(
  "bookUploadRequested",
  (payload: { bookUuid: UUID }) => ({ payload }),
)

/**
 * Upload audio files picked on this phone as a new audio version of a book
 * that is on the user's server (servers with audio versions only).
 */
export const audioVersionUploadRequested = createAction(
  "audioVersionUploadRequested",
  (payload: {
    bookUuid: UUID
    files: { uri: string; name: string }[]
    label: string | null
    kind: "narrated" | "tts" | null
  }) => ({ payload }),
)

export const bookClosed = createAction(
  "bookClosed",
  (payload: { bookUuid: UUID; format: ProgressFormat; reader?: boolean }) => ({
    payload,
  }),
)

export const progressSyncRequested = createAction(
  "progressSyncRequested",
  (payload: { bookUuid: UUID; format: ProgressFormat }) => ({ payload }),
)

export const bookDoubleTapped = createAction(
  "bookDoubleTapped",
  (payload: {
    bookUuid: UUID
    format: ProgressFormat
    locator: ReadiumLocator
    timestamp: number
  }) => ({
    payload,
  }),
)

export const bookDetailPressed = createAction(
  "bookDetailPressed",
  (payload: {
    bookUuid: UUID
    format: "audiobook" | "ebook" | "readaloud"
  }) => ({
    payload,
  }),
)

export const bookLocatorChanged = createAction(
  "bookLocatorChanged",
  (payload: {
    bookUuid: UUID
    format: ProgressFormat
    locator: ReadiumLocator
    timestamp: number
  }) => ({
    payload,
  }),
)

export const miniPlayerSliderChapterPositionChanged = createAction(
  "miniPlayerSliderChapterPositionChanged",
  (payload: {
    bookUuid: UUID
    format: ProgressFormat
    locator: ReadiumLocator
    timestamp: number
  }) => ({
    payload,
  }),
)

export const serverPositionUpdated = createAction(
  "serverPositionUpdated",
  (payload: {
    bookUuid: UUID
    /** Fork: found from the place when it's left out */
    format?: ProgressFormat
    locator: ReadiumLocator
    timestamp: number
    /** The local position this replaced, when it was somewhere else */
    previousLocator?: ReadiumLocator | undefined
    /** When this device moved, for the "Take me back" offer */
    movedAt?: number | undefined
    /**
     * The person picked "Use server" in the prompt, so the way back is kept
     * in the Contents sheet without a "Take me back" banner
     */
    chosen?: boolean | undefined
  }) => ({
    payload,
  }),
)

/**
 * A "Sync reading position" prompt is on screen for this book. Any "Take me
 * back" banner goes so the two never show at once; the way back stays in
 * the Contents sheet.
 */
export const syncPromptShown = createAction(
  "syncPromptShown",
  (payload: { bookUuid: UUID }) => ({ payload }),
)

/** A position picked from the book's sync history, saved as the newest. */
export const positionRestored = createAction(
  "positionRestored",
  (payload: {
    bookUuid: UUID
    format?: ProgressFormat
    locator: ReadiumLocator
    timestamp: number
  }) => ({
    payload,
  }),
)

export type ProgressPlayback = {
  audio?: { relativeUrl: string; position: number }
  clipLocator?: ReadiumLocator
}

export const serverProgressApplied = createAction(
  "serverProgressApplied",
  (payload: {
    bookUuid: UUID
    format: ProgressFormat
    locator: ReadiumLocator
    readerLocator?: ReadiumLocator
    timestamp: number
    playback?: ProgressPlayback
    updatePosition?: boolean
  }) => ({
    payload,
  }),
)

export const navItemPressed = createAction(
  "navitemPressed",
  (payload: {
    bookUuid: UUID
    format: ProgressFormat
    locator: ReadiumLocator
    timestamp: number
    currentLocator?: ReadiumLocator | undefined
  }) => ({ payload }),
)

export const bookmarkPressed = createAction(
  "bookmarkPressed",
  (payload: {
    bookUuid: UUID
    format: ProgressFormat
    locator: ReadiumLocator
    timestamp: number
    currentLocator?: ReadiumLocator | undefined
  }) => ({ payload }),
)

export const clearReturnPosition = createAction(
  "clearReturnPosition",
  (payload: { bookUuid: UUID }) => ({ payload }),
)

export const returnToPreviousPosition = createAction(
  "returnToPreviousPosition",
  (payload: { bookUuid: UUID; format: ProgressFormat; timestamp: number }) => ({
    payload,
  }),
)

export const playerPositionUpdated = createAction("playerPositionUpdated")

export const playerPositionSeeked = createAction(
  "playerPositionSeeked",
  ({
    progress,
    timestamp = Date.now(),
  }: {
    progress: number
    timestamp?: number
  }) => ({
    payload: { progress, timestamp },
  }),
)

/**
 * A chapter button is about to move the audio. Only notes the place it leaves,
 * the button itself moves the player.
 */
export const playerChapterJumped = createAction(
  "playerChapterJumped",
  (payload: { to: AudioPlace; timestamp: number }) => ({ payload }),
)

/** "Back to 3:12:40": return to the place from before the latest jump. */
export const seekReturnPressed = createAction("seekReturnPressed")

export const seekReturnDismissed = createAction("seekReturnDismissed")

export const playerTotalPositionSeeked = createAction(
  "playerTotalPositionSeeked",
  (payload: { progress: number }) => ({
    payload,
  }),
)

export const playerTrackChanged = createAction(
  "playerTrackChanged",
  (payload: { relativeUri: string; position?: number }) => ({
    payload,
  }),
)

export const playerClipChanged = createAction(
  "playerClipChanged",
  (payload: { clip: ReadiumClip }) => ({
    payload,
  }),
)

/**
 * Dispatched about once a minute while audio plays with the app in the
 * background, when the per-clip position listeners are detached.
 */
export const backgroundPlaybackTick = createAction("backgroundPlaybackTick")

/**
 * Dispatched when playback speed was changed outside the app, e.g. with the
 * speed button in Android Auto or the media notification.
 */
export const playerSpeedChangedExternally = createAction(
  "playerSpeedChangedExternally",
  (payload: { speed: number }) => ({
    payload,
  }),
)

export const nextTrackPressed = createAction("nextTrackPressed")

export const prevTrackPressed = createAction("prevTrackPressed")

export const nextFragmentPressed = createAction("nextFragmentPressed")

export const previousFragmentPressed = createAction("previousFragmentPressed")
