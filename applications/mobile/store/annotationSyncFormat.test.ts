import { describe, expect, it } from "vitest"

import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"
import { type UUID } from "@/uuid"

import {
  type LocalBookmark,
  type LocalHighlight,
  type ServerAnnotation,
  type SyncContext,
  bookmarkPayload,
  deletionPayload,
  highlightPayload,
  locatorFor,
  planPull,
  sqliteTimeToIso,
  tintFor,
} from "./annotationSyncFormat"

const BOOK = "11111111-1111-4111-8111-111111111111" as UUID
const ONE = "00000000-0000-4000-8000-000000000001" as UUID
const TWO = "00000000-0000-4000-8000-000000000002" as UUID

const context: SyncContext = {
  bookUuid: BOOK,
  format: "readaloud",
  device: { id: "urn:uuid:device", name: "Storyteller app" },
}

const locator: ReadiumLocator = {
  href: "OEBPS/Text/chapter%201.xhtml",
  type: "application/xhtml+xml",
  title: "Loomings",
  locations: {
    progression: 0.25,
    totalProgression: 0.02,
    cssSelector: ":nth-child(2) > :nth-child(3)",
  },
  text: {
    before: "Some years ago, ",
    highlight: "never mind how long precisely",
    after: ", having little",
  },
}

const withoutText: ReadiumLocator = {
  href: locator.href,
  type: locator.type,
  title: "Loomings",
  locations: { progression: 0.25, totalProgression: 0.02 },
}

function localHighlight(
  overrides: Partial<LocalHighlight> = {},
): LocalHighlight {
  return {
    uuid: ONE,
    bookUuid: BOOK,
    color: "yellow",
    locator,
    dirty: "false",
    modifiedAt: "2026-12-15T10:00:00.000Z",
    note: null,
    style: null,
    createdAt: "2026-12-15 09:00:00",
    updatedAt: "2026-12-15 10:00:00",
    ...overrides,
  }
}

function localBookmark(overrides: Partial<LocalBookmark> = {}): LocalBookmark {
  return {
    uuid: TWO,
    bookUuid: BOOK,
    locator: withoutText,
    dirty: "false",
    modifiedAt: "2026-12-15T10:00:00.000Z",
    note: null,
    createdAt: "2026-12-15 09:00:00",
    updatedAt: "2026-12-15 10:00:00",
    ...overrides,
  }
}

function serverAnnotation(
  overrides: Partial<ServerAnnotation> = {},
): ServerAnnotation {
  return {
    uuid: ONE,
    book: BOOK,
    kind: "highlight",
    format: "ebook",
    created: "2026-12-15T09:00:00.000Z",
    modified: "2026-12-15T11:00:00.000Z",
    deleted: null,
    device: { id: "urn:uuid:kobo", name: "KOReader" },
    progression: 0.02,
    chapter: "Loomings",
    quote: "never mind how long precisely",
    prefix: "Some years ago, ",
    suffix: ", having little",
    note: null,
    color: "orange",
    style: "underscore",
    anchor: "exact",
    readium: {
      ebook: {
        href: "OEBPS/Text/chapter%201.xhtml",
        progression: 0.24,
        cssSelector: ":nth-child(2)",
      },
    },
    revision: 7,
    ...overrides,
  }
}

const nothingLocal = { highlights: [], bookmarks: [], deletions: [] }

describe("sqliteTimeToIso", () => {
  it("reads SQLite's timestamps as UTC", () => {
    expect(sqliteTimeToIso("2026-12-15 09:00:00")).toBe(
      "2026-12-15T09:00:00.000Z",
    )
  })

  it("leaves ISO times alone", () => {
    expect(sqliteTimeToIso("2026-12-15T09:00:00.123Z")).toBe(
      "2026-12-15T09:00:00.123Z",
    )
  })
})

describe("highlightPayload", () => {
  it("sends the text, its context and where it is", () => {
    expect(highlightPayload(localHighlight(), context)).toEqual({
      uuid: ONE,
      book: BOOK,
      kind: "highlight",
      format: "readaloud",
      created: "2026-12-15T09:00:00.000Z",
      modified: "2026-12-15T10:00:00.000Z",
      device: context.device,
      progression: 0.02,
      chapter: "Loomings",
      quote: "never mind how long precisely",
      prefix: "Some years ago, ",
      suffix: ", having little",
      note: null,
      color: "yellow",
      style: null,
      readium: {
        href: "OEBPS/Text/chapter%201.xhtml",
        progression: 0.25,
        cssSelector: ":nth-child(2) > :nth-child(3)",
      },
    })
  })

  it("uses the last change time, or the row's time before syncing began", () => {
    expect(
      highlightPayload(localHighlight({ modifiedAt: null }), context)?.modified,
    ).toBe("2026-12-15T10:00:00.000Z")
  })

  it("keeps another device's note and style", () => {
    const payload = highlightPayload(
      localHighlight({ note: "Ishmael!", style: "underscore" }),
      context,
    )
    expect(payload).toMatchObject({
      kind: "note",
      note: "Ishmael!",
      style: "underscore",
    })
  })

  it("trims the context to what the server keeps", () => {
    const long = "x".repeat(500)
    const payload = highlightPayload(
      localHighlight({
        locator: {
          ...locator,
          text: { before: `a${long}`, highlight: "word", after: `${long}b` },
        },
      }),
      context,
    )
    expect(payload?.prefix).toHaveLength(200)
    expect(payload?.prefix?.endsWith("x")).toBe(true)
    expect(payload?.suffix).toHaveLength(200)
    expect(payload?.suffix?.startsWith("x")).toBe(true)
  })

  it("can't send a highlight without its text", () => {
    expect(
      highlightPayload(localHighlight({ locator: withoutText }), context),
    ).toBeNull()
  })
})

describe("bookmarkPayload and deletionPayload", () => {
  it("sends a bookmark's position without text", () => {
    const payload = bookmarkPayload(localBookmark(), context)
    expect(payload).toMatchObject({
      uuid: TWO,
      kind: "bookmark",
      progression: 0.02,
      readium: { href: "OEBPS/Text/chapter%201.xhtml", progression: 0.25 },
    })
    expect(payload.quote).toBeUndefined()
  })

  it("sends a deletion with only its id and time", () => {
    expect(
      deletionPayload(
        { uuid: ONE, bookUuid: BOOK, deletedAt: "2026-12-15T12:00:00.000Z" },
        context,
      ),
    ).toMatchObject({
      uuid: ONE,
      deleted: "2026-12-15T12:00:00.000Z",
      modified: "2026-12-15T12:00:00.000Z",
    })
  })
})

describe("tintFor", () => {
  it("shows other devices' colours as the closest of the app's", () => {
    expect(tintFor("yellow")).toBe("yellow")
    expect(tintFor("orange")).toBe("red")
    expect(tintFor("Purple")).toBe("magenta")
    expect(tintFor("cyan")).toBe("blue")
    expect(tintFor("gray")).toBe("yellow")
    expect(tintFor(null)).toBe("yellow")
  })
})

describe("locatorFor", () => {
  it("builds a locator from the server's position and the text", () => {
    expect(locatorFor(serverAnnotation(), "ebook")).toEqual({
      href: "OEBPS/Text/chapter%201.xhtml",
      type: "application/xhtml+xml",
      title: "Loomings",
      locations: {
        progression: 0.24,
        totalProgression: 0.02,
        cssSelector: ":nth-child(2)",
      },
      text: {
        highlight: "never mind how long precisely",
        before: "Some years ago, ",
        after: ", having little",
      },
    })
  })

  it("uses the other copy's position when it has only that", () => {
    expect(locatorFor(serverAnnotation(), "readaloud")?.locations).toEqual({
      progression: 0.24,
      totalProgression: 0.02,
      cssSelector: ":nth-child(2)",
    })
  })

  it("waits for the server to place it", () => {
    expect(locatorFor(serverAnnotation({ readium: {} }), "ebook")).toBeNull()
  })
})

describe("planPull", () => {
  it("adds highlights and bookmarks from other devices", () => {
    const plan = planPull(
      nothingLocal,
      [
        serverAnnotation(),
        serverAnnotation({ uuid: TWO, kind: "bookmark", quote: null }),
      ],
      "ebook",
    )
    expect(plan).toEqual([
      expect.objectContaining({
        type: "addHighlight",
        uuid: ONE,
        color: "red",
        style: "underscore",
        modifiedAt: "2026-12-15T11:00:00.000Z",
      }),
      expect.objectContaining({ type: "addBookmark", uuid: TWO }),
    ])
  })

  it("deletes what was deleted elsewhere, even if it changed here", () => {
    const plan = planPull(
      {
        highlights: [localHighlight({ dirty: "true" })],
        bookmarks: [localBookmark()],
        deletions: [],
      },
      [
        serverAnnotation({ deleted: "2026-12-15T12:00:00.000Z" }),
        serverAnnotation({
          uuid: TWO,
          kind: "bookmark",
          deleted: "2026-12-15T12:00:00.000Z",
        }),
      ],
      "ebook",
    )
    expect(plan).toEqual([
      { type: "deleteHighlight", uuid: ONE },
      { type: "deleteBookmark", uuid: TWO },
    ])
  })

  it("leaves alone what changed here and wasn't sent yet", () => {
    const plan = planPull(
      {
        highlights: [localHighlight({ dirty: "true" })],
        bookmarks: [],
        deletions: [],
      },
      [serverAnnotation()],
      "ebook",
    )
    expect(plan).toEqual([])
  })

  it("doesn't bring back what was deleted here", () => {
    const plan = planPull(
      {
        highlights: [],
        bookmarks: [],
        deletions: [
          { uuid: ONE, bookUuid: BOOK, deletedAt: "2026-12-15T12:00:00.000Z" },
        ],
      },
      [serverAnnotation()],
      "ebook",
    )
    expect(plan).toEqual([])
  })

  it("updates colour and note but keeps the app's own locator", () => {
    const plan = planPull(
      { highlights: [localHighlight()], bookmarks: [], deletions: [] },
      [serverAnnotation({ color: "green", note: "Look here" })],
      "ebook",
    )
    expect(plan).toEqual([
      {
        type: "updateHighlight",
        uuid: ONE,
        color: "green",
        locator: null,
        note: "Look here",
        style: "underscore",
        modifiedAt: "2026-12-15T11:00:00.000Z",
      },
    ])
  })

  it("moves a highlight whose text changed elsewhere", () => {
    const plan = planPull(
      { highlights: [localHighlight()], bookmarks: [], deletions: [] },
      [serverAnnotation({ quote: "never mind how long" })],
      "ebook",
    )
    expect(plan[0]).toMatchObject({
      type: "updateHighlight",
      locator: { text: { highlight: "never mind how long" } },
    })
  })

  it("does nothing when its own change comes back", () => {
    const plan = planPull(
      { highlights: [localHighlight()], bookmarks: [], deletions: [] },
      [
        serverAnnotation({
          color: "yellow",
          style: null,
          modified: "2026-12-15T10:00:00.000Z",
        }),
      ],
      "ebook",
    )
    expect(plan).toEqual([])
  })

  it("uses only the newest copy of an annotation", () => {
    const plan = planPull(
      nothingLocal,
      [
        serverAnnotation({ color: "green" }),
        serverAnnotation({ color: "blue" }),
      ],
      "ebook",
    )
    expect(plan).toHaveLength(1)
    expect(plan[0]).toMatchObject({ color: "blue" })
  })

  it("skips what the server hasn't placed yet and notes without text", () => {
    const plan = planPull(
      nothingLocal,
      [
        serverAnnotation({ readium: {}, anchor: "pending" }),
        serverAnnotation({
          uuid: TWO,
          kind: "note",
          quote: null,
          note: "A thought",
        }),
      ],
      "ebook",
    )
    expect(plan).toEqual([])
  })
})
