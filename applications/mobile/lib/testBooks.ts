/**
 * Synthetic books for the library tests. Only the fields the library code
 * reads are filled in; the rest of BookWithRelations is irrelevant here.
 */
import { type BookWithRelations } from "@/database/books"

type BookSpec = {
  uuid?: string
  title: string
  language?: string | null
  createdAt?: string
  authors?: { uuid: string; name: string; fileAs?: string }[]
  narrators?: { uuid: string; name: string; fileAs?: string }[]
  series?: {
    uuid: string
    name: string
    position?: number | null
    featured?: boolean
  }[]
  collections?: { uuid: string; name: string; description?: string | null }[]
  tags?: { uuid: string; name: string }[]
  status?: string | null
  timestamp?: number | null
  downloaded?: boolean
  /** Formats the book has; defaults to just an ebook */
  formats?: ("ebook" | "audiobook" | "readaloud" | "readaloud-unaligned")[]
}

let counter = 0

export function makeBook(book: BookSpec): BookWithRelations {
  counter++
  const formats = book.formats ?? ["ebook"]
  return {
    uuid: book.uuid ?? `book-${counter}`,
    title: book.title,
    language: book.language === undefined ? "en" : book.language,
    createdAt: book.createdAt ?? "2026-01-01T00:00:00.000Z",
    authors: (book.authors ?? []).map((a) => ({
      uuid: a.uuid,
      name: a.name,
      fileAs: a.fileAs ?? a.name,
      createdAt: "",
    })),
    narrators: (book.narrators ?? []).map((n) => ({
      uuid: n.uuid,
      name: n.name,
      fileAs: n.fileAs ?? n.name,
      createdAt: "",
    })),
    creators: [],
    series: (book.series ?? []).map((s, index) => ({
      uuid: s.uuid,
      name: s.name,
      position: s.position ?? null,
      featured: (s.featured ?? index === 0) ? "true" : "false",
      createdAt: "",
    })),
    collections: (book.collections ?? []).map((c) => ({
      uuid: c.uuid,
      name: c.name,
      description: c.description ?? null,
      public: "false",
      createdAt: "",
    })),
    tags: (book.tags ?? []).map((t) => ({ ...t, createdAt: "" })),
    status: book.status
      ? { uuid: book.status, name: book.status, createdAt: "", dirty: "false" }
      : null,
    position:
      book.timestamp == null
        ? null
        : { uuid: "p", locator: {}, timestamp: book.timestamp, createdAt: "" },
    ebook: formats.includes("ebook")
      ? {
          uuid: "e",
          downloadStatus: book.downloaded ? "DOWNLOADED" : "NONE",
          downloadProgress: 0,
          format: "ebook",
          createdAt: "",
        }
      : null,
    audiobook: formats.includes("audiobook")
      ? { uuid: "a", downloadStatus: "NONE", format: "audiobook" }
      : null,
    readaloud: formats.includes("readaloud")
      ? { uuid: "r", downloadStatus: "NONE", status: "ALIGNED" }
      : formats.includes("readaloud-unaligned")
        ? { uuid: "r", downloadStatus: "NONE", status: "QUEUED" }
        : null,
  } as unknown as BookWithRelations
}

const WORDS = [
  "the",
  "a",
  "dark",
  "river",
  "of",
  "stars",
  "queen",
  "last",
  "house",
  "war",
  "night",
  "Élan",
  "garden",
  "iron",
  "song",
  "city",
  "storm",
  "glass",
  "wolf",
  "der",
  "kingdom",
  "1984",
  "shadow",
  "light",
  "ocean",
  "crown",
  "fire",
  "Łódź",
  "война",
]

/** A deterministic library of `count` books spread over authors and series */
export function makeLibrary(count: number) {
  let seed = 42
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31
    return seed / 2 ** 31
  }
  const pick = <T>(items: readonly T[]) =>
    items[Math.floor(random() * items.length)]!

  const authors = Array.from({ length: Math.max(1, count / 8) }, (_, i) => ({
    uuid: `author-${i}`,
    name: `${pick(["Ann", "Ben", "Cleo", "Dev", "Émile", "Fay"])} ${pick(["Zed", "Young", "Ng", "Okafor", "Lee", "Abara"])}${i}`,
  }))
  const series = Array.from({ length: Math.max(1, count / 5) }, (_, i) => ({
    uuid: `series-${i}`,
    name: `${pick(WORDS)} ${pick(WORDS)} saga ${i}`,
  }))
  const collections = Array.from({ length: 40 }, (_, i) => ({
    uuid: `collection-${i}`,
    name: `Collection ${i}`,
  }))
  const statuses = [null, "To read", "Reading", "Read"] as const

  return Array.from({ length: count }, (_, i) =>
    makeBook({
      uuid: `lib-${i}`,
      title: Array.from({ length: 1 + Math.floor(random() * 4) }, () =>
        pick(WORDS),
      ).join(" "),
      createdAt: new Date(Date.UTC(2020, 0, 1) + i * 3_600_000).toISOString(),
      authors: [pick(authors)],
      narrators: random() < 0.5 ? [pick(authors)] : [],
      series:
        random() < 0.6
          ? [{ ...pick(series), position: 1 + Math.floor(random() * 10) }]
          : [],
      collections: random() < 0.5 ? [pick(collections), pick(collections)] : [],
      tags: random() < 0.3 ? [{ uuid: "tag-1", name: "Fantasy" }] : [],
      status: pick(statuses),
      timestamp: random() < 0.3 ? Math.floor(random() * 1e12) : null,
      downloaded: random() < 0.1,
    }),
  )
}
