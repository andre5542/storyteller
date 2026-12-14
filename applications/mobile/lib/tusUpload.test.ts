import { describe, expect, it } from "vitest"

import { type ChunkReader, encodeTusMetadata, tusUpload } from "./tusUpload"

function memoryReader(bytes: Uint8Array): ChunkReader & { closed: boolean } {
  let offset = 0
  return {
    size: bytes.length,
    closed: false,
    read(length) {
      const chunk = bytes.slice(offset, offset + length)
      offset += chunk.length
      return Promise.resolve(chunk)
    },
    close() {
      this.closed = true
    },
  }
}

type Call = { url: string; method: string; headers: Record<string, string> }

function fakeServer(options: { location?: string; finishStatus?: number }) {
  const calls: Call[] = []
  let received = 0
  const fetchImpl = ((input: URL, init: RequestInit) => {
    const headers = init.headers as Record<string, string>
    calls.push({ url: String(input), method: init.method ?? "GET", headers })
    if (init.method === "POST") {
      return Promise.resolve(
        new Response(null, {
          status: 201,
          headers: {
            Location:
              options.location ??
              "https://elsewhere.example/api/v2/books/upload/abc123.epub",
          },
        }),
      )
    }
    const body = init.body as Uint8Array
    expect(Number(headers["Upload-Offset"])).toBe(received)
    received += body.length
    const done = received === Number(calls[0]?.headers["Upload-Length"])
    if (done && options.finishStatus) {
      return Promise.resolve(
        new Response("Book was imported, but some steps failed", {
          status: options.finishStatus,
        }),
      )
    }
    return Promise.resolve(
      new Response(null, {
        status: 204,
        headers: { "Upload-Offset": String(received) },
      }),
    )
  }) as unknown as typeof fetch
  return { calls, fetchImpl }
}

describe("encodeTusMetadata", () => {
  it("base64-encodes each value, UTF-8 included", () => {
    expect(encodeTusMetadata({ filename: "Café.epub", bookUuid: "x" })).toBe(
      "filename Q2Fmw6kuZXB1Yg==,bookUuid eA==",
    )
  })
})

describe("tusUpload", () => {
  it("creates the upload, then sends the file in chunks to the same host", async () => {
    const { calls, fetchImpl } = fakeServer({})
    const reader = memoryReader(new Uint8Array(10).fill(7))
    const progress: number[] = []

    await tusUpload({
      baseUrl: "https://books.example/",
      token: "secret",
      reader,
      chunkSize: 4,
      metadata: { bookUuid: "b1", filename: "a.epub" },
      onProgress: (f) => progress.push(f),
      fetchImpl,
    })

    expect(calls.map((c) => c.method)).toEqual([
      "POST",
      "PATCH",
      "PATCH",
      "PATCH",
    ])
    expect(calls[0]?.url).toBe("https://books.example/api/v2/books/upload")
    expect(calls[0]?.headers["Upload-Length"]).toBe("10")
    expect(calls[0]?.headers["Authorization"]).toBe("Bearer secret")
    expect(calls[1]?.url).toBe(
      "https://books.example/api/v2/books/upload/abc123.epub",
    )
    expect(progress).toEqual([0, 0.4, 0.8, 1])
  })

  it("sends to another tus endpoint when given one", async () => {
    const { calls, fetchImpl } = fakeServer({
      location:
        "https://elsewhere.example/api/v2/books/b1/audiobooks/upload/xyz.mp3",
    })
    await tusUpload({
      baseUrl: "https://books.example/",
      token: null,
      reader: memoryReader(new Uint8Array(3)),
      chunkSize: 10,
      metadata: { filename: "01.mp3" },
      path: "/api/v2/books/b1/audiobooks/upload",
      fetchImpl,
    })
    expect(calls.map((c) => c.url)).toEqual([
      "https://books.example/api/v2/books/b1/audiobooks/upload",
      "https://books.example/api/v2/books/b1/audiobooks/upload/xyz.mp3",
    ])
  })

  it("reports the server's message when the import fails", async () => {
    const { fetchImpl } = fakeServer({ finishStatus: 500 })
    await expect(
      tusUpload({
        baseUrl: "https://books.example/",
        token: null,
        reader: memoryReader(new Uint8Array(3)),
        chunkSize: 10,
        metadata: { bookUuid: "b1", filename: "a.epub" },
        fetchImpl,
      }),
    ).rejects.toMatchObject({
      status: 500,
      message: "Book was imported, but some steps failed",
    })
  })

  it("stops with the status when the server refuses the upload", async () => {
    const fetchImpl = (() =>
      Promise.resolve(
        new Response("Forbidden", { status: 403 }),
      )) as unknown as typeof fetch
    await expect(
      tusUpload({
        baseUrl: "https://books.example/",
        token: "t",
        reader: memoryReader(new Uint8Array(3)),
        chunkSize: 10,
        metadata: {},
        fetchImpl,
      }),
    ).rejects.toMatchObject({ status: 403 })
  })
})
