// The position of a book that only has a read-aloud EPUB. Asking for the
// ebook it doesn't have used to be a server error; it is "not found".
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { rm } from "node:fs/promises"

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

import { scratchPath } from "@storyteller/fs"

import {
  type TestDbContext,
  seedBooks,
  seedUser,
  setupTestDb,
} from "@/__tests__/harness/testDb"
import { GET } from "@/app/api/v3/books/[bookId]/progress/route"
import { type ReadiumLocator, upsertPosition } from "@/database/positions"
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

async function progress(format: string) {
  const response = await GET(
    new NextRequest(
      `http://localhost/api/v3/books/${bookId}/progress?format=${format}`,
    ),
    { params: Promise.resolve({ bookId }) },
  )
  assert.ok(response)
  return response
}

describe("the position of a book that only has a read-aloud", () => {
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
