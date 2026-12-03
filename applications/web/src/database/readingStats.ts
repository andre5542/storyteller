import { db } from "@/database/connection"
import { type HistoryPoint } from "@/readingStats"
import { type UUID } from "@/uuid"

/**
 * All progression history for a user, oldest first, trimmed to the fields
 * the stats page needs. History is throttled to one point per book every
 * 5 minutes, so even years of daily use stays in the tens of thousands of
 * rows.
 */
export async function getReadingHistory(
  userId: UUID,
): Promise<{ points: HistoryPoint[]; titles: Record<string, string> }> {
  const rows = await db
    .selectFrom("progressionHistory")
    .innerJoin("book", "book.uuid", "progressionHistory.bookUuid")
    .select([
      "progressionHistory.bookUuid",
      "progressionHistory.modified",
      "progressionHistory.progression",
      "progressionHistory.deviceName",
      "progressionHistory.sourceFormat",
      "book.title as bookTitle",
    ])
    .where("progressionHistory.userId", "=", userId)
    .orderBy("progressionHistory.modified", "asc")
    .execute()

  const titles: Record<string, string> = {}
  const points: HistoryPoint[] = rows.map((row) => {
    titles[row.bookUuid] = row.bookTitle
    return {
      bookUuid: row.bookUuid,
      modified: new Date(row.modified).valueOf(),
      progression: row.progression,
      deviceName: row.deviceName,
      sourceFormat: row.sourceFormat,
    }
  })

  return { points, titles }
}
