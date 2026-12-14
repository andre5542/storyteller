import assert from "node:assert/strict"

import { describe, it } from "vitest"

import { mapAudioTime } from "@/progress/audio/versions.ts"

const bella = {
  total: 2700,
  entries: [
    { href: "01.mp3", duration: 600 },
    { href: "02.mp3", duration: 1200 },
    { href: "03.mp3", duration: 900 },
  ],
}

const heart = {
  total: 2300,
  entries: [
    { href: "a.mp3", duration: 500 },
    { href: "b.mp3", duration: 1000 },
    { href: "c.mp3", duration: 800 },
  ],
}

describe("mapAudioTime", () => {
  it("lands as far into the same file when both have the same files", () => {
    assert.deepEqual(mapAudioTime(bella, heart, "02.mp3", 600), {
      href: "b.mp3",
      time: 500,
    })
  })

  it("lands as far through the book when the files differ", () => {
    const oneFile = {
      total: 2300,
      entries: [{ href: "all.mp3", duration: 2300 }],
    }
    const mapped = mapAudioTime(bella, oneFile, "02.mp3", 600)
    assert.equal(mapped?.href, "all.mp3")
    assert.ok(Math.abs(mapped.time - 2300 * (1200 / 2700)) < 1e-9)
  })

  it("returns null for a file the recording doesn't have", () => {
    assert.equal(mapAudioTime(bella, heart, "zz.mp3", 10), null)
  })
})
