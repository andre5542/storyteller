// Fork addition: finds an annotation's quoted text in a chapter, so a
// highlight made in one copy of a book (or one reader's layout) can be placed
// in another. Matching ignores case, runs of whitespace, soft hyphens and
// typographic quote and dash styles, because readers copy text differently.

export interface NormalizedText {
  /** The comparable form of the text */
  text: string
  /** For each character of `text`, where it starts in the original */
  starts: number[]
  /** For each character of `text`, where it ends in the original */
  ends: number[]
}

export interface QuoteMatch {
  /** Offset in the original text where the quote starts */
  start: number
  /** Offset in the original text just after the quote */
  end: number
}

export interface ScoredQuoteMatch extends QuoteMatch {
  /**
   * How much of the given prefix and suffix matched the text around the
   * quote, from 0 to 1 (1 when none was given)
   */
  context: number
}

export interface FindQuoteOptions {
  prefix?: string | null
  suffix?: string | null
  /** Prefer matches that start near this offset in the original text */
  near?: number | null
}

/** Characters that are dropped entirely when comparing. */
const IGNORED = new Set(["­", "​", "‌", "‍", "﻿"])

const REPLACEMENTS: Record<string, string> = {
  "‘": "'",
  "’": "'",
  "‚": "'",
  "‛": "'",
  "′": "'",
  "“": '"',
  "”": '"',
  "„": '"',
  "‟": '"',
  "″": '"',
  "«": '"',
  "»": '"',
  "‐": "-",
  "‑": "-",
  "‒": "-",
  "–": "-",
  "—": "-",
  "―": "-",
  "−": "-",
  "…": "...",
  // Leaf elements (images, line breaks) count as one character in
  // Storyteller's char positions; compare them as spaces.
  "￼": " ",
}

function isSpace(char: string) {
  return /\s/.test(char)
}

export function normalizeForMatch(input: string): NormalizedText {
  let text = ""
  const starts: number[] = []
  const ends: number[] = []
  let lastWasSpace = false

  let index = 0
  for (const codePoint of input) {
    const start = index
    index += codePoint.length

    if (IGNORED.has(codePoint)) continue

    let replacement = REPLACEMENTS[codePoint]
    if (replacement === undefined) {
      replacement = isSpace(codePoint)
        ? " "
        : codePoint.normalize("NFKC").toLowerCase()
    }

    for (const char of replacement) {
      if (isSpace(char)) {
        if (lastWasSpace) {
          // Stretch the space we already have over this one
          ends[ends.length - 1] = index
          continue
        }
        lastWasSpace = true
        text += " "
      } else {
        lastWasSpace = false
        text += char
      }
      starts.push(start)
      ends.push(index)
    }
  }

  return { text, starts, ends }
}

function normalizedString(input: string) {
  return normalizeForMatch(input).text
}

function findAll(haystack: string, needle: string, limit = 500) {
  const found: number[] = []
  if (!needle) return found
  let from = 0
  while (found.length < limit) {
    const at = haystack.indexOf(needle, from)
    if (at === -1) break
    found.push(at)
    from = at + 1
  }
  return found
}

/** How many characters at the end of `a` match the end of `b`. */
function commonSuffixLength(a: string, b: string) {
  let i = 0
  while (
    i < a.length &&
    i < b.length &&
    a[a.length - 1 - i] === b[b.length - 1 - i]
  ) {
    i++
  }
  return i
}

/** How many characters at the start of `a` match the start of `b`. */
function commonPrefixLength(a: string, b: string) {
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  return i
}

interface Candidate {
  start: number
  end: number
}

const EDGE_LENGTH = 32

/**
 * Looks for the quote's first and last few words when the whole quote isn't
 * there, for example because one copy of the book has a footnote marker or
 * an image in the middle of the passage.
 */
function findByEdges(haystack: string, quote: string): Candidate[] {
  if (quote.length < EDGE_LENGTH * 2) return []

  const head = quote.slice(0, EDGE_LENGTH)
  const tail = quote.slice(-EDGE_LENGTH)
  const minLength = Math.floor(quote.length * 0.8)
  const maxLength = Math.ceil(quote.length * 1.25)

  const candidates: Candidate[] = []
  for (const headAt of findAll(haystack, head)) {
    const tailFrom = headAt + Math.max(minLength - EDGE_LENGTH, EDGE_LENGTH)
    const tailAt = haystack.indexOf(tail, tailFrom)
    if (tailAt === -1) continue
    const end = tailAt + EDGE_LENGTH
    if (end - headAt > maxLength) continue
    candidates.push({ start: headAt, end })
  }
  return candidates
}

/**
 * Finds `quote` in `haystack` and returns where it is in the original
 * haystack text, or null if it isn't there. When the quote appears more than
 * once, the text around it (prefix/suffix) and closeness to `near` decide.
 */
export function findQuote(
  haystack: string,
  quote: string,
  options: FindQuoteOptions = {},
): ScoredQuoteMatch | null {
  const normalizedHaystack = normalizeForMatch(haystack)
  const normalizedQuote = normalizedString(quote).trim()
  if (!normalizedQuote) return null

  const { text } = normalizedHaystack

  let candidates: Candidate[] = findAll(text, normalizedQuote).map((at) => ({
    start: at,
    end: at + normalizedQuote.length,
  }))

  if (!candidates.length) {
    candidates = findByEdges(text, normalizedQuote)
  }

  if (!candidates.length) return null

  const prefix = options.prefix ? normalizedString(options.prefix).trim() : ""
  const suffix = options.suffix ? normalizedString(options.suffix).trim() : ""

  let best: Candidate | null = null
  let bestScore = -Infinity
  let bestDistance = Infinity

  for (const candidate of candidates) {
    let score = 0
    if (prefix) {
      const before = text.slice(0, candidate.start).trimEnd()
      score += commonSuffixLength(before, prefix)
    }
    if (suffix) {
      const after = text.slice(candidate.end).trimStart()
      score += commonPrefixLength(after, suffix)
    }

    const originalStart = normalizedHaystack.starts[candidate.start] ?? 0
    const distance =
      options.near == null
        ? candidate.start
        : Math.abs(originalStart - options.near)

    if (score > bestScore || (score === bestScore && distance < bestDistance)) {
      best = candidate
      bestScore = score
      bestDistance = distance
    }
  }

  if (!best) return null

  const possible = prefix.length + suffix.length
  return {
    start: normalizedHaystack.starts[best.start] ?? 0,
    end: normalizedHaystack.ends[best.end - 1] ?? haystack.length,
    context: possible ? bestScore / possible : 1,
  }
}

/**
 * Whether the text between `start` and `end` is the quote, allowing a few
 * characters of slack at either edge (readers disagree on whether the end of
 * a selection is inclusive, and on leading or trailing spaces).
 */
export function quoteMatchesAt(
  haystack: string,
  quote: string,
  start: number,
  end: number,
  slack = 3,
): QuoteMatch | null {
  const from = Math.max(0, start - slack)
  const to = Math.min(haystack.length, Math.max(end, start) + slack)
  const window = haystack.slice(from, to)
  const match = findQuote(window, quote)
  if (!match) return null
  return { start: from + match.start, end: from + match.end }
}

/** The text just before and after a match, for devices that place by text. */
export function contextAround(
  haystack: string,
  match: QuoteMatch,
  length = EDGE_LENGTH,
): { prefix: string; suffix: string } {
  const tidy = (value: string) => value.replace(/￼/g, " ").replace(/\s+/g, " ")
  return {
    prefix: tidy(haystack.slice(Math.max(0, match.start - length), match.start))
      .trimStart()
      .slice(-length),
    suffix: tidy(haystack.slice(match.end, match.end + length))
      .trimEnd()
      .slice(0, length),
  }
}
