import assert from "node:assert/strict"
import { test } from "vitest"

import { audiobookClipForLocator } from "./audiobook"
import { type ReadiumLocator, type ReadiumManifest } from "./src/Readium.types"

// Two text-to-speech voices of the same book: same chapters, other files
// and other lengths.
const bella = {
  readingOrder: [
    { href: "bella/01.mp3", type: "audio/mpeg", duration: 600 },
    { href: "bella/02.mp3", type: "audio/mpeg", duration: 1200 },
    { href: "bella/03.mp3", type: "audio/mpeg", duration: 900 },
  ],
  toc: [
    { href: "bella/01.mp3", title: "Prologue" },
    { href: "bella/02.mp3", title: "Chapter 1" },
    { href: "bella/03.mp3", title: "Chapter 2" },
  ],
} as unknown as ReadiumManifest

const heart = {
  readingOrder: [
    { href: "heart/a.mp3", type: "audio/mpeg", duration: 500 },
    { href: "heart/b.mp3", type: "audio/mpeg", duration: 1000 },
    { href: "heart/c.mp3", type: "audio/mpeg", duration: 800 },
  ],
  toc: [
    { href: "heart/a.mp3#t=0", title: "Prologue" },
    { href: "heart/b.mp3#t=0", title: "Chapter 1" },
    { href: "heart/c.mp3#t=0", title: "Chapter 2" },
  ],
} as unknown as ReadiumManifest

function bellaPosition(time: number): ReadiumLocator {
  // Half way through "Chapter 1": 600 + 600 of 2700 seconds
  return {
    href: "bella/02.mp3",
    title: "Chapter 1",
    type: "audio/mpeg",
    locations: {
      fragments: [`t=${time}`],
      progression: time / 1200,
      totalProgression: (600 + time) / 2700,
    },
  }
}

test("plays a position in this audiobook where it was saved", () => {
  assert.deepEqual(audiobookClipForLocator(bella, bellaPosition(600)), {
    relativeUrl: "bella/02.mp3",
    start: 600,
  })
})

test("carries another version's position to the same point of the same chapter", () => {
  assert.deepEqual(audiobookClipForLocator(heart, bellaPosition(600)), {
    relativeUrl: "heart/b.mp3",
    start: 500,
  })
})

test("falls back to the same point of the whole book without a matching chapter", () => {
  const position = bellaPosition(600)
  position.title = "Chapter 9"
  // 1200 / 2700 of heart's 2300 seconds, in its second file
  const clip = audiobookClipForLocator(heart, position)
  assert.equal(clip?.relativeUrl, "heart/b.mp3")
  assert.ok(Math.abs(clip.start - (2300 * (1200 / 2700) - 500)) < 1e-9)
})

test("doesn't guess between chapters that share a title", () => {
  const repeated = {
    ...heart,
    toc: heart.toc!.map((link) => ({ ...link, title: "Chapter" })),
  } as ReadiumManifest
  const position = { ...bellaPosition(600), title: "Chapter" }
  const clip = audiobookClipForLocator(repeated, position)
  assert.equal(clip?.relativeUrl, "heart/b.mp3")
  assert.ok(Math.abs(clip.start - (2300 * (1200 / 2700) - 500)) < 1e-9)
})

test("gives up on another version's position without any progression", () => {
  assert.equal(
    audiobookClipForLocator(heart, {
      href: "bella/02.mp3",
      type: "audio/mpeg",
      locations: { fragments: ["t=600"] },
    }),
    null,
  )
})
