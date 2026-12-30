import { describe, expect, it } from "vitest"

import { bookPace, minutesLeft } from "@/stats/timeLeft"

const HOUR = 3600

function read(from: number | null, to: number | null, minutes: number) {
  return {
    kind: "read" as const,
    seconds: minutes * 60,
    startProgression: from,
    endProgression: to,
  }
}

describe("bookPace", () => {
  it("adds the sessions up, so a long one counts for more", () => {
    // 10% in an hour, then 5% in an hour: 15% in two hours
    const pace = bookPace([read(0, 0.1, 60), read(0.1, 0.15, 60)])
    expect(pace.read).toBeCloseTo((2 * HOUR) / 0.15, -1)
    expect(pace.listen).toBeNull()
  })

  it("keeps reading and listening apart", () => {
    const pace = bookPace([
      read(0, 0.1, 30),
      read(0.1, 0.2, 30),
      { ...read(0.2, 0.3, 60), kind: "listen" },
      { ...read(0.3, 0.4, 60), kind: "listen" },
    ])
    expect(pace).toEqual({ read: 5 * HOUR, listen: 10 * HOUR })
  })

  it("leaves out a jump, a step back and sessions with no place", () => {
    const pages = [
      read(0.1, 0.12, 12),
      read(0.12, 0.14, 12),
      read(0.6, 0.62, 12),
    ]
    const usual = bookPace(pages).read
    expect(usual).toBe(10 * HOUR)
    expect(
      bookPace([
        ...pages,
        // Contents, straight to the last chapter
        read(0.14, 0.6, 10),
        read(0.62, 0.3, 20),
        read(null, null, 90),
        read(0.3, null, 90),
      ]).read,
    ).toBe(usual)
    // Also when there is only one honest session beside it
    expect(bookPace([read(0.1, 0.12, 16), read(0.12, 0.6, 16)]).read).toBeNull()
  })

  it("says nothing on too little", () => {
    expect(bookPace([]).read).toBeNull()
    expect(bookPace([read(0, 0.2, 60)]).read).toBeNull()
    expect(bookPace([read(0, 0.02, 7), read(0.02, 0.04, 7)]).read).toBeNull()
    expect(
      bookPace([read(0, 0.005, 20), read(0.005, 0.01, 20)]).read,
    ).toBeNull()
  })
})

describe("minutesLeft", () => {
  it("is as rough as the guess is", () => {
    expect(minutesLeft(10 * HOUR, 0.5)).toBe(300)
    expect(minutesLeft(10 * HOUR, 0.631)).toBe(220)
    expect(minutesLeft(10 * HOUR, 0.93)).toBe(40)
    expect(minutesLeft(10 * HOUR, 0.99)).toBe(5)
    expect(minutesLeft(40 * HOUR, 0.111)).toBe(36 * 60)
  })

  it("is nothing without a pace, before the start and at the end", () => {
    expect(minutesLeft(null, 0.5)).toBeNull()
    expect(minutesLeft(undefined, 0.5)).toBeNull()
    expect(minutesLeft(10 * HOUR, null)).toBeNull()
    expect(minutesLeft(10 * HOUR, 0)).toBeNull()
    expect(minutesLeft(10 * HOUR, 1)).toBeNull()
  })
})
