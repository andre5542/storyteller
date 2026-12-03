import assert from "node:assert/strict"
import { test } from "vitest"

import {
  decideServerPosition,
  serverPositionDirection,
  serverPositionPrompt,
} from "./positionSyncDecision"

const locator = (totalProgression?: number) => ({
  href: "a.xhtml",
  type: "application/xhtml+xml",
  locations: totalProgression === undefined ? {} : { totalProgression },
})

test("finds the direction of the server position", () => {
  assert.equal(serverPositionDirection(locator(0.2), locator(0.5)), "forward")
  assert.equal(serverPositionDirection(locator(0.5), locator(0.2)), "backward")
  assert.equal(serverPositionDirection(locator(), locator(0.2)), "forward")
})

test("follows the setting for the direction, and always asks on a manual fetch", () => {
  const preferences = { forward: "silent", backward: "never" } as const
  assert.equal(decideServerPosition(preferences, "forward", false), "silent")
  assert.equal(decideServerPosition(preferences, "backward", false), "never")
  assert.equal(decideServerPosition(preferences, "backward", true), "prompt")
  // Follows the server by default; "Take me back" undoes it
  assert.equal(decideServerPosition(undefined, "forward", false), "silent")
})

test("words the prompt like KOReader", () => {
  assert.equal(
    serverPositionPrompt(locator(0.25), locator(0.5)),
    "New position from server is 50.0%. You are at 25.0%.",
  )
})
