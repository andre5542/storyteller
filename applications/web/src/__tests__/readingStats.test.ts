import { describe, expect, it } from "vitest"

import {
  addDays,
  computeReadingStats,
  type HistoryPoint,
} from "@/readingStats"

const TZ = "America/Toronto"
// 2026-12-03 15:00 in Toronto
const NOW = Date.parse("2026-12-03T20:00:00Z")

function at(
  iso: string,
  overrides: Partial<HistoryPoint> = {},
): HistoryPoint {
  return {
    bookUuid: "book-a",
    modified: Date.parse(iso),
    progression: 0.1,
    deviceName: "Phone",
    sourceFormat: "readaloud",
    ...overrides,
  }
}

describe("addDays", () => {
  it("crosses month and year boundaries", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01")
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28")
  })
})

describe("computeReadingStats", () => {
  it("returns zeros for no history", () => {
    const stats = computeReadingStats([], { timeZone: TZ, now: NOW })
    expect(stats.totalActiveDays).toBe(0)
    expect(stats.currentStreak).toBe(0)
    expect(stats.longestStreak).toBe(0)
    expect(stats.calendar).toHaveLength(365)
    expect(stats.calendar.at(-1)).toEqual({ date: "2026-12-03", points: 0 })
  })

  it("buckets days in the reader's time zone, not UTC", () => {
    // 02:00 UTC on Dec 3 is still Dec 2 in Toronto
    const stats = computeReadingStats([at("2026-12-03T02:00:00Z")], {
      timeZone: TZ,
      now: NOW,
    })
    expect(stats.calendar.at(-2)).toEqual({ date: "2026-12-02", points: 1 })
    expect(stats.calendar.at(-1)?.points).toBe(0)
  })

  it("keeps the current streak alive through yesterday", () => {
    const stats = computeReadingStats(
      [
        at("2026-11-30T15:00:00Z"),
        at("2026-12-01T15:00:00Z"),
        at("2026-12-02T15:00:00Z"),
      ],
      { timeZone: TZ, now: NOW },
    )
    expect(stats.currentStreak).toBe(3)
    expect(stats.longestStreak).toBe(3)
    expect(stats.longestStreakEnd).toBe("2026-12-02")
  })

  it("breaks the current streak after a missed day", () => {
    const stats = computeReadingStats(
      [
        at("2026-11-20T15:00:00Z"),
        at("2026-11-21T15:00:00Z"),
        at("2026-11-22T15:00:00Z"),
        at("2026-12-01T15:00:00Z"),
      ],
      { timeZone: TZ, now: NOW },
    )
    expect(stats.currentStreak).toBe(0)
    expect(stats.longestStreak).toBe(3)
    expect(stats.longestStreakEnd).toBe("2026-11-22")
    expect(stats.totalActiveDays).toBe(4)
    expect(stats.activeDaysLast30).toBe(4)
  })

  it("groups by book, device and format", () => {
    const stats = computeReadingStats(
      [
        at("2026-12-01T15:00:00Z", { progression: 0.2 }),
        at("2026-12-01T15:10:00Z", {
          progression: 0.25,
          deviceName: "Kindle",
          sourceFormat: "ebook",
        }),
        at("2026-12-03T15:00:00Z", { progression: 0.99 }),
        at("2026-12-02T15:00:00Z", {
          bookUuid: "book-b",
          progression: 0.5,
          sourceFormat: null,
        }),
      ],
      { timeZone: TZ, now: NOW },
    )

    expect(stats.books.map((b) => b.bookUuid)).toEqual(["book-a", "book-b"])
    expect(stats.books[0]).toMatchObject({
      activeDays: 2,
      firstDate: "2026-12-01",
      lastDate: "2026-12-03",
      startProgression: 0.2,
      latestProgression: 0.99,
    })
    expect(stats.booksFinished).toBe(1)
    expect(stats.devices).toEqual([
      { key: "Phone", activeDays: 3, lastDate: "2026-12-03" },
      { key: "Kindle", activeDays: 1, lastDate: "2026-12-01" },
    ])
    expect(stats.formats.map((f) => f.key)).toEqual([
      "readaloud",
      "unknown",
      "ebook",
    ])
    expect(stats.calendar.at(-3)).toEqual({ date: "2026-12-01", points: 2 })
  })
})
