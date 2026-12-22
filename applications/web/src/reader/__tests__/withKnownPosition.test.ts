import { Locator, LocatorLocations } from "@readium/shared"
import { describe, expect, it } from "vitest"

import { withKnownPosition } from "@/reader/BookService"

function locator(href: string, position: number, progression: number) {
  return new Locator({
    href,
    type: "application/xhtml+xml",
    locations: new LocatorLocations({ position, progression }),
  })
}

// One position per chapter, as for a book with short chapters
const positions = [1, 2, 3, 4, 5, 6].map((n) =>
  locator(`OEBPS/ch${n}.xhtml`, n, 0),
)

describe("withKnownPosition", () => {
  it("stays in the chapter when another device counts more positions", () => {
    const fromTheApp = locator("OEBPS/ch2.xhtml", 9, 0.8)

    const result = withKnownPosition(fromTheApp, positions)

    expect(result.href).toBe("OEBPS/ch2.xhtml")
    expect(result.locations.progression).toBe(0.8)
    expect(result.locations.position).toBe(2)
  })

  it("leaves a position we also have alone", () => {
    const ours = locator("OEBPS/ch2.xhtml", 2, 0.8)

    expect(withKnownPosition(ours, positions)).toBe(ours)
  })

  it("drops the number when the chapter isn't in the book", () => {
    const result = withKnownPosition(
      locator("OEBPS/gone.xhtml", 9, 0.8),
      positions,
    )

    expect(result.locations.position).toBeUndefined()
  })

  it("passes on no locator", () => {
    expect(withKnownPosition(null, positions)).toBeNull()
  })
})
