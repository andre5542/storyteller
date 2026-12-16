import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { setupTestDb, type TestDbContext } from "@/__tests__/harness/testDb"
import {
  deleteAnnotation,
  getAnnotationChanges,
  getPendingAnnotations,
  listAnnotations,
  referenceKind,
  saveResolvedAnchors,
  upsertAnnotations,
} from "@/database/annotations"
import {
  type AnnotationInput,
  AnnotationInputSchema,
} from "@/schemas/v3/annotations"
import { type UUID } from "@/uuid"

let ctx!: TestDbContext
let userId!: UUID
let otherUserId!: UUID
let bookUuid!: UUID
let otherBookUuid!: UUID

const KINDLE = {
  id: "https://storyteller.example/device/kindle",
  name: "Kindle",
}
const X3 = { id: "https://storyteller.example/device/x3", name: "X3" }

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

async function createBook(title: string) {
  const { uuid } = await ctx.db
    .insertInto("book")
    .values({ title, assetDir: title.toLowerCase().replace(/\W+/g, "-") })
    .returning("uuid")
    .executeTakeFirstOrThrow()
  return uuid
}

let counter = 0

function highlight(overrides: Record<string, unknown> = {}): AnnotationInput {
  counter++
  return AnnotationInputSchema.parse({
    uuid: `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`,
    book: bookUuid,
    kind: "highlight",
    created: "2026-12-01T10:00:00.000Z",
    modified: "2026-12-01T10:00:00.000Z",
    device: KINDLE,
    quote: "Call me Ishmael.",
    chapter: "Loomings",
    color: "yellow",
    style: "lighten",
    progression: 0.01,
    references: {
      start: ["OEBPS/Text/chapter1.xhtml#char=0"],
      end: ["OEBPS/Text/chapter1.xhtml#char=16"],
    },
    ...overrides,
  })
}

beforeEach(async () => {
  counter = 0
  ctx = setupTestDb()
  userId = await createUser("reader")
  otherUserId = await createUser("other")
  bookUuid = await createBook("Moby-Dick")
  otherBookUuid = await createBook("Emma")
})

afterEach(() => {
  ctx[Symbol.dispose]()
})

describe("referenceKind", () => {
  it("names the kind of each reference", () => {
    expect(referenceKind("a.xhtml#char=3")).toBe("char")
    expect(referenceKind("a.xhtml#crengine(/body/DocFragment[2]/body/p)")).toBe(
      "crengine",
    )
    expect(referenceKind("a.xhtml#epubcfi(/6/4!/4/2)")).toBe("epubcfi")
    expect(referenceKind("a.xhtml#t=12.5")).toBe("media")
    expect(referenceKind("a.xhtml#p12")).toBe("anchor")
    expect(referenceKind("a.xhtml")).toBe("href")
  })
})

describe("AnnotationInputSchema", () => {
  it("needs the text of a highlight", () => {
    const result = AnnotationInputSchema.safeParse({
      ...highlight(),
      quote: null,
    })
    expect(result.success).toBe(false)
  })

  it("accepts a deletion without content", () => {
    const result = AnnotationInputSchema.safeParse({
      uuid: "00000000-0000-4000-8000-00000000abcd",
      book: bookUuid,
      kind: "highlight",
      created: "2026-12-01T10:00:00Z",
      modified: "2026-12-02T10:00:00Z",
      deleted: "2026-12-02T10:00:00Z",
      device: KINDLE,
    })
    expect(result.success).toBe(true)
  })

  it("lower-cases ids and treats empty text as missing", () => {
    const parsed = highlight({
      uuid: "ABCDEF00-0000-4000-8000-000000000001",
      note: "",
    })
    expect(parsed.uuid).toBe("abcdef00-0000-4000-8000-000000000001")
    expect(parsed.note).toBeNull()
  })
})

describe("upsertAnnotations", () => {
  it("creates annotations with the device's references", async () => {
    const input = highlight()
    const [result] = await upsertAnnotations(userId, [input])

    expect(result?.status).toBe("created")
    expect(result?.annotation).toMatchObject({
      uuid: input.uuid,
      book: bookUuid,
      kind: "highlight",
      format: "ebook",
      quote: "Call me Ishmael.",
      color: "yellow",
      style: "lighten",
      deleted: null,
      anchor: "pending",
      device: KINDLE,
      locations: {
        ebook: {
          start: ["OEBPS/Text/chapter1.xhtml#char=0"],
          end: ["OEBPS/Text/chapter1.xhtml#char=16"],
        },
      },
    })
    expect(result?.annotation?.revision).toBe(1)
  })

  it("keeps a Readium position apart from the references", async () => {
    const readium = {
      href: "OEBPS/Text/chapter1.xhtml",
      progression: 0.25,
      cssSelector: ":nth-child(2) > :nth-child(3)",
    }
    const [result] = await upsertAnnotations(userId, [
      highlight({ references: null, readium }),
    ])

    expect(result?.status).toBe("created")
    expect(result?.annotation?.readium).toEqual({ ebook: readium })
    expect(result?.annotation?.locations).toEqual({})
  })

  it("rejects books the user can't see without failing the rest", async () => {
    const results = await upsertAnnotations(userId, [
      highlight({ book: "99999999-9999-4999-8999-999999999999" }),
      highlight(),
    ])
    expect(results.map((r) => r.status)).toEqual(["rejected", "created"])
  })

  it("keeps the newer edit and ignores older ones", async () => {
    const input = highlight()
    await upsertAnnotations(userId, [input])

    const [newer] = await upsertAnnotations(userId, [
      { ...input, note: "Opening line", modified: "2026-12-02T10:00:00.000Z" },
    ])
    expect(newer?.status).toBe("updated")
    expect(newer?.annotation?.note).toBe("Opening line")

    const [older] = await upsertAnnotations(userId, [
      { ...input, note: "Stale", modified: "2026-12-01T12:00:00.000Z" },
    ])
    expect(older?.status).toBe("unchanged")
    expect(older?.annotation?.note).toBe("Opening line")
  })

  it("keeps the place it already found when only the note changes", async () => {
    const input = highlight()
    await upsertAnnotations(userId, [input])
    await saveResolvedAnchors(input.uuid, 1, {
      status: "exact",
      anchors: [
        {
          format: "readaloud",
          edge: "start",
          kind: "char",
          value: "OEBPS/Text/chapter1.xhtml#char=0",
        },
      ],
    })

    const [result] = await upsertAnnotations(userId, [
      { ...input, note: "Note", modified: "2026-12-02T10:00:00.000Z" },
    ])
    expect(result?.annotation?.anchor).toBe("exact")
    expect(result?.annotation?.locations.readaloud?.start).toEqual([
      "OEBPS/Text/chapter1.xhtml#char=0",
    ])
  })

  it("checks the place again when the highlighted text changes", async () => {
    const input = highlight()
    await upsertAnnotations(userId, [input])
    await saveResolvedAnchors(input.uuid, 1, { status: "exact", anchors: [] })

    const [result] = await upsertAnnotations(userId, [
      {
        ...input,
        quote: "Call me Ishmael. Some years ago",
        modified: "2026-12-02T10:00:00.000Z",
      },
    ])
    expect(result?.annotation?.anchor).toBe("pending")
  })

  it("lets a deletion win over any later edit", async () => {
    const input = highlight()
    await upsertAnnotations(userId, [input])

    const [deleted] = await upsertAnnotations(userId, [
      {
        ...input,
        deleted: "2026-12-02T10:00:00.000Z",
        modified: "2026-12-02T10:00:00.000Z",
        device: X3,
      },
    ])
    expect(deleted?.status).toBe("deleted")
    expect(deleted?.annotation).toMatchObject({
      deleted: "2026-12-02T10:00:00.000Z",
      quote: null,
      note: null,
      locations: {},
    })

    const [edit] = await upsertAnnotations(userId, [
      { ...input, note: "Too late", modified: "2026-12-03T10:00:00.000Z" },
    ])
    expect(edit?.status).toBe("deleted")
    expect(edit?.annotation?.note).toBeNull()
  })

  it("records a deletion for an annotation it never saw", async () => {
    const [result] = await upsertAnnotations(userId, [
      highlight({ deleted: "2026-12-02T10:00:00.000Z" }),
    ])
    expect(result?.status).toBe("deleted")
    expect(result?.annotation?.quote).toBeNull()
  })

  it("won't let another user take over an id", async () => {
    const input = highlight()
    await upsertAnnotations(userId, [input])
    const [result] = await upsertAnnotations(otherUserId, [
      { ...input, modified: "2026-12-05T10:00:00.000Z" },
    ])
    expect(result?.status).toBe("rejected")
  })

  it("won't move an annotation to another book", async () => {
    const input = highlight()
    await upsertAnnotations(userId, [input])
    const [result] = await upsertAnnotations(userId, [
      {
        ...input,
        book: otherBookUuid,
        modified: "2026-12-05T10:00:00.000Z",
      },
    ])
    expect(result?.status).toBe("rejected")
  })

  it("keeps two highlights of the same passage from two devices", async () => {
    await upsertAnnotations(userId, [highlight(), highlight({ device: X3 })])
    const { total } = await listAnnotations(userId, { limit: 10, offset: 0 })
    expect(total).toBe(2)
  })
})

describe("getAnnotationChanges", () => {
  it("pages through changes in order, deletions included", async () => {
    const a = highlight()
    const b = highlight({ quote: "Some years ago" })
    const c = highlight({ book: otherBookUuid, quote: "Emma Woodhouse" })
    await upsertAnnotations(userId, [a, b, c])
    await upsertAnnotations(userId, [
      { ...a, deleted: "2026-12-02T00:00:00.000Z" },
    ])

    const first = await getAnnotationChanges(userId, { since: 0, limit: 2 })
    expect(first.annotations.map((x) => x.uuid)).toEqual([b.uuid, c.uuid])
    expect(first.more).toBe(true)

    const second = await getAnnotationChanges(userId, {
      since: first.cursor,
      limit: 2,
    })
    expect(second.annotations.map((x) => [x.uuid, x.deleted])).toEqual([
      [a.uuid, "2026-12-02T00:00:00.000Z"],
    ])
    expect(second.more).toBe(false)

    const none = await getAnnotationChanges(userId, {
      since: second.cursor,
      limit: 2,
    })
    expect(none).toEqual({
      annotations: [],
      cursor: second.cursor,
      more: false,
    })
  })

  it("filters by book and never shows other users' annotations", async () => {
    await upsertAnnotations(userId, [
      highlight(),
      highlight({ book: otherBookUuid }),
    ])
    await upsertAnnotations(otherUserId, [highlight()])

    const changes = await getAnnotationChanges(userId, {
      since: 0,
      limit: 10,
      bookUuid: otherBookUuid,
    })
    expect(changes.annotations).toHaveLength(1)
    expect(changes.annotations[0]?.book).toBe(otherBookUuid)

    const mine = await getAnnotationChanges(userId, { since: 0, limit: 10 })
    expect(mine.annotations).toHaveLength(2)
  })

  it("reports an annotation again once the server has placed it", async () => {
    const input = highlight()
    await upsertAnnotations(userId, [input])
    const { cursor } = await getAnnotationChanges(userId, {
      since: 0,
      limit: 10,
    })

    const pending = await getPendingAnnotations()
    expect(pending.map((p) => p.row.uuid)).toEqual([input.uuid])

    const saved = await saveResolvedAnchors(input.uuid, 1, {
      status: "relocated",
      anchors: [
        {
          format: "ebook",
          edge: "start",
          kind: "char",
          value: "OEBPS/Text/chapter2.xhtml#char=5",
        },
        {
          format: "ebook",
          edge: "start",
          kind: "crengine",
          value:
            "OEBPS/Text/chapter2.xhtml#crengine(/body/DocFragment[3]/body/p/text().5)",
        },
      ],
      prefix: "before ",
      suffix: " after",
    })
    expect(saved).toBe(true)
    expect(await getPendingAnnotations()).toEqual([])

    const changes = await getAnnotationChanges(userId, {
      since: cursor,
      limit: 10,
    })
    expect(changes.annotations).toHaveLength(1)
    expect(changes.annotations[0]).toMatchObject({
      anchor: "relocated",
      prefix: "before ",
      suffix: " after",
      locations: {
        ebook: {
          start: [
            "OEBPS/Text/chapter2.xhtml#char=5",
            "OEBPS/Text/chapter2.xhtml#crengine(/body/DocFragment[3]/body/p/text().5)",
          ],
          end: ["OEBPS/Text/chapter1.xhtml#char=16"],
        },
      },
    })
  })

  it("doesn't save a placement for an annotation that changed meanwhile", async () => {
    const input = highlight()
    await upsertAnnotations(userId, [input])
    await upsertAnnotations(userId, [
      { ...input, quote: "Call me", modified: "2026-12-02T00:00:00.000Z" },
    ])
    expect(
      await saveResolvedAnchors(input.uuid, 1, {
        status: "exact",
        anchors: [],
      }),
    ).toBe(false)
  })
})

describe("listAnnotations", () => {
  it("lists live annotations across books with titles and filters", async () => {
    const note = highlight({
      kind: "note",
      note: "Remember this whale",
      quote: "the whale",
    })
    const bookmark = highlight({
      kind: "bookmark",
      book: otherBookUuid,
      quote: null,
      device: X3,
    })
    const gone = highlight()
    await upsertAnnotations(userId, [highlight(), note, bookmark, gone])
    await deleteAnnotation(userId, gone.uuid)

    const all = await listAnnotations(userId, {
      limit: 10,
      offset: 0,
      sort: "book",
    })
    expect(all.total).toBe(3)
    expect(all.annotations.map((a) => a.bookTitle)).toEqual([
      "Emma",
      "Moby-Dick",
      "Moby-Dick",
    ])

    const search = await listAnnotations(userId, {
      limit: 10,
      offset: 0,
      search: "whale",
    })
    expect(search.annotations.map((a) => a.uuid)).toEqual([note.uuid])

    const bookmarks = await listAnnotations(userId, {
      limit: 10,
      offset: 0,
      kinds: ["bookmark"],
    })
    expect(bookmarks.annotations.map((a) => a.uuid)).toEqual([bookmark.uuid])

    const fromX3 = await listAnnotations(userId, {
      limit: 10,
      offset: 0,
      deviceName: "X3",
    })
    expect(fromX3.total).toBe(1)

    const page = await listAnnotations(userId, { limit: 1, offset: 1 })
    expect(page.total).toBe(3)
    expect(page.annotations).toHaveLength(1)
  })

  it("escapes LIKE wildcards in searches", async () => {
    await upsertAnnotations(userId, [highlight({ quote: "100% sure" })])
    expect(
      (await listAnnotations(userId, { limit: 10, offset: 0, search: "0%" }))
        .total,
    ).toBe(1)
    expect(
      (await listAnnotations(userId, { limit: 10, offset: 0, search: "_" }))
        .total,
    ).toBe(0)
  })
})

describe("deleteAnnotation", () => {
  it("leaves a tombstone other devices will see", async () => {
    const input = highlight()
    await upsertAnnotations(userId, [input])
    expect(await deleteAnnotation(otherUserId, input.uuid)).toBe(false)
    expect(await deleteAnnotation(userId, input.uuid)).toBe(true)

    const { annotations } = await getAnnotationChanges(userId, {
      since: 1,
      limit: 10,
    })
    expect(annotations).toHaveLength(1)
    expect(annotations[0]?.deleted).not.toBeNull()
    expect(annotations[0]?.device.name).toBe("Web")
  })
})
