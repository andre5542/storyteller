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

/**
 * Format filters, matching the server's smart shelf "format" rule
 * (formatPredicate in applications/web/src/database/fieldSql.ts): a book
 * matches when it has that format, and a read-aloud only once it is aligned.
 */
export type BookFormatFilter = "all" | "ebook" | "audiobook" | "readaloud"

export const BOOK_FORMAT_LABELS: Record<
  Exclude<BookFormatFilter, "all">,
  string
> = {
  ebook: "Ebook",
  audiobook: "Audiobook",
  readaloud: "Read-aloud",
}

export function hasFormat(
  book: BookWithRelations,
  format: BookFormatFilter,
): boolean {
  switch (format) {
    case "all":
      return true
    case "ebook":
      return !!book.ebook
    case "audiobook":
      return !!book.audiobook
    case "readaloud":
      return book.readaloud?.status === "ALIGNED"
  }
}

/**
 * Narrated or text-to-speech filters, matching the server's "audiobookKind"
 * rule (audiobookKindPredicate in applications/web/src/database/fieldSql.ts):
 * a book matches when any of its audio versions has that kind, and "unset"
 * matches a book with audio where a version has no kind yet.
 */
export type BookAudioKindFilter = "all" | "narrated" | "tts" | "unset"

export const BOOK_AUDIO_KIND_LABELS: Record<
  Exclude<BookAudioKindFilter, "all">,
  string
> = {
  narrated: "Narrated",
  tts: "Text to speech",
  unset: "Audio type not set",
}

/** Kinds of each audio version of a book, by book uuid. */
export type AudiobookKindsByBook = ReadonlyMap<
  string,
  readonly ("narrated" | "tts" | null)[]
>

/**
 * Builds the kinds map from servers' book lists. A book listed by a server
 * that doesn't send audio versions gets no entry.
 */
export function audiobookKindsByBook(
  lists: readonly (
    | readonly {
        uuid: string
        audiobooks?: readonly { kind: "narrated" | "tts" | null }[] | null
      }[]
    | null
    | undefined
  )[],
): AudiobookKindsByBook {
  const kinds = new Map<string, ("narrated" | "tts" | null)[]>()
  for (const list of lists) {
    for (const book of list ?? []) {
      if (!book.audiobooks) continue
      const entry = kinds.get(book.uuid) ?? []
      for (const audiobook of book.audiobooks) entry.push(audiobook.kind)
      kinds.set(book.uuid, entry)
    }
  }
  return kinds
}

export function hasAudiobookKind(
  book: BookWithRelations,
  filter: BookAudioKindFilter,
  kinds: AudiobookKindsByBook | undefined,
): boolean {
  if (filter === "all") return true
  if (!book.audiobook) return false
  // Kinds come from the server's book list; until it has loaded, don't hide
  // anything
  if (!kinds) return true
  // A server that doesn't list audio versions only has the main audiobook,
  // with no kind
  const bookKinds = kinds?.get(book.uuid) ?? [null]
  return bookKinds.includes(filter === "unset" ? null : filter)
}

/**
 * Language filters, matching the server's "languageGroup" rule (languageGroup
 * in applications/web/src/metadata/language.ts): a book's language without
 * region or script, so "en", "en-US", "eng" and "English" are all English.
 * Written without Intl, which Hermes only partly supports. "none" is a book
 * with no language set.
 */
export type BookLanguageFilter = "all" | "none" | (string & {})

// Three-letter codes and names for the languages most libraries hold; any
// other value groups by its first subtag
const LANGUAGE_ALIASES: Record<string, string> = {
  eng: "en",
  english: "en",
  anglais: "en",
  fre: "fr",
  fra: "fr",
  french: "fr",
  francais: "fr",
  français: "fr",
  spa: "es",
  spanish: "es",
  espanol: "es",
  español: "es",
  ger: "de",
  deu: "de",
  german: "de",
  deutsch: "de",
  ita: "it",
  italian: "it",
  italiano: "it",
  dut: "nl",
  nld: "nl",
  dutch: "nl",
  nederlands: "nl",
  por: "pt",
  portuguese: "pt",
  jpn: "ja",
  japanese: "ja",
  chi: "zh",
  zho: "zh",
  chinese: "zh",
  rus: "ru",
  russian: "ru",
}

const NO_LANGUAGE = new Set(["und", "zxx", "mul", "mis"])

const LANGUAGE_LABELS: Record<string, string> = {
  en: "English",
  fr: "French",
  es: "Spanish",
  de: "German",
  it: "Italian",
  nl: "Dutch",
  pt: "Portuguese",
  ja: "Japanese",
  zh: "Chinese",
  ru: "Russian",
}

export function languageGroup(language: string | null | undefined) {
  const value = language?.trim().toLowerCase().replace(/_/g, "-")
  if (!value) return null
  const base = value.split("-")[0] ?? value
  const group =
    LANGUAGE_ALIASES[value] ??
    LANGUAGE_ALIASES[base] ??
    (/^[a-z]{2,3}$/.test(base) ? base : value)
  return NO_LANGUAGE.has(group) ? null : group
}

export function languageLabel(group: string) {
  if (group === "none") return "No language"
  return LANGUAGE_LABELS[group] ?? group.toUpperCase()
}

/**
 * The languages in a library, most books first, with books that have none
 * last. Empty when every book is in the same language, since a filter would
 * have nothing to choose between.
 */
export function libraryLanguages(
  books: readonly BookWithRelations[],
): string[] {
  const counts = new Map<string, number>()
  for (const book of books) {
    const key = languageGroup(book.language) ?? "none"
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  if (counts.size < 2) return []
  return [...counts.entries()]
    .sort(([a, countA], [b, countB]) =>
      a === "none" ? 1 : b === "none" ? -1 : countB - countA,
    )
    .map(([key]) => key)
}

export function hasLanguage(
  book: BookWithRelations,
  filter: BookLanguageFilter,
): boolean {
  if (filter === "all") return true
  return (languageGroup(book.language) ?? "none") === filter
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
  /** Letter shown in the index rail; see indexLetter */
  letter: string
  books: BookWithRelations[]
  readCount: number
}

const COMBINING_MARKS = /[\u0300-\u036f]/g

// Hermes ships normalize(), but if it were missing this module would throw as
// soon as the home screen loaded it, so it degrades instead.
const canNormalize = (() => {
  try {
    return "\u00e9".normalize("NFKD").length === 2
  } catch {
    return false
  }
})()

// NFKD also splits ligatures and full-width forms ("ﬁ" becomes "fi")
function stripAccents(value: string) {
  return canNormalize
    ? value.normalize("NFKD").replace(COMBINING_MARKS, "")
    : value
}

/*
 * Sorting compares folded keys with plain < and > instead of Intl.Collator:
 * the collator follows the device locale (Swedish puts Å after Z, Ł and
 * Cyrillic land in unexpected places), so the rail letters could not match
 * the order, and on Hermes each compare is a slow call into Java. The keys
 * are cached per book object, which keeps its identity across store updates
 * unless that book changed, so re-sorting after a download tick is cheap.
 */

// Latin letters that do not decompose into a base letter and an accent
const LETTER_FOLDS: Record<string, string> = {
  ß: "ss",
  æ: "ae",
  œ: "oe",
  ø: "o",
  ł: "l",
  đ: "d",
  ð: "d",
  þ: "th",
}
const UNFOLDED_LETTERS = /[ßæœøłđðþ]/g
const NON_ASCII = /[\u0080-\uffff]/
// Whitespace and common punctuation, so "'Salem's Lot" sorts under S
const LEADING_PUNCTUATION =
  /^[\s!-/:-@[-`{-~\u00a1-\u00bf\u2000-\u206f\u3001-\u3003\u3008-\u3011\u3014-\u301f]+/
const DIGITS = /\d+/g

function foldKey(value: string, articles?: readonly string[]) {
  let key = value.toLowerCase()
  // Most titles are ASCII; skip normalize(), another call into Java on Hermes
  if (NON_ASCII.test(key)) {
    key = stripAccents(key).replace(
      UNFOLDED_LETTERS,
      (letter) => LETTER_FOLDS[letter] ?? letter,
    )
  }
  key = key.replace(/\s+/g, " ").replace(LEADING_PUNCTUATION, "")
  const article = articles?.find((a) => key.startsWith(a))
  if (article) key = key.slice(article.length).replace(LEADING_PUNCTUATION, "")
  // Zero-padded so that "Book 9" sorts before "Book 10"
  return key.trimEnd().replace(DIGITS, (digits) => digits.padStart(10, "0"))
}

function compareKeys(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0
}

function cachedPerBook<T>(compute: (book: BookWithRelations) => T) {
  const cache = new WeakMap<BookWithRelations, T>()
  return (book: BookWithRelations) => {
    let value = cache.get(book)
    if (value === undefined) {
      value = compute(book)
      cache.set(book, value)
    }
    return value
  }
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
  return foldKey(title, ARTICLES[(language ?? "en").slice(0, 2).toLowerCase()])
}

/**
 * The rail letter for a sort key, chosen so that each letter covers one
 * contiguous block in key order: "#" (digits and symbols) sorts first, then
 * "A"–"Z", then "•" for any other script.
 */
export function indexLetter(key: string) {
  const first = key.charAt(0)
  if (first >= "a" && first <= "z") return first.toUpperCase()
  return first < "a" ? "#" : "•"
}

const titleKey = cachedPerBook((book) =>
  titleSortKey(book.title, book.language),
)

const authorKey = cachedPerBook((book) => {
  const author = book.authors[0]
  return foldKey(author?.fileAs || author?.name || "")
})

const seriesKey = cachedPerBook((book) => {
  const series = featuredSeries(book)
  return series ? foldKey(series.name) : ""
})

const addedTime = cachedPerBook((book) => timeValue(book.createdAt))

function timeValue(value: string | null | undefined) {
  if (!value) return 0
  const parsed = Date.parse(value)
  if (!Number.isNaN(parsed)) return parsed
  // SQLite's CURRENT_TIMESTAMP ("2026-01-02 03:04:05") is UTC without a zone
  const sqlite = Date.parse(`${value.replace(" ", "T")}Z`)
  return Number.isNaN(sqlite) ? 0 : sqlite
}

/** The series a book is shown under: the featured one, else its first */
export function featuredSeries(book: BookWithRelations) {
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
    return decorate(books, addedTime)
      .sort((a, b) => b.key - a.key)
      .map(({ book }) => book)
  }

  if (sort === "recent") {
    return decorate(
      books,
      (book) => [book.position?.timestamp ?? 0, addedTime(book)] as const,
    )
      .sort((a, b) => b.key[0] - a.key[0] || b.key[1] - a.key[1])
      .map(({ book }) => book)
  }

  if (sort === "author") {
    return decorate(
      books,
      (book) =>
        [
          authorKey(book),
          seriesKey(book),
          featuredSeries(book)?.position ?? Number.MAX_SAFE_INTEGER,
          titleKey(book),
        ] as const,
    )
      .sort(
        (a, b) =>
          // Books without an author go last, under the rail's last letter
          Number(!a.key[0]) - Number(!b.key[0]) ||
          compareKeys(a.key[0], b.key[0]) ||
          compareKeys(a.key[1], b.key[1]) ||
          a.key[2] - b.key[2] ||
          compareKeys(a.key[3], b.key[3]),
      )
      .map(({ book }) => book)
  }

  return decorate(books, titleKey)
    .sort((a, b) => compareKeys(a.key, b.key))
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
        titleKey(book),
      ] as const,
  )
    .sort((a, b) => a.key[0] - b.key[0] || compareKeys(a.key[1], b.key[1]))
    .map(({ book }) => book)
}

/**
 * Books grouped by their main series (series A to Z, then by number), with
 * books outside any series after them by title. Used for an author's books.
 */
export function sortBySeries(books: readonly BookWithRelations[]) {
  return decorate(
    books,
    (book) =>
      [
        seriesKey(book),
        featuredSeries(book)?.position ?? Number.MAX_SAFE_INTEGER,
        titleKey(book),
      ] as const,
  )
    .sort(
      (a, b) =>
        Number(!a.key[0]) - Number(!b.key[0]) ||
        compareKeys(a.key[0], b.key[0]) ||
        a.key[1] - b.key[1] ||
        compareKeys(a.key[2], b.key[2]),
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
  format: BookFormatFilter = "all",
  audioKind: BookAudioKindFilter = "all",
  audioKinds?: AudiobookKindsByBook,
  language: BookLanguageFilter = "all",
): readonly BookWithRelations[] {
  if (
    filter === "all" &&
    !downloadedOnly &&
    format === "all" &&
    audioKind === "all" &&
    language === "all"
  )
    return books
  const status = filter === "all" ? null : STATUS_FOR_FILTER[filter]
  return books.filter(
    (book) =>
      (status === null || book.status?.name === status) &&
      (!downloadedOnly || isDownloaded(book)) &&
      hasFormat(book, format) &&
      hasAudiobookKind(book, audioKind, audioKinds) &&
      hasLanguage(book, language),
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
    return books.map((book) => indexLetter(titleKey(book)))
  }
  if (sort === "author") {
    return books.map((book) => {
      const key = authorKey(book)
      // Books without an author are sorted last
      return key ? indexLetter(key) : "•"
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
        const sortKey = foldKey(member.sortName)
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
    .sort((a, b) => compareKeys(a.sortKey, b.sortKey))
    .map(({ sortKey: _sortKey, ...group }) => group)
}

export function matchesName(name: string, query: string) {
  const q = fold(query.trim())
  return !q || fold(name).includes(q)
}

function fold(value: string) {
  return stripAccents(value).toLocaleLowerCase()
}
