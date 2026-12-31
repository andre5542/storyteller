// The app sends the place of every downloaded book every few seconds. Only
// the ones that say something new belong in the sync log.
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { cwd } from "node:process"

import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, it, vi } from "vitest"

import {
  type TestDbContext,
  seedBooks,
  seedUser,
  setupTestDb,
} from "@/__tests__/harness/testDb"
import { POST } from "@/app/api/v2/books/[bookId]/positions/route"
import {
  getPositionUpdateLog,
  logPositionUpdate,
} from "@/database/positionUpdateLog"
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

const MIGRATION = join(
  cwd(),
  "migrations/137_drop_unchanged_positions_and_empty_dates.sql",
)

let ctx!: TestDbContext
let userId!: UUID
let bookId!: UUID

beforeEach(() => {
  ctx = setupTestDb()
  userId = randomUUID() as UUID
  session.userId = userId
  seedUser(ctx, userId)
  bookId = seedBooks(ctx, [{ title: "Moby Dick" }])[0] as UUID
})

afterEach(() => {
  ctx[Symbol.dispose]()
})

async function send(totalProgression: number, timestamp: number) {
  const response = await POST(
    new NextRequest(`http://localhost/api/v2/books/${bookId}/positions`, {
      method: "POST",
      body: JSON.stringify({
        locator: {
          href: "OEBPS/ch1.xhtml",
          type: "application/xhtml+xml",
          locations: { totalProgression },
        },
        timestamp,
      }),
    }),
    { params: Promise.resolve({ bookId }) },
  )
  assert.ok(response)
  return response.status
}

async function outcomes() {
  const log = await getPositionUpdateLog(userId)
  return log.map((entry) => entry.outcome).sort()
}

describe("a place that is sent again", () => {
  it("gets the same answer, and is not logged", async () => {
    assert.equal(await send(0.2, 1000), 204)
    assert.equal(await send(0.2, 1000), 204)
    assert.equal(await send(0.2, 1000), 204)
    assert.deepEqual(await outcomes(), ["accepted"])
  })

  it("still logs a new place and one that is refused", async () => {
    assert.equal(await send(0.2, 1000), 204)
    assert.equal(await send(0.3, 2000), 204)
    // Older than the stored one: this is how a phone learns that another
    // device moved
    assert.equal(await send(0.2, 1000), 409)
    assert.deepEqual(await outcomes(), ["accepted", "accepted", "rejected"])
  })
})

describe("the clean-up of what is already stored", () => {
  it("deletes only the repeats from the log", async () => {
    for (const outcome of [
      "accepted",
      "unchanged",
      "rejected",
      "unchanged",
      "error",
    ] as const) {
      await logPositionUpdate({
        userId,
        bookUuid: bookId,
        api: "v2",
        format: null,
        outcome,
        from: null,
      })
    }

    ctx.sqlite.exec(readFileSync(MIGRATION, "utf-8"))

    assert.deepEqual(await outcomes(), ["accepted", "error", "rejected"])
  })

  it("clears only Calibre's stand-in for no date", async () => {
    const dates = {
      "No date": "0101-01-01T00:00:00.000Z",
      "Moby Dick 2": "1851-10-18T00:00:00.000Z",
      Meditations: "0180-01-01T00:00:00.000Z",
    }
    seedBooks(
      ctx,
      Object.keys(dates).map((title) => ({ title })),
    )
    const setDate = ctx.sqlite.prepare(
      "UPDATE book SET publication_date = ? WHERE title = ?",
    )
    for (const [title, date] of Object.entries(dates)) setDate.run(date, title)

    ctx.sqlite.exec(readFileSync(MIGRATION, "utf-8"))

    assert.deepEqual(
      ctx.sqlite
        .prepare(
          "SELECT title, publication_date AS date FROM book WHERE publication_date IS NOT NULL ORDER BY date",
        )
        .all(),
      [
        { title: "Meditations", date: "0180-01-01T00:00:00.000Z" },
        { title: "Moby Dick 2", date: "1851-10-18T00:00:00.000Z" },
      ],
    )
  })
})
