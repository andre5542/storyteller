import { describe, expect, it } from "vitest"

import { type UUID } from "@/uuid"

import {
  MAX_PAGE_MS,
  MAX_TICK_GAP_MS,
  READING_BREAK_MS,
  finishReading,
  listeningFormat,
  locatorProgression,
  openReadingSession,
  openSession,
  sessionPayload,
  settledUuids,
  tickSession,
  tracksProgression,
  turnPage,
} from "./readingSessionTracker"

const BOOK = "11111111-1111-4111-8111-111111111111" as UUID
const SESSION = "22222222-2222-4222-8222-222222222222" as UUID
const DEVICE = { id: "urn:uuid:device", name: "Storyteller app" }
const START = Date.parse("2026-12-17T01:00:00.000Z")

describe("listeningFormat", () => {
  it("counts audio and read-aloud, not the ebook", () => {
    expect(listeningFormat("audiobook")).toBe("audiobook")
    expect(listeningFormat("readaloud")).toBe("readaloud")
    expect(listeningFormat("ebook")).toBeNull()
    expect(listeningFormat(null)).toBeNull()
  })
})

describe("tickSession", () => {
  it("adds the clock time between ticks", () => {
    let session = openSession(BOOK, "audiobook", START, SESSION)
    session = tickSession(session, START + 30_000)
    session = tickSession(session, START + 90_000)
    expect(session.activeMs).toBe(90_000)
    expect(session.lastTickAt).toBe(START + 90_000)
  })

  it("counts a long gap only up to the cap", () => {
    let session = openSession(BOOK, "audiobook", START, SESSION)
    session = tickSession(session, START + 60 * 60_000)
    expect(session.activeMs).toBe(MAX_TICK_GAP_MS)
  })

  it("ignores a tick from the past", () => {
    const session = openSession(BOOK, "audiobook", START, SESSION)
    expect(tickSession(session, START - 1000)).toBe(session)
  })

  it("keeps the first and the last place it hears of", () => {
    let session = openSession(BOOK, "audiobook", START, SESSION)
    session = tickSession(session, START + 1_000, 0.2)
    session = tickSession(session, START + 60_000, 0.21)
    // Another book took over the player: its place isn't this one's
    session = tickSession(session, START + 61_000, null)
    expect(sessionPayload(session, DEVICE)).toMatchObject({
      startProgression: 0.2,
      endProgression: 0.21,
      seconds: 61,
    })
  })
})

describe("tracksProgression", () => {
  const tracks = [{ duration: 100 }, { duration: 300 }]

  it("is the place in all the tracks together", () => {
    expect(tracksProgression(tracks, 0, 50)).toBe(0.125)
    expect(tracksProgression(tracks, 1, 100)).toBe(0.5)
    expect(tracksProgression(tracks, 1, 900)).toBe(1)
  })

  it("is unknown without tracks", () => {
    expect(tracksProgression([], 0, 50)).toBeNull()
    expect(tracksProgression(tracks, 2, 50)).toBeNull()
    expect(tracksProgression([{ duration: 0 }], 0, 50)).toBeNull()
  })
})

describe("sessionPayload", () => {
  it("skips a session under 30 seconds", () => {
    const session = tickSession(
      openSession(BOOK, "audiobook", START, SESSION),
      START + 29_000,
    )
    expect(sessionPayload(session, DEVICE)).toBeNull()
  })

  it("builds what the server takes", () => {
    const session = tickSession(
      openSession(BOOK, "readaloud", START, SESSION),
      START + 125_400,
    )
    const payload = sessionPayload(session, DEVICE)
    expect(payload).toMatchObject({
      uuid: SESSION,
      book: BOOK,
      kind: "listen",
      format: "readaloud",
      device: DEVICE,
      started: "2026-12-17T01:00:00.000Z",
      ended: "2026-12-17T01:02:05.400Z",
      seconds: 125,
    })
    expect(Number.isInteger(payload?.utcOffset)).toBe(true)
  })
})

describe("settledUuids", () => {
  it("collects every answered session, refused ones too", () => {
    const settled = settledUuids([
      { uuid: "a", status: "created" },
      { uuid: "b", status: "rejected", error: "Book not found" },
    ])
    expect([...settled]).toStrictEqual(["a", "b"])
  })
})

describe("reading sessions", () => {
  function read(...turns: number[]) {
    let session = openReadingSession(BOOK, "ebook", START, SESSION, 0.1)
    for (const at of turns) {
      const turned = turnPage(
        session,
        START + at,
        Math.round((0.1 + at / 1e7) * 1000) / 1000,
      )
      if (!turned) throw new Error(`the turn at ${at} ended the session`)
      session = turned
    }
    return session
  }

  it("adds the time on each page and counts the pages", () => {
    const session = read(40_000, 90_000)
    expect(session.activeMs).toBe(90_000)
    expect(session.pages).toBe(2)
  })

  it("counts a page left open for long only up to the cap", () => {
    const session = read(40_000, 40_000 + 8 * 60_000)
    expect(session.activeMs).toBe(40_000 + MAX_PAGE_MS)
  })

  it("ends the session after a long pause", () => {
    const session = read(40_000)
    expect(turnPage(session, START + 40_000 + READING_BREAK_MS, 0.2)).toBeNull()
  })

  it("counts the last page when the reader closes", () => {
    const session = finishReading(read(40_000), START + 70_000)
    expect(session.activeMs).toBe(70_000)
    expect(session.lastTickAt).toBe(START + 70_000)
  })

  it("adds nothing for the last page after a long pause", () => {
    const session = read(40_000)
    expect(finishReading(session, START + 40_000 + READING_BREAK_MS)).toBe(
      session,
    )
  })

  it("sends pages and progress with a reading session", () => {
    const payload = sessionPayload(
      finishReading(read(40_000, 80_000), START + 100_000),
      DEVICE,
    )
    expect(payload).toMatchObject({
      kind: "read",
      format: "ebook",
      seconds: 100,
      pages: 2,
      startProgression: 0.1,
      endProgression: 0.108,
    })
  })

  it("sends no pages with a listening session", () => {
    const payload = sessionPayload(
      tickSession(
        openSession(BOOK, "audiobook", START, SESSION),
        START + 60_000,
      ),
      DEVICE,
    )
    expect(payload?.pages).toBe(undefined)
    expect(payload?.startProgression).toBe(undefined)
  })

  it("reads the book's progress from a locator", () => {
    expect(locatorProgression({ locations: { totalProgression: 0.42 } })).toBe(
      0.42,
    )
    expect(locatorProgression({})).toBeNull()
    expect(
      locatorProgression({ locations: { totalProgression: 3 } }),
    ).toBeNull()
  })
})
