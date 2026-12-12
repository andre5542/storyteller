import { randomUUID } from "node:crypto"
import { mkdir, open, rename, rm, rmdir } from "node:fs/promises"
import { basename, join } from "node:path"

import { scan } from "@/assets/library/scanner/scan"
import { getBook } from "@/database/books"
import { UPLOADS_DIR } from "@/directories"
import { type UUID } from "@/uuid"

import { type Catalog } from "./catalogs"
import { CatalogFetchError, downloadFromCatalog } from "./fetchCatalog"

// Gutenberg EPUBs with images are rarely past 50 MB
const MAX_EPUB_BYTES = 150 * 1024 * 1024
const DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000

/** "pg1342-images-3.epub" stays; anything else becomes a safe name. */
function epubFilename(url: string, fallback: string) {
  const name = basename(new URL(url).pathname)
    .replace(/[^A-Za-z0-9._-]/g, "_")
    .slice(0, 120)
  if (!name || name.startsWith(".")) return `${fallback}.epub`
  return name.toLowerCase().endsWith(".epub") ? name : `${name}.epub`
}

async function isZip(path: string) {
  const file = await open(path, "r")
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(4), 0, 4, 0)
    return bytesRead === 4 && buffer.readUInt32LE(0) === 0x04034b50
  } finally {
    await file.close()
  }
}

/**
 * Download an EPUB from a catalog and import it like an upload. Returns the
 * new book.
 */
export async function importFromCatalog(
  catalog: Catalog,
  epubUrl: string,
  { collection }: { collection?: UUID | undefined } = {},
) {
  const bookUuid = randomUUID()
  const dir = join(UPLOADS_DIR, bookUuid)
  await mkdir(dir, { recursive: true })
  let scanned = false

  try {
    const partial = join(dir, `${bookUuid}.download`)
    const { url } = await downloadFromCatalog(catalog, epubUrl, partial, {
      maxBytes: MAX_EPUB_BYTES,
      timeoutMs: DOWNLOAD_TIMEOUT_MS,
    })

    if (!(await isZip(partial))) {
      throw new CatalogFetchError(`${catalog.title} didn't send an EPUB`, 502)
    }

    const filepath = join(dir, epubFilename(url, bookUuid))
    await rename(partial, filepath)

    scanned = true
    await scan({
      source: "upload",
      request: {
        kind: "candidates",
        candidates: [
          {
            folder: dir,
            format: "ebook",
            filepath,
            titleHint: basename(filepath, ".epub"),
            bookUuidHint: bookUuid,
            ...(collection && { collections: [collection] }),
            importMode: "move",
            epub2ImportStrategy: "replace",
          },
        ],
      },
      options: { force: true },
      signal: new AbortController().signal,
    })

    const book = await getBook(bookUuid)
    if (!book) {
      throw new CatalogFetchError(
        "The downloaded book couldn't be imported",
        500,
      )
    }
    return book
  } catch (e) {
    // Nothing was imported, so nothing refers to the download
    if (!scanned || !(await getBook(bookUuid))) {
      await rm(dir, { recursive: true, force: true })
    }
    throw e
  } finally {
    // The import moves the EPUB out; drop the folder once it's empty
    await rmdir(dir).catch(() => {})
  }
}
