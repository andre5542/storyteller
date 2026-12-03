import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"

import { normalizeResourceHref } from "./locatorFormat"

/** Why the local position of a book changed. */
export type PositionChangeCause =
  | "reading"
  | "playback"
  | "navigation"
  | "bookmark"
  | "tap"
  | "slider"
  | "return"
  | "server"
  | "remap"
  | "restore"
  | "keep-local"
  | "push"

export const POSITION_CHANGE_CAUSE_LABELS: Record<PositionChangeCause, string> =
  {
    reading: "Page turn",
    playback: "Playback",
    navigation: "Table of contents",
    bookmark: "Bookmark",
    tap: "Double tap to play",
    slider: "Mini player slider",
    return: "Return to previous position",
    server: "From server",
    remap: "Audiobook position remapped",
    restore: "Restored from history",
    "keep-local": "Kept local over server",
    push: "Pushed to server",
  }

export function describeCause(cause: string): string {
  return cause in POSITION_CHANGE_CAUSE_LABELS
    ? POSITION_CHANGE_CAUSE_LABELS[cause as PositionChangeCause]
    : cause
}

/** Causes that fire continuously while reading or listening. */
const ROUTINE_CAUSES = new Set<string>(["reading", "playback"])

/** Routine changes within one resource are logged at most this often. */
export const ROUTINE_HISTORY_INTERVAL_MS = 60_000

/** A backward move bigger than this share of the book is highlighted. */
export const BIG_BACKWARD_JUMP = 0.02

/** Entries kept per book; older ones are deleted. */
export const MAX_HISTORY_ENTRIES_PER_BOOK = 500

export type HistoryPoint = {
  locator: ReadiumLocator
  recordedAt: number
  cause: string
}

export function totalProgressionOf(
  locator: ReadiumLocator | null | undefined,
): number | null {
  const value = locator?.locations?.totalProgression
  return typeof value === "number" ? value : null
}

/**
 * Whether a position change should get its own history entry. Everything
 * except steady reading or playback is always kept. Steady progress is
 * thinned to one entry per minute per resource, but a move to another
 * resource or backwards is always kept, since those are what the history is
 * for.
 */
export function shouldRecordPositionChange(
  previous: HistoryPoint | null | undefined,
  next: HistoryPoint,
): boolean {
  if (!previous) return true
  if (!ROUTINE_CAUSES.has(next.cause)) return true
  if (previous.cause !== next.cause) return true

  if (
    normalizeResourceHref(previous.locator.href) !==
    normalizeResourceHref(next.locator.href)
  ) {
    return true
  }

  const before = totalProgressionOf(previous.locator)
  const after = totalProgressionOf(next.locator)
  if (before !== null && after !== null && after < before) return true

  return next.recordedAt - previous.recordedAt >= ROUTINE_HISTORY_INTERVAL_MS
}

/**
 * How far back a change moved, as a share of the book, if it moved back by
 * more than BIG_BACKWARD_JUMP. Null otherwise or if either side is unknown.
 */
export function bigBackwardJump(
  previous: ReadiumLocator | null | undefined,
  next: ReadiumLocator | null | undefined,
): number | null {
  const before = totalProgressionOf(previous)
  const after = totalProgressionOf(next)
  if (before === null || after === null) return null

  const drop = before - after
  return drop > BIG_BACKWARD_JUMP ? drop : null
}

export function formatPercent(value: number | null): string {
  if (value === null) return "?%"
  return `${(value * 100).toFixed(1)}%`
}
