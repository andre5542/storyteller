import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { createWriteStream } from "node:fs"
import {
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises"
import { join } from "node:path"
import { type Readable } from "node:stream"
import { buffer } from "node:stream/consumers"
import { pipeline } from "node:stream/promises"

import { afterEach, beforeEach, describe, it } from "vitest"
import { ZipFile } from "yazl"

import { scratchPath } from "@storyteller/fs"

import {
  getReadaloudWithoutAudio,
  writeReadaloudWithoutAudio,
} from "@/assets/readaloudText"
import { openEntryStream, openZipFile, readEntries } from "@/assets/zip"

const CHAPTER = `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>1</title></head><body><p id="s1">Call me Ishmael.</p></body></html>`

const OPF = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">urn:uuid:book</dc:identifier>
    <dc:title>Moby Dick</dc:title>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
    <meta property="media:duration">00:00:10.00</meta>
    <meta property="media:duration" refines="#overlay1">00:00:10.00</meta>
    <meta property="media:active-class">-epub-media-overlay-active</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="chapter1" href="Text/chapter%201.xhtml" media-type="application/xhtml+xml" media-overlay="overlay1"/>
    <item id="chapter2" href="Text/chapter2.xhtml" media-type="application/xhtml+xml"/>
    <item id="overlay1" href="MediaOverlays/chapter1.smil" media-type="application/smil+xml"/>
    <item id="audio1" href="Audio/part%20one.mp4" media-type="audio/mp4"/>
    <item id="audio2" href="Audio/part-two.mp3" media-type="audio/mpeg"/>
    <item id="cover" href="cover.jpg" media-type="image/jpeg" properties="cover-image"/>
  </manifest>
  <spine>
    <itemref idref="chapter1"/>
    <itemref idref="chapter2"/>
  </spine>
</package>`

const FILES: [name: string, contents: string | Buffer][] = [
  ["mimetype", "application/epub+zip"],
  [
    "META-INF/container.xml",
    `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
  ],
  ["OEBPS/content.opf", OPF],
  ["OEBPS/nav.xhtml", "<html/>"],
  ["OEBPS/Text/chapter 1.xhtml", CHAPTER],
  ["OEBPS/Text/chapter2.xhtml", CHAPTER],
  ["OEBPS/MediaOverlays/chapter1.smil", "<smil/>"],
  ["OEBPS/Audio/part one.mp4", Buffer.alloc(200_000, 1)],
  ["OEBPS/Audio/part-two.mp3", Buffer.alloc(200_000, 2)],
  ["OEBPS/cover.jpg", Buffer.from([0xff, 0xd8, 0xff, 0xe0])],
]

async function writeEpub(path: string, files = FILES) {
  const zip = new ZipFile()
  for (const [name, contents] of files) {
    zip.addBuffer(Buffer.from(contents), name, { compress: false })
  }
  zip.end()
  await pipeline(zip.outputStream as Readable, createWriteStream(path))
}

async function readZip(path: string) {
  const zip = await openZipFile(path)
  try {
    const contents = new Map<string, Buffer>()
    for (const entry of await readEntries(zip)) {
      contents.set(
        entry.fileName,
        await buffer(await openEntryStream(zip, entry)),
      )
    }
    return contents
  } finally {
    zip.close()
  }
}

describe("a read-aloud without its audio", () => {
  let dir!: string
  let source!: string
  let name!: string

  beforeEach(async () => {
    name = randomUUID()
    dir = scratchPath(`readaloud-text-test-${name}`)
    await mkdir(dir, { recursive: true })
    source = join(dir, "readaloud.epub")
    await writeEpub(source)
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it("leaves out the audio and overlays and keeps the rest byte for byte", async () => {
    const target = join(dir, "text.epub")
    await writeReadaloudWithoutAudio(source, target)

    const before = await readZip(source)
    const after = await readZip(target)

    assert.deepEqual(
      [...after.keys()],
      [
        "mimetype",
        "META-INF/container.xml",
        "OEBPS/content.opf",
        "OEBPS/nav.xhtml",
        "OEBPS/Text/chapter 1.xhtml",
        "OEBPS/Text/chapter2.xhtml",
        "OEBPS/cover.jpg",
      ],
    )
    for (const [entry, contents] of after) {
      if (entry === "OEBPS/content.opf") continue
      assert.deepEqual(contents, before.get(entry), entry)
    }
    assert.ok((await stat(target)).size < 10_000)
  })

  it("writes a package document with no trace of the narration", async () => {
    const target = join(dir, "text.epub")
    await writeReadaloudWithoutAudio(source, target)

    const opf = (await readZip(target)).get("OEBPS/content.opf")?.toString()
    assert.ok(opf)
    assert.doesNotMatch(opf, /media-overlay|media:|audio|smil/)
    assert.match(opf, /dcterms:modified/)
    assert.match(opf, /<item id="cover"[^>]*properties="cover-image"/)
    // Positions count spine items, so the spine must not move
    assert.equal(
      /<spine>[^]*<\/spine>/.exec(opf)?.[0],
      /<spine>[^]*<\/spine>/.exec(OPF)?.[0],
    )
  })

  it("makes the same bytes every time, dated like the read-aloud", async () => {
    const date = new Date("2026-05-01T10:00:00Z")
    await utimes(source, date, date)

    const [first, again] = await Promise.all([
      getReadaloudWithoutAudio(source, name),
      getReadaloudWithoutAudio(source, name),
    ])
    assert.equal(first, again)
    const bytes = await readFile(first)
    assert.equal((await stat(first)).mtimeMs, date.valueOf())

    await rm(first)
    const rebuilt = await getReadaloudWithoutAudio(source, name)
    assert.deepEqual(await readFile(rebuilt), bytes)
    await rm(rebuilt)
  })

  it("replaces the copy when the read-aloud changes", async () => {
    const first = await getReadaloudWithoutAudio(source, name)

    await writeEpub(
      source,
      FILES.map(([entry, contents]) =>
        entry === "OEBPS/Text/chapter2.xhtml"
          ? [entry, CHAPTER.replace("Ishmael", "Queequeg")]
          : [entry, contents],
      ),
    )
    const later = new Date(Date.now() + 60_000)
    await utimes(source, later, later)
    const second = await getReadaloudWithoutAudio(source, name)

    assert.notEqual(second, first)
    assert.match(
      (await readZip(second)).get("OEBPS/Text/chapter2.xhtml")?.toString() ??
        "",
      /Queequeg/,
    )
    const copies = (await readdir(scratchPath("storyteller-downloads"))).filter(
      (file) => file.startsWith(name),
    )
    assert.equal(copies.length, 1)
    await rm(second)
  })

  it("leaves nothing behind when the file isn't an EPUB", async () => {
    await writeFile(source, "not a zip")
    await assert.rejects(getReadaloudWithoutAudio(source, name))

    const copies = (await readdir(scratchPath("storyteller-downloads"))).filter(
      (file) => file.startsWith(name),
    )
    assert.deepEqual(copies, [])
  })
})
