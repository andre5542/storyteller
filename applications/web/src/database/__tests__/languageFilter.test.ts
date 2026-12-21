import assert from "node:assert"

import { describe, it } from "vitest"

import {
  type TestDbContext,
  seedBooks,
  seedUser,
  setupTestDb,
} from "@/__tests__/harness/testDb"
import { getDistinctBookFieldValues } from "@/database/books"
import { getSectionFacets } from "@/database/libraryCounts"
import { buildFilterExpression } from "@/database/shelfFilter"
import { FACET_BOOKS, NONE_KEY, facetBooksQuery } from "@/facet-books"
import { type ShelfFilterNode } from "@/shelves"
import { type UUID } from "@/uuid"

const userId = "11111111-1111-1111-1111-111111111111" as UUID

// Language values as they turn up in real EPUBs and hand-edited metadata
const LIBRARY: [title: string, language: string | null][] = [
  ["en", "en"],
  ["en-US", "en-US"],
  ["eng", "eng"],
  ["English", "English"],
  ["EN_gb", "EN_gb"],
  ["fr", "fr"],
  ["fr-CA", "fr-CA"],
  ["fre", "fre"],
  ["Français", "Français"],
  ["es", "es"],
  ["missing", null],
  ["blank", ""],
  ["und", "und"],
]

function seedLibrary(ctx: TestDbContext) {
  seedUser(ctx, userId)
  const uuids = seedBooks(
    ctx,
    LIBRARY.map(([title]) => ({ title, ebook: "e.epub" })),
  )
  const update = ctx.sqlite.prepare(
    `UPDATE book SET language = ? WHERE uuid = ?`,
  )
  LIBRARY.forEach(([, language], i) => update.run(language, uuids[i]))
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

const ENGLISH = ["EN_gb", "English", "en", "en-US", "eng"]
const FRENCH = ["Français", "fr", "fr-CA", "fre"]
const NONE = ["blank", "missing", "und"]

describe("languageGroup filter", () => {
  it("groups every spelling of a language together", async () => {
    using ctx = setupTestDb()
    seedLibrary(ctx)

    assert.deepStrictEqual(
      await titles(ctx, {
        type: "condition",
        field: "languageGroup",
        operator: "is",
        value: "en",
      }),
      ENGLISH,
    )
    assert.deepStrictEqual(
      await titles(ctx, {
        type: "condition",
        field: "languageGroup",
        operator: "is",
        value: "fr",
      }),
      FRENCH,
    )
  })

  it("groups the filter's own value too", async () => {
    using ctx = setupTestDb()
    seedLibrary(ctx)

    assert.deepStrictEqual(
      await titles(ctx, {
        type: "condition",
        field: "languageGroup",
        operator: "isAnyOf",
        value: ["French", "en-US"],
      }),
      [...ENGLISH, ...FRENCH].sort(),
    )
  })

  it("treats blank and undetermined languages as empty", async () => {
    using ctx = setupTestDb()
    seedLibrary(ctx)

    assert.deepStrictEqual(
      await titles(ctx, {
        type: "condition",
        field: "languageGroup",
        operator: "isEmpty",
      }),
      NONE,
    )
  })

  it("keeps books with no language when excluding one", async () => {
    using ctx = setupTestDb()
    seedLibrary(ctx)

    assert.deepStrictEqual(
      await titles(ctx, {
        type: "condition",
        field: "languageGroup",
        operator: "isNoneOf",
        value: ["en"],
      }),
      [...FRENCH, ...NONE, "es"].sort(),
    )
  })

  it("lists each language once for the quick filter", async () => {
    using ctx = setupTestDb()
    seedLibrary(ctx)

    assert.deepStrictEqual(await getDistinctBookFieldValues("languageGroup"), [
      "en",
      "es",
      "fr",
    ])
  })
})

describe("getSectionFacets languages", () => {
  it("counts books per language and those with none", async () => {
    using ctx = setupTestDb()
    seedLibrary(ctx)

    const facets = await getSectionFacets(
      { id: userId, permissions: null },
      "languages",
    )
    const byKey = Object.fromEntries(facets.map((f) => [f.key, f.bookCount]))

    assert.deepStrictEqual(byKey, {
      en: ENGLISH.length,
      fr: FRENCH.length,
      es: 1,
      [NONE_KEY]: NONE.length,
    })
  })

  it("lists a language's books with the same filter", async () => {
    using ctx = setupTestDb()
    seedLibrary(ctx)

    const { filter } = facetBooksQuery(FACET_BOOKS.languages, "fr")
    assert.ok(filter)
    assert.deepStrictEqual(await titles(ctx, filter), FRENCH)

    const none = facetBooksQuery(FACET_BOOKS.languages, NONE_KEY)
    assert.ok(none.filter)
    assert.deepStrictEqual(await titles(ctx, none.filter), NONE)
  })
})
