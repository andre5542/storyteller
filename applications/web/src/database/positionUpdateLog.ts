import { db } from "@/database/connection"
import { type ReadiumLocator } from "@/database/positions"
import { logger } from "@/logging"
import { type UUID } from "@/uuid"

/**
 * Server-side log of every position update a client sends, accepted or not.
 *
 * This is a debugging aid for "why did my book jump back?" questions: it
 * records which device sent what, where the stored position was before, and
 * what the server did with it. Nothing reads it to decide a reader's
 * position, and a failure to write it never fails the client's request.
 */

export const POSITION_LOG_RETENTION_DAYS = 180

export type PositionUpdateApi = "v2" | "v3"
export type PositionUpdateFormat = "ebook" | "audiobook" | "readaloud"
export type PositionUpdateOutcome =
  | "accepted"
  // Only from older versions: a place sent again is no longer logged
  | "unchanged"
  | "rejected"
  | "error"

export type PositionSnapshot = {
  progression: number | null
  modified: string | null
  deviceName: string | null
  location: string | null
}

export type PositionUpdateLogInput = {
  userId: UUID
  bookUuid: UUID
  api: PositionUpdateApi
  format: PositionUpdateFormat | null
  outcome: PositionUpdateOutcome
  reason?: string | null
  deviceId?: string | null
  deviceName?: string | null
  userAgent?: string | null
  clientModified?: string | null
  from: PositionSnapshot | null
  toProgression?: number | null
  toLocation?: string | null
  receivedAt?: Date
}

export type PositionUpdateLogEntry = {
  uuid: UUID
  bookUuid: UUID
  bookTitle: string
  receivedAt: string
  api: PositionUpdateApi
  format: PositionUpdateFormat | null
  outcome: PositionUpdateOutcome
  reason: string | null
  deviceId: string | null
  deviceName: string | null
  userAgent: string | null
  clientModified: string | null
  fromProgression: number | null
  fromModified: string | null
  fromDeviceName: string | null
  fromLocation: string | null
  toProgression: number | null
  toLocation: string | null
}

const MAX_TEXT = 300

function clip(value: string | null | undefined) {
  if (value == null) return null
  return value.length > MAX_TEXT ? value.slice(0, MAX_TEXT) : value
}

function finiteOrNull(value: number | null | undefined) {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

function timestampToIso(timestamp: number | null | undefined) {
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return null
  const date = new Date(timestamp)
  return Number.isNaN(date.valueOf()) ? null : date.toISOString()
}

function dateToIso(value: Date | string | null | undefined) {
  if (value == null) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.valueOf()) ? null : date.toISOString()
}

function isoToDate(value: string | null | undefined) {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.valueOf()) ? null : date
}

function asText(value: unknown): string | null {
  if (value == null) return null
  if (typeof value === "string") return value
  if (value instanceof Date) return value.toISOString()
  return JSON.stringify(value)
}

/** A short, human-readable description of where a v2 locator points. */
export function describeLocator(
  locator: ReadiumLocator | null | undefined,
): string | null {
  if (!locator || typeof locator !== "object") return null
  const title = typeof locator.title === "string" ? locator.title : null
  const href = typeof locator.href === "string" ? locator.href : null
  return clip(title || href)
}

/** The book-wide progression a v2 locator carries, if any. */
export function locatorProgression(
  locator: ReadiumLocator | null | undefined,
): number | null {
  if (!locator || typeof locator !== "object") return null
  return finiteOrNull(locator.locations?.totalProgression)
}

/** The ISO time a v2 client claims for its position, if it is valid. */
export function v2ClientModified(timestamp: unknown) {
  return timestampToIso(typeof timestamp === "number" ? timestamp : null)
}

/** The stored v2 position for a book, as a log snapshot. */
export async function snapshotV2Position(
  userId: UUID,
  bookUuid: UUID,
): Promise<PositionSnapshot | null> {
  const row = await db
    .selectFrom("position")
    .select(["locator", "timestamp"])
    .where("userId", "=", userId)
    .where("bookUuid", "=", bookUuid)
    .executeTakeFirst()
  if (!row) return null

  // kysely's JSON plugin usually parses this already, but be defensive.
  let locator: ReadiumLocator | null = null
  const raw: unknown = row.locator
  if (typeof raw === "string") {
    try {
      locator = JSON.parse(raw) as ReadiumLocator
    } catch {
      locator = null
    }
  } else if (raw && typeof raw === "object") {
    locator = raw as ReadiumLocator
  }

  return {
    progression: finiteOrNull(locator?.locations?.totalProgression),
    modified: timestampToIso(row.timestamp),
    deviceName: null,
    location: describeLocator(locator),
  }
}

/** The stored v3 progression for one format, as a log snapshot. */
export async function snapshotV3Progression(
  userId: UUID,
  bookUuid: UUID,
  format: PositionUpdateFormat,
): Promise<PositionSnapshot | null> {
  const row = await db
    .selectFrom("progression")
    .select(["progression", "modified", "deviceName", "title"])
    .where("userId", "=", userId)
    .where("bookUuid", "=", bookUuid)
    .where("format", "=", format)
    .executeTakeFirst()
  if (!row) return null
  return {
    progression: finiteOrNull(row.progression),
    modified: dateToIso(row.modified),
    deviceName: clip(row.deviceName),
    location: clip(row.title),
  }
}

/**
 * Snapshot helper that never throws, so a logging problem can't turn a
 * position update into a 500.
 */
export async function safeSnapshot(
  read: () => Promise<PositionSnapshot | null>,
): Promise<PositionSnapshot | null> {
  try {
    return await read()
  } catch (err) {
    logger.warn({ msg: "Could not read position for the update log", err })
    return null
  }
}

/** Record one position update. Never throws. */
export async function logPositionUpdate(input: PositionUpdateLogInput) {
  try {
    const receivedAt = input.receivedAt ?? new Date()
    await db
      .insertInto("positionUpdateLog")
      .values({
        userId: input.userId,
        bookUuid: input.bookUuid,
        receivedAt,
        api: input.api,
        format: input.format,
        outcome: input.outcome,
        reason: clip(input.reason),
        deviceId: clip(input.deviceId),
        deviceName: clip(input.deviceName),
        userAgent: clip(input.userAgent),
        clientModified: isoToDate(input.clientModified),
        fromProgression: finiteOrNull(input.from?.progression),
        fromModified: isoToDate(input.from?.modified),
        fromDeviceName: clip(input.from?.deviceName),
        fromLocation: clip(input.from?.location),
        toProgression: finiteOrNull(input.toProgression),
        toLocation: clip(input.toLocation),
      })
      .execute()

    const cutoff = new Date(
      Date.now() - POSITION_LOG_RETENTION_DAYS * 24 * 60 * 60 * 1000,
    )
    await db
      .deleteFrom("positionUpdateLog")
      .where("userId", "=", input.userId)
      .where("receivedAt", "<", cutoff)
      .execute()
  } catch (err) {
    logger.warn({ msg: "Could not write position update log", err })
  }
}

export type PositionUpdateLogQuery = {
  bookUuid?: UUID | null
  /** Only entries received strictly before this ISO time (for paging). */
  before?: string | null
  limit?: number
}

export const POSITION_LOG_PAGE_SIZE = 200

/** A user's own log, newest first. */
export async function getPositionUpdateLog(
  userId: UUID,
  {
    bookUuid,
    before,
    limit = POSITION_LOG_PAGE_SIZE,
  }: PositionUpdateLogQuery = {},
): Promise<PositionUpdateLogEntry[]> {
  let query = db
    .selectFrom("positionUpdateLog")
    .innerJoin("book", "book.uuid", "positionUpdateLog.bookUuid")
    .select([
      "positionUpdateLog.uuid",
      "positionUpdateLog.bookUuid",
      "book.title as bookTitle",
      "positionUpdateLog.receivedAt",
      "positionUpdateLog.api",
      "positionUpdateLog.format",
      "positionUpdateLog.outcome",
      "positionUpdateLog.reason",
      "positionUpdateLog.deviceId",
      "positionUpdateLog.deviceName",
      "positionUpdateLog.userAgent",
      "positionUpdateLog.clientModified",
      "positionUpdateLog.fromProgression",
      "positionUpdateLog.fromModified",
      "positionUpdateLog.fromDeviceName",
      "positionUpdateLog.fromLocation",
      "positionUpdateLog.toProgression",
      "positionUpdateLog.toLocation",
    ])
    .where("positionUpdateLog.userId", "=", userId)

  if (bookUuid) {
    query = query.where("positionUpdateLog.bookUuid", "=", bookUuid)
  }
  if (before) {
    query = query.where("positionUpdateLog.receivedAt", "<", new Date(before))
  }

  const rows = await query
    .orderBy("positionUpdateLog.receivedAt", "desc")
    .orderBy("positionUpdateLog.uuid", "desc")
    .limit(Math.max(1, Math.min(limit, 1000)))
    .execute()

  // The result plugins turn ISO strings into Dates and JSON-looking strings
  // into objects, so normalize everything back to plain strings for the page.
  return rows.map((row) => ({
    ...row,
    bookTitle: asText(row.bookTitle) ?? "",
    receivedAt: dateToIso(row.receivedAt) ?? "",
    clientModified: dateToIso(row.clientModified),
    fromModified: dateToIso(row.fromModified),
    reason: asText(row.reason),
    deviceId: asText(row.deviceId),
    deviceName: asText(row.deviceName),
    userAgent: asText(row.userAgent),
    fromDeviceName: asText(row.fromDeviceName),
    fromLocation: asText(row.fromLocation),
    toLocation: asText(row.toLocation),
  }))
}

/** Books that appear in a user's log, for the filter menu. */
export async function getPositionUpdateLogBooks(userId: UUID) {
  return db
    .selectFrom("positionUpdateLog")
    .innerJoin("book", "book.uuid", "positionUpdateLog.bookUuid")
    .select(["positionUpdateLog.bookUuid", "book.title"])
    .select((eb) => eb.fn.max("positionUpdateLog.receivedAt").as("lastAt"))
    .where("positionUpdateLog.userId", "=", userId)
    .groupBy(["positionUpdateLog.bookUuid", "book.title"])
    .orderBy("lastAt", "desc")
    .execute()
}

export type RecentPositionUpdate = Omit<
  PositionUpdateLogEntry,
  "uuid" | "bookUuid" | "deviceId" | "fromModified"
> & { userName: string | null }

/**
 * Every user's position updates since `since`, newest first, for the
 * diagnostics export. Read-only.
 */
export async function getRecentPositionUpdates(
  since: Date,
  limit = 2000,
): Promise<RecentPositionUpdate[]> {
  const rows = await db
    .selectFrom("positionUpdateLog")
    .innerJoin("book", "book.uuid", "positionUpdateLog.bookUuid")
    .leftJoin("user", "user.id", "positionUpdateLog.userId")
    .select([
      "user.username as userName",
      "book.title as bookTitle",
      "positionUpdateLog.receivedAt",
      "positionUpdateLog.api",
      "positionUpdateLog.format",
      "positionUpdateLog.outcome",
      "positionUpdateLog.reason",
      "positionUpdateLog.deviceName",
      "positionUpdateLog.userAgent",
      "positionUpdateLog.clientModified",
      "positionUpdateLog.fromProgression",
      "positionUpdateLog.fromDeviceName",
      "positionUpdateLog.fromLocation",
      "positionUpdateLog.toProgression",
      "positionUpdateLog.toLocation",
    ])
    .where("positionUpdateLog.receivedAt", ">=", since)
    .orderBy("positionUpdateLog.receivedAt", "desc")
    .limit(limit)
    .execute()

  // Normalized the same way as getPositionUpdateLog, for the same reason.
  return rows.map((row) => ({
    ...row,
    userName: asText(row.userName),
    bookTitle: asText(row.bookTitle) ?? "",
    receivedAt: dateToIso(row.receivedAt) ?? "",
    clientModified: dateToIso(row.clientModified),
    reason: asText(row.reason),
    deviceName: asText(row.deviceName),
    userAgent: asText(row.userAgent),
    fromDeviceName: asText(row.fromDeviceName),
    fromLocation: asText(row.fromLocation),
    toLocation: asText(row.toLocation),
  }))
}
