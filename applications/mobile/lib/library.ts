/**
 * Sorting, filtering and grouping for the library screens.
 *
 * Everything here is a pure function over the books already loaded from the
 * local database, so it can be memoized per screen and tested without React
 * Native. Each function makes one pass to build its keys, then sorts, so
 * libraries of several thousand books stay well under a frame's budget.
 */
import { type BookWithRelations } from "@/database/books"
import { type UUID } from "@/uuid"

export type BookSort = "default" | "title" | "author" | "added" | "recent"

export const BOOK_SORT_LABELS: Record<Exclude<BookSort, "default">, string> = {
  title: "Title",
  author: "Author",
  added: "Recently added",
  recent: "Recently read",
}

export type BookFilter = "all" | "reading" | "to-read" | "read"

export const BOOK_FILTER_LABELS: Record<BookFilter, string> = {
  all: "All",
  reading: "Reading",
  "to-read": "To read",
  read: "Read",
}

const STATUS_FOR_FILTER: Record<Exclude<BookFilter, "all">, string> = {
  reading: "Reading",
  "to-read": "To read",
  read: "Read",
}

export type GroupKind = "collection" | "series" | "author" | "narrator" | "tag"

export interface BookGroup {
  uuid: UUID
  name: string
  description: string | null
  /** Letter shown in the index rail, "#" for anything that is not A–Z */
  letter: string
  books: BookWithRelations[]
  readCount: number
}

// Hermes ships Intl and normalize(), but if either were missing this module
// would throw as soon as the home screen loaded it, so both degrade instead.
const collator =
  typeof Intl !== "undefined" && typeof Intl.Collator === "function"
    ? new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })
    : { compare: (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0) }

const COMBINING_MARKS = /[\u0300-\u036f]/g

const canNormalize = (() => {
  try {
    return "\u00e9".normalize("NFD").length === 2
  } catch {
    return false
  }
})()

function stripAccents(value: string) {
  return canNormalize
    ? value.normalize("NFD").replace(COMBINING_MARKS, "")
    : value
}

// Matches the web app (useFilterSortedBooks): leading articles are ignored only
// for languages whose articles are known.
const ARTICLES: Record<string, string[]> = {
  en: ["the ", "a ", "an "],
  de: [
    "der ",
    "die ",
    "das ",
    "den ",
    "dem ",
    "des ",
    "ein ",
    "einen ",
    "einem ",
    "eines ",
    "eine ",
    "einer ",
  ],
}

export function titleSortKey(title: string, language: string | null) {
  const lower = title.trim().toLocaleLowerCase()
  const articles = ARTICLES[(language ?? "en").slice(0, 2).toLowerCase()]
  const article = articles?.find((a) => lower.startsWith(a))
  return article ? lower.slice(article.length) : lower
}

/** "A"–"Z" for keys starting with a Latin letter (accents ignored), else "#" */
export function indexLetter(key: string) {
  const first = stripAccents(key.trim().charAt(0)).charAt(0).toUpperCase()
  return first >= "A" && first <= "Z" ? first : "#"
}

function authorSortKey(book: BookWithRelations) {
  const author = book.authors[0]
  return (author?.fileAs || author?.name || "").toLocaleLowerCase()
}

function timeValue(value: string | null | undefined) {
  if (!value) return 0
  const parsed = Date.parse(value)
  if (!Number.isNaN(parsed)) return parsed
  // SQLite's CURRENT_TIMESTAMP ("2026-01-02 03:04:05") is UTC without a zone
  const sqlite = Date.parse(`${value.replace(" ", "T")}Z`)
  return Number.isNaN(sqlite) ? 0 : sqlite
}

function featuredSeries(book: BookWithRelations) {
  return book.series.find((s) => s.featured === "true") ?? book.series[0]
}

/**
 * Returns a new array; the input is left untouched so memoized lists that
 * share it are not reordered.
 */
export function sortBooks(
  books: readonly BookWithRelations[],
  sort: BookSort,
): BookWithRelations[] {
  if (sort === "default") return books.slice()

  if (sort === "added") {
    return decorate(books, (book) => timeValue(book.createdAt))
      .sort((a, b) => b.key - a.key)
      .map(({ book }) => book)
  }

  if (sort === "recent") {
    return decorate(
      books,
      (book) =>
        [book.position?.timestamp ?? 0, timeValue(book.createdAt)] as const,
    )
      .sort((a, b) => b.key[0] - a.key[0] || b.key[1] - a.key[1])
      .map(({ book }) => book)
  }

  if (sort === "author") {
    return decorate(books, (book) => {
      const series = featuredSeries(book)
      return [
        authorSortKey(book),
        series?.name.toLocaleLowerCase() ?? "",
        series?.position ?? Number.MAX_SAFE_INTEGER,
        titleSortKey(book.title, book.language),
      ] as const
    })
      .sort(
        (a, b) =>
          // Books without an author go last rather than under "#"
          Number(!a.key[0]) - Number(!b.key[0]) ||
          collator.compare(a.key[0], b.key[0]) ||
          collator.compare(a.key[1], b.key[1]) ||
          a.key[2] - b.key[2] ||
          collator.compare(a.key[3], b.key[3]),
      )
      .map(({ book }) => book)
  }

  return decorate(books, (book) => titleSortKey(book.title, book.language))
    .sort((a, b) => collator.compare(a.key, b.key))
    .map(({ book }) => book)
}

/** Books in one series, by their number in it, then by title */
export function sortBySeriesPosition(
  books: readonly BookWithRelations[],
  seriesUuid: UUID,
) {
  return decorate(
    books,
    (book) =>
      [
        book.series.find((s) => s.uuid === seriesUuid)?.position ??
          Number.MAX_SAFE_INTEGER,
        titleSortKey(book.title, book.language),
      ] as const,
  )
    .sort((a, b) => a.key[0] - b.key[0] || collator.compare(a.key[1], b.key[1]))
    .map(({ book }) => book)
}

/**
 * Books grouped by their main series (series A to Z, then by number), with
 * books outside any series after them by title. Used for an author's books.
 */
export function sortBySeries(books: readonly BookWithRelations[]) {
  return decorate(books, (book) => {
    const series = featuredSeries(book)
    return [
      series?.name.toLocaleLowerCase() ?? "",
      series?.position ?? Number.MAX_SAFE_INTEGER,
      titleSortKey(book.title, book.language),
    ] as const
  })
    .sort(
      (a, b) =>
        Number(!a.key[0]) - Number(!b.key[0]) ||
        collator.compare(a.key[0], b.key[0]) ||
        a.key[1] - b.key[1] ||
        collator.compare(a.key[2], b.key[2]),
    )
    .map(({ book }) => book)
}

function decorate<K>(
  books: readonly BookWithRelations[],
  key: (book: BookWithRelations) => K,
) {
  return books.map((book) => ({ book, key: key(book) }))
}

export function isDownloaded(book: BookWithRelations) {
  return (
    book.ebook?.downloadStatus === "DOWNLOADED" ||
    book.audiobook?.downloadStatus === "DOWNLOADED" ||
    book.readaloud?.downloadStatus === "DOWNLOADED"
  )
}

export function filterBooks(
  books: readonly BookWithRelations[],
  filter: BookFilter,
  downloadedOnly: boolean,
): readonly BookWithRelations[] {
  if (filter === "all" && !downloadedOnly) return books
  const status = filter === "all" ? null : STATUS_FOR_FILTER[filter]
  return books.filter(
    (book) =>
      (status === null || book.status?.name === status) &&
      (!downloadedOnly || isDownloaded(book)),
  )
}

/**
 * The letter each sorted book falls under, for the index rail. Only title and
 * author sorts are alphabetical; other sorts get no rail.
 */
export function bookIndexLetters(
  books: readonly BookWithRelations[],
  sort: BookSort,
): string[] | null {
  if (sort === "title") {
    return books.map((book) =>
      indexLetter(titleSortKey(book.title, book.language)),
    )
  }
  if (sort === "author") {
    return books.map((book) => {
      const key = authorSortKey(book)
      return key ? indexLetter(key) : "#"
    })
  }
  return null
}

/** First index for each letter, in list order */
export function letterOffsets(letters: readonly string[]) {
  const offsets: { letter: string; index: number }[] = []
  const seen = new Set<string>()
  letters.forEach((letter, index) => {
    if (seen.has(letter)) return
    seen.add(letter)
    offsets.push({ letter, index })
  })
  return offsets
}

function groupMembers(book: BookWithRelations, kind: GroupKind) {
  switch (kind) {
    case "collection":
      return book.collections.map((c) => ({
        uuid: c.uuid,
        name: c.name,
        sortName: c.name,
        description: c.description,
      }))
    case "series":
      return book.series.map((s) => ({
        uuid: s.uuid,
        name: s.name,
        sortName: s.name,
        description: null,
      }))
    case "author":
      return book.authors.map((a) => ({
        uuid: a.uuid,
        name: a.name,
        sortName: a.fileAs || a.name,
        description: null,
      }))
    case "narrator":
      return book.narrators.map((n) => ({
        uuid: n.uuid,
        name: n.name,
        sortName: n.fileAs || n.name,
        description: null,
      }))
    case "tag":
      return book.tags.map((t) => ({
        uuid: t.uuid,
        name: t.name,
        sortName: t.name,
        description: null,
      }))
  }
}

/**
 * Collections, series, authors, narrators or tags that have at least one of
 * the given books, sorted by name (authors and narrators by "file as"). Each
 * group keeps its books in the order they were passed in.
 */
export function groupBooks(
  books: readonly BookWithRelations[],
  kind: GroupKind,
): BookGroup[] {
  const groups = new Map<UUID, BookGroup & { sortKey: string }>()

  for (const book of books) {
    const read = book.status?.name === "Read"
    for (const member of groupMembers(book, kind)) {
      let group = groups.get(member.uuid)
      if (!group) {
        const sortKey = member.sortName.trim().toLocaleLowerCase()
        group = {
          uuid: member.uuid,
          name: member.name,
          description: member.description || null,
          sortKey,
          letter: indexLetter(sortKey),
          books: [],
          readCount: 0,
        }
        groups.set(member.uuid, group)
      }
      // A book can list the same author twice under different roles
      if (group.books.at(-1) === book) continue
      group.books.push(book)
      if (read) group.readCount++
    }
  }

  return Array.from(groups.values())
    .sort((a, b) => collator.compare(a.sortKey, b.sortKey))
    .map(({ sortKey: _sortKey, ...group }) => group)
}

export function matchesName(name: string, query: string) {
  const q = fold(query.trim())
  return !q || fold(name).includes(q)
}

function fold(value: string) {
  return stripAccents(value).toLocaleLowerCase()
}
