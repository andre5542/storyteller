import {
  type ReadiumLink,
  type ReadiumLocator,
  type ReadiumManifest,
  type StorytellerTrack,
} from "./src/Readium.types"

/**
 * Audiobook TOC entries represent chapter/keyframe boundaries in the audio.
 * Look ahead slightly so chapter labels and track list highlights advance near
 * the boundary instead of lagging behind audible keyframe transitions.
 */
export const AUDIOBOOK_TOC_LOOKAHEAD_SECONDS = 3

function getHrefAndPosition(href: string) {
  const [hrefWithoutFragment, fragment] = href.split("#t=")
  return {
    href: hrefWithoutFragment ?? href,
    position: parseFloat(fragment ?? "0"),
  }
}

function flattenToc(toc: ReadiumLink[] | undefined): ReadiumLink[] {
  return toc?.flatMap((link) => [link, ...flattenToc(link.children)]) ?? []
}

export function buildAudiobookLocator(
  tracks: StorytellerTrack[],
  track: StorytellerTrack,
  position: number,
): ReadiumLocator {
  let prevDuration = 0
  let totalDuration = 0
  let foundCurrent = false
  for (const t of tracks) {
    if (t.relativeUri === track.relativeUri) {
      foundCurrent = true
    } else if (!foundCurrent) {
      prevDuration += t.duration
    }
    totalDuration += t.duration
  }

  return {
    href: track.relativeUri,
    title: track.title,
    type: track.mimeType,
    locations: {
      fragments: [`t=${position}`],
      progression: position / track.duration,
      totalProgression: (prevDuration + position) / totalDuration,
    },
  }
}

export function getAudiobookLocatorPosition(
  locator: ReadiumLocator,
  readingOrder: ReadiumLink[] = [],
) {
  const timeFragment = locator.locations?.fragments
    ?.find((fragment) => fragment.startsWith("t="))
    ?.replace("t=", "")
  const position = parseFloat(timeFragment ?? "")
  if (!Number.isNaN(position)) return position

  const duration = readingOrder.find(
    (link) => link.href === locator.href,
  )?.duration
  const progression = locator.locations?.progression
  if (duration !== undefined && progression !== undefined) {
    return duration * progression
  }

  return 0
}

export function getAudiobookTocItemAtPosition(
  manifest: ReadiumManifest | null | undefined,
  trackIndex: number,
  position: number,
) {
  const readingOrder = manifest?.readingOrder
  if (!readingOrder || !manifest.toc) return null

  const hrefToReadingOrderIndex = readingOrder.reduce(
    (acc, link, index) => ({ ...acc, [link.href]: index }),
    {} as Record<string, number>,
  )

  return (
    flattenToc(manifest.toc).findLast((link) => {
      const { href, position: linkPosition } = getHrefAndPosition(link.href)
      const readingOrderIndex = hrefToReadingOrderIndex[href]
      if (readingOrderIndex === undefined) return false

      return (
        readingOrderIndex < trackIndex ||
        (readingOrderIndex === trackIndex && linkPosition <= position)
      )
    }) ?? null
  )
}

export function getAudiobookLocatorDetails(
  locator: ReadiumLocator,
  manifest: ReadiumManifest | null | undefined,
) {
  const fallback = {
    title: locator.title ?? "Untitled chapter",
    timestamp: Math.max(0, getAudiobookLocatorPosition(locator)),
  }

  const readingOrder = manifest?.readingOrder
  if (!readingOrder) return fallback

  const locatorTrackIndex = readingOrder.findIndex(
    (link) => link.href === locator.href,
  )
  if (locatorTrackIndex === -1) return fallback

  const locatorPosition = getAudiobookLocatorPosition(locator, readingOrder)
  const chapter =
    getAudiobookTocItemAtPosition(
      manifest,
      locatorTrackIndex,
      locatorPosition,
    ) ?? readingOrder[locatorTrackIndex]
  if (!chapter) return fallback

  const chapterStart = getHrefAndPosition(chapter.href)
  const chapterTrackIndex = readingOrder.findIndex(
    (link) => link.href === chapterStart.href,
  )
  let timestamp = locatorPosition

  if (chapterTrackIndex !== -1) {
    timestamp = 0
    for (let index = chapterTrackIndex; index < locatorTrackIndex; index++) {
      timestamp += readingOrder[index]?.duration ?? 0
    }
    timestamp += locatorPosition - chapterStart.position
  }

  return {
    title: chapter.title ?? locator.title ?? "Untitled chapter",
    timestamp: Math.max(0, timestamp),
  }
}

function withoutFragment(href: string) {
  const hash = href.indexOf("#")
  return hash === -1 ? href : href.slice(0, hash)
}

function comparableHref(href: string) {
  let decoded = withoutFragment(href)
  try {
    decoded = decodeURIComponent(decoded)
  } catch {
    // A malformed escape is not a reason to fail the comparison
  }
  return decoded.replace(/^\.\//, "").replace(/^\/+/, "").toLowerCase()
}

/**
 * The title each audio file is listed under: the first table of contents
 * entry that points into it, else the file's own title. This is the title a
 * saved audiobook position carries (see generateTracks).
 */
function trackTitles(manifest: ReadiumManifest): (string | null)[] {
  const tocTitles = new Map<string, string>()
  const visit = (links: ReadiumLink[]) => {
    for (const link of links) {
      const href = comparableHref(link.href)
      const title = link.title?.trim()
      if (title && !tocTitles.has(href)) tocTitles.set(href, title)
      if (link.children) visit(link.children)
    }
  }
  if (manifest.toc) visit(manifest.toc)

  return manifest.readingOrder.map(
    (link) =>
      tocTitles.get(comparableHref(link.href)) ?? link.title?.trim() ?? null,
  )
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max)
}

/**
 * Where to start playing a saved audiobook position in this audiobook.
 *
 * A position names an audio file and a time in it. When the file isn't part
 * of this audiobook, the position was saved while listening to another audio
 * version of the book (a different recording, or a different text-to-speech
 * voice). Its file and time mean nothing here, so the position is carried
 * over through the book instead: to the same chapter, by its title, as far
 * into it as the position was into its own chapter; or, when no single
 * chapter has that title, as far through the whole book.
 */
export function audiobookClipForLocator(
  manifest: ReadiumManifest | null | undefined,
  locator: ReadiumLocator,
): { relativeUrl: string; start: number } | null {
  const readingOrder = manifest?.readingOrder ?? []
  const href = comparableHref(locator.href)
  const index = readingOrder.findIndex(
    (link) => link.href === locator.href || comparableHref(link.href) === href,
  )
  const timeFragment = locator.locations?.fragments
    ?.find((fragment) => fragment.startsWith("t="))
    ?.slice(2)
  const time = parseFloat(timeFragment ?? "")
  const progression = locator.locations?.progression

  if (index !== -1 || !readingOrder.length) {
    const link = readingOrder[index]
    if (!Number.isNaN(time)) {
      return { relativeUrl: link?.href ?? locator.href, start: time }
    }
    if (link && typeof progression === "number" && link.duration != null) {
      return { relativeUrl: link.href, start: progression * link.duration }
    }
    if (!link) return null
  }

  // Another audio version's position, or one without a time
  const title = locator.title?.trim()
  if (title && typeof progression === "number") {
    const titles = trackTitles(manifest!)
    const matches = titles.flatMap((t, i) => (t === title ? [i] : []))
    const match = matches.length === 1 ? readingOrder[matches[0]!] : undefined
    if (match?.duration != null) {
      return {
        relativeUrl: match.href,
        start: clamp(progression, 0, 1) * match.duration,
      }
    }
  }

  const totalProgression = locator.locations?.totalProgression
  if (typeof totalProgression !== "number") return null

  const totalDuration = readingOrder.reduce(
    (sum, link) => sum + (link.duration ?? 0),
    0,
  )
  const totalStart = clamp(totalProgression, 0, 1) * totalDuration
  let count = 0
  for (const link of readingOrder) {
    const duration = link.duration ?? 0
    if (count + duration >= totalStart) {
      return { relativeUrl: link.href, start: totalStart - count }
    }
    count += duration
  }
  return null
}
