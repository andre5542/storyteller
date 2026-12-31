import { withHasPermission } from "@/auth/auth"
import { getBook, getBookUuid } from "@/database/books"
import {
  describeLocator,
  locatorProgression,
  logPositionUpdate,
  safeSnapshot,
  snapshotV2Position,
  v2ClientModified,
} from "@/database/positionUpdateLog"
import {
  type Position,
  PositionConflictError,
  UnseenPositionError,
  getPosition,
  upsertPosition,
} from "@/database/positions"
import {
  deleteStaleProgressions,
  ProgressionConflictError,
  ProgressionNoopError,
  upsertProgression,
} from "@/database/progressions.ts"
import { getStorytellerBaseUrl } from "@/deviceAuthorization.ts"
import { env } from "@/env"
import { logger } from "@/logging.ts"
import { locatorToProgressionDocument } from "@/progress/locators/toProgressionDocument.ts"
import { describeUserAgent } from "@/userAgent"
import type { UUID } from "@/uuid"

type Params = Promise<{
  bookId: string
}>

/**
 * @summary Update the current position for a book
 * @desc If the timestamp in the provided position is earlier
 *       than the current stored position, this will return a 409
 *       response to indicate that the position was not updated,
 *       and the client should attempt to get the current position
 *       from the server.
 *
 *       A client can also send `lastSeen`: the timestamp of the last
 *       position it got from the server, or null if there was none. If
 *       another device has saved a position since, this returns a 409 with
 *       that `position` and changes nothing, so the client can ask which
 *       one to keep.
 */
export const POST = withHasPermission<Params>("bookRead")(async (
  request,
  context,
) => {
  if (env.STORYTELLER_DEMO_MODE) {
    return new Response(null, { status: 403 })
  }
  const body = (await request.json()) as Position & {
    lastSeen?: number | null
  }
  const { bookId } = await context.params
  let bookUuid: UUID

  try {
    bookUuid = await getBookUuid(bookId)
  } catch {
    return Response.json({ message: "Book not found" }, { status: 404 })
  }
  const user = request.auth.user
  const book = await getBook(bookUuid, user.id)
  if (!book) {
    return Response.json(
      { message: `Could not find book with id ${bookUuid}` },
      { status: 404 },
    )
  }

  const userAgent = request.headers.get("User-Agent")
  const from = await safeSnapshot(() => snapshotV2Position(user.id, bookUuid))
  const clientModified = v2ClientModified(body.timestamp)
  const logEntry = {
    userId: user.id,
    bookUuid,
    api: "v2" as const,
    format: null,
    deviceName: describeUserAgent(userAgent),
    userAgent,
    clientModified,
    from,
    toProgression: locatorProgression(body.locator),
    toLocation: describeLocator(body.locator),
  }

  try {
    await upsertPosition(
      user.id,
      bookUuid,
      body.locator,
      body.timestamp,
      false,
      body.lastSeen,
    )
  } catch (e) {
    if (e instanceof UnseenPositionError) {
      await logPositionUpdate({
        ...logEntry,
        outcome: "rejected",
        reason: "Another device moved since this one last looked",
      })
      return Response.json(
        {
          message: "Another device saved a newer position",
          position: e.position,
        },
        { status: 409 },
      )
    }
    if (e instanceof PositionConflictError) {
      await logPositionUpdate({
        ...logEntry,
        outcome: "rejected",
        reason:
          from?.modified && clientModified && from.modified > clientModified
            ? "Server has a newer position"
            : "Same timestamp, different position",
      })
      return Response.json(
        { message: "Position already exists with a later timestamp" },
        { status: 409 },
      )
    }
    await logPositionUpdate({
      ...logEntry,
      outcome: "error",
      reason: e instanceof Error ? e.message : String(e),
    })
    throw e
  }

  // The app sends the place of every downloaded book again and again. Those
  // repeats changed nothing, and were 9 out of 10 lines of the log.
  // The rest was done when the place first came, so there is nothing left to do.
  if (from?.modified != null && from.modified === clientModified) {
    return new Response(null, { status: 204 })
  }

  await logPositionUpdate({ ...logEntry, outcome: "accepted" })

  const fallbackOrigin = request.headers.get("Origin") ?? request.nextUrl.origin
  const baseUrl = await getStorytellerBaseUrl(fallbackOrigin)

  let progressionResult: Awaited<
    ReturnType<typeof locatorToProgressionDocument>
  > = null
  try {
    progressionResult = await locatorToProgressionDocument(
      book,
      body.locator,
      body.timestamp,
      {
        id: baseUrl,
        name: describeUserAgent(request.headers.get("User-Agent")) ?? "Unknown",
      },
    )
  } catch (e) {
    logger.debug({
      msg: "Failed to upgrade locator to v3 progression document",
      err: e,
    })
  }

  try {
    // If the upsert succeeds, also update the v3 progression document
    let conflict = false
    if (progressionResult) {
      try {
        await upsertProgression(user.id, bookUuid, null, progressionResult)
      } catch (e) {
        if (e instanceof ProgressionConflictError) {
          conflict = true
        } else if (e instanceof ProgressionNoopError) {
          // ignore
        } else {
          throw e
        }
      }
    }

    // Formats this position couldn't be converted to would otherwise keep
    // their previous, older position and serve it to v3 clients (KOReader,
    // CrossInk) as current. Leave them alone when a newer v3 progression
    // exists, since then this position isn't the latest.
    if (!conflict) {
      await deleteStaleProgressions(
        user.id,
        bookUuid,
        (["ebook", "readaloud", "audiobook"] as const).filter(
          (format) => !progressionResult?.[format],
        ),
        new Date(body.timestamp),
      )
    }
  } catch (e) {
    logger.error({
      msg: "Failed to update v3 progressions from the v2 position",
      err: e,
    })
  }

  return new Response(null, { status: 204 })
})

/**
 * @summary Get the current position for a book
 * @desc '
 */
export const GET = withHasPermission<Params>("bookRead")(async (
  request,
  context,
) => {
  const { bookId } = await context.params

  const bookUuid = await getBookUuid(bookId)
  const user = request.auth.user
  const position = await getPosition(user.id, bookUuid)

  if (!position)
    return Response.json({ message: "No position found" }, { status: 404 })

  return Response.json(position)
})
