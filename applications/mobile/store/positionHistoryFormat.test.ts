import assert from "node:assert/strict"
import { test } from "vitest"

import {
  ROUTINE_HISTORY_INTERVAL_MS,
  bigBackwardJump,
  describeCause,
  formatPercent,
  shouldRecordPositionChange,
} from "./positionHistoryFormat"

const locator = (href: string, totalProgression: number) => ({
  href,
  type: "application/xhtml+xml",
  locations: { totalProgression },
})

const point = (
  href: string,
  totalProgression: number,
  recordedAt: number,
  cause = "playback",
) => ({ locator: locator(href, totalProgression), recordedAt, cause })

test("records the first change of a book", () => {
  assert.equal(shouldRecordPositionChange(null, point("a.xhtml", 0.1, 0)), true)
})

test("thins steady progress within a resource", () => {
  const previous = point("a.xhtml", 0.1, 0)
  assert.equal(
    shouldRecordPositionChange(previous, point("a.xhtml", 0.11, 1_000)),
    false,
  )
  assert.equal(
    shouldRecordPositionChange(
      previous,
      point("a.xhtml", 0.11, ROUTINE_HISTORY_INTERVAL_MS),
    ),
    true,
  )
})

test("always records a new resource, a backward move or a non-routine cause", () => {
  const previous = point("a.xhtml", 0.1, 0)
  assert.equal(
    shouldRecordPositionChange(previous, point("b.xhtml", 0.12, 1)),
    true,
  )
  assert.equal(
    shouldRecordPositionChange(previous, point("a.xhtml", 0.09, 1)),
    true,
  )
  assert.equal(
    shouldRecordPositionChange(previous, point("a.xhtml", 0.1, 1, "server")),
    true,
  )
  assert.equal(
    shouldRecordPositionChange(previous, point("a.xhtml", 0.1, 1, "reading")),
    true,
  )
})

test("flags only big backward jumps", () => {
  assert.equal(bigBackwardJump(locator("a", 0.5), locator("a", 0.49)), null)
  assert.equal(bigBackwardJump(locator("a", 0.5), locator("a", 0.6)), null)
  assert.ok(
    Math.abs(bigBackwardJump(locator("a", 0.5), locator("a", 0.1))! - 0.4) <
      1e-9,
  )
  assert.equal(bigBackwardJump(undefined, locator("a", 0.1)), null)
})

test("formats causes and percentages", () => {
  assert.equal(describeCause("server"), "From server")
  assert.equal(describeCause("something-new"), "something-new")
  assert.equal(formatPercent(0.4567), "45.7%")
  assert.equal(formatPercent(null), "?%")
})
