import assert from "node:assert"
import { randomUUID } from "node:crypto"
import { mkdir, rm, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { setTimeout } from "node:timers/promises"

import { describe, it } from "vitest"

import {
  type TestDbContext,
  seedBooks,
  setupTestDb,
} from "@/__tests__/harness/testDb"
import { getInternalBookDirectory } from "@/assets/paths"
import { getBook, updateBook } from "@/database/books"
import { ASSETS_DIR } from "@/directories"
import { type UUID } from "@/uuid"

function seedUser(ctx: TestDbContext): UUID {
  const permission = ctx.sqlite
    .prepare(`INSERT INTO user_permission DEFAULT VALUES RETURNING uuid`)
    .get() as { uuid: string }
  const user = ctx.sqlite
    .prepare(
      `INSERT INTO user (user_permission_uuid, email) VALUES (?, ?) RETURNING id`,
    )
    .get(permission.uuid, `${randomUUID()}@example.com`) as { id: string }
  return user.id as UUID
}

function seedPosition(
  ctx: TestDbContext,
  bookUuid: UUID,
  userId: UUID,
  timestamp: number,
  locator: unknown,
) {
  ctx.sqlite
    .prepare(
      `INSERT INTO position (user_id, book_uuid, locator, timestamp) VALUES (?, ?, ?, ?)`,
    )
    .run(userId, bookUuid, JSON.stringify(locator), timestamp)
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch (err) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") {
      return false
    }
    throw err
  }
}

describe("updateBook auto-rename", () => {
  it("moves the asset folder when title changes", async () => {
    using _db = setupTestDb()
    await rm(ASSETS_DIR, { recursive: true, force: true })
    await mkdir(ASSETS_DIR, { recursive: true })

    const [uuid] = seedBooks(_db, [{ title: "old title" }])
    const book = await getBook(uuid as UUID)
    assert.ok(book, "seeded book should exist")

    // simulate prior pipeline state: a cover file lives inside the book dir.
    const oldDir = getInternalBookDirectory(book)
    await mkdir(oldDir, { recursive: true })
    const oldCover = join(oldDir, "cover.jpg")
    await writeFile(oldCover, "old-cover-bytes")

    const updated = await updateBook(book.uuid, { title: "new title" })
    const newDir = getInternalBookDirectory(updated)

    assert.notStrictEqual(oldDir, newDir, "asset path must change with title")
    assert.strictEqual(
      await exists(oldDir),
      false,
      "old asset dir should be gone after rename",
    )
    assert.ok(
      await exists(join(newDir, "cover.jpg")),
      "cover should follow the book to the new dir",
    )
  })

  it("leaves the asset folder alone when title is unchanged", async () => {
    using _db = setupTestDb()
    await rm(ASSETS_DIR, { recursive: true, force: true })
    await mkdir(ASSETS_DIR, { recursive: true })

    const [uuid] = seedBooks(_db, [{ title: "keep" }])
    const book = await getBook(uuid as UUID)
    assert.ok(book)
    const dir = getInternalBookDirectory(book)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, "marker"), "x")

    // suffix-only update (the path used by reserveBookDirectory on EEXIST).
    // the asset dir doesn't exist at that point yet, so renameBookAssets
    // would fail. assert no rename is attempted.
    const updated = await updateBook(book.uuid, { description: "x" })
    assert.strictEqual(updated.description, "x")
    assert.ok(await exists(join(dir, "marker")), "marker should not move")
  })
})

describe("updateBook merge positions", () => {
  it("keeps the most recent position per user across merged books", async () => {
    using db = setupTestDb()
    const userId = seedUser(db)
    const userId2 = seedUser(db)
    const [targetUuid, mergedUuid] = seedBooks(db, [
      { title: "target" },
      { title: "merged" },
    ]) as [UUID, UUID]

    // target holds an older position, the merged book a newer one.
    seedPosition(db, targetUuid, userId, 100, { href: "old" })
    seedPosition(db, targetUuid, userId2, 101, { href: "old2" })
    // make sure the timestamps are different
    await setTimeout(10)
    seedPosition(db, mergedUuid, userId, 999, { href: "new" })
    seedPosition(db, mergedUuid, userId2, 998, { href: "new2" })

    await updateBook(targetUuid, null, { books: [mergedUuid] }, userId)

    const book = await getBook(targetUuid, userId)
    assert.ok(book?.position, "target should have a position after merge")
    assert.strictEqual(
      book.position.timestamp,
      999,
      "should keep the newest timestamp",
    )
    assert.deepStrictEqual(
      book.position.locator,
      { href: "new" },
      "should keep the newest locator",
    )
    const book2 = await getBook(targetUuid, userId2)
    assert.ok(book2?.position, "target should have a position after merge")
    assert.strictEqual(
      book2.position.timestamp,
      998,
      "should keep the newest timestamp",
    )
    assert.deepStrictEqual(
      book2.position.locator,
      { href: "new2" },
      "should keep the newest locator",
    )
  })

  it("promotes the merged position when target has none", async () => {
    using db = setupTestDb()
    const userId = seedUser(db)
    const [targetUuid, mergedUuid] = seedBooks(db, [
      { title: "target" },
      { title: "merged" },
    ]) as [UUID, UUID]

    // only the merged book has a position
    seedPosition(db, mergedUuid, userId, 555, { href: "only" })

    await updateBook(targetUuid, null, { books: [mergedUuid] }, userId)

    const book = await getBook(targetUuid, userId)
    assert.ok(book?.position, "target should inherit the merged position")
    assert.strictEqual(book.position.timestamp, 555)
    assert.deepStrictEqual(book.position.locator, { href: "only" })
  })

  it("does not crash when only target book has a position", async () => {
    using db = setupTestDb()
    const userId = seedUser(db)
    const [targetUuid, mergedUuid] = seedBooks(db, [
      { title: "target" },
      { title: "merged" },
    ]) as [UUID, UUID]

    // only the target book has a position
    seedPosition(db, targetUuid, userId, 555, { href: "only" })

    await updateBook(targetUuid, null, { books: [mergedUuid] }, userId)

    const book = await getBook(targetUuid, userId)
    assert.ok(book?.position, "target should have a position after merge")
  })
})

describe("updateBook merge identifiers", () => {
  it("moves the merged books' identifiers and ratings onto the target", async () => {
    using db = setupTestDb()
    const [targetUuid, mergedUuid] = seedBooks(db, [
      { title: "target", ebook: "/tmp/target.epub" },
      { title: "merged", audiobook: "/tmp/merged" },
    ]) as [UUID, UUID]
    db.sqlite.exec(`
      INSERT INTO external_source (name, kind) VALUES ('Audible', 'audible');
      INSERT INTO identifier_type (name, kind) VALUES ('Audible ASIN', 'audible'), ('ISBN-13', 'isbn-13');
      INSERT INTO identifier (uuid, book_uuid, identifier_type_uuid, value)
      SELECT 'target-asin', '${targetUuid}', uuid, 'B002V1OF70' FROM identifier_type WHERE kind = 'audible';
      INSERT INTO identifier (uuid, book_uuid, identifier_type_uuid, value)
      SELECT 'merged-asin', '${mergedUuid}', uuid, 'B002V1OF70' FROM identifier_type WHERE kind = 'audible';
      INSERT INTO identifier (book_uuid, identifier_type_uuid, value)
      SELECT '${mergedUuid}', uuid, '9780441013593' FROM identifier_type WHERE kind = 'isbn-13';
      INSERT INTO identifier (book_uuid, identifier_type_uuid, value, audiobook_uuid)
      SELECT '${mergedUuid}', identifier_type.uuid, 'B002V1OF70', audiobook.uuid
      FROM identifier_type, audiobook
      WHERE identifier_type.kind = 'audible' AND audiobook.book_uuid = '${mergedUuid}';
      INSERT INTO external_data (identifier_uuid, external_source_uuid, rating)
      SELECT 'merged-asin', uuid, 4.5 FROM external_source WHERE kind = 'audible';
    `)

    await updateBook(targetUuid, null, { books: [mergedUuid] })

    const book = await getBook(targetUuid)
    assert.ok(book)
    assert.deepStrictEqual(
      book.identifiers.map((entry) => `${entry.kind}:${entry.value}`).sort(),
      ["audible:B002V1OF70", "isbn-13:9780441013593"],
    )
    assert.deepStrictEqual(
      book.audiobook?.identifiers.map(
        (entry) => `${entry.kind}:${entry.value}`,
      ),
      ["audible:B002V1OF70"],
    )
    assert.deepStrictEqual(
      book.externalData.map((entry) => [entry.identifierValue, entry.rating]),
      [["B002V1OF70", 4.5]],
    )
  })
})

describe("updateBook merge reading data", () => {
  function seedProgression(
    ctx: TestDbContext,
    table: "progression" | "progression_history",
    values: {
      bookUuid: string | undefined
      userId: UUID
      format: string
      modified: string
      progression: number
    },
  ) {
    const formatColumn = table === "progression" ? "format" : "source_format"
    ctx.sqlite
      .prepare(
        `INSERT INTO ${table} (book_uuid, user_id, ${formatColumn}, modified, device_id, device_name, progression)
         VALUES (?, ?, ?, ?, 'kindle', 'Kindle', ?)`,
      )
      .run(
        values.bookUuid,
        values.userId,
        values.format,
        values.modified,
        values.progression,
      )
  }

  it("keeps the highlights of the merged books and sends them to devices again", async () => {
    using db = setupTestDb()
    const userId = seedUser(db)
    const [targetUuid, mergedUuid] = seedBooks(db, [
      { title: "target" },
      { title: "merged" },
    ]) as [UUID, UUID]

    const insert = db.sqlite.prepare(
      `INSERT INTO annotation (uuid, user_id, book_uuid, kind, origin_format, quote, device_id, device_name, created, modified, revision)
       VALUES (?, ?, ?, 'highlight', 'ebook', ?, 'kindle', 'Kindle', ?, ?, ?)`,
    )
    const time = "2026-12-01T10:00:00.000Z"
    insert.run(randomUUID(), userId, mergedUuid, "first", time, time, 1)
    insert.run(randomUUID(), userId, mergedUuid, "second", time, time, 2)
    insert.run(randomUUID(), userId, targetUuid, "already here", time, time, 3)

    await updateBook(targetUuid, null, { books: [mergedUuid] }, userId)

    assert.deepStrictEqual(
      db.sqlite
        .prepare(
          `SELECT quote, revision FROM annotation WHERE book_uuid = ? ORDER BY revision`,
        )
        .all(targetUuid),
      [
        { quote: "already here", revision: 3 },
        { quote: "first", revision: 4 },
        { quote: "second", revision: 5 },
      ],
    )
  })

  it("keeps the reading time and the position log of the merged books", async () => {
    using db = setupTestDb()
    const userId = seedUser(db)
    const [targetUuid, mergedUuid] = seedBooks(db, [
      { title: "target" },
      { title: "merged" },
    ]) as [UUID, UUID]

    db.sqlite
      .prepare(
        `INSERT INTO reading_session (uuid, user_id, book_uuid, kind, format, device_id, device_name, started, ended, seconds)
         VALUES (?, ?, ?, 'listen', 'audiobook', 'phone', 'Phone', '2026-12-01T10:00:00.000Z', '2026-12-01T11:00:00.000Z', 3600)`,
      )
      .run(randomUUID(), userId, mergedUuid)
    db.sqlite
      .prepare(
        `INSERT INTO position_update_log (user_id, book_uuid, received_at, api, outcome)
         VALUES (?, ?, '2026-12-01T11:00:00.000Z', 'v3', 'accepted')`,
      )
      .run(userId, mergedUuid)
    const shared = "2026-12-01T11:00:00.000Z"
    seedProgression(db, "progression_history", {
      bookUuid: targetUuid,
      userId,
      format: "ebook",
      modified: shared,
      progression: 0.1,
    })
    seedProgression(db, "progression_history", {
      bookUuid: mergedUuid,
      userId,
      format: "audiobook",
      modified: shared,
      progression: 0.2,
    })
    seedProgression(db, "progression_history", {
      bookUuid: mergedUuid,
      userId,
      format: "audiobook",
      modified: "2026-12-01T12:00:00.000Z",
      progression: 0.3,
    })

    await updateBook(targetUuid, null, { books: [mergedUuid] }, userId)

    const rows = (query: string) => db.sqlite.prepare(query).all(targetUuid)
    assert.deepStrictEqual(
      rows(`SELECT seconds FROM reading_session WHERE book_uuid = ?`),
      [{ seconds: 3600 }],
    )
    assert.deepStrictEqual(
      rows(`SELECT outcome FROM position_update_log WHERE book_uuid = ?`),
      [{ outcome: "accepted" }],
    )
    assert.deepStrictEqual(
      rows(
        `SELECT progression FROM progression_history WHERE book_uuid = ? ORDER BY modified`,
      ),
      [{ progression: 0.1 }, { progression: 0.3 }],
    )
  })

  it("keeps only each reader's newest v3 progression", async () => {
    using db = setupTestDb()
    const listener = seedUser(db)
    const reader = seedUser(db)
    const [targetUuid, mergedUuid] = seedBooks(db, [
      { title: "target" },
      { title: "merged" },
    ]) as [UUID, UUID]

    const older = "2026-12-01T10:00:00.000Z"
    const newer = "2026-12-02T10:00:00.000Z"
    for (const [userId, ebook, audiobook] of [
      [listener, older, newer],
      [reader, newer, older],
    ] as const) {
      seedProgression(db, "progression", {
        bookUuid: targetUuid,
        userId,
        format: "ebook",
        modified: ebook,
        progression: 0.1,
      })
      seedProgression(db, "progression", {
        bookUuid: mergedUuid,
        userId,
        format: "audiobook",
        modified: audiobook,
        progression: 0.9,
      })
    }

    await updateBook(targetUuid, null, { books: [mergedUuid] }, listener)

    const formats = (userId: UUID) =>
      db.sqlite
        .prepare(
          `SELECT format FROM progression WHERE book_uuid = ? AND user_id = ?`,
        )
        .all(targetUuid, userId)
    assert.deepStrictEqual(formats(listener), [{ format: "audiobook" }])
    assert.deepStrictEqual(formats(reader), [{ format: "ebook" }])
  })
})

describe("updateBook merge statuses, ratings and shelves", () => {
  function seedPair(ctx: TestDbContext) {
    const userId = seedUser(ctx)
    const [targetUuid, mergedUuid] = seedBooks(ctx, [
      { title: "target", ebook: "/tmp/target.epub" },
      { title: "merged", audiobook: "/tmp/merged" },
    ]) as [UUID, UUID]
    return { userId, targetUuid, mergedUuid }
  }

  function setStatus(
    ctx: TestDbContext,
    bookUuid: UUID,
    userId: UUID,
    name: string,
    updatedAt: string,
  ) {
    ctx.sqlite
      .prepare(
        `INSERT INTO book_to_status (book_uuid, user_id, updated_at, status_uuid)
         SELECT ?, ?, ?, uuid FROM status WHERE name = ?`,
      )
      .run(bookUuid, userId, updatedAt, name)
  }

  function statusesOf(ctx: TestDbContext, bookUuid: UUID, userId: UUID) {
    return ctx.sqlite
      .prepare(
        `SELECT status.name FROM book_to_status JOIN status ON status.uuid = status_uuid
         WHERE book_uuid = ? AND user_id = ?`,
      )
      .pluck()
      .all(bookUuid, userId)
  }

  it("keeps the status that a reader chose over the one a new book has", async () => {
    using db = setupTestDb()
    const { userId, targetUuid, mergedUuid } = seedPair(db)
    setStatus(db, targetUuid, userId, "To read", "2026-12-02 10:00:00")
    setStatus(db, mergedUuid, userId, "Reading", "2026-12-01 10:00:00")

    await updateBook(targetUuid, null, { books: [mergedUuid] }, userId)

    assert.deepStrictEqual(statusesOf(db, targetUuid, userId), ["Reading"])
  })

  it("keeps the status that was set last, for each reader", async () => {
    using db = setupTestDb()
    const { userId, targetUuid, mergedUuid } = seedPair(db)
    const other = seedUser(db)
    setStatus(db, targetUuid, userId, "Read", "2026-11-01 10:00:00")
    setStatus(db, mergedUuid, userId, "Reading", "2026-12-01 10:00:00")
    setStatus(db, targetUuid, other, "Reading", "2026-12-01 10:00:00")
    setStatus(db, mergedUuid, other, "Read", "2026-11-01 10:00:00")

    await updateBook(targetUuid, null, { books: [mergedUuid] }, userId)

    assert.deepStrictEqual(statusesOf(db, targetUuid, userId), ["Reading"])
    assert.deepStrictEqual(statusesOf(db, targetUuid, other), ["Reading"])
  })

  it("keeps the newest rating, and a review only the other book has", async () => {
    using db = setupTestDb()
    const { userId, targetUuid, mergedUuid } = seedPair(db)
    const other = seedUser(db)
    const insert = db.sqlite.prepare(
      `INSERT INTO user_book_rating (book_uuid, user_id, rating, review, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    insert.run(targetUuid, userId, 3, "A fine book", "2026-11-01 10:00:00")
    insert.run(mergedUuid, userId, 5, null, "2026-12-01 10:00:00")
    insert.run(mergedUuid, other, 4, "Well read", "2026-12-01 10:00:00")

    await updateBook(targetUuid, null, { books: [mergedUuid] }, userId)

    const ratings = db.sqlite.prepare(
      `SELECT rating, review FROM user_book_rating WHERE book_uuid = ? AND user_id = ?`,
    )
    assert.deepStrictEqual(ratings.all(targetUuid, userId), [
      { rating: 5, review: "A fine book" },
    ])
    assert.deepStrictEqual(ratings.all(targetUuid, other), [
      { rating: 4, review: "Well read" },
    ])
  })

  it("stays on the shelves of the merged books, once on each", async () => {
    using db = setupTestDb()
    const { userId, targetUuid, mergedUuid } = seedPair(db)
    const shelf = db.sqlite
      .prepare(`INSERT INTO shelf (user_id, name) VALUES (?, ?) RETURNING uuid`)
      .pluck()
    const both = shelf.get(userId, "Both") as string
    const onlyMerged = shelf.get(userId, "Only the merged one") as string
    const insert = db.sqlite.prepare(
      `INSERT INTO shelf_book (shelf_uuid, book_uuid, position) VALUES (?, ?, ?)`,
    )
    insert.run(both, targetUuid, 0)
    insert.run(both, mergedUuid, 1)
    insert.run(onlyMerged, mergedUuid, 4)

    await updateBook(targetUuid, null, { books: [mergedUuid] }, userId)

    assert.deepStrictEqual(
      db.sqlite
        .prepare(
          `SELECT shelf.name, shelf_book.position, book_uuid AS book FROM shelf_book
           JOIN shelf ON shelf.uuid = shelf_uuid ORDER BY shelf.name`,
        )
        .all(),
      [
        { name: "Both", position: 0, book: targetUuid },
        { name: "Only the merged one", position: 4, book: targetUuid },
      ],
    )
  })
})
