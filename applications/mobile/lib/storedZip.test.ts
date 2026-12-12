import { describe, expect, it } from "vitest"

import {
  type ZipEntrySource,
  crc32Update,
  epubEntryOrder,
  writeStoredZip,
} from "./storedZip"

function source(name: string, text: string): ZipEntrySource {
  const bytes = new TextEncoder().encode(text)
  return {
    name,
    size: bytes.length,
    open() {
      let offset = 0
      return {
        read(length) {
          const chunk = bytes.slice(offset, offset + length)
          offset += chunk.length
          return Promise.resolve(chunk)
        },
        close() {},
      }
    },
  }
}

async function pack(entries: ZipEntrySource[]) {
  const parts: Uint8Array[] = []
  const size = await writeStoredZip(
    entries,
    {
      write(bytes) {
        parts.push(bytes.slice())
        return Promise.resolve()
      },
    },
    { chunkSize: 3 },
  )
  const zip = new Uint8Array(size)
  let at = 0
  for (const part of parts) {
    zip.set(part, at)
    at += part.length
  }
  expect(at).toBe(size)
  return zip
}

// Reads the archive the way a ZIP reader does: from the central directory.
function unpack(zip: Uint8Array): Record<string, string> {
  const view = new DataView(zip.buffer)
  const end = zip.length - 22
  expect(view.getUint32(end, true)).toBe(0x06054b50)
  const count = view.getUint16(end + 10, true)
  let at = view.getUint32(end + 16, true)
  const files: Record<string, string> = {}
  const decoder = new TextDecoder()
  for (let i = 0; i < count; i++) {
    expect(view.getUint32(at, true)).toBe(0x02014b50)
    expect(view.getUint16(at + 10, true)).toBe(0) // stored
    const crc = view.getUint32(at + 16, true)
    const size = view.getUint32(at + 20, true)
    const nameLength = view.getUint16(at + 28, true)
    const localAt = view.getUint32(at + 42, true)
    const name = decoder.decode(zip.slice(at + 46, at + 46 + nameLength))
    expect(view.getUint32(localAt, true)).toBe(0x04034b50)
    const dataAt = localAt + 30 + view.getUint16(localAt + 26, true)
    const data = zip.slice(dataAt, dataAt + size)
    expect(crc32Update(0, data)).toBe(crc)
    files[name] = decoder.decode(data)
    at += 46 + nameLength
  }
  return files
}

describe("crc32Update", () => {
  it("matches the standard check value", () => {
    expect(crc32Update(0, new TextEncoder().encode("123456789"))).toBe(
      0xcbf43926,
    )
  })

  it("gives the same result chunk by chunk", () => {
    const bytes = new TextEncoder().encode("hello world")
    const whole = crc32Update(0, bytes)
    const parts = crc32Update(crc32Update(0, bytes.slice(0, 4)), bytes.slice(4))
    expect(parts).toBe(whole)
  })
})

describe("writeStoredZip", () => {
  it("packs files that read back unchanged, mimetype first", async () => {
    const entries = epubEntryOrder([
      source("META-INF/container.xml", "<container/>"),
      source("mimetype", "application/epub+zip"),
      source("OEBPS/chapter é.xhtml", "<p>Héllo</p>"),
      source("empty.txt", ""),
    ])
    const zip = await pack(entries)

    // the EPUB rule: the first local entry is "mimetype", uncompressed
    expect(new TextDecoder().decode(zip.slice(30, 38))).toBe("mimetype")
    expect(unpack(zip)).toEqual({
      mimetype: "application/epub+zip",
      "META-INF/container.xml": "<container/>",
      "OEBPS/chapter é.xhtml": "<p>Héllo</p>",
      "empty.txt": "",
    })
  })

  it("fails when a file is shorter than its listed size", async () => {
    const short = { ...source("a.txt", "abc"), size: 10 }
    await expect(pack([short])).rejects.toThrow("ended before")
  })
})
