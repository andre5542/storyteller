import { describe, expect, it } from "vitest"

import { hasV3Route } from "../v3Routes"

describe("hasV3Route", () => {
  // The sidebar links these without the /v3 prefix.
  it("serves the sidebar's Highlights and Stats pages", () => {
    expect(hasV3Route("/highlights")).toBe(true)
    expect(hasV3Route("/stats")).toBe(true)
    expect(hasV3Route("/stats/sync-log")).toBe(true)
  })

  it("leaves other paths alone", () => {
    expect(hasV3Route("/api/v3/annotations")).toBe(false)
    expect(hasV3Route("/highlightsx")).toBe(false)
  })
})
