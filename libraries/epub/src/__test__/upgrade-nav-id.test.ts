import assert from "assert"
import { createWriteStream } from "fs"
import { mkdtemp, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"

import { afterAll, describe, it } from "vitest"
import { ZipFile } from "yazl"

import { Epub } from "../index.tsx"

const OPF = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">urn:uuid:7d2c3b1e-6f0a-4a39-9b0e-2f5f7f1c9e10</dc:identifier>
    <dc:title>Nav Id Test</dc:title>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="nav" href="contents.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="nav"/>
    <itemref idref="ch1"/>
  </spine>
</package>`

const NCX = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="urn:uuid:7d2c3b1e-6f0a-4a39-9b0e-2f5f7f1c9e10"/></head>
  <docTitle><text>Nav Id Test</text></docTitle>
  <navMap>
    <navPoint id="p1" playOrder="1"><navLabel><text>Chapter 1</text></navLabel><content src="ch1.xhtml"/></navPoint>
  </navMap>
</ncx>`

function page(title: string) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head><body><p>${title}</p></body></html>`
}

async function writeEpub2(path: string) {
  const zip = new ZipFile()
  zip.addBuffer(Buffer.from("application/epub+zip"), "mimetype", {
    compress: false,
  })
  zip.addBuffer(
    Buffer.from(`<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`),
    "META-INF/container.xml",
  )
  zip.addBuffer(Buffer.from(OPF), "OEBPS/content.opf")
  zip.addBuffer(Buffer.from(NCX), "OEBPS/toc.ncx")
  zip.addBuffer(Buffer.from(page("Contents")), "OEBPS/contents.xhtml")
  zip.addBuffer(Buffer.from(page("Chapter 1")), "OEBPS/ch1.xhtml")
  zip.end()
  await new Promise<void>((resolve, reject) => {
    zip.outputStream
      .pipe(createWriteStream(path))
      .on("close", resolve)
      .on("error", reject)
  })
}

describe("upgradeToEpub3", () => {
  const dirs: string[] = []
  afterAll(async () => {
    await Promise.all(dirs.map((dir) => rm(dir, { recursive: true })))
  })

  it("upgrades an epub 2 that already has an item with the id nav", async () => {
    const dir = await mkdtemp(join(tmpdir(), "epub-nav-id-"))
    dirs.push(dir)
    const input = join(dir, "in.epub")
    const output = join(dir, "out.epub")
    await writeEpub2(input)

    using epub = await Epub.upgrade(input, { outputPath: output })
    await epub.saveAndClose()
    epub.discardAndClose()

    using upgraded = await Epub.from(output)
    const items = Object.values(await upgraded.getManifest())
    const contents = items.find((item) => item.id === "nav")
    assert.strictEqual(contents?.href, "contents.xhtml")
    const nav = items.find((item) => item.properties?.includes("nav"))
    assert.ok(nav)
    assert.notStrictEqual(nav.id, "nav")
    const spine = await upgraded.getSpineItems()
    assert.deepStrictEqual(
      spine.map((item) => item.id),
      ["nav", "ch1"],
    )
  })
})
