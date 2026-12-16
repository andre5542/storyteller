/**
 * Turning the app's highlights and bookmarks into the server's annotations
 * and back (docs/annotation-sync.md on the server). Pure functions, so the
 * rules can be tested without a database or a server.
 */
import { type HighlightTint } from "@/colors"
import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"
import { type UUID } from "@/uuid"

export type AnnotationFormat = "ebook" | "readaloud"

export type ServerReadiumPosition = {
  href: string
  progression: number | null
  cssSelector: string | null
}

/** An annotation as the server sends it */
export type ServerAnnotation = {
  uuid: UUID
  book: UUID
  kind: "highlight" | "note" | "bookmark"
  format: AnnotationFormat
  created: string
  modified: string
  deleted: string | null
  device: { id: string; name: string }
  progression: number | null
  chapter: string | null
  quote: string | null
  prefix: string | null
  suffix: string | null
  note: string | null
  color: string | null
  style: string | null
  anchor: "pending" | "exact" | "relocated" | "unanchored"
  readium?: Partial<Record<AnnotationFormat, ServerReadiumPosition>>
  revision: number
}

/** An annotation as a device sends it */
export type AnnotationPayload = {
  uuid: UUID
  book: UUID
  kind: "highlight" | "note" | "bookmark"
  format: AnnotationFormat
  created: string
  modified: string
  deleted?: string
  device: { id: string; name: string }
  progression?: number | null
  chapter?: string | null
  quote?: string | null
  prefix?: string | null
  suffix?: string | null
  note?: string | null
  color?: string | null
  style?: string | null
  readium?: ServerReadiumPosition | null
}

export type SyncContext = {
  bookUuid: UUID
  format: AnnotationFormat
  device: { id: string; name: string }
}

export type LocalHighlight = {
  uuid: UUID
  bookUuid: UUID
  color: HighlightTint
  locator: ReadiumLocator
  dirty: "true" | "false"
  modifiedAt: string | null
  note: string | null
  style: string | null
  createdAt: string
  updatedAt: string
}

export type LocalBookmark = {
  uuid: UUID
  bookUuid: UUID
  locator: ReadiumLocator
  dirty: "true" | "false"
  modifiedAt: string | null
  note: string | null
  createdAt: string
  updatedAt: string
}

export type LocalDeletion = { uuid: UUID; bookUuid: UUID; deletedAt: string }

/** The server's limits (MAX_CONTEXT_LENGTH and MAX_QUOTE_LENGTH) */
const MAX_CONTEXT_LENGTH = 200
const MAX_QUOTE_LENGTH = 8000
export const MAX_BATCH_SIZE = 200

/**
 * SQLite's CURRENT_TIMESTAMP ("2026-12-15 10:00:00", UTC) as ISO 8601.
 * Already-ISO values come back unchanged.
 */
export function sqliteTimeToIso(value: string): string {
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) {
    return `${value.replace(" ", "T")}.000Z`
  }
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toISOString()
}

function modifiedOf(item: { modifiedAt: string | null; updatedAt: string }) {
  return item.modifiedAt ?? sqliteTimeToIso(item.updatedAt)
}

function nonEmpty(value: string | null | undefined) {
  return value?.trim() ? value : null
}

function readiumPosition(locator: ReadiumLocator): ServerReadiumPosition {
  return {
    href: locator.href,
    progression: locator.locations?.progression ?? null,
    cssSelector: locator.locations?.cssSelector ?? null,
  }
}

function totalProgression(locator: ReadiumLocator) {
  const value = locator.locations?.totalProgression
  return value === undefined ? null : Math.min(1, Math.max(0, value))
}

/** What to send for a highlight; null when it has no text to place it by. */
export function highlightPayload(
  highlight: LocalHighlight,
  context: SyncContext,
): AnnotationPayload | null {
  const quote = nonEmpty(highlight.locator.text?.highlight)
  if (!quote || quote.length > MAX_QUOTE_LENGTH) return null
  const before = nonEmpty(highlight.locator.text?.before)
  const after = nonEmpty(highlight.locator.text?.after)
  return {
    uuid: highlight.uuid,
    book: context.bookUuid,
    kind: highlight.note ? "note" : "highlight",
    format: context.format,
    created: sqliteTimeToIso(highlight.createdAt),
    modified: modifiedOf(highlight),
    device: context.device,
    progression: totalProgression(highlight.locator),
    chapter: nonEmpty(highlight.locator.title),
    quote,
    prefix: before ? before.slice(-MAX_CONTEXT_LENGTH) : null,
    suffix: after ? after.slice(0, MAX_CONTEXT_LENGTH) : null,
    note: highlight.note,
    color: highlight.color,
    style: highlight.style,
    readium: readiumPosition(highlight.locator),
  }
}

export function bookmarkPayload(
  bookmark: LocalBookmark,
  context: SyncContext,
): AnnotationPayload {
  return {
    uuid: bookmark.uuid,
    book: context.bookUuid,
    kind: "bookmark",
    format: context.format,
    created: sqliteTimeToIso(bookmark.createdAt),
    modified: modifiedOf(bookmark),
    device: context.device,
    progression: totalProgression(bookmark.locator),
    chapter: nonEmpty(bookmark.locator.title),
    note: bookmark.note,
    readium: readiumPosition(bookmark.locator),
  }
}

export function deletionPayload(
  deletion: LocalDeletion,
  context: SyncContext,
): AnnotationPayload {
  return {
    uuid: deletion.uuid,
    book: context.bookUuid,
    // The server only needs the id to delete it everywhere
    kind: "highlight",
    format: context.format,
    created: deletion.deletedAt,
    modified: deletion.deletedAt,
    deleted: deletion.deletedAt,
    device: context.device,
  }
}

const TINTS: Partial<Record<string, HighlightTint>> = {
  yellow: "yellow",
  red: "red",
  orange: "red",
  green: "green",
  olive: "green",
  blue: "blue",
  cyan: "blue",
  magenta: "magenta",
  purple: "magenta",
  pink: "magenta",
}

/**
 * The app's closest colour to another device's. Colours are stored on the
 * server as each device named them; the app shows the nearest of its own
 * five, and yellow for anything else.
 */
export function tintFor(color: string | null): HighlightTint {
  return TINTS[color?.trim().toLowerCase() ?? ""] ?? "yellow"
}

/**
 * A Readium locator for a server annotation, from the position the server
 * worked out for this copy of the book (or the other copy when it only has
 * that one). Null until the server has placed it.
 */
export function locatorFor(
  annotation: ServerAnnotation,
  format: AnnotationFormat,
): ReadiumLocator | null {
  const other = format === "ebook" ? "readaloud" : "ebook"
  const position = annotation.readium?.[format] ?? annotation.readium?.[other]
  if (!position) return null
  const quote = nonEmpty(annotation.quote)
  return {
    href: position.href,
    type: "application/xhtml+xml",
    ...(annotation.chapter && { title: annotation.chapter }),
    locations: {
      progression: position.progression ?? 0,
      ...(annotation.progression !== null && {
        totalProgression: annotation.progression,
      }),
      ...(position.cssSelector && { cssSelector: position.cssSelector }),
    },
    ...(quote && {
      text: {
        highlight: quote,
        ...(annotation.prefix && { before: annotation.prefix }),
        ...(annotation.suffix && { after: annotation.suffix }),
      },
    }),
  }
}

export type PullChange =
  | { type: "deleteHighlight"; uuid: UUID }
  | { type: "deleteBookmark"; uuid: UUID }
  | {
      type: "addHighlight"
      uuid: UUID
      color: HighlightTint
      locator: ReadiumLocator
      note: string | null
      style: string | null
      modifiedAt: string
    }
  | {
      type: "updateHighlight"
      uuid: UUID
      color: HighlightTint
      locator: ReadiumLocator | null
      note: string | null
      style: string | null
      modifiedAt: string
    }
  | {
      type: "addBookmark"
      uuid: UUID
      locator: ReadiumLocator
      note: string | null
      modifiedAt: string
    }
  | {
      type: "updateBookmark"
      uuid: UUID
      note: string | null
      modifiedAt: string
    }

/**
 * What the changes from the server mean for this device's copy of a book.
 *
 * - A deletion removes the highlight or bookmark here too (a deletion wins).
 * - Anything changed here and not yet accepted by the server is left alone;
 *   the next push decides which edit is newer.
 * - Highlights and bookmarks the server hasn't placed yet are skipped. Once
 *   the server places one, it sends it again.
 * - Notes without highlighted text show in the all-books list, not in the
 *   reader.
 */
export function planPull(
  local: {
    highlights: LocalHighlight[]
    bookmarks: LocalBookmark[]
    deletions: LocalDeletion[]
  },
  changes: ServerAnnotation[],
  format: AnnotationFormat,
): PullChange[] {
  const highlights = new Map(local.highlights.map((h) => [h.uuid, h]))
  const bookmarks = new Map(local.bookmarks.map((b) => [b.uuid, b]))
  const deleted = new Set(local.deletions.map((d) => d.uuid))

  // The last copy of each annotation is the newest
  const latest = new Map<UUID, ServerAnnotation>()
  for (const change of changes) latest.set(change.uuid, change)

  const plan: PullChange[] = []
  for (const annotation of latest.values()) {
    const highlight = highlights.get(annotation.uuid)
    const bookmark = bookmarks.get(annotation.uuid)

    if (annotation.deleted) {
      if (highlight)
        plan.push({ type: "deleteHighlight", uuid: annotation.uuid })
      if (bookmark) plan.push({ type: "deleteBookmark", uuid: annotation.uuid })
      continue
    }
    if (deleted.has(annotation.uuid)) continue
    if (highlight?.dirty === "true" || bookmark?.dirty === "true") continue

    const quote = nonEmpty(annotation.quote)
    if (annotation.kind === "bookmark") {
      if (bookmark) {
        if (
          bookmark.note !== annotation.note ||
          bookmark.modifiedAt !== annotation.modified
        ) {
          plan.push({
            type: "updateBookmark",
            uuid: annotation.uuid,
            note: annotation.note,
            modifiedAt: annotation.modified,
          })
        }
        continue
      }
      if (highlight) continue
      const locator = locatorFor(annotation, format)
      if (!locator) continue
      plan.push({
        type: "addBookmark",
        uuid: annotation.uuid,
        locator,
        note: annotation.note,
        modifiedAt: annotation.modified,
      })
      continue
    }

    if (!quote || bookmark) continue
    const color = tintFor(annotation.color)
    if (highlight) {
      const textChanged = highlight.locator.text?.highlight !== quote
      const locator = textChanged ? locatorFor(annotation, format) : null
      if (
        highlight.color !== color ||
        highlight.note !== annotation.note ||
        highlight.style !== annotation.style ||
        highlight.modifiedAt !== annotation.modified ||
        locator
      ) {
        plan.push({
          type: "updateHighlight",
          uuid: annotation.uuid,
          color,
          locator,
          note: annotation.note,
          style: annotation.style,
          modifiedAt: annotation.modified,
        })
      }
      continue
    }
    const locator = locatorFor(annotation, format)
    if (!locator) continue
    plan.push({
      type: "addHighlight",
      uuid: annotation.uuid,
      color,
      locator,
      note: annotation.note,
      style: annotation.style,
      modifiedAt: annotation.modified,
    })
  }
  return plan
}
