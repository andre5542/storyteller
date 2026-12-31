import { type UUID } from "@/uuid"

// Fork addition: reading and listening time for the server's reading stats
// (docs/reading-stats-sync.md on the server).
//
// Listening: a session runs from play to pause, and counts the real clock
// time in between. The player sends ticks while it plays; a long gap between
// two ticks means the app wasn't running, so only part of it is counted.
//
// Reading: a session runs while the reader is open, from page turn to page
// turn. Each page counts the time spent on it, up to two minutes, so a book
// left open on the table adds little. A pause of ten minutes or more ends the
// session; the next page turn starts a new one.

/** The most one gap between ticks can add */
export const MAX_TICK_GAP_MS = 5 * 60_000
/** Shorter sessions (a tap on play by mistake) aren't sent */
export const MIN_SESSION_SECONDS = 30
/** How often an open session is saved, so a killed app loses little */
export const SNAPSHOT_INTERVAL_MS = 60_000
/** Sessions kept while the server can't be reached; the oldest go first */
export const MAX_OUTBOX = 1000
/** Sessions in one request; the server takes up to 500 */
export const MAX_SESSION_BATCH = 200
/** The most one page can add to a reading session */
export const MAX_PAGE_MS = 2 * 60_000
/** A pause this long between page turns ends a reading session */
export const READING_BREAK_MS = 10 * 60_000

export type ListeningFormat = "audiobook" | "readaloud"
export type ReadingFormat = "ebook" | "readaloud"
export type SessionKind = "read" | "listen"
export type SessionFormat = ListeningFormat | ReadingFormat

export type OpenSession = {
  uuid: UUID
  bookUuid: UUID
  kind: SessionKind
  format: SessionFormat
  startedAt: number
  lastTickAt: number
  activeMs: number
  pages: number
  startProgression: number | null
  endProgression: number | null
}

export type SessionDevice = { id: string; name: string }

/** A session as the server takes it */
export type SessionPayload = {
  uuid: UUID
  book: UUID
  kind: SessionKind
  format: SessionFormat
  device: SessionDevice
  started: string
  ended: string
  seconds: number
  utcOffset: number
  pages?: number
  startProgression?: number
  endProgression?: number
}

export type SessionResult = {
  uuid: string
  status: "created" | "updated" | "unchanged" | "rejected"
  error?: string
}

export function listeningFormat(
  format: "readaloud" | "ebook" | "audiobook" | null,
): ListeningFormat | null {
  return format === "audiobook" || format === "readaloud" ? format : null
}

export function openSession(
  bookUuid: UUID,
  format: ListeningFormat,
  now: number,
  uuid: UUID,
): OpenSession {
  return {
    uuid,
    bookUuid,
    kind: "listen",
    format,
    startedAt: now,
    lastTickAt: now,
    activeMs: 0,
    pages: 0,
    startProgression: null,
    endProgression: null,
  }
}

/** A reading session that starts on the page now on screen */
export function openReadingSession(
  bookUuid: UUID,
  format: ReadingFormat,
  now: number,
  uuid: UUID,
  progression: number | null,
): OpenSession {
  return {
    uuid,
    bookUuid,
    kind: "read",
    format,
    startedAt: now,
    lastTickAt: now,
    activeMs: 0,
    pages: 0,
    startProgression: progression,
    endProgression: progression,
  }
}

/** The book's progress from 0 to 1, when the locator has it */
export function locatorProgression(locator: {
  locations?: { totalProgression?: number }
}): number | null {
  const value = locator.locations?.totalProgression
  return typeof value === "number" && value >= 0 && value <= 1 ? value : null
}

/**
 * A page turn. Counts the time on the page that was left, up to MAX_PAGE_MS.
 * Returns null when the pause was long enough to end the session: the caller
 * finishes it and starts a new one.
 */
export function turnPage(
  session: OpenSession,
  now: number,
  progression: number | null,
): OpenSession | null {
  const gap = now - session.lastTickAt
  if (gap >= READING_BREAK_MS) return null
  return {
    ...session,
    lastTickAt: Math.max(now, session.lastTickAt),
    activeMs: session.activeMs + Math.min(Math.max(gap, 0), MAX_PAGE_MS),
    pages: session.pages + 1,
    endProgression: progression ?? session.endProgression,
  }
}

/** Closes a reading session, counting the last page like any other */
export function finishReading(session: OpenSession, now: number): OpenSession {
  const gap = now - session.lastTickAt
  if (gap <= 0 || gap >= READING_BREAK_MS) return session
  return {
    ...session,
    lastTickAt: now,
    activeMs: session.activeMs + Math.min(gap, MAX_PAGE_MS),
  }
}

/**
 * How far into the whole audio the player is, from 0 to 1, or null while the
 * tracks aren't loaded
 */
export function tracksProgression(
  tracks: { duration: number }[],
  trackIndex: number,
  position: number,
): number | null {
  if (!tracks[trackIndex]) return null
  const total = tracks.reduce((sum, track) => sum + track.duration, 0)
  if (!(total > 0)) return null
  const before = tracks
    .slice(0, trackIndex)
    .reduce((sum, track) => sum + track.duration, 0)
  return Math.min(1, Math.max(0, (before + position) / total))
}

/** Counts the time since the last tick, up to MAX_TICK_GAP_MS */
export function tickSession(
  session: OpenSession,
  now: number,
  progression: number | null = null,
): OpenSession {
  const gap = now - session.lastTickAt
  if (gap <= 0) return session
  return {
    ...session,
    lastTickAt: now,
    activeMs: session.activeMs + Math.min(gap, MAX_TICK_GAP_MS),
    // Known from the first tick on: when play is pressed, the player may not
    // have said yet where it is
    startProgression: session.startProgression ?? progression,
    endProgression: progression ?? session.endProgression,
  }
}

/** Minutes east of UTC at that moment, as the server wants them */
export function utcOffsetMinutes(time: number) {
  const offset = -new Date(time).getTimezoneOffset()
  // -0 would be sent as 0 anyway, but keeps tests simple
  return offset === 0 ? 0 : offset
}

/** What to send for a session, or null while it's too short to count */
export function sessionPayload(
  session: OpenSession,
  device: SessionDevice,
): SessionPayload | null {
  const seconds = Math.round(session.activeMs / 1000)
  if (seconds < MIN_SESSION_SECONDS) return null
  return {
    uuid: session.uuid,
    book: session.bookUuid,
    kind: session.kind,
    format: session.format,
    device,
    started: new Date(session.startedAt).toISOString(),
    ended: new Date(session.lastTickAt).toISOString(),
    seconds,
    utcOffset: utcOffsetMinutes(session.startedAt),
    ...(session.kind === "read" && { pages: session.pages }),
    ...(session.startProgression !== null && {
      startProgression: session.startProgression,
    }),
    ...(session.endProgression !== null && {
      endProgression: session.endProgression,
    }),
  }
}

/** Results the server settled; anything it didn't answer is sent again */
export function settledUuids(results: SessionResult[]) {
  return new Set(results.map((result) => result.uuid))
}
