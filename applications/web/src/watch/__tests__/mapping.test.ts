import assert from "node:assert"

import { describe, it } from "vitest"

import {
  audioBooks,
  continueBooks,
  filesFromManifest,
  filterBooks,
  groupsFromBooks,
  isChapterHref,
  parseAudioReference,
  progressionFromWatch,
  watchBookOf,
  watchProgressFromProgression,
} from "@/watch/mapping"

const device = { id: "https://watchshelf.example.com", name: "WatchShelf" }

const mp3Manifest = {
  metadata: { title: "Two Tracks", author: [{ name: "A. Writer" }] },
  readingOrder: [
    { href: "Part%2001.mp3", duration: 100, title: "Track 1" },
    { href: "Part%2002.mp3", duration: 50, title: "Track 2" },
  ],
}

const m4bManifest = {
  metadata: { title: "One File" },
  readingOrder: [
    { href: "00000-00001.mp3", duration: 60, title: "Chapter 1" },
    { href: "00001-00001.mp3", duration: 40, title: "Chapter 2" },
  ],
}

describe("watch mapping", () => {
  it("turns manifest tracks into numbered watch files", () => {
    const { tracks, watch } = filesFromManifest(mp3Manifest, 96)
    assert.strictEqual(tracks.length, 2)
    assert.deepStrictEqual(watch.files, [
      { ino: "0", duration: 100 },
      { ino: "1", duration: 50 },
    ])
    assert.strictEqual(watch.title, "Two Tracks")
    assert.strictEqual(watch.author, "A. Writer")
    assert.strictEqual(watch.kbps, 96)
  })

  it("falls back to the book's author when the manifest has none", () => {
    assert.strictEqual(
      filesFromManifest(m4bManifest, 96, "B. Author").watch.author,
      "B. Author",
    )
  })

  it("recognises chapter files cut from a single m4b", () => {
    assert.strictEqual(isChapterHref("00003-00001.mp3"), true)
    assert.strictEqual(isChapterHref("Part 01.mp3"), false)
  })

  it("parses audio references with and without npt", () => {
    assert.deepStrictEqual(parseAudioReference("Book.m4b#t=12.5"), {
      href: "Book.m4b",
      t: 12.5,
    })
    assert.deepStrictEqual(parseAudioReference("a.mp3#t=npt:3"), {
      href: "a.mp3",
      t: 3,
    })
    assert.strictEqual(parseAudioReference("chapter.xhtml#char=10"), null)
  })

  it("turns a position in the second mp3 into whole-book time", () => {
    const { tracks } = filesFromManifest(mp3Manifest, 96)
    const doc = {
      modified: "2026-12-17T00:00:00.000Z",
      progression: 0.8,
      references: ["text.xhtml#char=4", "Part 02.mp3#t=20"],
    }
    assert.deepStrictEqual(watchProgressFromProgression(doc, tracks), {
      currentTime: 120,
      duration: 150,
      lastUpdate: Math.floor(Date.parse(doc.modified) / 1000),
      isFinished: false,
    })
  })

  it("reads a single m4b position as whole-book time", () => {
    const { tracks } = filesFromManifest(m4bManifest, 96)
    const got = watchProgressFromProgression(
      {
        modified: "2026-12-17T00:00:00Z",
        progression: 0.7,
        references: ["My%20Book.m4b#t=70"],
      },
      tracks,
    )
    assert.strictEqual(got?.currentTime, 70)
  })

  it("writes watch time back into the right mp3", () => {
    const { tracks } = filesFromManifest(mp3Manifest, 96)
    const doc = progressionFromWatch(
      { itemId: "x", currentTime: 120, lastUpdateSec: 1797465600 },
      tracks,
      device,
    )
    assert.ok(doc)
    assert.deepStrictEqual(doc.references, ["Part%2002.mp3#t=20"])
    assert.strictEqual(doc.progression, 0.8)
    assert.strictEqual(doc.modified, new Date(1797465600 * 1000).toISOString())
    assert.deepStrictEqual(doc.device, device)
  })

  it("keeps the end of the last mp3 in the last file", () => {
    const { tracks } = filesFromManifest(mp3Manifest, 96)
    assert.deepStrictEqual(
      progressionFromWatch({ itemId: "x", currentTime: 150 }, tracks, device)
        ?.references,
      ["Part%2002.mp3#t=50"],
    )
  })

  // The watch counts whole seconds: its third file starts at 200, the real one
  // at 201.8. A place must be the same sentence on both sides.
  it("keeps a place when the files don't end on a whole second", () => {
    const readingOrder = (names: string[]) => ({
      readingOrder: names.map((href) => ({ href, duration: 100.9 })),
    })
    const files = filesFromManifest(
      readingOrder(["1.mp3", "2.mp3", "3.mp3"]),
      96,
    )
    const chapters = filesFromManifest(
      readingOrder(["00000-00001.mp3", "00001-00001.mp3", "00002-00001.mp3"]),
      96,
    )
    for (const [{ tracks }, m4b, reference] of [
      [files, null, "3.mp3#t=30"],
      [chapters, "Book.m4b", "Book.m4b#t=231.8"],
    ] as const) {
      const doc = progressionFromWatch(
        { itemId: "x", currentTime: 230 },
        tracks,
        device,
        m4b,
      )
      assert.deepStrictEqual(doc?.references, [reference])
      const back = watchProgressFromProgression(doc, tracks)
      assert.ok(Math.abs((back?.currentTime ?? 0) - 230) < 0.01)
      assert.strictEqual(back?.duration, 300)
    }
    // The silence that the watch leaves out counts as the end of that file
    const gap = {
      modified: "2026-12-17T00:00:00Z",
      references: ["1.mp3#t=100.5"],
    }
    assert.strictEqual(
      watchProgressFromProgression(gap, files.tracks)?.currentTime,
      100,
    )
  })

  it("needs the m4b's own name to write a single m4b position", () => {
    const { tracks } = filesFromManifest(m4bManifest, 96)
    assert.strictEqual(
      progressionFromWatch({ itemId: "x", currentTime: 70 }, tracks, device),
      null,
    )
    const doc = progressionFromWatch(
      { itemId: "x", currentTime: 70, isFinished: true },
      tracks,
      device,
      "My%20Book.m4b",
    )
    assert.ok(doc)
    assert.deepStrictEqual(doc.references, ["My%20Book.m4b#t=70"])
    assert.strictEqual(doc.progression, 1)
  })

  it("only sends books with an audiobook to the watch", () => {
    assert.deepStrictEqual(
      watchBookOf({
        uuid: "abc-1",
        title: "T",
        authors: [{ name: "X" }, { name: "Y" }],
        audiobook: { missing: 0 },
      }),
      { id: "abc-1", title: "T", author: "X, Y" },
    )
    assert.strictEqual(
      watchBookOf({ uuid: "abc-2", title: "Ebook only", audiobook: null }),
      null,
    )
    assert.strictEqual(
      watchBookOf({ uuid: "abc-3", title: "Gone", audiobook: { missing: 1 } }),
      null,
    )
  })

  it("groups, filters and picks started books", () => {
    const books = audioBooks([
      {
        uuid: "b1",
        title: "Beta",
        audiobook: {},
        authors: [{ uuid: "a1", name: "Ann" }],
        series: [{ uuid: "s1", name: "Saga" }],
        position: {
          timestamp: 2,
          locator: { locations: { totalProgression: 0.5 } },
        },
      },
      {
        uuid: "b2",
        title: "Alpha",
        audiobook: {},
        authors: [{ uuid: "a1", name: "Ann" }],
        position: {
          timestamp: 3,
          locator: { locations: { totalProgression: 0.99 } },
        },
      },
      { uuid: "b3", title: "Gamma", audiobook: null },
    ])
    assert.deepStrictEqual(
      books.map((b) => b.book.title),
      ["Alpha", "Beta"],
    )
    assert.deepStrictEqual(groupsFromBooks(books).authors, [
      { id: "a1", name: "Ann", count: 2 },
    ])
    assert.deepStrictEqual(
      filterBooks(books, { series: "s1" }).map((b) => b.id),
      ["b1"],
    )
    assert.deepStrictEqual(
      continueBooks(books).map((b) => b.id),
      ["b1"],
    )
  })
})
