// Fork addition: one Markdown file describing a reader, for uploading to an
// AI assistant (Claude, Gemini, ChatGPT) and asking for book
// recommendations. Pure, so the tests and the route build the same file
// from the same data.
//
// Markdown rather than JSON: assistants read it as well as JSON, it spends
// far fewer tokens than repeating every key for every book, and the person
// can open it and check what they are about to share.

import { localParts, type StatsSummary } from "@/stats/sessionStats.ts"

export type ExportAudio = {
  kind: "narrated" | "tts" | null
  label: string | null
  /** Seconds */
  duration: number | null
  aligned: boolean
}

export type ExportBook = {
  uuid: string
  title: string
  subtitle: string | null
  authors: string[]
  /** How the first author files, such as "Tolkien, J. R. R." */
  authorSort: string | null
  narrators: string[]
  series: { name: string; position: number | null }[]
  publicationDate: string | null
  language: string | null
  pageCount: number | null
  description: string | null
  tags: string[]
  collections: string[]
  hasEbook: boolean
  audio: ExportAudio[]
  readAlong: boolean
  /** The reader's own status, such as To read, Reading or Read */
  status: { name: string; label: string | null; since: string | null } | null
  /** The reader's own rating, 0 to 5 */
  rating: number | null
  ratingDimensions: Record<string, number> | null
  review: string | null
  /** Ratings fetched from sites such as Hardcover or Audible */
  communityRatings: { source: string; rating: number; max: number | null }[]
  /** Furthest point reached by the latest synced position, 0 to 1 */
  progress: number | null
  lastPositionDate: string | null
  addedDate: string | null
}

export type ExportAnnotation = {
  book: string
  kind: "highlight" | "note" | "bookmark"
  chapter: string | null
  quote: string | null
  note: string | null
  created: string
  progression: number | null
}

export type LlmExportData = {
  generatedAt: Date
  timeZone: string
  books: ExportBook[]
  annotations: ExportAnnotation[]
  stats: StatsSummary | null
  /** Rating dimension ids to the labels the reader gave them */
  ratingDimensionLabels: Record<string, string>
}

const STATUS_TO_READ = "To read"
const STATUS_READING = "Reading"
const STATUS_READ = "Read"

/** Long enough to say what a book is about, short enough for big libraries */
export const DESCRIPTION_LIMIT = 320
/** A highlight longer than this is a copied passage; the start is enough */
export const QUOTE_LIMIT = 1000
export const REVIEW_LIMIT = 2000

export function plainText(html: string): string {
  return html
    .replace(/<\s*(br|\/p|\/div|\/li|\/h\d)\b[^>]*>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;|&rsquo;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) =>
      String.fromCodePoint(Number(code)),
    )
    .replace(/\s+/g, " ")
    .trim()
}

export function truncate(text: string, limit: number): string {
  if (text.length <= limit) return text
  const cut = text.slice(0, limit)
  const lastSpace = cut.lastIndexOf(" ")
  return `${(lastSpace > limit * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`
}

/** Keeps text on one line and out of the way of Markdown table syntax */
function cell(text: string): string {
  return text.replace(/\s+/g, " ").replaceAll("|", "\\|").trim()
}

function percent(value: number): string {
  return `${Math.round(value * 100)}%`
}

export function formatDuration(seconds: number): string {
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest ? `${hours} h ${rest} min` : `${hours} h`
}

function formatRating(value: number): string {
  return `${parseFloat(value.toFixed(2))}/5`
}

function year(date: string | null): string | null {
  const match = date?.match(/^\d{4}/)
  return match ? match[0] : null
}

function localDay(iso: string | null, timeZone: string): string | null {
  if (!iso) return null
  const time = Date.parse(iso)
  return Number.isNaN(time) ? null : localParts(time, null, timeZone).date
}

function seriesText(book: ExportBook): string | null {
  const series = book.series[0]
  if (!series) return null
  return series.position == null
    ? series.name
    : `${series.name} #${parseFloat(series.position.toFixed(2))}`
}

function authorsText(book: ExportBook): string {
  return book.authors.length ? book.authors.join(", ") : "Unknown author"
}

function titleText(book: ExportBook): string {
  return book.subtitle ? `${book.title}: ${book.subtitle}` : book.title
}

export function formatsText(book: ExportBook): string {
  const parts: string[] = []
  if (book.hasEbook) parts.push("ebook")
  for (const audio of book.audio) {
    const kind =
      audio.kind === "tts"
        ? "text-to-speech audiobook"
        : audio.kind === "narrated"
          ? "narrated audiobook"
          : "audiobook"
    const duration = audio.duration ? `, ${formatDuration(audio.duration)}` : ""
    parts.push(`${kind}${duration}`)
  }
  if (book.readAlong) parts.push("read-along")
  return parts.length ? parts.join(" + ") : "no files"
}

function statusName(book: ExportBook): string | null {
  return book.status?.name ?? null
}

function statusLabel(status: { name: string; label: string | null }): string {
  return status.label ?? status.name
}

function byAuthorSeriesTitle(a: ExportBook, b: ExportBook): number {
  return (
    (a.authorSort ?? authorsText(a)).localeCompare(
      b.authorSort ?? authorsText(b),
    ) ||
    (a.series[0]?.name ?? "").localeCompare(b.series[0]?.name ?? "") ||
    (a.series[0]?.position ?? 0) - (b.series[0]?.position ?? 0) ||
    a.title.localeCompare(b.title)
  )
}

function bySinceDesc(a: ExportBook, b: ExportBook): number {
  return (
    (b.status?.since ?? "").localeCompare(a.status?.since ?? "") ||
    a.title.localeCompare(b.title)
  )
}

function table(headers: string[], rows: string[][]): string[] {
  return [
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.map((value) => cell(value)).join(" | ")} |`),
  ]
}

function countAuthors(books: ExportBook[]): [string, number][] {
  const counts = new Map<string, number>()
  for (const book of books) {
    for (const author of book.authors) {
      counts.set(author, (counts.get(author) ?? 0) + 1)
    }
  }
  return [...counts.entries()].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  )
}

function monthTotals(stats: StatsSummary) {
  const months = new Map<string, { read: number; listen: number }>()
  for (const dayStats of stats.days) {
    const month = dayStats.date.slice(0, 7)
    const entry = months.get(month) ?? { read: 0, listen: 0 }
    entry.read += dayStats.readSeconds
    entry.listen += dayStats.listenSeconds
    months.set(month, entry)
  }
  return [...months.entries()].sort((a, b) => b[0].localeCompare(a[0]))
}

const WEEKDAYS = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
]

function quoteBlock(text: string): string[] {
  return text
    .trim()
    .split(/\r?\n/)
    .map((line) => (line.trim() ? `> ${line.trim()}` : ">"))
}

export function buildLlmExportMarkdown(data: LlmExportData): string {
  const { books, annotations, stats } = data
  const byUuid = new Map(books.map((book) => [book.uuid, book]))
  const timeByBook = new Map(
    (stats?.books ?? []).map((bookStats) => [bookStats.bookUuid, bookStats]),
  )

  const read = books.filter((book) => statusName(book) === STATUS_READ)
  const reading = books.filter((book) => statusName(book) === STATUS_READING)
  const toRead = books.filter((book) => statusName(book) === STATUS_TO_READ)
  const otherStatuses = books.filter(
    (book) =>
      book.status &&
      ![STATUS_READ, STATUS_READING, STATUS_TO_READ].includes(book.status.name),
  )
  const rated = books.filter(
    (book) =>
      book.rating != null || book.review?.trim() || book.ratingDimensions,
  )
  const notes = annotations.filter(
    (annotation) =>
      annotation.kind !== "bookmark" &&
      (annotation.quote?.trim() || annotation.note?.trim()),
  )
  const bookmarkCount = annotations.length - notes.length
  const dimensionsUsed = [
    ...new Set(
      rated.flatMap((book) => Object.keys(book.ratingDimensions ?? {})),
    ),
  ].map((id) => data.ratingDimensionLabels[id] ?? id)

  const lines: string[] = []
  const day = (iso: string | null) => localDay(iso, data.timeZone)
  const generated = day(data.generatedAt.toISOString())

  lines.push(
    "# Reading profile for book recommendations",
    "",
    `Exported from a personal Storyteller library on ${generated} (dates in ${data.timeZone}). It describes one reader: what they have read and how they rated it, what they are reading now, their to-read list, the highlights and notes they kept, how much time they spend reading and listening, and every book already in their library.`,
    "",
    "## Notes for the assistant",
    "",
    "- The reader wants book recommendations. Base them on the ratings, reviews, highlights and finished books below, and say briefly why each one fits.",
    "- Every book in the Library section is already owned. When asked what to read next, consider the unread ones there first. When suggesting books to get, don't suggest any that appear in this file.",
    `- Ratings are the reader's own, from 0 to 5.${dimensionsUsed.length ? ` Some books also have scores from 0 to 5 on ${dimensionsUsed.join(", ")}.` : ""}`,
    "- Statuses are set by the reader. A book with no status may still have been read elsewhere; progress shows how far their devices got in it.",
    '- Formats: "narrated audiobook" is read by a human, "text-to-speech audiobook" was generated by a computer voice, and "read-along" means the text and audio are synced so the reader can switch between reading and listening.',
    "- Reading and listening time is measured by the reader's devices. Listening includes read-along.",
    "",
  )

  // Summary
  const ebooks = books.filter((book) => book.hasEbook).length
  const audiobooks = books.filter((book) => book.audio.length > 0).length
  const readAlongs = books.filter((book) => book.readAlong).length
  lines.push(
    "## Summary",
    "",
    `- Library: ${books.length} books (${ebooks} with an ebook, ${audiobooks} with an audiobook, ${readAlongs} read-along)`,
    `- Read: ${read.length} · Reading: ${reading.length} · To read: ${toRead.length}${otherStatuses.length ? ` · Other statuses: ${otherStatuses.length}` : ""} · No status: ${books.length - read.length - reading.length - toRead.length - otherStatuses.length}`,
    `- Rated or reviewed: ${rated.length} · Highlights and notes: ${notes.length}`,
  )
  if (stats && stats.allTime.sessions > 0) {
    const firstDay = stats.days[0]?.date
    lines.push(
      `- Time spent: ${formatDuration(stats.allTime.readSeconds)} reading and ${formatDuration(stats.allTime.listenSeconds)} listening, on ${stats.allTime.days} days${firstDay ? ` since ${firstDay}` : ""}`,
    )
  }
  const favouriteAuthors = countAuthors(read)
    .filter(([, count]) => count > 1)
    .slice(0, 10)
  if (favouriteAuthors.length) {
    lines.push(
      `- Most read authors: ${favouriteAuthors.map(([name, count]) => `${name} (${count})`).join(", ")}`,
    )
  }
  lines.push("")

  // Currently reading
  lines.push("## Currently reading", "")
  if (reading.length === 0) {
    lines.push("None.", "")
  } else {
    lines.push(
      ...table(
        [
          "Title",
          "Author",
          "Series",
          "Progress",
          "Formats",
          "Started",
          "Last read",
        ],
        reading
          .toSorted(bySinceDesc)
          .map((book) => [
            titleText(book),
            authorsText(book),
            seriesText(book) ?? "",
            book.progress == null ? "" : percent(book.progress),
            formatsText(book),
            day(book.status?.since ?? null) ?? "",
            day(book.lastPositionDate) ?? "",
          ]),
      ),
      "",
    )
  }

  // Read
  lines.push("## Read", "")
  if (read.length === 0) {
    lines.push("None marked as read yet.", "")
  } else {
    lines.push(
      "Most recently finished first. The date is when the book was marked as read.",
      "",
      ...table(
        ["Title", "Author", "Series", "Rating", "Finished", "Time spent"],
        read.toSorted(bySinceDesc).map((book) => {
          const time = timeByBook.get(book.uuid)
          return [
            titleText(book),
            authorsText(book),
            seriesText(book) ?? "",
            book.rating == null ? "" : formatRating(book.rating),
            day(book.status?.since ?? null) ?? "",
            time ? formatDuration(time.totalSeconds) : "",
          ]
        }),
      ),
      "",
    )
  }

  // To read
  lines.push("## To read", "")
  if (toRead.length === 0) {
    lines.push("Empty.", "")
  } else {
    lines.push(
      ...table(
        ["Title", "Author", "Series", "Formats", "Added to list"],
        toRead
          .toSorted(bySinceDesc)
          .map((book) => [
            titleText(book),
            authorsText(book),
            seriesText(book) ?? "",
            formatsText(book),
            day(book.status?.since ?? null) ?? "",
          ]),
      ),
      "",
    )
  }

  if (otherStatuses.length) {
    lines.push(
      "## Other statuses",
      "",
      ...table(
        ["Title", "Author", "Status", "Progress", "Since"],
        otherStatuses
          .toSorted(bySinceDesc)
          .map((book) => [
            titleText(book),
            authorsText(book),
            book.status ? statusLabel(book.status) : "",
            book.progress == null ? "" : percent(book.progress),
            day(book.status?.since ?? null) ?? "",
          ]),
      ),
      "",
    )
  }

  // Ratings and reviews
  lines.push("## Ratings and reviews", "")
  if (rated.length === 0) {
    lines.push("No ratings yet.", "")
  } else {
    const ratedSorted = rated.toSorted(
      (a, b) =>
        (b.rating ?? -1) - (a.rating ?? -1) || a.title.localeCompare(b.title),
    )
    for (const book of ratedSorted) {
      const parts = [`**${titleText(book)}** by ${authorsText(book)}`]
      if (book.rating != null) parts.push(formatRating(book.rating))
      lines.push(`- ${parts.join(": ")}`)
      if (book.ratingDimensions && Object.keys(book.ratingDimensions).length) {
        const scores = Object.entries(book.ratingDimensions).map(
          ([id, score]) => `${data.ratingDimensionLabels[id] ?? id} ${score}`,
        )
        lines.push(`  - Scores: ${scores.join(", ")}`)
      }
      if (book.review?.trim()) {
        lines.push(
          `  - Review: ${truncate(book.review.replace(/\s+/g, " ").trim(), REVIEW_LIMIT)}`,
        )
      }
    }
    lines.push("")
  }

  // Highlights and notes
  lines.push("## Highlights and notes", "")
  if (notes.length === 0) {
    lines.push("None yet.", "")
  } else {
    if (bookmarkCount > 0) {
      lines.push(`Bookmarks without text (${bookmarkCount}) are left out.`, "")
    }
    const grouped = new Map<string, ExportAnnotation[]>()
    for (const annotation of notes) {
      const list = grouped.get(annotation.book) ?? []
      list.push(annotation)
      grouped.set(annotation.book, list)
    }
    const groups = [...grouped.entries()].sort((a, b) =>
      (byUuid.get(a[0])?.title ?? "").localeCompare(
        byUuid.get(b[0])?.title ?? "",
      ),
    )
    for (const [bookUuid, list] of groups) {
      const book = byUuid.get(bookUuid)
      lines.push(
        `### ${book ? `${titleText(book)} by ${authorsText(book)}` : "Unknown book"}`,
        "",
      )
      const sorted = list.toSorted(
        (a, b) =>
          (a.progression ?? 2) - (b.progression ?? 2) ||
          a.created.localeCompare(b.created),
      )
      for (const annotation of sorted) {
        if (annotation.quote?.trim()) {
          lines.push(
            ...quoteBlock(truncate(annotation.quote.trim(), QUOTE_LIMIT)),
          )
        }
        if (annotation.note?.trim()) {
          if (annotation.quote?.trim()) lines.push("")
          lines.push(`Reader's note: ${annotation.note.trim()}`)
        }
        lines.push("")
      }
    }
  }

  // Reading habits
  if (stats && stats.allTime.sessions > 0) {
    lines.push("## Reading and listening habits", "")
    const average = stats.allTime.days
      ? stats.allTime.totalSeconds / stats.allTime.days
      : 0
    lines.push(
      `- Average on a day with reading or listening: ${formatDuration(average)}`,
      `- Current streak: ${stats.streak.current} days · Longest streak: ${stats.streak.longest} days`,
    )
    const formatSeconds = new Map<string, number>()
    for (const bookStats of stats.books) {
      for (const [format, seconds] of Object.entries(bookStats.formats)) {
        formatSeconds.set(format, (formatSeconds.get(format) ?? 0) + seconds)
      }
    }
    const formatNames: Record<string, string> = {
      ebook: "ebook",
      audiobook: "audiobook",
      readaloud: "read-along",
    }
    if (formatSeconds.size) {
      lines.push(
        `- By format: ${[...formatSeconds.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(
            ([format, seconds]) =>
              `${formatNames[format] ?? format} ${formatDuration(seconds)}`,
          )
          .join(", ")}`,
      )
    }
    const busiestWeekday = stats.weekdays.indexOf(Math.max(...stats.weekdays))
    const busiestHour = stats.hours.indexOf(Math.max(...stats.hours))
    if (busiestWeekday >= 0 && busiestHour >= 0) {
      lines.push(
        `- Busiest day: ${WEEKDAYS[busiestWeekday]} · Busiest hour: ${String(busiestHour).padStart(2, "0")}:00`,
      )
    }
    lines.push("")

    const months = monthTotals(stats).slice(0, 12)
    if (months.length) {
      lines.push(
        "Time per month, last 12 months with activity:",
        "",
        ...table(
          ["Month", "Reading", "Listening"],
          months.map(([month, totals]) => [
            month,
            formatDuration(totals.read),
            formatDuration(totals.listen),
          ]),
        ),
        "",
      )
    }

    const topBooks = stats.books
      .toSorted((a, b) => b.totalSeconds - a.totalSeconds)
      .slice(0, 15)
    if (topBooks.length) {
      lines.push(
        "Books with the most time spent:",
        "",
        ...table(
          ["Title", "Reading", "Listening", "Last session"],
          topBooks.map((bookStats) => {
            const book = byUuid.get(bookStats.bookUuid)
            return [
              book ? titleText(book) : (bookStats.title ?? "Unknown book"),
              formatDuration(bookStats.readSeconds),
              formatDuration(bookStats.listenSeconds),
              bookStats.lastDate,
            ]
          }),
        ),
        "",
      )
    }
  }

  // Library
  lines.push(
    "## Library",
    "",
    "Every book in the library, by author's last name. Each entry gives the series, publication year, language, length, the files available, tags and collections, the reader's status and rating, ratings from other sites, and a short description.",
    "",
  )
  if (books.length === 0) lines.push("The library is empty.", "")
  for (const book of books.toSorted(byAuthorSeriesTitle)) {
    lines.push(`### ${titleText(book)} by ${authorsText(book)}`)
    const facts: string[] = []
    const series = seriesText(book)
    if (series) facts.push(`Series: ${series}`)
    const published = year(book.publicationDate)
    if (published) facts.push(`Published ${published}`)
    if (book.language) facts.push(`Language: ${book.language}`)
    if (book.pageCount) facts.push(`${book.pageCount} pages`)
    if (facts.length) lines.push(`- ${facts.join(" · ")}`)
    lines.push(`- Formats: ${formatsText(book)}`)
    if (book.narrators.length) {
      lines.push(`- Narrated by ${book.narrators.join(", ")}`)
    }
    if (book.tags.length) lines.push(`- Tags: ${book.tags.join(", ")}`)
    if (book.collections.length) {
      lines.push(`- Collections: ${book.collections.join(", ")}`)
    }
    const mine: string[] = [
      `Status: ${book.status ? statusLabel(book.status) : "none"}`,
    ]
    if (book.progress != null && book.progress > 0) {
      mine.push(`progress ${percent(book.progress)}`)
    }
    if (book.rating != null) mine.push(`rated ${formatRating(book.rating)}`)
    lines.push(`- ${mine.join(" · ")}`)
    if (book.communityRatings.length) {
      lines.push(
        `- Other sites: ${book.communityRatings
          .map(
            (rating) =>
              `${rating.source} ${parseFloat(rating.rating.toFixed(2))}${rating.max ? `/${rating.max}` : ""}`,
          )
          .join(", ")}`,
      )
    }
    if (book.description) {
      const description = truncate(
        plainText(book.description),
        DESCRIPTION_LIMIT,
      )
      if (description) lines.push(`- About: ${description}`)
    }
    lines.push("")
  }

  return lines.join("\n").trimEnd() + "\n"
}
