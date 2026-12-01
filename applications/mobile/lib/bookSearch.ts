import { type BookWithRelations } from "@/database/books"

const PUNCTUATION = /[.,/#!$%^&*;:{}=\-_`~()'"]/g

interface IndexedBook {
  book: BookWithRelations
  title: string[]
  authors: string[]
  series: string[]
  tags: string[]
}

function tokens(values: string[], stripPunctuation: boolean) {
  return values.flatMap((value) =>
    value
      .toLocaleLowerCase()
      .split(/\s+/)
      .filter((t) => !!t)
      .map((t) => (stripPunctuation ? t.replaceAll(PUNCTUATION, "") : t)),
  )
}

/**
 * Lower-cases and splits every searchable field once, so typing a query only
 * compares tokens instead of re-splitting the whole library per keystroke.
 */
export function buildSearchIndex(books: readonly BookWithRelations[]) {
  return books.map((book): IndexedBook => ({
    book,
    // Title tokens are punctuation-stripped before comparison;
    // author/series/tag tokens are not (the historical behavior).
    title: tokens([book.title], true),
    authors: tokens(
      book.authors.map((a) => a.name),
      false,
    ),
    series: tokens(
      book.series.map((s) => s.name),
      false,
    ),
    tags: tokens(
      book.tags.map((t) => t.name),
      false,
    ),
  }))
}

export type SearchIndex = ReturnType<typeof buildSearchIndex>

function scoreField(terms: string[], fieldTokens: string[]) {
  let total = 0
  for (const term of terms) {
    let termScore = 0
    for (const t of fieldTokens) {
      termScore +=
        t === term ? 1 : t.includes(term) ? term.length / t.length : 0
    }
    // Every term has to match somewhere in this field to count it at all
    if (termScore === 0) return 0
    total += termScore
  }
  return total
}

function queryTerms(query: string) {
  return query
    .split(/\s+/)
    .map((t) => t.toLocaleLowerCase().replaceAll(PUNCTUATION, ""))
    .filter((term) => !!term)
}

/**
 * Scores every book against the query, matching title, authors, series and
 * tags, and returns matches sorted by relevance. A book is included when one
 * of those fields matches every query term on its own.
 */
export function searchBooks(index: SearchIndex, query: string) {
  const terms = queryTerms(query)
  if (!terms.length) return []

  const scored: { book: BookWithRelations; score: number }[] = []
  for (const entry of index) {
    const score =
      scoreField(terms, entry.title) +
      scoreField(terms, entry.authors) +
      scoreField(terms, entry.series) * 0.75 +
      scoreField(terms, entry.tags) * 0.5
    if (score > 0) scored.push({ book: entry.book, score })
  }

  return scored.sort((a, b) => b.score - a.score).map(({ book }) => book)
}
