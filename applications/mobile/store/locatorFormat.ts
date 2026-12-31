import { type ProgressFormat } from "@/database/schema"
import {
  type ReadiumClip,
  type ReadiumLink,
  type ReadiumLocator,
  type ReadiumManifest,
} from "@/modules/readium/src/Readium.types"

const AUDIO_HREF_PATTERN =
  /\.(aac|m4a|m4b|mp3|mp4|mpga|oga|oga|opus|opus|wav|weba)$/

/**
 * Strips the fragment (both `#` and the `%23` form Readium produces for hrefs
 * with spaces), percent-decodes, and normalizes the result.
 */
export function normalizeResourceHref(href: string | null | undefined): string {
  if (!href) return ""

  const fragmentIndex = href.search(/#|%23/i)
  const withoutFragment =
    fragmentIndex === -1 ? href : href.slice(0, fragmentIndex)

  let decoded = withoutFragment
  try {
    decoded = decodeURIComponent(withoutFragment)
  } catch {
    // A malformed escape is not a reason to fail the comparison
  }

  return decoded.replace(/^\.\//, "").replace(/^\/+/, "").toLowerCase()
}

export function getPositionFormat(
  book: {
    ebook?: { manifest?: ReadiumManifest | null } | null
    readaloud?: { epubManifest?: ReadiumManifest | null } | null
    audiobook?: { manifest?: ReadiumManifest | null } | null
  } | null,
  locator: ReadiumLocator,
): ProgressFormat | null {
  if (!book) return null
  if (
    book.audiobook &&
    isStandaloneAudiobookLocator(
      locator,
      book.audiobook.manifest?.readingOrder.map(({ href }) => href) ?? [],
    )
  ) {
    return "audiobook"
  }

  const resource = normalizeResourceHref(locator.href)
  const inEbook = book.ebook?.manifest?.readingOrder.some(
    ({ href }) => normalizeResourceHref(href) === resource,
  )
  const inReadaloud = book.readaloud?.epubManifest?.readingOrder.some(
    ({ href }) => normalizeResourceHref(href) === resource,
  )
  if (inEbook !== inReadaloud) {
    if (inEbook) return "ebook"
    if (inReadaloud) return "readaloud"
  }
  if (book.ebook && !book.readaloud) return "ebook"
  if (book.readaloud && !book.ebook) return "readaloud"
  return null
}

export function isStandaloneAudiobookLocator(
  locator: ReadiumLocator | null | undefined,
  audiobookHrefs: string[] = [],
): boolean {
  if (!locator?.href) return false

  if (locator.type?.startsWith("audio/")) return true

  const href = normalizeResourceHref(locator.href)
  if (!href) return false

  if (
    audiobookHrefs.some(
      (audiobookHref) => normalizeResourceHref(audiobookHref) === href,
    )
  ) {
    return true
  }

  return AUDIO_HREF_PATTERN.test(href)
}

/**
 * Maps a progression through the book onto the position list of a text format,
 * returning the last position at or before it.
 */
export function positionForProgression(
  positions: ReadiumLocator[] | null | undefined,
  totalProgression?: number | null,
): ReadiumLocator | null {
  const [firstPosition] = positions ?? []
  if (!firstPosition) return null

  // Saved locators come from JSON, where a missing progression can be null
  if (totalProgression == null) return firstPosition

  let match = firstPosition
  for (const position of positions!) {
    const positionProgression = position.locations?.totalProgression
    if (positionProgression == null) continue
    if (positionProgression > totalProgression) break
    match = position
  }

  return match
}

/**
 * How far through the standalone audiobook a locator is, from the reading
 * order's durations. Android saved audiobook positions without a
 * totalProgression, which would otherwise map to the start of the book.
 */
export function audiobookTotalProgression(
  locator: ReadiumLocator | null | undefined,
  readingOrder: ReadiumLink[] | null | undefined,
): number | null {
  const href = normalizeResourceHref(locator?.href)
  if (!locator || !href || !readingOrder?.length) return null

  let before = 0
  let total = 0
  let trackDuration: number | null = null
  for (const link of readingOrder) {
    const duration = link.duration
    // One unknown duration makes the result unreliable
    if (typeof duration !== "number" || !(duration > 0)) return null

    if (trackDuration === null) {
      if (normalizeResourceHref(link.href) === href) trackDuration = duration
      else before += duration
    }
    total += duration
  }
  if (trackDuration === null) return null

  const timeFragment = locator.locations?.fragments?.find((fragment) =>
    fragment.startsWith("t="),
  )
  const time = parseFloat(timeFragment?.slice(2) ?? "")
  const progression = locator.locations?.progression
  const position = !Number.isNaN(time)
    ? time
    : typeof progression === "number"
      ? progression * trackDuration
      : 0

  return (before + Math.min(Math.max(position, 0), trackDuration)) / total
}

function formatProgression(value: number | null | undefined) {
  return typeof value === "number" ? value.toFixed(4) : "?"
}

/** A short description of a saved position for the logs, without book text. */
export function describePosition(
  locator: ReadiumLocator | null | undefined,
  timestamp?: number | null,
): string {
  if (!locator) return "none"

  const fragment = locator.locations?.fragments?.[0]
  let description = fragment ? `${locator.href}#${fragment}` : locator.href
  description += ` progression ${formatProgression(locator.locations?.progression)}`
  description += ` total ${formatProgression(locator.locations?.totalProgression)}`

  if (timestamp != null) {
    const date = new Date(timestamp)
    description += ` at ${Number.isNaN(date.getTime()) ? timestamp : date.toISOString()}`
  }

  return description
}

/**
 * Whether a position written to the server deserves an info log line: the
 * first one for a book, a move to another resource, or a move backwards.
 * Steady progress within a resource stays at debug, since sync runs every
 * few seconds.
 */
export function isNotablePositionChange(
  previous: ReadiumLocator | null | undefined,
  next: ReadiumLocator,
): boolean {
  if (!previous) return true

  if (
    normalizeResourceHref(previous.href) !== normalizeResourceHref(next.href)
  ) {
    return true
  }

  return (
    (next.locations?.totalProgression ?? 0) <
    (previous.locations?.totalProgression ?? 0)
  )
}

/**
 * The media overlay clip of a resource to resume from when a locator
 * identifies a resource but not a fragment inside it, as positions from
 * e-readers (KOReader, CrossInk) do. With a progression through the
 * resource, picks the clip that far through the resource's clips, so the
 * audio lands near the reading spot instead of at the chapter start.
 * Without one, returns the resource's first clip.
 */
export function firstClipInResource(
  clips: ReadiumClip[] | null | undefined,
  href: string,
  progression?: number | null,
): ReadiumClip | null {
  const resource = normalizeResourceHref(href)
  if (!resource || !clips) return null

  const inResource = clips.filter(
    (clip) => normalizeResourceHref(clip.textResource) === resource,
  )
  if (inResource.length === 0) return null

  if (
    typeof progression !== "number" ||
    !Number.isFinite(progression) ||
    progression <= 0
  ) {
    return inResource[0] ?? null
  }

  const index = Math.min(
    inResource.length - 1,
    Math.floor(Math.min(progression, 1) * inResource.length),
  )
  return inResource[index] ?? null
}
