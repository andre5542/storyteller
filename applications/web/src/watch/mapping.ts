/**
 * Pure mapping between Storyteller's own API answers and the shapes the
 * WatchShelf Garmin watch app reads. No I/O here, so it is tested without a
 * server. Ported from the WatchShelf sidecar's Storyteller backend
 * (github.com/andre5542/WatchShelf, sidecar/storyteller.js).
 *
 * Facts this relies on:
 * - The listen manifest's readingOrder[] has {href, duration, title}. For a
 *   single .m4b the hrefs are per-chapter files the server cuts on request
 *   (00000-00001.mp3).
 * - A v3 audiobook position is a reference "<audio file href>#t=<seconds>"
 *   naming the audiobook's own files. For a single .m4b that is the .m4b,
 *   with the time from the start of the whole book.
 * - The watch names files by index ("ino", digits only) and counts time in
 *   whole-book seconds. It drops the fraction of each file's duration, so its
 *   files start earlier than the real ones: by up to a second for each file
 *   before. Its times are converted file by file (see watchSeconds).
 */

export interface WatchTrack {
  href: string
  duration: number
  title: string
}

export interface WatchFiles {
  title: string
  author: string
  files: { ino: string; duration: number }[]
  kbps: number
}

export interface WatchProgress {
  currentTime: number
  duration: number
  lastUpdate: number
  isFinished: boolean
}

export interface WatchBook {
  id: string
  title: string
  author: string
}

export interface ProgressionDocument {
  modified: string
  device: { id: string; name: string }
  progression: number
  references: string[]
}

interface Named {
  uuid?: string
  name?: string
}

/** The fields of a GET /api/v2/books record this module reads. */
export interface StorytellerBook {
  uuid?: string
  title?: string
  audiobook?: { missing?: unknown } | null
  authors?: (Named | null)[] | null
  series?: (Named | null)[] | null
  collections?: (Named | null)[] | null
  status?: { name?: string } | null
  position?: {
    timestamp?: number
    locator?: { locations?: { totalProgression?: number } }
  } | null
}

export interface AudioBook {
  raw: StorytellerBook
  book: WatchBook
}

export const isChapterHref = (href: string) =>
  /^\d{5}-00001\.[A-Za-z0-9]+$/.test(href.split("/").pop() ?? "")

function decode(s: string) {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

const total = (tracks: WatchTrack[]) =>
  tracks.reduce((sum, t) => sum + t.duration, 0)

/** A file's length on the watch, which counts whole seconds. */
const watchSeconds = (t: WatchTrack) => Math.floor(t.duration)

const watchTotal = (tracks: WatchTrack[]) =>
  tracks.reduce((sum, t) => sum + watchSeconds(t), 0)

/** Real whole-book seconds -> the watch's. */
function toWatchTime(time: number, tracks: WatchTrack[]) {
  let before = 0
  let rest = time
  for (const t of tracks) {
    if (rest < t.duration) return before + Math.min(rest, watchSeconds(t))
    before += watchSeconds(t)
    rest -= t.duration
  }
  return before
}

const round = (n: number) => Math.round(n * 1000) / 1000

function textOf(value: unknown): string {
  if (typeof value === "string") return value
  if (value && typeof value === "object") {
    const first: unknown = Object.values(value as Record<string, unknown>)[0]
    return typeof first === "string" ? first : ""
  }
  return ""
}

function namesOf(value: unknown): string {
  if (!value) return ""
  const list: unknown[] = Array.isArray(value) ? value : [value]
  return list
    .map((x) =>
      typeof x === "string"
        ? x
        : x && typeof x === "object" && "name" in x
          ? textOf(x.name)
          : "",
    )
    .filter(Boolean)
    .join(", ")
}

/**
 * A listen manifest -> the book's tracks and the watch's /files answer.
 * `fallbackAuthor` fills in when the manifest names no author.
 */
export function filesFromManifest(
  manifest: unknown,
  kbps: number,
  fallbackAuthor = "",
): { tracks: WatchTrack[]; watch: WatchFiles } {
  const m = (manifest ?? {}) as {
    readingOrder?: unknown
    metadata?: { title?: unknown; author?: unknown; authors?: unknown }
  }
  const order = Array.isArray(m.readingOrder)
    ? (m.readingOrder as unknown[])
    : []
  const tracks: WatchTrack[] = []
  for (const link of order) {
    if (!link || typeof link !== "object") continue
    const l = link as { href?: unknown; duration?: unknown; title?: unknown }
    if (typeof l.href !== "string") continue
    const duration = Number(l.duration)
    tracks.push({
      href: l.href,
      duration: duration > 0 ? duration : 0,
      title: typeof l.title === "string" ? l.title : "",
    })
  }
  const meta = m.metadata ?? {}
  const title = textOf(meta.title) || "Book"
  const author = namesOf(meta.author ?? meta.authors) || fallbackAuthor
  return {
    tracks,
    watch: {
      title,
      author,
      files: tracks.map((t, i) => ({ ino: String(i), duration: t.duration })),
      kbps,
    },
  }
}

/** "Book.m4b#t=12.5" -> {href: "Book.m4b", t: 12.5}; null without a time. */
export function parseAudioReference(ref: unknown) {
  if (typeof ref !== "string") return null
  const hash = ref.indexOf("#")
  if (hash < 0) return null
  const m = /(?:^|&)t=(?:npt:)?([0-9]+(?:\.[0-9]+)?)/.exec(ref.slice(hash + 1))
  if (!m?.[1]) return null
  return { href: ref.slice(0, hash), t: Number(m[1]) }
}

/**
 * A v3 progression document -> the watch's position in whole-book seconds,
 * or null when it can't be placed in this book's tracks.
 */
export function watchProgressFromProgression(
  doc: unknown,
  tracks: WatchTrack[],
): WatchProgress | null {
  const d = doc as Partial<ProgressionDocument> | null
  if (!d || !Array.isArray(d.references)) return null
  const dur = watchTotal(tracks)
  const lastUpdate = Math.floor((Date.parse(String(d.modified)) || 0) / 1000)
  const isFinished = typeof d.progression === "number" && d.progression >= 1
  for (const r of d.references) {
    const ref = parseAudioReference(r)
    if (!ref) continue
    const href = decode(ref.href)
    let before = 0
    for (const t of tracks) {
      if (decode(t.href) === href) {
        return {
          currentTime: before + Math.min(ref.t, watchSeconds(t)),
          duration: dur,
          lastUpdate,
          isFinished,
        }
      }
      before += watchSeconds(t)
    }
    // Not one of the manifest's files: for a single .m4b the reference names
    // the .m4b, whose time is already whole-book time.
    if (tracks.length && tracks.every((t) => isChapterHref(t.href))) {
      return {
        currentTime: toWatchTime(ref.t, tracks),
        duration: dur,
        lastUpdate,
        isFinished,
      }
    }
  }
  return null
}

export interface WatchProgressBody {
  itemId: string
  currentTime: number
  duration?: number
  lastUpdateSec?: number
  isFinished?: boolean
}

/**
 * The watch's POST /progress body -> a v3 progression document, or null when
 * the position can't be expressed (a single-.m4b book whose .m4b name isn't
 * known). m4bHref: the .m4b's own href, for single-.m4b books.
 */
export function progressionFromWatch(
  body: WatchProgressBody,
  tracks: WatchTrack[],
  device: { id: string; name: string },
  m4bHref: string | null = null,
): ProgressionDocument | null {
  if (typeof body.currentTime !== "number" || !tracks.length) return null
  const dur = total(tracks)
  // The file that the watch means, then the real time in it and in the book
  let rest = Math.max(0, Math.min(body.currentTime, watchTotal(tracks)))
  let before = 0
  let i = 0
  for (; i < tracks.length - 1; i += 1) {
    const track = tracks[i]
    if (!track || rest < watchSeconds(track)) break
    rest -= watchSeconds(track)
    before += track.duration
  }
  const time = before + rest
  const seconds =
    typeof body.lastUpdateSec === "number" && body.lastUpdateSec > 0
      ? body.lastUpdateSec
      : Date.now() / 1000
  const modified = new Date(seconds * 1000).toISOString()
  const progression =
    body.isFinished === true ? 1 : dur > 0 ? Math.min(1, time / dur) : 0
  let ref: string
  if (tracks.every((t) => isChapterHref(t.href))) {
    if (!m4bHref) return null
    ref = `${m4bHref}#t=${round(time)}`
  } else {
    ref = `${tracks[i]?.href ?? ""}#t=${round(rest)}`
  }
  return { modified, device, progression, references: [ref] }
}

/** A GET /api/v2/books record -> {id,title,author}, or null without audio. */
export function watchBookOf(
  b: StorytellerBook | null | undefined,
): WatchBook | null {
  if (!b?.uuid || !b.audiobook || b.audiobook.missing) return null
  const authors = (b.authors ?? []).map((a) => a?.name).filter(Boolean)
  return { id: b.uuid, title: b.title || "Book", author: authors.join(", ") }
}

/** Books with an audiobook, sorted by title, each kept with its raw record. */
export function audioBooks(raw: unknown): AudioBook[] {
  const list = Array.isArray(raw) ? (raw as StorytellerBook[]) : []
  const out: AudioBook[] = []
  for (const b of list) {
    const book = watchBookOf(b)
    if (book) out.push({ raw: b, book })
  }
  return out.sort((a, b) => a.book.title.localeCompare(b.book.title))
}

/** The watch's author/series/collection lists, built from the audio books. */
export function groupsFromBooks(books: AudioBook[]) {
  const tally = (
    pick: (b: StorytellerBook) => (Named | null)[] | null | undefined,
  ) => {
    const m = new Map<string, { id: string; name: string; count: number }>()
    for (const { raw } of books) {
      for (const g of pick(raw) ?? []) {
        if (!g?.uuid) continue
        const e = m.get(g.uuid) ?? { id: g.uuid, name: g.name || "?", count: 0 }
        e.count += 1
        m.set(g.uuid, e)
      }
    }
    return [...m.values()].sort((x, y) => x.name.localeCompare(y.name))
  }
  return {
    authors: tally((b) => b.authors),
    series: tally((b) => b.series),
    collections: tally((b) => b.collections).map(({ id, name }) => ({
      id,
      name,
    })),
  }
}

export function filterBooks(
  books: AudioBook[],
  filter: {
    author?: string | null
    series?: string | null
    collection?: string | null
  } = {},
): WatchBook[] {
  const has = (list: (Named | null)[] | null | undefined, id: string) =>
    (list ?? []).some((g) => g?.uuid === id)
  return books
    .filter(
      ({ raw }) =>
        (!filter.author || has(raw.authors, filter.author)) &&
        (!filter.series || has(raw.series, filter.series)) &&
        (!filter.collection || has(raw.collections, filter.collection)),
    )
    .map((x) => x.book)
}

/** Started and not finished, newest position first. */
export function continueBooks(books: AudioBook[]): WatchBook[] {
  return books
    .filter(({ raw }) => {
      const p = raw.position
      if (!p) return false
      const done = p.locator?.locations?.totalProgression
      const status = (raw.status?.name ?? "").toLowerCase()
      return !(typeof done === "number" && done > 0.98) && status !== "read"
    })
    .sort(
      (a, b) =>
        (Number(b.raw.position?.timestamp) || 0) -
        (Number(a.raw.position?.timestamp) || 0),
    )
    .map((x) => x.book)
}
