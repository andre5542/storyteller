import { describe, expect, it } from "vitest"

import {
  isValidTimeZone,
  localParts,
  type StatsSession,
  summarizeSessions,
  trimOverlaps,
} from "@/stats/sessionStats"

const BOOK = "11111111-1111-4111-8111-111111111111"
const OTHER_BOOK = "22222222-2222-4222-8222-222222222222"
const TITLES = { [BOOK]: "Moby-Dick", [OTHER_BOOK]: "Emma" }

function session(
  started: string,
  minutes: number,
  overrides: Partial<StatsSession> = {},
): StatsSession {
  const start = Date.parse(started)
  return {
    bookUuid: BOOK,
    kind: "read",
    format: "ebook",
    deviceName: "Kindle",
    started: start,
    ended: start + minutes * 60_000,
    seconds: minutes * 60,
    utcOffset: null,
    ...overrides,
  }
}

const OPTIONS = {
  // Thursday 17 December 2026, 20:00 in Toronto
  now: Date.parse("2026-12-18T01:00:00Z"),
  timeZone: "America/Toronto",
  streakMinimumMinutes: 5,
}

describe("localParts", () => {
  it("uses the session's own offset when it has one", () => {
    const parts = localParts(Date.parse("2026-12-17T03:30:00Z"), -300, "UTC")
    expect(parts.date).toBe("2026-12-16")
    expect(parts.hour).toBe(22)
    // Wednesday, Monday first
    expect(parts.weekday).toBe(2)
  })

  it("falls back to the reader's time zone", () => {
    const parts = localParts(
      Date.parse("2026-07-01T03:30:00Z"),
      null,
      "America/Toronto",
    )
    // Daylight time in July, UTC-4
    expect(parts.date).toBe("2026-06-30")
    expect(parts.hour).toBe(23)
  })

  it("knows which time zones are real", () => {
    expect(isValidTimeZone("America/Toronto")).toBe(true)
    expect(isValidTimeZone("Not/AZone")).toBe(false)
  })
})

describe("trimOverlaps", () => {
  it("leaves sessions that don't overlap alone", () => {
    const result = trimOverlaps([
      session("2026-12-17T10:00:00Z", 30),
      session("2026-12-17T11:00:00Z", 20),
    ])
    expect(result.map((item) => item.seconds)).toEqual([1800, 1200])
  })

  it("counts a minute with two devices open once", () => {
    const result = trimOverlaps([
      session("2026-12-17T10:00:00Z", 30),
      session("2026-12-17T10:20:00Z", 30, {
        kind: "listen",
        format: "audiobook",
        deviceName: "Phone",
      }),
    ])
    // The phone session overlaps the Kindle's last 10 minutes
    expect(result.map((item) => item.seconds)).toEqual([1800, 1200])
  })

  it("adds nothing for a session inside another", () => {
    const result = trimOverlaps([
      session("2026-12-17T10:00:00Z", 60),
      session("2026-12-17T10:10:00Z", 10, { deviceName: "Phone" }),
    ])
    expect(result.map((item) => item.seconds)).toEqual([3600, 0])
  })

  it("keeps the active time when it is less than the uncovered time", () => {
    const result = trimOverlaps([
      session("2026-12-17T10:00:00Z", 30),
      // 40 minutes open, 10 of them covered, 15 minutes active
      session("2026-12-17T10:20:00Z", 40, { seconds: 15 * 60 }),
    ])
    expect(result.map((item) => item.seconds)).toEqual([1800, 900])
  })
})

describe("summarizeSessions", () => {
  it("adds reading and listening toward the same book", () => {
    const summary = summarizeSessions(
      [
        session("2026-12-17T14:00:00Z", 20),
        session("2026-12-17T22:00:00Z", 45, {
          kind: "listen",
          format: "audiobook",
          deviceName: "Phone",
        }),
      ],
      TITLES,
      OPTIONS,
    )

    expect(summary.today).toEqual({
      date: "2026-12-17",
      readSeconds: 1200,
      listenSeconds: 2700,
      totalSeconds: 3900,
    })
    expect(summary.books).toHaveLength(1)
    expect(summary.books[0]).toMatchObject({
      title: "Moby-Dick",
      sessions: 2,
      readSeconds: 1200,
      listenSeconds: 2700,
      averageSessionSeconds: 1950,
      devices: ["Kindle", "Phone"],
      formats: { ebook: 1200, audiobook: 2700 },
    })
    expect(summary.devices.map((device) => device.deviceName)).toEqual([
      "Phone",
      "Kindle",
    ])
  })

  it("counts read-along as listening while keeping its format", () => {
    const summary = summarizeSessions(
      [
        session("2026-12-17T14:00:00Z", 10, {
          kind: "listen",
          format: "readaloud",
        }),
      ],
      TITLES,
      OPTIONS,
    )
    expect(summary.today.listenSeconds).toBe(600)
    expect(summary.books[0]?.formats).toEqual({ readaloud: 600 })
  })

  it("puts a session on the day it started where the reader was", () => {
    const summary = summarizeSessions(
      [
        // 23:30 on the 16th in Toronto, sent with the X3's own offset
        session("2026-12-17T04:30:00Z", 10, { utcOffset: -300 }),
      ],
      TITLES,
      OPTIONS,
    )
    expect(summary.days.map((day) => day.date)).toEqual(["2026-12-16"])
    expect(summary.today.totalSeconds).toBe(0)
    expect(summary.hours[23]).toBe(600)
  })

  it("counts this week from Monday", () => {
    const summary = summarizeSessions(
      [
        // Sunday the 13th, last week
        session("2026-12-13T15:00:00Z", 30),
        // Monday the 14th
        session("2026-12-14T15:00:00Z", 15),
        // Wednesday the 16th
        session("2026-12-16T15:00:00Z", 10),
      ],
      TITLES,
      OPTIONS,
    )
    expect(summary.week.start).toBe("2026-12-14")
    expect(summary.week.totalSeconds).toBe(25 * 60)
    expect(summary.allTime).toMatchObject({
      totalSeconds: 55 * 60,
      sessions: 3,
      days: 3,
    })
  })

  describe("streaks", () => {
    it("needs the minimum on a day", () => {
      const summary = summarizeSessions(
        [
          session("2026-12-15T15:00:00Z", 6),
          // 4 minutes is under the 5-minute minimum
          session("2026-12-16T15:00:00Z", 4),
          session("2026-12-17T15:00:00Z", 5),
        ],
        TITLES,
        OPTIONS,
      )
      expect(summary.streak).toEqual({
        current: 1,
        longest: 1,
        minimumMinutes: 5,
        todayCounts: true,
      })
      expect(summary.days.map((day) => day.streakDay)).toEqual([
        true,
        false,
        true,
      ])
    })

    it("adds short sessions on one day toward the minimum", () => {
      const summary = summarizeSessions(
        [
          session("2026-12-16T15:00:00Z", 3),
          session("2026-12-16T18:00:00Z", 3, {
            kind: "listen",
            format: "audiobook",
          }),
          session("2026-12-17T15:00:00Z", 5),
        ],
        TITLES,
        OPTIONS,
      )
      expect(summary.streak.current).toBe(2)
    })

    it("stays alive today until the day is over", () => {
      const summary = summarizeSessions(
        [
          session("2026-12-14T15:00:00Z", 10),
          session("2026-12-15T15:00:00Z", 10),
          session("2026-12-16T15:00:00Z", 10),
        ],
        TITLES,
        OPTIONS,
      )
      expect(summary.streak).toMatchObject({
        current: 3,
        longest: 3,
        todayCounts: false,
      })
    })

    it("ends after a day with nothing", () => {
      const summary = summarizeSessions(
        [
          session("2026-12-10T15:00:00Z", 10),
          session("2026-12-11T15:00:00Z", 10),
          session("2026-12-12T15:00:00Z", 10),
          session("2026-12-15T15:00:00Z", 10),
        ],
        TITLES,
        OPTIONS,
      )
      expect(summary.streak).toMatchObject({ current: 0, longest: 3 })
    })

    it("follows the user's own minimum", () => {
      const sessions = [session("2026-12-17T15:00:00Z", 10)]
      expect(
        summarizeSessions(sessions, TITLES, {
          ...OPTIONS,
          streakMinimumMinutes: 15,
        }).streak.current,
      ).toBe(0)
      expect(
        summarizeSessions(sessions, TITLES, {
          ...OPTIONS,
          streakMinimumMinutes: 0,
        }).streak.current,
      ).toBe(1)
    })
  })

  it("lists the most recent book first", () => {
    const summary = summarizeSessions(
      [
        session("2026-12-15T15:00:00Z", 10, { bookUuid: OTHER_BOOK }),
        session("2026-12-17T15:00:00Z", 10),
      ],
      TITLES,
      OPTIONS,
    )
    expect(summary.books.map((book) => book.title)).toEqual([
      "Moby-Dick",
      "Emma",
    ])
    expect(summary.books[1]).toMatchObject({
      firstDate: "2026-12-15",
      lastDate: "2026-12-15",
    })
  })

  it("has empty stats with no sessions", () => {
    const summary = summarizeSessions([], TITLES, OPTIONS)
    expect(summary.today.totalSeconds).toBe(0)
    expect(summary.streak.current).toBe(0)
    expect(summary.books).toEqual([])
    expect(summary.hours).toHaveLength(24)
    expect(summary.weekdays).toHaveLength(7)
  })
})
