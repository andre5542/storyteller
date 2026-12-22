import { randomUUID } from "node:crypto"
import { createWriteStream } from "node:fs"
import { mkdir, readdir, rename, rm, stat, utimes } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { type Readable } from "node:stream"
import { buffer } from "node:stream/consumers"
import { pipeline } from "node:stream/promises"

import { type Entry, type ZipFile as ZipReader } from "yauzl"
import { ZipFile } from "yazl"

import {
  type Element,
  findXmlChildByName,
  findXmlDescendantByName,
  parse,
  serialize,
} from "@storyteller/epub"
import { scratchPath } from "@storyteller/fs"
import { type Kind, MediaType } from "@storyteller/media-types"

import { openEntryStream, openZipFile, readEntries } from "@/assets/zip"

const CONTAINER = "META-INF/container.xml"

const PRECOMPRESSED_KINDS = new Set<Kind | undefined>([
  "audio",
  "image",
  "archive",
  "package",
])

/**
 * Every entry gets the same date, so copying the same read-aloud twice gives
 * the same bytes. Clients compare the file's hash to spot a changed book.
 */
const ENTRY_DATE = new Date(2000, 0, 1)

function isNarration(mediaType: string | null, href: string) {
  const type =
    (mediaType && MediaType.fromMime(mediaType)) || MediaType.fromPath(href)
  return type?.kind === "audio" || type?.mime === MediaType.SMIL.mime
}

/** The archive entry an href in the package document points to. */
function entryNameFor(
  href: string,
  packageEntry: string,
  names: ReadonlySet<string>,
) {
  const base = new URL(
    packageEntry.split("/").map(encodeURIComponent).join("/"),
    "http://epub.invalid/",
  )
  if (!URL.canParse(href, base.href)) return null
  const asWritten = new URL(href, base.href).pathname.slice(1)

  try {
    const decoded = decodeURIComponent(asWritten)
    if (names.has(decoded)) return decoded
  } catch {
    // Not percent-encoded; use the name as it is written
  }
  return names.has(asWritten) ? asWritten : null
}

/**
 * Takes the narration out of a package document: the audio files, the media
 * overlays that time them, and the metadata about both. The spine stays as it
 * is, so positions (EPUB CFIs, KOReader xpointers, character offsets) mean the
 * same in both copies of the book.
 */
function dropNarration(
  packageDocument: string,
  packageEntry: string,
  names: ReadonlySet<string>,
) {
  const document = parse(packageDocument, "text/xml")
  const root = document.documentElement
  const manifest = root && findXmlChildByName("manifest", root)
  if (!root || !manifest) {
    throw new Error("Found no manifest in the package document")
  }

  const spine = findXmlChildByName("spine", root)
  const inSpine = new Set(
    Array.from(spine?.children ?? []).map((item) => item.getAttribute("idref")),
  )

  const removedEntries = new Set<string>()
  const removedItems = new Set<string>()

  const remove = (element: Element) => {
    // Take the line break before it too, rather than leave a blank line
    const before = element.previousSibling
    if (before?.nodeType === 3 && !before.nodeValue?.trim()) {
      before.parentNode?.removeChild(before)
    }
    element.parentNode?.removeChild(element)
  }

  for (const item of Array.from(manifest.children)) {
    const id = item.getAttribute("id")
    const href = item.getAttribute("href")
    if (!href || inSpine.has(id)) continue
    if (!isNarration(item.getAttribute("media-type"), href)) continue

    const entry = entryNameFor(href, packageEntry, names)
    if (entry) removedEntries.add(entry)
    if (id) removedItems.add(id)
    remove(item)
  }

  for (const item of Array.from(manifest.children)) {
    if (item.hasAttribute("media-overlay")) {
      item.removeAttribute("media-overlay")
    }
  }

  const metadata = findXmlChildByName("metadata", root)
  for (const meta of Array.from(metadata?.children ?? [])) {
    const refines = meta.getAttribute("refines")
    if (
      meta.getAttribute("property")?.startsWith("media:") ||
      (refines?.startsWith("#") && removedItems.has(refines.slice(1)))
    ) {
      remove(meta)
    }
  }

  return { packageDocument: serialize(document), removedEntries }
}

async function readText(zip: ZipReader, entry: Entry | undefined) {
  if (!entry) throw new Error("The EPUB is missing its package document")
  return (await buffer(await openEntryStream(zip, entry))).toString("utf-8")
}

/**
 * Writes a copy of a read-aloud EPUB without its narration. Only the text and
 * pictures are read, so this is quick even when the audio is hundreds of MB.
 */
export async function writeReadaloudWithoutAudio(
  source: string,
  target: string,
) {
  const zip = await openZipFile(source)
  try {
    const entries = (await readEntries(zip)).filter(
      (entry) => !entry.fileName.endsWith("/"),
    )
    const byName = new Map(entries.map((entry) => [entry.fileName, entry]))

    const container = parse(
      await readText(zip, byName.get(CONTAINER)),
      "text/xml",
    )
    const packageEntry = findXmlDescendantByName(
      "rootfile",
      container,
      (element) => element.getAttribute("media-type") === MediaType.OPF.mime,
    )?.getAttribute("full-path")
    if (!packageEntry) throw new Error("Found no package document in the EPUB")

    const { packageDocument, removedEntries } = dropNarration(
      await readText(zip, byName.get(packageEntry)),
      packageEntry,
      new Set(byName.keys()),
    )

    // An EPUB starts with its media type, uncompressed
    const copy = new ZipFile()
    copy.addBuffer(Buffer.from(MediaType.EPUB.mime), "mimetype", {
      mtime: ENTRY_DATE,
      compress: false,
    })

    for (const entry of entries) {
      const name = entry.fileName
      if (name === "mimetype" || removedEntries.has(name)) continue

      if (name === packageEntry) {
        copy.addBuffer(Buffer.from(packageDocument), name, {
          mtime: ENTRY_DATE,
        })
        continue
      }

      copy.addReadStreamLazy(
        name,
        {
          mtime: ENTRY_DATE,
          compress: !PRECOMPRESSED_KINDS.has(MediaType.fromPath(name)?.kind),
        },
        (callback) => {
          openEntryStream(zip, entry).then(
            (stream) => {
              callback(null, stream)
            },
            (error: unknown) => {
              callback(error, null as unknown as Readable)
            },
          )
        },
      )
    }

    const output = copy.outputStream as Readable
    copy.on("error", (error: Error) => {
      output.destroy(error)
    })
    copy.end()
    await pipeline(output, createWriteStream(target))
  } finally {
    zip.close()
  }
}

const building = new Map<string, Promise<void>>()

/**
 * The path of a copy of `source` without its narration, made on the first
 * request and kept in the scratch folder until the read-aloud changes.
 *
 * @param name what to call the copy: the book, and the audio version if any
 */
export async function getReadaloudWithoutAudio(source: string, name: string) {
  const { mtime, mtimeMs, size } = await stat(source)
  const prefix = `${name}-text-`
  const target = scratchPath(
    "storyteller-downloads",
    `${prefix}${Math.round(mtimeMs)}-${size}.epub`,
  )

  try {
    await stat(target)
    return target
  } catch {
    // Not made yet
  }

  const build = async () => {
    const directory = dirname(target)
    await mkdir(directory, { recursive: true })

    const partial = `${target}.${randomUUID()}.part`
    try {
      await writeReadaloudWithoutAudio(source, partial)
      // The download route makes the ETag from the date and size: keep the
      // read-aloud's date, so that a paused download can still resume if this
      // copy had to be made again.
      await utimes(partial, mtime, mtime)
      await rename(partial, target)
    } finally {
      await rm(partial, { force: true })
    }

    // Copies of earlier versions of this read-aloud
    for (const file of await readdir(directory)) {
      if (
        file.startsWith(prefix) &&
        file.endsWith(".epub") &&
        file !== basename(target)
      ) {
        await rm(join(directory, file), { force: true })
      }
    }
  }

  const promise = building.get(target) ?? build()
  building.set(target, promise)
  try {
    await promise
  } finally {
    building.delete(target)
  }
  return target
}
