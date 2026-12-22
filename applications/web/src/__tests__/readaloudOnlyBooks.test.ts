// Books that only have a read-aloud EPUB, as e-readers meet them: the text can
// be downloaded without the narration, and asking for the position of the
// ebook they don't have is "not found" rather than a server error.
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { rm, stat } from "node:fs/promises"
import { buffer } from "node:stream/consumers"

import { NextRequest } from "next/server"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  it,
  vi,
} from "vitest"

import { Epub, MemoryAdapter } from "@storyteller/epub"
import { scratchPath } from "@storyteller/fs"

import {
  type TestDbContext,
  seedBooks,
  seedUser,
  setupTestDb,
} from "@/__tests__/harness/testDb"
import { GET as downloadFile } from "@/app/api/v2/books/[bookId]/files/route"
import { GET as getProgress } from "@/app/api/v3/books/[bookId]/progress/route"
import { type ReadiumLocator, upsertPosition } from "@/database/positions"
import { type BuildContext, buildAllBooks } from "@/opds/builders"
import { buildEpub, CHAPTER_1 } from "@/progress/__tests__/fixtures"
import { type UUID } from "@/uuid"

const session = vi.hoisted(() => ({ userId: "" }))

vi.mock("@/auth/auth", () => ({
  withHasPermission:
    () =>
    (handler: (request: NextRequest, context: unknown) => unknown) =>
    (request: NextRequest, context: unknown) =>
      handler(
        Object.assign(request, { auth: { user: { id: session.userId } } }),
        context,
      ),
}))

const dir = scratchPath(`readaloud-only-test-${randomUUID()}`)
let readaloudPath!: string
let ctx!: TestDbContext
let bookId!: UUID

beforeAll(async () => {
  readaloudPath = await buildEpub(dir, { overlays: true })
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

beforeEach(() => {
  ctx = setupTestDb()
  session.userId = randomUUID()
  seedUser(ctx, session.userId as UUID)
  bookId = seedBooks(ctx, [
    { title: "Moby Dick", readaloud: readaloudPath },
  ])[0] as UUID
})

afterEach(() => {
  ctx[Symbol.dispose]()
})

const params = () => ({ params: Promise.resolve({ bookId }) })

async function download(query: string, headers: Record<string, string> = {}) {
  const response = await downloadFile(
    new NextRequest(`http://localhost/api/v2/books/${bookId}/files?${query}`, {
      headers,
    }),
    params(),
  )
  assert.ok(response)
  return response
}

async function bytesOf(response: Response) {
  assert.ok(response.body)
  return await buffer(response.body)
}

describe("downloading a read-aloud without its audio", () => {
  it("sends a small EPUB with the same chapters and no narration", async () => {
    const response = await download("format=readaloud&audio=false")
    assert.equal(response.status, 200)
    assert.equal(response.headers.get("Content-Type"), "application/epub+zip")

    const bytes = await bytesOf(response)
    assert.equal(response.headers.get("Content-Length"), `${bytes.length}`)
    assert.ok(bytes.length < (await stat(readaloudPath)).size / 2)

    using text = await Epub.using(MemoryAdapter).from(bytes)
    using full = await Epub.using(MemoryAdapter).from(readaloudPath)
    const textSpine = await text.getSpineItems()
    const fullSpine = await full.getSpineItems()

    assert.deepEqual(
      textSpine.map((item) => item.href),
      fullSpine.map((item) => item.href),
    )
    for (const { id, mediaOverlay } of textSpine) {
      assert.equal(mediaOverlay, undefined)
      assert.deepEqual(
        await text.readItemContents(id),
        await full.readItemContents(id),
      )
    }
    assert.deepEqual(
      Object.values(await text.getManifest())
        .map((item) => item.mediaType)
        .filter((type) => /audio|smil/.test(type ?? "")),
      [],
    )
  })

  it("resumes a paused download", async () => {
    const whole = await download("format=readaloud&audio=false")
    const etag = whole.headers.get("Etag")
    assert.ok(etag)
    const bytes = await bytesOf(whole)

    const rest = await download("format=readaloud&audio=false", {
      Range: "bytes=100-",
      "If-Range": etag,
    })
    assert.equal(rest.status, 206)
    assert.deepEqual(await bytesOf(rest), bytes.subarray(100))
  })

  it("still sends the whole read-aloud when not asked", async () => {
    const response = await download("format=readaloud")
    assert.equal(
      (await bytesOf(response)).length,
      (await stat(readaloudPath)).size,
    )
  })

  it("is offered after the full file in the OPDS catalog", async () => {
    const feed = await buildAllBooks({
      version: "v1",
      viewer: {
        id: session.userId as UUID,
        permissions: { bookRead: true, bookList: true },
      },
      formats: ["readaloud", "ebook", "audiobook"],
      sort: { field: "title", direction: "asc" },
      pageSize: null,
      page: 1,
      params: new URLSearchParams(),
    } satisfies BuildContext)

    const links = feed.publications?.[0]?.links.items
      .filter((link) => link.href.includes("/files?"))
      .map(({ href, title }) => ({ href, title }))
    assert.deepEqual(links, [
      {
        href: `/api/v2/books/${bookId}/files?format=readaloud`,
        title: undefined,
      },
      {
        href: `/api/v2/books/${bookId}/files?format=readaloud&audio=false`,
        title: "EPUB without audio",
      },
    ])
  })
})

describe("the position of a book that only has a read-aloud", () => {
  const progress = async (format: string) => {
    const response = await getProgress(
      new NextRequest(
        `http://localhost/api/v3/books/${bookId}/progress?format=${format}`,
      ),
      params(),
    )
    assert.ok(response)
    return response
  }

  it("is not found for the ebook, and there for the read-aloud", async () => {
    // What the phone app saves while playing the read-aloud
    const locator = {
      href: CHAPTER_1,
      type: "application/xhtml+xml",
      locations: { fragments: ["ch1-p2"], totalProgression: 0.4 },
    } as ReadiumLocator
    await upsertPosition(session.userId as UUID, bookId, locator, Date.now())

    assert.equal((await progress("ebook")).status, 404)

    const readaloud = await progress("readaloud")
    assert.equal(readaloud.status, 200)
    const { references } = (await readaloud.json()) as { references: string[] }
    assert.ok(references.some((ref) => ref.startsWith(`${CHAPTER_1}#`)))

    // Asked again, now that the converted position is saved
    assert.equal((await progress("ebook")).status, 404)
  })
})
