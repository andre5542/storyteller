import { readdir } from "node:fs/promises"

import { afterEach, describe, expect, it, vi } from "vitest"

import { getCatalog } from "@/catalogs/catalogs"
import { importFromCatalog } from "@/catalogs/importFromCatalog"
import { UPLOADS_DIR } from "@/directories"

// eslint-disable-next-line @typescript-eslint/no-non-null-assertion
const gutenberg = getCatalog("gutenberg")!

async function uploadFolders() {
  return (await readdir(UPLOADS_DIR).catch(() => [] as string[])).sort()
}

describe("importFromCatalog", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("refuses a download that isn't an EPUB and leaves nothing behind", async () => {
    const before = await uploadFolders()
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("<html>Busy</html>"))),
    )

    await expect(
      importFromCatalog(
        gutenberg,
        "https://www.gutenberg.org/ebooks/11.epub3.images",
      ),
    ).rejects.toMatchObject({ status: 502 })
    expect(await uploadFolders()).toEqual(before)
  })

  it("leaves nothing behind when the catalog fails", async () => {
    const before = await uploadFolders()
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response(null, { status: 503 }))),
    )

    await expect(
      importFromCatalog(
        gutenberg,
        "https://www.gutenberg.org/ebooks/11.epub3.images",
      ),
    ).rejects.toMatchObject({ status: 502 })
    expect(await uploadFolders()).toEqual(before)
  })
})
