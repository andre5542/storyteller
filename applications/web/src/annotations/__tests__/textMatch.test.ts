import { describe, expect, it } from "vitest"

import {
  contextAround,
  findQuote,
  normalizeForMatch,
  quoteMatchesAt,
} from "@/annotations/textMatch.ts"

describe("normalizeForMatch", () => {
  it("ignores case, spacing, soft hyphens and quote styles", () => {
    expect(normalizeForMatch("He said, “It’s  a lo­ng\nway.”").text).toBe(
      `he said, "it's a long way."`,
    )
  })

  it("maps every compared character back to the original text", () => {
    const original = "A  b­c"
    const { text, starts, ends } = normalizeForMatch(original)
    expect(text).toBe("a bc")
    expect(starts).toEqual([0, 1, 3, 5])
    expect(ends).toEqual([1, 3, 4, 6])
  })

  it("counts image placeholders as spaces", () => {
    expect(normalizeForMatch("end.￼Start").text).toBe("end. start")
  })
})

describe("findQuote", () => {
  const chapter =
    "Call me Ishmael. Some years ago, never mind how long precisely, " +
    "I thought I would sail about a little. It is a way I have. " +
    "Later, again: it is a way I have of driving off the spleen."

  it("finds the quote and returns where it is in the original", () => {
    const match = findQuote(chapter, "never mind how long precisely")
    expect(match).not.toBeNull()
    expect(chapter.slice(match?.start, match?.end)).toBe(
      "never mind how long precisely",
    )
  })

  it("matches across different punctuation and spacing", () => {
    const text = "“Well,” she said — quietly."
    const match = findQuote(text, '"well," she said - quietly')
    expect(text.slice(match?.start, match?.end)).toBe(
      "“Well,” she said — quietly",
    )
  })

  it("uses the surrounding text to choose between repeats", () => {
    const first = findQuote(chapter, "it is a way i have")
    const second = findQuote(chapter, "it is a way i have", {
      suffix: "of driving off",
    })
    expect(first?.start).toBe(chapter.indexOf("It is a way I have"))
    expect(second?.start).toBe(chapter.indexOf("it is a way I have of"))
  })

  it("prefers the repeat nearest to where the device said it was", () => {
    const near = findQuote(chapter, "it is a way i have", {
      near: chapter.length - 10,
    })
    expect(near?.start).toBe(chapter.indexOf("it is a way I have of"))
  })

  it("finds a long quote when the book has an extra marker inside it", () => {
    const book =
      "Before. The quick brown fox jumps over the lazy dog and then[1] runs " +
      "far away into the forest where nobody can see it anymore. After."
    const quote =
      "The quick brown fox jumps over the lazy dog and then runs far away " +
      "into the forest where nobody can see it anymore."
    const match = findQuote(book, quote)
    expect(match?.start).toBe(book.indexOf("The quick"))
    expect(match?.end).toBe(book.indexOf(" After."))
  })

  it("returns null when the text isn't there", () => {
    expect(findQuote(chapter, "a whale of a time")).toBeNull()
    expect(findQuote(chapter, "   ")).toBeNull()
  })
})

describe("quoteMatchesAt", () => {
  const text = "One two three four five."

  it("accepts a range that is off by a character or two", () => {
    const start = text.indexOf("three")
    expect(quoteMatchesAt(text, "three four", start + 1, start + 9)).toEqual({
      start,
      end: start + "three four".length,
    })
  })

  it("rejects a range somewhere else", () => {
    expect(quoteMatchesAt(text, "three four", 0, 8)).toBeNull()
  })
})

describe("contextAround", () => {
  it("returns tidy text on either side", () => {
    const text = "aaa  bbb￼ccc QUOTE ddd\neee"
    const start = text.indexOf("QUOTE")
    expect(contextAround(text, { start, end: start + 5 }, 8)).toEqual({
      prefix: "bbb ccc ",
      suffix: " ddd eee",
    })
  })
})
