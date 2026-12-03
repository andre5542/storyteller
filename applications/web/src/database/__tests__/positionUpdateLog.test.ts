import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { setupTestDb, type TestDbContext } from "@/__tests__/harness/testDb"
import {
  POSITION_LOG_RETENTION_DAYS,
  describeLocator,
  getPositionUpdateLog,
  getPositionUpdateLogBooks,
  logPositionUpdate,
  safeSnapshot,
  snapshotV2Position,
  snapshotV3Progression,
  v2ClientModified,
} from "@/database/positionUpdateLog"
import { classifyPositionChange } from "@/positionUpdateLogView"
import { type UUID } from "@/uuid"

let ctx!: TestDbContext
let userId!: UUID
let otherUserId!: UUID
let bookUuid!: UUID
let otherBookUuid!: UUID

async function createUser(username: string) {
  const permission = await ctx.db
    .insertInto("userPermission")
    .values({ bookRead: true, bookList: true })
    .returning("uuid as uuid")
    .executeTakeFirstOrThrow()
  const user = await ctx.db
    .insertInto("user")
    .values({
      username,
      name: username,
      email: `${username}@example.com`,
      userPermissionUuid: permission.uuid,
    })
    .returning("id as id")
    .executeTakeFirstOrThrow()
  return user.id
}

async function createBook(title: string) {
  const { uuid } = await ctx.db
    .insertInto("book")
    .values({ title, assetDir: title.toLowerCase().replace(/\W+/g, "-") })
    .returning("uuid")
    .executeTakeFirstOrThrow()
  return uuid
}

beforeEach(async () => {
  ctx = setupTestDb()
  userId = await createUser("reader")
  otherUserId = await createUser("other")
  bookUuid = await createBook("First Book")
  otherBookUuid = await createBook("Second Book")
})

afterEach(() => {
  ctx[Symbol.dispose]()
})

describe("position update log", () => {
  it("records an update and reads it back with plain strings", async () => {
    await logPositionUpdate({
      userId,
      bookUuid,
      api: "v3",
      format: "readaloud",
      outcome: "accepted",
      deviceId: "https://storyteller.example/device/phone",
      deviceName: "Pixel 8",
      userAgent: "Storyteller/2.14 okhttp/4.12",
      clientModified: "2026-12-01T10:00:00.000Z",
      from: {
        progression: 0.4,
        modified: "2026-12-01T09:00:00.000Z",
        deviceName: "Kindle",
        location: "Chapter 3",
      },
      toProgression: 0.42,
      toLocation: "Chapter 4",
      receivedAt: new Date("2026-12-01T10:00:01.000Z"),
    })

    const [entry] = await getPositionUpdateLog(userId)
    expect(entry).toMatchObject({
      bookUuid,
      bookTitle: "First Book",
      receivedAt: "2026-12-01T10:00:01.000Z",
      api: "v3",
      format: "readaloud",
      outcome: "accepted",
      reason: null,
      deviceName: "Pixel 8",
      clientModified: "2026-12-01T10:00:00.000Z",
      fromProgression: 0.4,
      fromModified: "2026-12-01T09:00:00.000Z",
      fromDeviceName: "Kindle",
      fromLocation: "Chapter 3",
      toProgression: 0.42,
      toLocation: "Chapter 4",
    })
  })

  it("keeps text that looks like JSON or a date as text", async () => {
    await logPositionUpdate({
      userId,
      bookUuid,
      api: "v2",
      format: null,
      outcome: "rejected",
      reason: "Server has a newer position",
      from: null,
      toLocation: "[1] Prologue",
      deviceName: "2026-01-01",
    })
    const [entry] = await getPositionUpdateLog(userId)
    expect(entry?.toLocation).toBe("[1] Prologue")
    expect(typeof entry?.deviceName).toBe("string")
    expect(entry?.fromProgression).toBeNull()
  })

  it("only returns the user's own entries, newest first, filtered by book", async () => {
    const base = Date.parse("2026-12-01T00:00:00.000Z")
    for (let i = 0; i < 4; i++) {
      await logPositionUpdate({
        userId,
        bookUuid: i % 2 === 0 ? bookUuid : otherBookUuid,
        api: "v3",
        format: "ebook",
        outcome: "accepted",
        from: null,
        toProgression: i / 10,
        receivedAt: new Date(base + i * 1000),
      })
    }
    await logPositionUpdate({
      userId: otherUserId,
      bookUuid,
      api: "v3",
      format: "ebook",
      outcome: "accepted",
      from: null,
      receivedAt: new Date(base + 10_000),
    })

    const all = await getPositionUpdateLog(userId)
    expect(all.map((e) => e.toProgression)).toStrictEqual([0.3, 0.2, 0.1, 0])

    const firstBook = await getPositionUpdateLog(userId, { bookUuid })
    expect(firstBook.map((e) => e.toProgression)).toStrictEqual([0.2, 0])

    const older = await getPositionUpdateLog(userId, {
      before: new Date(base + 2000).toISOString(),
    })
    expect(older.map((e) => e.toProgression)).toStrictEqual([0.1, 0])

    const books = await getPositionUpdateLogBooks(userId)
    expect(books.map((b) => b.title)).toStrictEqual([
      "Second Book",
      "First Book",
    ])
  })

  it("prunes the user's entries past the retention window", async () => {
    const old = new Date(
      Date.now() - (POSITION_LOG_RETENTION_DAYS + 1) * 24 * 60 * 60 * 1000,
    )
    // Rows written directly, as if they had been logged long ago
    for (const owner of [userId, otherUserId]) {
      await ctx.db
        .insertInto("positionUpdateLog")
        .values({
          userId: owner,
          bookUuid,
          receivedAt: old,
          api: "v2",
          outcome: "accepted",
        })
        .execute()
    }
    expect(await getPositionUpdateLog(userId)).toHaveLength(1)

    await logPositionUpdate({
      userId,
      bookUuid,
      api: "v2",
      format: null,
      outcome: "accepted",
      from: null,
    })
    expect(await getPositionUpdateLog(userId)).toHaveLength(1)
    expect(await getPositionUpdateLog(otherUserId)).toHaveLength(1)
  })

  it("never throws when the write fails", async () => {
    await expect(
      logPositionUpdate({
        userId,
        // Not a real book: the foreign key rejects it
        bookUuid: "00000000-0000-4000-8000-000000000000",
        api: "v2",
        format: null,
        outcome: "accepted",
        from: null,
      }),
    ).resolves.toBeUndefined()
    await expect(
      safeSnapshot(() => Promise.reject(new Error("boom"))),
    ).resolves.toBeNull()
  })

  it("snapshots the stored v2 position and v3 progression", async () => {
    expect(await snapshotV2Position(userId, bookUuid)).toBeNull()
    expect(await snapshotV3Progression(userId, bookUuid, "ebook")).toBeNull()

    await ctx.db
      .insertInto("position")
      .values({
        userId,
        bookUuid,
        locator: JSON.stringify({
          href: "OEBPS/ch3.xhtml",
          type: "application/xhtml+xml",
          title: "Chapter 3",
          locations: { totalProgression: 0.31 },
        }),
        timestamp: Date.parse("2026-12-01T08:00:00.000Z"),
      })
      .execute()
    await ctx.db
      .insertInto("progression")
      .values({
        userId,
        bookUuid,
        format: "ebook",
        modified: new Date("2026-12-01T08:00:00.000Z"),
        deviceId: "https://storyteller.example/device/kindle",
        deviceName: "Kindle",
        progression: 0.31,
        title: "Chapter 3",
      })
      .execute()

    expect(await snapshotV2Position(userId, bookUuid)).toStrictEqual({
      progression: 0.31,
      modified: "2026-12-01T08:00:00.000Z",
      deviceName: null,
      location: "Chapter 3",
    })
    expect(
      await snapshotV3Progression(userId, bookUuid, "ebook"),
    ).toStrictEqual({
      progression: 0.31,
      modified: "2026-12-01T08:00:00.000Z",
      deviceName: "Kindle",
      location: "Chapter 3",
    })
    expect(
      await snapshotV3Progression(userId, bookUuid, "audiobook"),
    ).toBeNull()
  })

  it("describes v2 input defensively", () => {
    expect(describeLocator(undefined)).toBeNull()
    expect(
      describeLocator({ href: "a.xhtml", type: "application/xhtml+xml" }),
    ).toBe("a.xhtml")
    expect(v2ClientModified("soon")).toBeNull()
    expect(v2ClientModified(0)).toBe("1970-01-01T00:00:00.000Z")
  })
})

describe("classifyPositionChange", () => {
  it("flags big backward jumps", () => {
    const c = (from: number | null, to: number | null) =>
      classifyPositionChange({ fromProgression: from, toProgression: to })
    expect(c(null, 0.5)).toBe("unknown")
    expect(c(0.5, 0.5)).toBe("none")
    expect(c(0.5, 0.6)).toBe("forward")
    expect(c(0.5, 0.48)).toBe("smallBackward")
    expect(c(0.5, 0.1)).toBe("bigBackward")
  })
})
