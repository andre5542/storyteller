import assert from "node:assert/strict"
import { expect, test } from "vitest"

import { type ReadiumManifest } from "@/modules/readium/src/Readium.types"
import {
  audiobookTotalProgression,
  describePosition,
  firstClipInResource,
  getPositionFormat,
  isNotablePositionChange,
  isStandaloneAudiobookLocator,
  normalizeResourceHref,
  positionForProgression,
} from "./locatorFormat"

const position = (href: string, totalProgression: number) => ({
  href,
  type: "application/xhtml+xml",
  locations: { totalProgression },
})

test("normalizes hrefs across formats and readers", () => {
  assert.equal(normalizeResourceHref("OPS/c01.xhtml"), "ops/c01.xhtml")
  assert.equal(normalizeResourceHref("./OPS/c01.xhtml"), "ops/c01.xhtml")
  assert.equal(normalizeResourceHref("/OPS/c01.xhtml"), "ops/c01.xhtml")
  assert.equal(
    normalizeResourceHref("OPS/c01.xhtml#c01-sentence3"),
    "ops/c01.xhtml",
  )
  assert.equal(
    normalizeResourceHref("OEBPS/Chapter%201.xhtml"),
    "oebps/chapter 1.xhtml",
  )
  assert.equal(normalizeResourceHref("OEBPS/c01%23sentence1"), "oebps/c01")
  assert.equal(normalizeResourceHref("%%%"), "%%%")
  assert.equal(normalizeResourceHref(null), "")
})

test("recognizes a position saved by the standalone audiobook", () => {
  const audiobookLocator = {
    href: "n13final.mp3",
    type: "audio/mp4",
    locations: { fragments: ["t=0"], progression: 0, totalProgression: 0 },
  }

  assert.equal(isStandaloneAudiobookLocator(audiobookLocator), true)
  assert.equal(
    isStandaloneAudiobookLocator({
      ...audiobookLocator,
      type: "application/octet-stream",
    }),
    true,
    "audio file extensions are enough on their own",
  )
  assert.equal(
    isStandaloneAudiobookLocator(
      { href: "n13final", type: "application/octet-stream" },
      ["n13final.mp3", "02.mp3"],
    ),
    false,
    "the audiobook's own hrefs are matched on the whole resource",
  )
  assert.equal(
    isStandaloneAudiobookLocator(
      { href: "n13final", type: "application/octet-stream" },
      ["n13final"],
    ),
    true,
  )
})

test("does not guess a format for ambiguous aligned books", () => {
  const locator = position("OPS/c01.xhtml", 0.2)
  expect(getPositionFormat({ ebook: {}, readaloud: {} }, locator)).toBeNull()
  expect(getPositionFormat({ ebook: {} }, locator)).toBe("ebook")
  expect(getPositionFormat({ readaloud: {} }, locator)).toBe("readaloud")
  expect(getPositionFormat(null, locator)).toBeNull()
})

test("uses manifests to disambiguate aligned book resources", () => {
  const manifest = (hrefs: string[]) =>
    ({
      readingOrder: hrefs.map((href) => ({
        href,
        type: "application/xhtml+xml",
      })),
    }) as ReadiumManifest
  const book = {
    ebook: {
      manifest: manifest(["OPS/ebook.xhtml", "OPS/shared.xhtml"]),
    },
    readaloud: { epubManifest: manifest(["OPS/shared.xhtml"]) },
  }

  expect(getPositionFormat(book, position("OPS/ebook.xhtml", 0.2))).toBe(
    "ebook",
  )
  expect(getPositionFormat(book, position("OPS/shared.xhtml", 0.2))).toBeNull()
})

test("leaves text locators alone", () => {
  assert.equal(
    isStandaloneAudiobookLocator({
      href: "OPS/c01.xhtml",
      type: "application/xhtml+xml",
      locations: { fragments: ["c01-sentence1"], totalProgression: 0.2 },
    }),
    false,
  )
  assert.equal(
    isStandaloneAudiobookLocator({
      href: "Audio/introduction.xhtml",
      type: "application/xhtml+xml",
    }),
    false,
  )
  assert.equal(isStandaloneAudiobookLocator(null), false)
})

test("maps a progression onto the last position at or before it", () => {
  const positions = [
    position("OPS/front.xhtml", 0),
    position("OPS/c01.xhtml", 0.25),
    position("OPS/c02.xhtml", 0.5),
    position("OPS/back.xhtml", 0.75),
  ]

  assert.equal(positionForProgression(positions, 0)?.href, "OPS/front.xhtml")
  assert.equal(positionForProgression(positions, 0.4)?.href, "OPS/c01.xhtml")
  assert.equal(positionForProgression(positions, 0.5)?.href, "OPS/c02.xhtml")
  assert.equal(positionForProgression(positions, 0.99)?.href, "OPS/back.xhtml")
  assert.equal(
    positionForProgression(positions)?.href,
    "OPS/front.xhtml",
    "an unknown progression starts at the beginning",
  )
  assert.equal(positionForProgression([], 0.5), null)
  assert.equal(positionForProgression(null, 0.5), null)
  assert.equal(
    positionForProgression(positions, null)?.href,
    "OPS/front.xhtml",
    "a null progression from JSON is unknown, not 0",
  )
})

test("works out an audiobook position's progression from its durations", () => {
  const readingOrder = [
    { href: "01.mp3", type: "audio/mpeg", duration: 100 },
    { href: "02.mp3", type: "audio/mpeg", duration: 300 },
  ]
  const locator = (href: string, locations: object) => ({
    href,
    type: "audio/mpeg",
    locations,
  })

  assert.equal(
    audiobookTotalProgression(
      locator("02.mp3", { fragments: ["t=100"], totalProgression: null }),
      readingOrder,
    ),
    0.5,
  )
  assert.equal(
    audiobookTotalProgression(
      locator("./02.mp3", { progression: 0.5 }),
      readingOrder,
    ),
    0.625,
    "falls back to the progression within the track",
  )
  assert.equal(
    audiobookTotalProgression(
      locator("01.mp3", { fragments: ["t=500"] }),
      readingOrder,
    ),
    0.25,
    "a time past the end of its track is clamped to that track",
  )
  assert.equal(
    audiobookTotalProgression(locator("03.mp3", {}), readingOrder),
    null,
  )
  assert.equal(
    audiobookTotalProgression(locator("02.mp3", { fragments: ["t=1"] }), [
      { href: "01.mp3", type: "audio/mpeg" },
      ...readingOrder.slice(1),
    ]),
    null,
    "an unknown duration gives no answer rather than a wrong one",
  )
  assert.equal(audiobookTotalProgression(null, readingOrder), null)
  assert.equal(
    audiobookTotalProgression(locator("01.mp3", {}), undefined),
    null,
  )
})

test("describes positions for the logs", () => {
  assert.equal(
    describePosition(
      {
        href: "OPS/c01.xhtml",
        type: "application/xhtml+xml",
        locations: {
          fragments: ["c01-sentence3"],
          progression: 0.25,
          totalProgression: 0.123456,
        },
      },
      0,
    ),
    "OPS/c01.xhtml#c01-sentence3 progression 0.2500 total 0.1235 at 1970-01-01T00:00:00.000Z",
  )
  assert.equal(
    describePosition(
      {
        href: "01.mp3",
        type: "audio/mpeg",
        locations: { totalProgression: null } as never,
      },
      Number.NaN,
    ),
    "01.mp3 progression ? total ? at NaN",
  )
  assert.equal(describePosition(null, 5), "none")
})

test("only resource changes and backward moves are notable writes", () => {
  const at = (href: string, totalProgression: number) => ({
    href,
    type: "application/xhtml+xml",
    locations: { totalProgression },
  })

  assert.equal(isNotablePositionChange(undefined, at("c01.xhtml", 0.1)), true)
  assert.equal(
    isNotablePositionChange(at("c01.xhtml", 0.1), at("c01.xhtml", 0.2)),
    false,
  )
  assert.equal(
    isNotablePositionChange(at("c01.xhtml", 0.1), at("./C01.xhtml", 0.1)),
    false,
  )
  assert.equal(
    isNotablePositionChange(at("c05.xhtml", 0.5), at("c01.xhtml", 0)),
    true,
  )
  assert.equal(
    isNotablePositionChange(at("01.mp3", 0.5), at("01.mp3", 0.01)),
    true,
  )
})

test("finds the first clip of a resource", () => {
  const clips = [
    {
      relativeUrl: "OPS/Audio/00001-00001.mp4",
      fragmentId: "c01-sentence0",
      start: 10,
      end: 12,
      duration: 2,
      textResource: "OPS/c01.xhtml",
      locator: { href: "OPS/c01.xhtml", type: "application/xhtml+xml" },
    },
    {
      relativeUrl: "OPS/Audio/00001-00001.mp4",
      fragmentId: "c01-sentence1",
      start: 12,
      end: 14,
      duration: 2,
      textResource: "OPS/c01.xhtml",
      locator: { href: "OPS/c01.xhtml", type: "application/xhtml+xml" },
    },
  ]

  assert.equal(
    firstClipInResource(clips, "OPS/c01.xhtml")?.fragmentId,
    "c01-sentence0",
    "resumes at the first sentence of the resource",
  )
  assert.equal(
    firstClipInResource(clips, "OPS/C01.XHTML")?.fragmentId,
    "c01-sentence0",
  )
  assert.equal(firstClipInResource(clips, "OPS/c02.xhtml"), null)
  assert.equal(firstClipInResource(null, "OPS/c01.xhtml"), null)
  assert.equal(
    firstClipInResource(clips, "OPS/c01.xhtml", 0.75)?.fragmentId,
    "c01-sentence1",
    "an e-reader progression lands that far into the chapter, not its start",
  )
  assert.equal(
    firstClipInResource(clips, "OPS/c01.xhtml", 0.2)?.fragmentId,
    "c01-sentence0",
  )
  assert.equal(
    firstClipInResource(clips, "OPS/c01.xhtml", 1)?.fragmentId,
    "c01-sentence1",
    "the end of the chapter clamps to its last clip",
  )
})
