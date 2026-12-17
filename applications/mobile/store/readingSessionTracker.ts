import { type UUID } from "@/uuid"

// Fork addition: listening time for the server's reading stats
// (docs/reading-stats-sync.md on the server). A session runs from play to
// pause, and counts the real clock time in between. The player sends ticks
// while it plays; a long gap between two ticks means the app wasn't running,
// so only part of it is counted.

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

export type ListeningFormat = "audiobook" | "readaloud"

export type OpenSession = {
  uuid: UUID
  bookUuid: UUID
  format: ListeningFormat
  startedAt: number
  lastTickAt: number
  activeMs: number
}

export type SessionDevice = { id: string; name: string }

/** A session as the server takes it */
export type SessionPayload = {
  uuid: UUID
  book: UUID
  kind: "listen"
  format: ListeningFormat
  device: SessionDevice
  started: string
  ended: string
  seconds: number
  utcOffset: number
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
    format,
    startedAt: now,
    lastTickAt: now,
    activeMs: 0,
  }
}

/** Counts the time since the last tick, up to MAX_TICK_GAP_MS */
export function tickSession(session: OpenSession, now: number): OpenSession {
  const gap = now - session.lastTickAt
  if (gap <= 0) return session
  return {
    ...session,
    lastTickAt: now,
    activeMs: session.activeMs + Math.min(gap, MAX_TICK_GAP_MS),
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
    kind: "listen",
    format: session.format,
    device,
    started: new Date(session.startedAt).toISOString(),
    ended: new Date(session.lastTickAt).toISOString(),
    seconds,
    utcOffset: utcOffsetMinutes(session.startedAt),
  }
}

/** Results the server settled; anything it didn't answer is sent again */
export function settledUuids(results: SessionResult[]) {
  return new Set(results.map((result) => result.uuid))
}
