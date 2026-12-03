import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"
import {
  MAX_HISTORY_ENTRIES_PER_BOOK,
  type PositionChangeCause,
  shouldRecordPositionChange,
} from "@/store/positionHistoryFormat"
import { type UUID } from "@/uuid"

import { db } from "./db"

async function getLatestHistoryEntry(bookUuid: UUID) {
  return await db
    .selectFrom("positionHistory")
    .selectAll()
    .where("bookUuid", "=", bookUuid)
    .orderBy("recordedAt", "desc")
    .orderBy("id", "desc")
    .limit(1)
    .executeTakeFirst()
}

/**
 * Adds a local position change to the book's history, unless it is steady
 * progress logged less than a minute ago. Keeps the newest
 * MAX_HISTORY_ENTRIES_PER_BOOK entries per book.
 */
export async function recordPositionChange(
  bookUuid: UUID,
  locator: ReadiumLocator,
  timestamp: number,
  cause: PositionChangeCause,
) {
  const recordedAt = Date.now()
  const latest = await getLatestHistoryEntry(bookUuid)

  if (!shouldRecordPositionChange(latest, { locator, recordedAt, cause })) {
    return
  }

  await db
    .insertInto("positionHistory")
    .values({
      bookUuid,
      locator: JSON.stringify(locator) as unknown as ReadiumLocator,
      timestamp,
      recordedAt,
      cause,
    })
    .execute()

  const cutoff = await db
    .selectFrom("positionHistory")
    .select("id")
    .where("bookUuid", "=", bookUuid)
    .orderBy("id", "desc")
    .offset(MAX_HISTORY_ENTRIES_PER_BOOK - 1)
    .limit(1)
    .executeTakeFirst()

  if (cutoff) {
    await db
      .deleteFrom("positionHistory")
      .where("bookUuid", "=", bookUuid)
      .where("id", "<", cutoff.id)
      .execute()
  }
}

/** The book's history, newest first. */
export async function getPositionHistory(bookUuid: UUID) {
  return await db
    .selectFrom("positionHistory")
    .selectAll()
    .where("bookUuid", "=", bookUuid)
    .orderBy("recordedAt", "desc")
    .orderBy("id", "desc")
    .execute()
}

/** Books that have any history, most recently changed first. */
export async function getBooksWithPositionHistory() {
  return await db
    .selectFrom("positionHistory")
    .innerJoin("book", "book.uuid", "positionHistory.bookUuid")
    .select(({ fn }) => [
      "book.uuid",
      "book.title",
      fn.max("positionHistory.recordedAt").as("lastRecordedAt"),
      fn.count<number>("positionHistory.id").as("entryCount"),
    ])
    .groupBy(["book.uuid", "book.title"])
    .orderBy("lastRecordedAt", "desc")
    .execute()
}
