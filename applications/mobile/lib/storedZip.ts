/**
 * Writes a ZIP archive without compression ("stored" entries), streaming each
 * file in chunks. The phone keeps an imported book only as its extracted
 * folder, so uploading it means packing that folder back into an EPUB; an
 * EPUB may be stored-only, and its "mimetype" entry must come first and must
 * not be compressed anyway.
 *
 * Each file is read twice (once for its CRC, once to copy it) so the local
 * header can carry the real sizes and CRC, which every ZIP reader accepts,
 * instead of a trailing data descriptor, which some readers reject for stored
 * entries. No ZIP64: entries and the archive must stay under 4 GiB.
 */

export type ZipEntryReader = {
  read(length: number): Promise<Uint8Array>
  close(): void
}

export type ZipEntrySource = {
  /** Path inside the archive, with forward slashes. */
  name: string
  size: number
  open(): ZipEntryReader
}

export type ZipSink = {
  write(bytes: Uint8Array): Promise<void>
}

const MAX_ZIP32 = 0xffffffff
const DEFAULT_CHUNK = 1024 * 1024
// 1980-01-01 00:00, the earliest MS-DOS date; the server doesn't use it
const DOS_TIME = 0
const DOS_DATE = (0 << 9) | (1 << 5) | 1
// bit 11: names are UTF-8
const FLAGS = 0x0800

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

export function crc32Update(crc: number, bytes: Uint8Array): number {
  let c = ~crc >>> 0
  for (const byte of bytes) {
    c = (CRC_TABLE[(c ^ byte) & 0xff] as number) ^ (c >>> 8)
  }
  return ~c >>> 0
}

class ByteWriter {
  private view: DataView
  readonly bytes: Uint8Array
  private offset = 0

  constructor(length: number) {
    this.bytes = new Uint8Array(length)
    this.view = new DataView(this.bytes.buffer)
  }

  u16(value: number) {
    this.view.setUint16(this.offset, value, true)
    this.offset += 2
  }

  u32(value: number) {
    this.view.setUint32(this.offset, value >>> 0, true)
    this.offset += 4
  }

  raw(bytes: Uint8Array) {
    this.bytes.set(bytes, this.offset)
    this.offset += bytes.length
  }
}

async function forEachChunk(
  source: ZipEntrySource,
  chunkSize: number,
  onChunk: (chunk: Uint8Array) => Promise<void> | void,
) {
  const reader = source.open()
  try {
    let remaining = source.size
    while (remaining > 0) {
      const chunk = await reader.read(Math.min(chunkSize, remaining))
      if (!chunk.length) {
        throw new Error(`${source.name} ended before its expected size`)
      }
      remaining -= chunk.length
      await onChunk(chunk)
    }
  } finally {
    reader.close()
  }
}

/** Puts "mimetype" first, as an EPUB needs, keeping the rest in order. */
export function epubEntryOrder<T extends { name: string }>(entries: T[]): T[] {
  return [
    ...entries.filter((e) => e.name === "mimetype"),
    ...entries.filter((e) => e.name !== "mimetype"),
  ]
}

export async function writeStoredZip(
  entries: ZipEntrySource[],
  sink: ZipSink,
  options: { chunkSize?: number; onProgress?: (fraction: number) => void } = {},
): Promise<number> {
  const chunkSize = options.chunkSize ?? DEFAULT_CHUNK
  const encoder = new TextEncoder()
  const total = entries.reduce((sum, e) => sum + e.size, 0)
  let done = 0
  let offset = 0
  const central: Uint8Array[] = []

  for (const entry of entries) {
    if (entry.size > MAX_ZIP32 || offset > MAX_ZIP32) {
      throw new Error("Book is too large to pack for upload")
    }
    const name = encoder.encode(entry.name)

    let crc = 0
    await forEachChunk(entry, chunkSize, (chunk) => {
      crc = crc32Update(crc, chunk)
    })

    const local = new ByteWriter(30 + name.length)
    local.u32(0x04034b50)
    local.u16(10) // version needed
    local.u16(FLAGS)
    local.u16(0) // stored
    local.u16(DOS_TIME)
    local.u16(DOS_DATE)
    local.u32(crc)
    local.u32(entry.size)
    local.u32(entry.size)
    local.u16(name.length)
    local.u16(0) // extra length
    local.raw(name)
    await sink.write(local.bytes)

    await forEachChunk(entry, chunkSize, async (chunk) => {
      await sink.write(chunk)
      done += chunk.length
      options.onProgress?.(total ? done / total : 1)
    })

    const record = new ByteWriter(46 + name.length)
    record.u32(0x02014b50)
    record.u16(20) // version made by
    record.u16(10) // version needed
    record.u16(FLAGS)
    record.u16(0)
    record.u16(DOS_TIME)
    record.u16(DOS_DATE)
    record.u32(crc)
    record.u32(entry.size)
    record.u32(entry.size)
    record.u16(name.length)
    record.u16(0) // extra
    record.u16(0) // comment
    record.u16(0) // disk
    record.u16(0) // internal attributes
    record.u32(0) // external attributes
    record.u32(offset)
    record.raw(name)
    central.push(record.bytes)

    offset += local.bytes.length + entry.size
  }

  if (entries.length > 0xffff || offset > MAX_ZIP32) {
    throw new Error("Book is too large to pack for upload")
  }

  let centralSize = 0
  for (const record of central) {
    await sink.write(record)
    centralSize += record.length
  }

  const end = new ByteWriter(22)
  end.u32(0x06054b50)
  end.u16(0)
  end.u16(0)
  end.u16(entries.length)
  end.u16(entries.length)
  end.u32(centralSize)
  end.u32(offset)
  end.u16(0)
  await sink.write(end.bytes)

  return offset + centralSize + 22
}
