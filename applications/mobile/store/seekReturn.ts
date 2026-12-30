import { type StorytellerTrack } from "@/modules/readium/src/Readium.types"
import { type UUID } from "@/uuid"

export type AudioPlace = {
  trackIndex: number
  /** Seconds into the track */
  position: number
}

/** The place in the audio from before a jump, for the "Back to 3:12:40" offer */
export type SeekReturn = {
  bookUuid: UUID
  from: AudioPlace
  /** Where the latest seek of this jump went */
  to: AudioPlace
  /** When the first seek happened. Tells one jump from the next. */
  startedAt: number
  /** When the latest seek happened */
  at: number
}

/** How long the way back is offered, counted from the latest seek. */
export const SEEK_RETURN_MS = 60_000

/** Shorter jumps are easy to undo by hand, so they aren't offered. */
export const SEEK_RETURN_MIN_SECONDS = 60

/**
 * Seeks closer together than this are one jump. A drag sends a seek for every
 * step of the slider, and only the first one starts from the place to keep.
 */
export const SAME_JUMP_MS = 10_000

export function recordSeek(
  previous: SeekReturn | null,
  seek: { bookUuid: UUID; from: AudioPlace; to: AudioPlace; at: number },
): SeekReturn {
  if (
    previous &&
    previous.bookUuid === seek.bookUuid &&
    seek.at - previous.at < SAME_JUMP_MS
  ) {
    return { ...previous, to: seek.to, at: seek.at }
  }
  return { ...seek, startedAt: seek.at }
}

function secondsIntoBook(tracks: StorytellerTrack[], place: AudioPlace) {
  return tracks
    .slice(0, place.trackIndex)
    .reduce((acc, track) => acc + track.duration, place.position)
}

/** Whether the jump went far enough to be worth a way back. */
export function isFarJump(tracks: StorytellerTrack[], jump: SeekReturn) {
  return (
    Math.abs(
      secondsIntoBook(tracks, jump.to) - secondsIntoBook(tracks, jump.from),
    ) > SEEK_RETURN_MIN_SECONDS
  )
}

/**
 * Where the player's own "previous" goes. Android's starts the track again
 * once it has played for more than 3 seconds, iOS's always changes track.
 */
export function previousTrackPlace(
  current: AudioPlace,
  restartsTrack: boolean,
): AudioPlace {
  const stays =
    current.trackIndex === 0 || (restartsTrack && current.position > 3)
  return {
    trackIndex: stays ? current.trackIndex : current.trackIndex - 1,
    position: 0,
  }
}
