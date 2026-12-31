import { describe, expect, it } from "vitest"

import { appUserAgent } from "./userAgent"

describe("the app's name in its requests", () => {
  it("says Storyteller and Android", () => {
    expect(appUserAgent("android", "2.13.1-b48")).toBe(
      "Storyteller/2.13.1-b48 (Android)",
    )
  })
  it("leaves iOS alone, which already says it", () => {
    expect(appUserAgent("ios", "2.13.1")).toBe(null)
  })
  it("stays a valid header without a version", () => {
    expect(appUserAgent("android", undefined)).toBe("Storyteller/0 (Android)")
    expect(appUserAgent("android", "2.0 é\n")).toBe("Storyteller/2.0 (Android)")
  })
})
