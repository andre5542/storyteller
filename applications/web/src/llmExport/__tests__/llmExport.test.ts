import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { setupTestDb, type TestDbContext } from "@/__tests__/harness/testDb"
import { upsertAnnotations } from "@/database/annotations"
import { upsertReadingSessions } from "@/database/readingSessions"
import { setUserSetting } from "@/database/userSettings"
import { getLlmExportData } from "@/llmExport/gather"
import {
  buildLlmExportMarkdown,
  type ExportBook,
  plainText,
  truncate,
} from "@/llmExport/markdown"
import { AnnotationInputSchema } from "@/schemas/v3/annotations"
import { ReadingSessionInputSchema } from "@/schemas/v3/readingSessions"
import { type UUID } from "@/uuid"

let ctx!: TestDbContext
let userId!: UUID
let otherUserId!: UUID

const NOW = new Date("2026-12-21T15:00:00.000Z")
const TIME_ZONE = "America/Toronto"
const KINDLE = {
  id: "https://storyteller.example/device/kindle",
  name: "Kindle",
}
const PHONE = { id: "https://storyteller.example/device/phone", name: "Phone" }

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

/** "J. R. R. Tolkien" files as "Tolkien, J. R. R." */
function fileAs(name: string) {
  const parts = name.split(" ")
  const last = parts.pop() ?? name
  return parts.length ? `${last}, ${parts.join(" ")}` : last
}

async function creator(name: string) {
  const existing = await ctx.db
    .selectFrom("creator")
    .select("uuid")
    .where("name", "=", name)
    .executeTakeFirst()
  if (existing) return existing.uuid
  const { uuid } = await ctx.db
    .insertInto("creator")
    .values({ name, fileAs: fileAs(name) })
    .returning("uuid")
    .executeTakeFirstOrThrow()
  return uuid
}

async function createBook(book: {
  title: string
  author: string
  narrator?: string
  series?: [string, number]
  publicationDate?: string
  language?: string
  pageCount?: number
  description?: string
  tags?: string[]
  ebook?: boolean
  audio?: { kind: "narrated" | "tts"; duration: number }
  readAlong?: boolean
}) {
  const { uuid } = await ctx.db
    .insertInto("book")
    .values({
      title: book.title,
      assetDir: book.title.toLowerCase().replace(/\W+/g, "-"),
      publicationDate: book.publicationDate ?? null,
      language: book.language ?? "en",
      pageCount: book.pageCount ?? null,
      description: book.description ?? null,
    })
    .returning("uuid")
    .executeTakeFirstOrThrow()
  await ctx.db
    .insertInto("bookToCreator")
    .values({
      bookUuid: uuid,
      creatorUuid: await creator(book.author),
      role: "aut",
    })
    .execute()
  if (book.narrator) {
    await ctx.db
      .insertInto("bookToCreator")
      .values({
        bookUuid: uuid,
        creatorUuid: await creator(book.narrator),
        role: "nrt",
      })
      .execute()
  }
  if (book.series) {
    const [name, position] = book.series
    let series = await ctx.db
      .selectFrom("series")
      .select("uuid")
      .where("name", "=", name)
      .executeTakeFirst()
    series ??= await ctx.db
      .insertInto("series")
      .values({ name })
      .returning("uuid")
      .executeTakeFirstOrThrow()
    await ctx.db
      .insertInto("bookToSeries")
      .values({ bookUuid: uuid, seriesUuid: series.uuid, position })
      .execute()
  }
  for (const tagName of book.tags ?? []) {
    let tag = await ctx.db
      .selectFrom("tag")
      .select("uuid")
      .where("name", "=", tagName)
      .executeTakeFirst()
    tag ??= await ctx.db
      .insertInto("tag")
      .values({ name: tagName })
      .returning("uuid")
      .executeTakeFirstOrThrow()
    await ctx.db
      .insertInto("bookToTag")
      .values({ bookUuid: uuid, tagUuid: tag.uuid })
      .execute()
  }
  if (book.ebook !== false) {
    await ctx.db
      .insertInto("ebook")
      .values({ bookUuid: uuid, filepath: `/library/private/${uuid}.epub` })
      .execute()
  }
  if (book.audio) {
    await ctx.db
      .insertInto("audiobook")
      .values({
        bookUuid: uuid,
        filepath: `/library/private/${uuid}.m4b`,
        duration: book.audio.duration,
      })
      .execute()
    await ctx.db
      .insertInto("audiobookPrimaryInfo")
      .values({ bookUuid: uuid, kind: book.audio.kind, label: null })
      .execute()
  }
  if (book.readAlong) {
    await ctx.db
      .insertInto("readaloud")
      .values({
        bookUuid: uuid,
        filepath: `/library/private/${uuid}-readaloud.epub`,
        status: "ALIGNED",
        currentStage: "SYNC_CHAPTERS",
      })
      .execute()
  }
  return uuid
}

async function setStatus(
  user: UUID,
  bookUuid: UUID,
  name: string,
  updatedAt: string,
) {
  const status = await ctx.db
    .selectFrom("status")
    .select("uuid")
    .where("name", "=", name)
    .executeTakeFirstOrThrow()
  await ctx.db
    .insertInto("bookToStatus")
    .values({ bookUuid, statusUuid: status.uuid, userId: user, updatedAt })
    .execute()
}

async function rate(
  user: UUID,
  bookUuid: UUID,
  rating: number,
  review: string | null = null,
  dimensions: Record<string, number> | null = null,
) {
  await ctx.db
    .insertInto("userBookRating")
    .values({
      userId: user,
      bookUuid,
      rating,
      review,
      dimensions: dimensions ? JSON.stringify(dimensions) : null,
    })
    .execute()
}

async function setProgress(
  user: UUID,
  bookUuid: UUID,
  progression: number,
  modified: string,
) {
  await ctx.db
    .insertInto("progression")
    .values({
      userId: user,
      bookUuid,
      format: "ebook",
      modified: new Date(modified),
      deviceId: KINDLE.id,
      deviceName: KINDLE.name,
      progression,
    })
    .execute()
}

let counter = 0
function uuid() {
  counter++
  return `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`
}

const books: Record<string, UUID> = {}

beforeEach(async () => {
  counter = 0
  ctx = setupTestDb()
  userId = await createUser("reader")
  otherUserId = await createUser("other")

  books["fellowship"] = await createBook({
    title: "The Fellowship of the Ring",
    author: "J. R. R. Tolkien",
    narrator: "Andy Serkis",
    series: ["The Lord of the Rings", 1],
    publicationDate: "1954-07-29",
    pageCount: 423,
    description:
      "<p>In a sleepy village in the Shire, a young hobbit is entrusted with an immense task: he must make a perilous journey to destroy the One Ring.</p>",
    tags: ["Fantasy", "Classic"],
    audio: { kind: "narrated", duration: 19.5 * 3600 },
    readAlong: true,
  })
  books["towers"] = await createBook({
    title: "The Two Towers",
    author: "J. R. R. Tolkien",
    series: ["The Lord of the Rings", 2],
    publicationDate: "1954-11-11",
    pageCount: 352,
    tags: ["Fantasy", "Classic"],
    audio: { kind: "tts", duration: 13 * 3600 + 20 * 60 },
    readAlong: true,
  })
  books["dune"] = await createBook({
    title: "Dune",
    author: "Frank Herbert",
    series: ["Dune", 1],
    publicationDate: "1965-08-01",
    pageCount: 617,
    description:
      "Set on the desert planet Arrakis, Dune is the story of Paul Atreides, heir to a noble family tasked with ruling an inhospitable world where the only thing of value is the spice melange.",
    tags: ["Science fiction"],
  })
  books["vingt"] = await createBook({
    title: "Vingt mille lieues sous les mers",
    author: "Jules Verne",
    publicationDate: "1870",
    language: "fr",
    description: "Le capitaine Nemo et son sous-marin, le Nautilus.",
    tags: ["Aventure"],
  })
  books["piranesi"] = await createBook({
    title: "Piranesi",
    author: "Susanna Clarke",
    publicationDate: "2020-09-15",
    pageCount: 272,
    tags: ["Fantasy"],
    audio: { kind: "narrated", duration: 6 * 3600 + 15 * 60 },
  })
  books["hidden"] = await createBook({
    title: "Someone else's private book",
    author: "Hidden Author",
  })

  // A private collection the reader isn't in hides its books from them
  const collection = await ctx.db
    .insertInto("collection")
    .values({ name: "Other's shelf", public: false })
    .returning("uuid")
    .executeTakeFirstOrThrow()
  await ctx.db
    .insertInto("collectionToUser")
    .values({ collectionUuid: collection.uuid, userId: otherUserId })
    .execute()
  await ctx.db
    .insertInto("bookToCollection")
    .values({ bookUuid: books["hidden"], collectionUuid: collection.uuid })
    .execute()

  await setStatus(userId, books["fellowship"], "Read", "2026-11-02 18:30:00")
  await setStatus(userId, books["dune"], "Read", "2026-06-14 02:00:00")
  await setStatus(userId, books["towers"], "Reading", "2026-11-03 12:00:00")
  await setStatus(userId, books["piranesi"], "To read", "2026-12-01 12:00:00")
  // The other user's statuses and ratings stay out of the reader's file
  await setStatus(otherUserId, books["vingt"], "Read", "2026-10-01 12:00:00")

  await rate(
    userId,
    books["fellowship"],
    5,
    "Slow first half, but the Moria chapters are unforgettable.",
    { plot: 5, prose: 4 },
  )
  await rate(userId, books["dune"], 3.5, "Great world, cold characters.")
  await rate(otherUserId, books["vingt"], 1, "OTHER USER REVIEW")

  await setProgress(userId, books["towers"], 0.42, "2026-12-20T02:10:00Z")
  await setProgress(userId, books["fellowship"], 1, "2026-11-02T18:00:00Z")

  const source = await ctx.db
    .insertInto("externalSource")
    .values({ name: "Hardcover", kind: "hardcover", ratingMax: 5 })
    .returning("uuid")
    .executeTakeFirstOrThrow()
  const type = await ctx.db
    .insertInto("identifierType")
    .values({ name: "Hardcover slug", kind: "hardcover-book-slug" })
    .returning("uuid")
    .executeTakeFirstOrThrow()
  const identifier = await ctx.db
    .insertInto("identifier")
    .values({
      bookUuid: books["piranesi"],
      identifierTypeUuid: type.uuid,
      value: "piranesi",
    })
    .returning("uuid")
    .executeTakeFirstOrThrow()
  await ctx.db
    .insertInto("externalData")
    .values({
      externalSourceUuid: source.uuid,
      identifierUuid: identifier.uuid,
      rating: 4.21,
    })
    .execute()

  const annotation = (overrides: Record<string, unknown>) =>
    AnnotationInputSchema.parse({
      uuid: uuid(),
      book: books["fellowship"],
      kind: "highlight",
      created: "2026-10-20T01:00:00.000Z",
      modified: "2026-10-20T01:00:00.000Z",
      device: KINDLE,
      chapter: "The Shadow of the Past",
      progression: 0.12,
      references: {
        start: ["OEBPS/Text/chapter2.xhtml#char=0"],
        end: ["OEBPS/Text/chapter2.xhtml#char=40"],
      },
      ...overrides,
    })
  await upsertAnnotations(userId, [
    annotation({
      quote:
        "All we have to decide is what to do with the time that is given us.",
      note: "The line I keep coming back to.",
    }),
    annotation({
      kind: "bookmark",
      quote: null,
      progression: 0.3,
    }),
    annotation({
      book: books["dune"],
      quote: "Fear is the mind-killer.",
      chapter: "Book One",
      progression: 0.02,
    }),
  ])
  await upsertAnnotations(otherUserId, [
    annotation({ quote: "OTHER USER HIGHLIGHT" }),
  ])

  const session = (overrides: Record<string, unknown>) =>
    ReadingSessionInputSchema.parse({
      uuid: uuid(),
      book: books["towers"],
      kind: "read",
      device: KINDLE,
      started: "2026-12-19T23:00:00.000Z",
      ended: "2026-12-20T00:00:00.000Z",
      seconds: 50 * 60,
      utcOffset: -300,
      startProgression: 0.3,
      endProgression: 0.42,
      ...overrides,
    })
  await upsertReadingSessions(userId, [
    session({}),
    session({
      kind: "listen",
      device: PHONE,
      format: "readaloud",
      started: "2026-12-18T12:00:00.000Z",
      ended: "2026-12-18T13:00:00.000Z",
      seconds: 60 * 60,
    }),
    session({
      book: books["fellowship"],
      started: "2026-11-01T23:00:00.000Z",
      ended: "2026-11-02T01:00:00.000Z",
      seconds: 2 * 3600,
    }),
  ])
  await upsertReadingSessions(otherUserId, [
    session({
      started: "2026-12-10T12:00:00.000Z",
      ended: "2026-12-10T22:00:00.000Z",
      seconds: 10 * 3600,
    }),
  ])

  await setUserSetting(userId, "kindleAddresses", [
    { name: "", email: "secret-kindle@kindle.com", default: true },
  ])
})

afterEach(() => {
  ctx[Symbol.dispose]()
})

async function exportFor(user: UUID) {
  const data = await getLlmExportData(user, { now: NOW, timeZone: TIME_ZONE })
  return { data, markdown: buildLlmExportMarkdown(data) }
}

describe("LLM export", () => {
  it("matches the sample export in docs", async () => {
    const { markdown } = await exportFor(userId)
    await expect(markdown).toMatchFileSnapshot(
      "../../../../../docs/samples/reading-profile-sample.md",
    )
  })

  it("lists the reader's statuses, ratings, highlights and time", async () => {
    const { markdown } = await exportFor(userId)

    expect(markdown).toContain("## Currently reading")
    expect(markdown).toMatch(
      /\| The Two Towers \| J\. R\. R\. Tolkien \| The Lord of the Rings #2 \| 42% \|/,
    )
    expect(markdown).toMatch(
      /\| The Fellowship of the Ring \| .* \| 5\/5 \| 2026-11-02 \|/,
    )
    expect(markdown).toContain("Scores: Plot 5, Prose 4")
    expect(markdown).toContain("Slow first half")
    expect(markdown).toContain(
      "> All we have to decide is what to do with the time that is given us.",
    )
    expect(markdown).toContain("Reader's note: The line I keep coming back to.")
    expect(markdown).toContain("Bookmarks without text (1) are left out.")
    expect(markdown).toContain("narrated audiobook, 19 h 30 min")
    expect(markdown).toContain("text-to-speech audiobook, 13 h 20 min")
    expect(markdown).toContain("Other sites: Hardcover 4.21/5")
    expect(markdown).toContain("- About: In a sleepy village in the Shire")
    expect(markdown).toContain("Status: To read")
  })

  it("leaves out other users, hidden books and private details", async () => {
    const { data, markdown } = await exportFor(userId)

    expect(data.books.map((book) => book.title)).not.toContain(
      "Someone else's private book",
    )
    expect(markdown).not.toContain("OTHER USER")
    expect(markdown).not.toContain("@example.com")
    expect(markdown).not.toContain("secret-kindle")
    expect(markdown).not.toContain("/library/private")
    expect(markdown).not.toContain("storyteller.example/device")
    expect(markdown).not.toContain("Kindle")
    // The other user's ten hours don't count toward the reader's time
    expect(markdown).toContain("1 h listening")
    expect(
      data.books.find((book) => book.title.startsWith("Vingt"))?.status,
    ).toBe(null)
  })

  it("gives the other user their own file", async () => {
    const { markdown } = await exportFor(otherUserId)
    expect(markdown).toContain("OTHER USER REVIEW")
    expect(markdown).toContain("Someone else's private book")
    expect(markdown).not.toContain("Moria chapters")
  })
})

describe("text helpers", () => {
  it("turns description HTML into plain text", () => {
    expect(plainText("<p>One &amp; two</p><p>three&nbsp;four&#33;</p>")).toBe(
      "One & two three four!",
    )
  })

  it("cuts long text at a word", () => {
    expect(truncate("one two three four five", 16)).toBe("one two three…")
    expect(truncate("short", 12)).toBe("short")
  })

  it("keeps table cells on one line", () => {
    const book: ExportBook = {
      uuid: "b",
      title: "A | B\nC",
      subtitle: null,
      authors: ["X"],
      authorSort: null,
      narrators: [],
      series: [],
      publicationDate: null,
      language: null,
      pageCount: null,
      description: null,
      tags: [],
      collections: [],
      hasEbook: true,
      audio: [],
      readAlong: false,
      status: { name: "Reading", label: null, since: null },
      rating: null,
      ratingDimensions: null,
      review: null,
      communityRatings: [],
      progress: null,
      lastPositionDate: null,
      addedDate: null,
    }
    const markdown = buildLlmExportMarkdown({
      generatedAt: NOW,
      timeZone: "UTC",
      books: [book],
      annotations: [],
      stats: null,
      ratingDimensionLabels: {},
    })
    expect(markdown).toContain("| A \\| B C | X |")
  })
})
