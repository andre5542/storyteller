import { getVisibleBookUuids } from "@/database/annotations.ts"
import { db } from "@/database/connection.ts"
import { getUserSettings } from "@/database/userSettings.ts"
import {
  type ReadingSessionInput,
  type ReadingSessionUpsertResult,
  type SessionFormat,
  type SessionKind,
} from "@/schemas/v3/readingSessions.ts"
import {
  DEFAULT_STREAK_MINIMUM_MINUTES,
  STREAK_MINIMUM_SETTING,
} from "@/stats/sessionStats.ts"
import { type UUID } from "@/uuid.ts"

// Fork addition: storage for reading and listening sessions sent by devices.

/** A stored session, trimmed to what the stats need */
export type StoredSession = {
  uuid: UUID
  bookUuid: UUID
  kind: SessionKind
  format: SessionFormat
  deviceId: string
  deviceName: string
  started: number
  ended: number
  seconds: number
  utcOffset: number | null
  startProgression: number | null
  endProgression: number | null
  pages: number | null
}

function effectiveSeconds(input: ReadingSessionInput) {
  // Active time can't be longer than the time between start and end. Allow
  // a minute of slack for devices that round.
  const wall = Math.max(
    0,
    Math.round((Date.parse(input.ended) - Date.parse(input.started)) / 1000),
  )
  return Math.min(input.seconds, wall + 60)
}

/**
 * Saves a batch of sessions for a user. A session the server already has
 * keeps the larger total and the later end, so a device can resend a
 * session that is still open, or retry a batch, without adding time twice.
 */
export async function upsertReadingSessions(
  userId: UUID,
  inputs: ReadingSessionInput[],
): Promise<ReadingSessionUpsertResult[]> {
  const visibleBooks = await getVisibleBookUuids(userId, [
    ...new Set(inputs.map((input) => input.book)),
  ])

  return await db.transaction().execute(async (tr) => {
    const results: ReadingSessionUpsertResult[] = []

    for (const input of inputs) {
      if (!visibleBooks.has(input.book)) {
        results.push({
          uuid: input.uuid,
          status: "rejected",
          error: `Could not find book with id ${input.book}`,
        })
        continue
      }

      const seconds = effectiveSeconds(input)
      const started = new Date(input.started)
      const ended = new Date(input.ended)

      const existing = await tr
        .selectFrom("readingSession")
        .select([
          "userId",
          "bookUuid",
          "kind",
          "started",
          "ended",
          "seconds",
          "endProgression",
          "pages",
        ])
        .where("uuid", "=", input.uuid)
        .executeTakeFirst()

      if (!existing) {
        await tr
          .insertInto("readingSession")
          .values({
            uuid: input.uuid,
            userId,
            bookUuid: input.book,
            kind: input.kind,
            format: input.format,
            deviceId: input.device.id,
            deviceName: input.device.name,
            started,
            ended,
            seconds,
            utcOffset: input.utcOffset ?? null,
            startProgression: input.startProgression ?? null,
            endProgression: input.endProgression ?? null,
            pages: input.pages ?? null,
          })
          .execute()
        results.push({ uuid: input.uuid, status: "created" })
        continue
      }

      if (existing.userId !== userId) {
        results.push({
          uuid: input.uuid,
          status: "rejected",
          error: "This session id is already in use",
        })
        continue
      }

      if (existing.bookUuid !== input.book || existing.kind !== input.kind) {
        results.push({
          uuid: input.uuid,
          status: "rejected",
          error: "A session can't change its book or whether it was reading",
        })
        continue
      }

      const existingEnded = new Date(existing.ended).valueOf()
      const laterEnd = ended.valueOf() > existingEnded
      const moreTime = seconds > existing.seconds
      const morePages = (input.pages ?? 0) > (existing.pages ?? 0)

      if (!laterEnd && !moreTime && !morePages) {
        results.push({ uuid: input.uuid, status: "unchanged" })
        continue
      }

      await tr
        .updateTable("readingSession")
        .set({
          seconds: Math.max(seconds, existing.seconds),
          ...(laterEnd
            ? {
                ended,
                endProgression:
                  input.endProgression ?? existing.endProgression ?? null,
              }
            : {}),
          ...(morePages ? { pages: input.pages ?? null } : {}),
          updatedAt: new Date().toISOString(),
        })
        .where("uuid", "=", input.uuid)
        .execute()
      results.push({ uuid: input.uuid, status: "updated" })
    }

    return results
  })
}

/** Every session of a user, or of one book, oldest first, with the titles */
export async function getReadingSessions(
  userId: UUID,
  bookUuid?: UUID,
): Promise<{
  sessions: StoredSession[]
  titles: Record<string, string>
}> {
  let query = db
    .selectFrom("readingSession")
    .innerJoin("book", "book.uuid", "readingSession.bookUuid")
    .select([
      "readingSession.uuid",
      "readingSession.bookUuid",
      "readingSession.kind",
      "readingSession.format",
      "readingSession.deviceId",
      "readingSession.deviceName",
      "readingSession.started",
      "readingSession.ended",
      "readingSession.seconds",
      "readingSession.utcOffset",
      "readingSession.startProgression",
      "readingSession.endProgression",
      "readingSession.pages",
      "book.title as bookTitle",
    ])
    .where("readingSession.userId", "=", userId)
  if (bookUuid) query = query.where("readingSession.bookUuid", "=", bookUuid)
  const rows = await query.orderBy("readingSession.started", "asc").execute()

  const titles: Record<string, string> = {}
  const sessions = rows.map((row) => {
    titles[row.bookUuid] = row.bookTitle
    return {
      uuid: row.uuid,
      bookUuid: row.bookUuid,
      kind: row.kind,
      format: row.format,
      deviceId: row.deviceId,
      deviceName: row.deviceName,
      started: new Date(row.started).valueOf(),
      ended: new Date(row.ended).valueOf(),
      seconds: row.seconds,
      utcOffset: row.utcOffset,
      startProgression: row.startProgression,
      endProgression: row.endProgression,
      pages: row.pages,
    }
  })

  return { sessions, titles }
}

/**
 * How many minutes of reading or listening a day needs to count toward the
 * user's streak. The user can change it in their settings.
 */
export async function getStreakMinimumMinutes(userId: UUID): Promise<number> {
  const settings = await getUserSettings(userId)
  const value = settings[STREAK_MINIMUM_SETTING]
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.min(value, 24 * 60)
  }
  return DEFAULT_STREAK_MINIMUM_MINUTES
}
