import assert from "node:assert"
import { randomUUID } from "node:crypto"
import { cp, mkdir, rm, stat } from "node:fs/promises"
import { join } from "node:path"
import { cwd } from "node:process"

import { describe, it } from "vitest"

import { setupTestDb } from "@/__tests__/harness/testDb"
import { scan } from "@/assets/library/scanner/scan"
import { getBook } from "@/database/books"
import { getFormatCover } from "@/database/images"
import { ASSETS_DIR, UPLOADS_DIR } from "@/directories"
import { type UUID } from "@/uuid"

const MOBY_DICK = join(
  cwd(),
  "src",
  "__fixtures__",
  "books",
  "ebooks",
  "moby-dick",
  "moby-dick.epub",
)

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch (err) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") {
      return false
    }
    throw err
  }
}

describe("scanning a tus upload", () => {
  // regression: the upload route hands the scanner an epub under
  // /data/uploads/<bookUuid>/ with importMode "move". ingest opens the epub,
  // moves it into the assets dir, then the cover and manifest steps read
  // entries through that open handle. those reads reopened the old upload
  // path and failed with ENOENT, so the book was created without a cover or
  // manifest and the failure was only logged.
  it("extracts the cover and manifest after moving the upload", async () => {
    using _db = setupTestDb()
    await rm(ASSETS_DIR, { recursive: true, force: true })

    const bookUuid: UUID = randomUUID()
    const uuidDir = join(UPLOADS_DIR, bookUuid)
    await mkdir(uuidDir, { recursive: true })
    const uploadPath = join(uuidDir, "Moby Dick.epub")
    await cp(MOBY_DICK, uploadPath)

    try {
      const result = await scan({
        source: "upload",
        request: {
          kind: "candidates",
          candidates: [
            {
              folder: uuidDir,
              format: "ebook",
              filepath: uploadPath,
              titleHint: "Moby Dick",
              bookUuidHint: bookUuid,
              importMode: "move",
              epub2ImportStrategy: "replace",
            },
          ],
        },
        // the reported library used importMode: copy as its default; the
        // upload candidate's own "move" mode wins over it.
        options: { force: true, importMode: "copy" },
        signal: new AbortController().signal,
      })

      assert.deepStrictEqual(result.report?.failures(), [])

      const book = await getBook(bookUuid)
      assert.ok(book, "book should exist under the upload's uuid")
      const dest = book.ebook?.filepath
      assert.ok(dest, "ebook should have a filepath")
      assert.ok(dest.startsWith(ASSETS_DIR), "epub should be in the assets")
      assert.ok(await exists(dest), "moved epub should exist")
      assert.strictEqual(await exists(uploadPath), false)

      const cover = await getFormatCover("ebook", bookUuid)
      assert.strictEqual(cover?.coverOrigin, "extracted")
      assert.ok(book.ebook?.pageCount, "manifest should set a page count")
    } finally {
      await rm(uuidDir, { recursive: true, force: true })
    }
  })
})
