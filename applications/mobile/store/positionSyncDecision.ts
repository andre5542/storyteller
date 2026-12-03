import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"

import {
  type PositionSyncPreferences,
  type PositionSyncStrategy,
  defaultPreferences,
} from "@/database/preferencesTypes"

import { formatPercent, totalProgressionOf } from "./positionHistoryFormat"

export type ServerPositionDirection = "forward" | "backward"

/**
 * Whether the server position is further into the book than the local one.
 * An unknown progression on either side counts as forward, since the server
 * only reports a conflict when its position is the more recent one.
 */
export function serverPositionDirection(
  local: ReadiumLocator | null | undefined,
  server: ReadiumLocator | null | undefined,
): ServerPositionDirection {
  const localProgression = totalProgressionOf(local)
  const serverProgression = totalProgressionOf(server)
  if (localProgression === null || serverProgression === null) return "forward"
  return serverProgression < localProgression ? "backward" : "forward"
}

/**
 * What to do with a server position that differs from the local one. A
 * manual fetch always asks, whatever the settings say.
 */
export function decideServerPosition(
  preferences: PositionSyncPreferences | null | undefined,
  direction: ServerPositionDirection,
  manual: boolean,
): PositionSyncStrategy {
  if (manual) return "prompt"
  return preferences?.[direction] ?? defaultPreferences.positionSync[direction]
}

export function serverPositionPrompt(
  local: ReadiumLocator | null | undefined,
  server: ReadiumLocator | null | undefined,
  bookTitle?: string | null,
): string {
  const book = bookTitle ? `${bookTitle}\n\n` : ""
  return `${book}New position from server is ${formatPercent(totalProgressionOf(server))}. You are at ${formatPercent(totalProgressionOf(local))}.`
}
