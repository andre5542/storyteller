import { describe, expect, it } from "vitest"

import { type UUID } from "@/uuid"

import {
  MAX_TICK_GAP_MS,
  listeningFormat,
  openSession,
  sessionPayload,
  settledUuids,
  tickSession,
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
