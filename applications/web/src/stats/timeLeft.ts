// Fork addition: how long the rest of a book takes at the reader's own pace.
// Pure functions without imports, so the server, the web page and the app all
// use the same ones.

type PaceSession = {
  kind: "read" | "listen"
  seconds: number
  startProgression: number | null
  endProgression: number | null
}

/** Seconds the whole book takes, or null while there is too little to tell */
export type BookPace = { read: number | null; listen: number | null }

/** Under this, one slow chapter or one phone call decides the answer */
export const MIN_PACE_SECONDS = 15 * 60
export const MIN_PACE_PROGRESS = 0.02
export const MIN_PACE_SESSIONS = 2

/** Faster than this many times the usual is a jump through the book */
const JUMP_FACTOR = 3

function paceOf(sessions: PaceSession[]): number | null {
  const forward = sessions.flatMap(
    ({ seconds, startProgression, endProgression }) => {
      if (startProgression === null || endProgression === null) return []
      const progress = endProgression - startProgression
      // Going back to read something again says nothing about the rest
      if (seconds <= 0 || progress <= 0) return []
      return [{ seconds, progress, rate: progress / seconds }]
    },
  )
  if (forward.length < MIN_PACE_SESSIONS) return null

  // The usual rate, the slower one of two: a jump only ever looks fast
  const rates = forward.map(({ rate }) => rate).sort((a, b) => a - b)
  const usual = rates[Math.floor((rates.length - 1) / 2)] ?? 0
  const kept = forward.filter(({ rate }) => rate <= usual * JUMP_FACTOR)

  const seconds = kept.reduce((sum, session) => sum + session.seconds, 0)
  const progress = kept.reduce((sum, session) => sum + session.progress, 0)
  if (
    kept.length < MIN_PACE_SESSIONS ||
    seconds < MIN_PACE_SECONDS ||
    progress < MIN_PACE_PROGRESS
  ) {
    return null
  }
  return Math.round(seconds / progress)
}

/** The pace of one book's sessions, reading and listening apart */
export function bookPace(sessions: PaceSession[]): BookPace {
  return {
    read: paceOf(sessions.filter(({ kind }) => kind === "read")),
    listen: paceOf(sessions.filter(({ kind }) => kind === "listen")),
  }
}

/**
 * Minutes left from a place in the book (0 to 1), as rough as it is: to 5
 * minutes, to 10 above an hour, to an hour above ten. Null when there is
 * nothing to say: no pace yet, not started, or at the end.
 */
export function minutesLeft(
  paceSeconds: number | null | undefined,
  progression: number | null | undefined,
): number | null {
  if (!paceSeconds || progression === null || progression === undefined) {
    return null
  }
  if (progression <= 0 || progression >= 0.995) return null
  const minutes = (paceSeconds * (1 - progression)) / 60
  const step = minutes < 60 ? 5 : minutes < 600 ? 10 : 60
  return Math.max(step, Math.round(minutes / step) * step)
}
