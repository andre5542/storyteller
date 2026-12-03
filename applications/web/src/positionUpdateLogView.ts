// Pure helpers for the position update log page (kept out of the client
// component so they can be unit tested).

export type PositionChange =
  | "none"
  | "forward"
  | "smallBackward"
  | "bigBackward"
  | "unknown"

/** A backward jump of at least this much (5% of the book) is highlighted. */
export const BIG_BACKWARD_JUMP = 0.05

export function classifyPositionChange({
  fromProgression,
  toProgression,
}: {
  fromProgression: number | null
  toProgression: number | null
}): PositionChange {
  if (fromProgression === null || toProgression === null) return "unknown"
  const delta = toProgression - fromProgression
  if (Math.abs(delta) < 0.0005) return "none"
  if (delta > 0) return "forward"
  return -delta >= BIG_BACKWARD_JUMP ? "bigBackward" : "smallBackward"
}
