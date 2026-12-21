// Fork addition: collects one user's own library data for the LLM export
// (./markdown.ts). Only what helps recommend books: no file paths, device
// ids, email addresses, Kindle addresses, tokens or server settings.

import { getAnnotationsForExport } from "@/database/annotations.ts"
import { getBooks } from "@/database/books.ts"
import { db } from "@/database/connection.ts"
import {
  DEFAULT_RATING_DIMENSIONS,
  type RatingDimensionScores,
} from "@/database/ratingDimensions.ts"
import {
  getReadingSessions,
  getStreakMinimumMinutes,
} from "@/database/readingSessions.ts"
import { getPreferenceDefaults } from "@/database/settings.ts"
import { resolveUserPreferences } from "@/database/userPreferencesTypes.ts"
import { getUserSettings } from "@/database/userSettings.ts"
import { summarizeSessions } from "@/stats/sessionStats.ts"
import { type UUID } from "@/uuid.ts"

import {
  type ExportAnnotation,
  type ExportBook,
  type LlmExportData,
} from "./markdown.ts"

function toIso(value: string | Date | null | undefined): string | null {
  if (value == null) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.valueOf()) ? null : date.toISOString()
}

/** When each book got its current status, for this user */
async function getStatusDates(userId: UUID): Promise<Map<string, string>> {
  const rows = await db
    .selectFrom("bookToStatus")
    .select(["bookUuid", "updatedAt"])
    .where("userId", "=", userId)
    .execute()
  const dates = new Map<string, string>()
  for (const row of rows) {
    // SQLite timestamps come back as "YYYY-MM-DD HH:MM:SS" in UTC
    const iso = toIso(
      row.updatedAt.includes("T") ? row.updatedAt : `${row.updatedAt}Z`,
    )
    if (iso) dates.set(row.bookUuid, iso)
  }
  return dates
}

/** The latest synced position in each book, in any format */
async function getLatestProgress(
  userId: UUID,
): Promise<Map<string, { progression: number; modified: string | null }>> {
  const rows = await db
    .selectFrom("progression")
    .select(["bookUuid", "progression", "modified"])
    .where("userId", "=", userId)
    .orderBy("modified", "desc")
    .execute()
  const latest = new Map<
    string,
    { progression: number; modified: string | null }
  >()
  for (const row of rows) {
    if (latest.has(row.bookUuid)) continue
    latest.set(row.bookUuid, {
      progression: Math.min(1, Math.max(0, row.progression)),
      modified: toIso(row.modified),
    })
  }
  return latest
}

async function getRatingDimensionLabels(
  userId: UUID,
): Promise<Record<string, string>> {
  const [settings, defaults] = await Promise.all([
    getUserSettings(userId),
    getPreferenceDefaults(),
  ])
  const { ratingDimensions } = resolveUserPreferences(settings, defaults)
  const labels: Record<string, string> = {}
  for (const dimension of [...DEFAULT_RATING_DIMENSIONS, ...ratingDimensions]) {
    labels[dimension.id] = dimension.label || dimension.id
  }
  return labels
}

export async function getLlmExportData(
  userId: UUID,
  options: { now: Date; timeZone: string },
): Promise<LlmExportData> {
  const [
    books,
    statusDates,
    progress,
    annotations,
    sessions,
    streakMinimumMinutes,
    ratingDimensionLabels,
  ] = await Promise.all([
    getBooks(null, userId, { includeManifest: false }),
    getStatusDates(userId),
    getLatestProgress(userId),
    getAnnotationsForExport(userId),
    getReadingSessions(userId),
    getStreakMinimumMinutes(userId),
    getRatingDimensionLabels(userId),
  ])

  const exportBooks: ExportBook[] = books.map((book) => {
    const position = progress.get(book.uuid)
    const dimensions = book.userBookRating?.dimensions as
      | RatingDimensionScores
      | string
      | null
      | undefined
    const parsedDimensions =
      typeof dimensions === "string"
        ? (JSON.parse(dimensions) as RatingDimensionScores)
        : (dimensions ?? null)
    return {
      uuid: book.uuid,
      title: book.title,
      subtitle: book.subtitle,
      authors: book.authors.map((author) => author.name),
      authorSort: book.authors[0]?.fileAs ?? book.authors[0]?.name ?? null,
      narrators: book.narrators.map((narrator) => narrator.name),
      series: book.series.map((series) => ({
        name: series.name,
        position: series.position,
      })),
      publicationDate: book.publicationDate,
      language: book.language,
      pageCount: book.pageCount ?? book.ebook?.pageCount ?? null,
      description: book.description,
      tags: book.tags.map((tag) => tag.name),
      collections: book.collections.map((collection) => collection.name),
      hasEbook: !!book.ebook && !book.ebook.missing,
      audio: book.audiobooks.map((audio) => ({
        kind: audio.kind,
        label: audio.label,
        duration: audio.duration,
        aligned: audio.aligned,
      })),
      readAlong: book.readaloud?.status === "ALIGNED",
      status: book.status
        ? {
            name: book.status.name,
            label: book.status.label,
            since: statusDates.get(book.uuid) ?? null,
          }
        : null,
      rating: book.userBookRating?.rating ?? null,
      ratingDimensions:
        parsedDimensions && Object.keys(parsedDimensions).length
          ? parsedDimensions
          : null,
      review: book.userBookRating?.review ?? null,
      communityRatings: book.externalData.map((external) => ({
        source: external.sourceName,
        rating: external.rating,
        max: external.sourceRatingMax,
      })),
      progress: position?.progression ?? null,
      lastPositionDate: position?.modified ?? null,
      addedDate: toIso(book.createdAt),
    }
  })

  const exportAnnotations: ExportAnnotation[] = annotations.map(
    (annotation) => ({
      book: annotation.book,
      kind: annotation.kind,
      chapter: annotation.chapter,
      quote: annotation.quote,
      note: annotation.note,
      created: annotation.created,
      progression: annotation.progression,
    }),
  )

  const stats =
    sessions.sessions.length > 0
      ? summarizeSessions(sessions.sessions, sessions.titles, {
          now: options.now.valueOf(),
          timeZone: options.timeZone,
          streakMinimumMinutes,
        })
      : null

  return {
    generatedAt: options.now,
    timeZone: options.timeZone,
    books: exportBooks,
    annotations: exportAnnotations,
    stats,
    ratingDimensionLabels,
  }
}
