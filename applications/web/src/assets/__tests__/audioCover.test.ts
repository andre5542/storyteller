import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { Epub } from "@storyteller/epub"

import { writeMetadataToEpub } from "@/assets/metadata"
import { type BookWithRelations } from "@/database/books"

const book = {
  title: "Moby Dick",
  subtitle: null,
  description: null,
  language: null,
  publicationDate: null,
  authors: [],
  narrators: [],
  creators: [],
  series: [],
  tags: [],
} as unknown as BookWithRelations

let dir!: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "storyteller-audio-cover-"))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function audioCovers(epub: Epub) {
  const manifest = await epub.getManifest()
  return Object.values(manifest)
    .filter((item) =>
      item.properties?.includes("storyteller:audio-cover-image"),
    )
    .map((item) => item.href)
}

describe("the audio cover of a read-aloud", () => {
  it.each(["second.jpg", "second.png"])(
    "is replaced by a new one (%s)",
    async (name) => {
      using epub = await Epub.create(join(dir, "book.epub"), {
        title: "Moby Dick",
        language: new Intl.Locale("en-US"),
        identifier: "urn:uuid:7c2c3b3d-6f4a-4e5b-8d1c-9f0e1a2b3c3d",
      })

      await writeMetadataToEpub(book, epub, {
        audioCover: new File(["first"], "first.jpg"),
      })
      expect(await audioCovers(epub)).toEqual(["images/audio-cover.jpg"])

      await writeMetadataToEpub(book, epub, {
        audioCover: new File(["second"], name),
      })
      const covers = await audioCovers(epub)
      expect(covers).toEqual([`images/audio-cover${name.slice(-4)}`])
      const data = await epub.readItemContents("audio-cover-image")
      expect(new TextDecoder().decode(data)).toBe("second")
    },
  )
})
