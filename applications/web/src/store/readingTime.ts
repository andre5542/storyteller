import {
  type SessionFormat,
  type SessionKind,
} from "@/schemas/v3/readingSessions"
import { type UUID } from "@/uuid"

// Fork addition: reading and listening time in the web reader, for the
// reading stats (docs/reading-stats-sync.md). The rules are those of the
// phone app (applications/mobile/store/readingSessionTracker.ts), so an hour
// counts the same on both:
//
// Listening runs from play to pause and counts real clock time.
//
// Reading runs from page turn to page turn. Each page counts the time spent
// on it, up to two minutes, so a book left open adds little. A pause of ten
// minutes ends the session, and so does another tab in front.

/** The most one gap between two reports of the player can add */
export const MAX_TICK_GAP_MS = 5 * 60_000
/** Shorter sessions (a tap on play by mistake) aren't sent */
export const MIN_SESSION_SECONDS = 30
/** The most one page can add to a reading session */
export const MAX_PAGE_MS = 2 * 60_000
/** A pause this long between page turns ends a reading session */
export const READING_BREAK_MS = 10 * 60_000

export type OpenSession = {
  uuid: UUID
  bookUuid: UUID
  kind: SessionKind
  format: SessionFormat
  startedAt: number
  lastTickAt: number
  activeMs: number
  /** Page turns, or null in a layout without pages */
  pages: number | null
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

export function openSession(
  session: Pick<OpenSession, "uuid" | "bookUuid" | "kind" | "format"> & {
    now: number
    progression: number | null
    pages: number | null
  },
): OpenSession {
  const { now, progression, ...rest } = session
  return {
    ...rest,
    startedAt: now,
    lastTickAt: now,
    activeMs: 0,
    startProgression: progression,
    endProgression: progression,
  }
}

/** Counts the time since the last report of the player */
export function tick(
  session: OpenSession,
  now: number,
  progression: number | null,
): OpenSession {
  const gap = Math.max(0, now - session.lastTickAt)
  return {
    ...session,
    lastTickAt: Math.max(now, session.lastTickAt),
    activeMs: session.activeMs + Math.min(gap, MAX_TICK_GAP_MS),
    startProgression: session.startProgression ?? progression,
    endProgression: progression ?? session.endProgression,
  }
}

/**
 * Counts the time on the page that was left. Null when the pause was long
 * enough to end the session.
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
    pages: session.pages === null ? null : session.pages + 1,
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
    // Minutes east of UTC; "0 -" keeps zero from being -0
    utcOffset: 0 - new Date(session.startedAt).getTimezoneOffset(),
    ...(session.kind === "read" &&
      session.pages !== null && { pages: session.pages }),
    ...(session.startProgression !== null && {
      startProgression: session.startProgression,
    }),
    ...(session.endProgression !== null && {
      endProgression: session.endProgression,
    }),
  }
}

/** "Web reader (Firefox)", so the stats tell one browser from another */
export function webReaderName(userAgent: string) {
  const browser = [
    ["Edge", /\bEdg(A|iOS)?\//],
    ["Opera", /\bOPR\//],
    ["Samsung Internet", /\bSamsungBrowser\//],
    ["Firefox", /\b(Firefox|FxiOS)\//],
    // No \b: without a window it says "HeadlessChrome/"
    ["Chrome", /(Chrome|CriOS)\//],
    ["Safari", /\bSafari\//],
  ].find(([, pattern]) => (pattern as RegExp).test(userAgent))?.[0] as
    | string
    | undefined
  return browser ? `Web reader (${browser})` : "Web reader"
}
