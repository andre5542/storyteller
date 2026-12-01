import assert from "node:assert/strict"

import { test } from "vitest"

import { type BookWithRelations } from "@/database/books"

import { buildSearchIndex, searchBooks } from "./bookSearch"
import { makeBook, makeLibrary } from "./testBooks"

// The scoring that useBookSearch used before the index was added, kept here
// verbatim so the faster version can be checked against it.
const PUNCTUATION = /[.,/#!$%^&*;:{}=\-_`~()'"]/g

// stripTokenPunctuation matches the historical behavior: title tokens are
// punctuation-stripped before comparison, author/series/tag tokens are not.
function scoreField(
  terms: string[],
  values: string[],
  stripTokenPunctuation: boolean,
) {
  const termScores = terms.map((term) =>
    values.reduce(
      (acc, value) =>
        value
          .toLocaleLowerCase()
          .split(/\s+/)
          .filter((t) => !!t)
          .map((t) =>
            stripTokenPunctuation ? t.replaceAll(PUNCTUATION, "") : t,
          )
          .reduce(
            (acc, t) =>
              t === term
                ? acc + 1
                : t.includes(term)
                  ? acc + term.length / t.length
                  : acc,
            0,
          ) + acc,
      0,
    ),
  )

  return !termScores.length || termScores.includes(0)
    ? 0
    : termScores.reduce((acc, s) => acc + s)
}

/**
 * Scores every book in the library against the query, matching title,
 * authors, series and tags, and returns matches sorted by relevance.
 * A book is included when one of those fields matches every query term on
 * its own.
 */

function oldSearch(
  books: BookWithRelations[],
  query: string,
): BookWithRelations[] {
  const terms = query
    .split(/\s+/)
    .map((t) => t.toLocaleLowerCase().replaceAll(PUNCTUATION, ""))
    .filter((term) => !!term)

  return books
    .map((book) => {
      const titleScore = scoreField(terms, [book.title], true)
      const authorsScore = scoreField(
        terms,
        book.authors.map((a) => a.name),
        false,
      )
      const seriesScore = scoreField(
        terms,
        book.series.map((s) => s.name),
        false,
      )
      const tagsScore = scoreField(
        terms,
        book.tags.map((t) => t.name),
        false,
      )

      return [
        book,
        titleScore + authorsScore + seriesScore * 0.75 + tagsScore * 0.5,
      ] as const
    })
    .filter(([, score]) => score > 0)
    .sort(([_a, a], [_b, b]) => b - a)
    .map(([book]) => book)
}

const library = makeLibrary(3000).concat([
  makeBook({
    title: "Mistborn: The Final Empire",
    authors: [{ uuid: "bs", name: "Brandon Sanderson" }],
    series: [{ uuid: "mb", name: "Mistborn", position: 1 }],
    tags: [{ uuid: "t", name: "Epic fantasy" }],
  }),
  makeBook({ title: "The Way of Kings (Stormlight #1)" }),
])

const queries = [
  "",
  "   ",
  "river",
  "the dark",
  "riv sta",
  "mistborn",
  "sanderson mist",
  "epic",
  "final-empire",
  "kings)",
  "Élan",
  "saga 12",
  "zzz",
  "of",
]

test("returns exactly what the old search returned, in the same order", () => {
  const index = buildSearchIndex(library)
  for (const query of queries) {
    assert.deepEqual(
      searchBooks(index, query).map((b) => b.uuid),
      oldSearch(library, query).map((b) => b.uuid),
      `query "${query}"`,
    )
  }
})

test("searching an indexed library of 5,000 books is fast", () => {
  const big = makeLibrary(5000)
  const index = buildSearchIndex(big)
  const start = performance.now()
  for (const query of ["r", "ri", "riv", "rive", "river", "river s"]) {
    searchBooks(index, query)
  }
  const perKeystroke = (performance.now() - start) / 6
  assert.ok(perKeystroke < 200, `${perKeystroke.toFixed(1)} ms per keystroke`)
})
