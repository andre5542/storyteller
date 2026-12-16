import assert from "node:assert"

import { describe, it } from "vitest"

import {
  type TestDbContext,
  seedBooks,
  seedUser,
  setupTestDb,
} from "@/__tests__/harness/testDb"
import { getSectionFacets } from "@/database/libraryCounts"
import { buildFilterExpression } from "@/database/shelfFilter"
import { FACET_BOOKS, NONE_KEY, facetBooksQuery } from "@/facet-books"
import { type ShelfFilterNode } from "@/shelves"
import { type UUID } from "@/uuid"

const userId = "11111111-1111-1111-1111-111111111111" as UUID

// The main audiobook's kind lives in audiobook_primary_info, other versions
// in audiobook_version. A book with no primary info row reads as "not set".
function seedLibrary(ctx: TestDbContext) {
  seedUser(ctx, userId)
  const [narrated, tts, _unset, mixed, partly, ebookOnly, versionOnlyTts] =
    seedBooks(ctx, [
      { title: "narrated", audiobook: "a.mp3" },
      { title: "tts", audiobook: "a.mp3" },
      { title: "unset", audiobook: "a.mp3" },
      { title: "mixed", audiobook: "a.mp3" },
      { title: "partly", audiobook: "a.mp3" },
      { title: "ebook only", ebook: "e.epub" },
      { title: "version only tts", audiobook: "a.mp3" },
    ])

  const primary = ctx.sqlite.prepare(
    `INSERT INTO audiobook_primary_info (book_uuid, kind) VALUES (?, ?)`,
  )
  const version = ctx.sqlite.prepare(
    `INSERT INTO audiobook_version (book_uuid, kind) VALUES (?, ?)`,
  )

  primary.run(narrated, "narrated")
  primary.run(tts, "tts")
  // unset: no primary info row at all
  primary.run(mixed, "narrated")
  version.run(mixed, "tts")
  primary.run(partly, "narrated")
  version.run(partly, null)
  // ebook only: a stray version row without an audiobook never counts
  version.run(ebookOnly, "narrated")
  primary.run(versionOnlyTts, null)
  version.run(versionOnlyTts, "tts")
}

async function titles(ctx: TestDbContext, node: ShelfFilterNode) {
  const rows = await ctx.db
    .selectFrom("book")
    .select("book.title")
    .where((eb) => buildFilterExpression(eb, node, userId))
    .orderBy("book.title")
    .execute()
  return rows.map((row) => row.title)
}

describe("audiobookKind filter", () => {
  it("matches a book when any audio version has that kind", async () => {
    using ctx = setupTestDb()
    seedLibrary(ctx)

    assert.deepStrictEqual(
      await titles(ctx, {
        type: "condition",
        field: "audiobookKind",
        operator: "is",
        value: "narrated",
      }),
      ["mixed", "narrated", "partly"],
    )
    assert.deepStrictEqual(
      await titles(ctx, {
        type: "condition",
        field: "audiobookKind",
        operator: "is",
        value: "tts",
      }),
      ["mixed", "tts", "version only tts"],
    )
  })

  it("lists books with audio where a version has no kind as empty", async () => {
    using ctx = setupTestDb()
    seedLibrary(ctx)

    assert.deepStrictEqual(
      await titles(ctx, {
        type: "condition",
        field: "audiobookKind",
        operator: "isEmpty",
      }),
      ["partly", "unset", "version only tts"],
    )
  })

  it("treats any version with a kind as not empty, never a book without audio", async () => {
    using ctx = setupTestDb()
    seedLibrary(ctx)

    assert.deepStrictEqual(
      await titles(ctx, {
        type: "condition",
        field: "audiobookKind",
        operator: "isNotEmpty",
      }),
      ["mixed", "narrated", "partly", "tts", "version only tts"],
    )
  })

  it("supports isNot, isAnyOf and isNoneOf", async () => {
    using ctx = setupTestDb()
    seedLibrary(ctx)

    assert.deepStrictEqual(
      await titles(ctx, {
        type: "condition",
        field: "audiobookKind",
        operator: "isNot",
        value: "tts",
      }),
      ["ebook only", "narrated", "partly", "unset"],
    )
    assert.deepStrictEqual(
      await titles(ctx, {
        type: "condition",
        field: "audiobookKind",
        operator: "isAnyOf",
        value: ["narrated", "tts"],
      }),
      ["mixed", "narrated", "partly", "tts", "version only tts"],
    )
    assert.deepStrictEqual(
      await titles(ctx, {
        type: "condition",
        field: "audiobookKind",
        operator: "isNoneOf",
        value: ["narrated", "tts"],
      }),
      ["ebook only", "unset"],
    )
  })
})

describe("getSectionFacets audiobookKinds", () => {
  it("counts each kind and the books with a version not set", async () => {
    using ctx = setupTestDb()
    seedLibrary(ctx)

    const facets = await getSectionFacets(
      { id: userId, permissions: null },
      "audiobookKinds",
    )
    const byKey = Object.fromEntries(facets.map((f) => [f.key, f.bookCount]))

    assert.deepStrictEqual(byKey, {
      narrated: 3,
      tts: 3,
      [NONE_KEY]: 3,
    })
  })

  it("lists a section item's books with the same filter", async () => {
    using ctx = setupTestDb()
    seedLibrary(ctx)

    const { filter } = facetBooksQuery(FACET_BOOKS.audiobookKinds, "tts")
    assert.ok(filter)
    assert.deepStrictEqual(await titles(ctx, filter), [
      "mixed",
      "tts",
      "version only tts",
    ])

    const none = facetBooksQuery(FACET_BOOKS.audiobookKinds, NONE_KEY)
    assert.ok(none.filter)
    assert.deepStrictEqual(await titles(ctx, none.filter), [
      "partly",
      "unset",
      "version only tts",
    ])
  })
})
