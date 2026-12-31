// What an import reads from files that carry something else than the truth:
// Calibre's stand-in for "no date", and Audible's titles.
import { rm } from "node:fs/promises"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { Epub } from "@storyteller/epub"
import { scratchPath } from "@storyteller/fs"

import { cleanAudiobookTitle } from "@/assets/audiobookTitle"
import { getMetadataFromEpub } from "@/assets/metadata"

const dir = scratchPath("imported-metadata-test")

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function importedDate(date: string) {
  using epub = await Epub.create(join(dir, "book.epub"), {
    title: "Moby Dick",
    language: new Intl.Locale("en-US"),
    identifier: "urn:uuid:7c2c3b3d-6f4a-4e5b-8d1c-9f0e1a2b3c3d",
  })
  await epub.addMetadata({ type: "dc:date", properties: {}, value: date })
  const { update } = await getMetadataFromEpub(epub)
  return update?.publicationDate
}

describe("the publication date of an ebook", () => {
  it.each(["0101-01-01T00:00:00+00:00", "0101-01-01"])(
    "is not imported when Calibre had none (%s)",
    async (date) => {
      expect(await importedDate(date)).toBeUndefined()
    },
  )

  it("is imported otherwise", async () => {
    expect(await importedDate("1851-10-18T00:00:00+00:00")).toBe(
      "1851-10-18T00:00:00.000Z",
    )
  })
})

describe("the title of an audiobook", () => {
  it.each([
    ["Moby Dick (Unabridged)", "Moby Dick"],
    ["Moby Dick [unabridged] ", "Moby Dick"],
    ["Moby Dick (The Whale) (Unabridged)", "Moby Dick (The Whale)"],
    ["Moby Dick (Abridged)", "Moby Dick (Abridged)"],
    ["Moby Dick", "Moby Dick"],
    ["The Unabridged Moby Dick", "The Unabridged Moby Dick"],
    ["(Unabridged)", "(Unabridged)"],
    ["Httpster", "Httpster"],
  ])("%s is imported as %s", (title, imported) => {
    expect(cleanAudiobookTitle(title)).toBe(imported)
  })

  it.each([
    "https://media.example.com/trailer.mp4 |adbl| Now a series!",
    "www.example.com",
    " ",
    null,
  ])("comes from the file name instead of %s", (title) => {
    expect(cleanAudiobookTitle(title)).toBeNull()
  })
})
