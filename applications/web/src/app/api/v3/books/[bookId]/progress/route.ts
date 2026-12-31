import { flattenError, z } from "zod"

import { withHasPermission } from "@/auth/auth.ts"
import { getBook } from "@/database/books.ts"
import {
  logPositionUpdate,
  safeSnapshot,
  snapshotV3Progression,
} from "@/database/positionUpdateLog"
import {
  deletePositionIfOlder,
  getPosition,
  PositionConflictError,
  upsertPosition,
} from "@/database/positions.ts"
import {
  deleteStaleProgressions,
  getProgressionDocument,
  ProgressionConflictError,
  ProgressionNoopError,
  upsertProgression,
} from "@/database/progressions.ts"
import { getStorytellerBaseUrl } from "@/deviceAuthorization.ts"
import { env } from "@/env.ts"
import { logger } from "@/logging.ts"
import { entries } from "@/objects.ts"
import { locatorFromReferences } from "@/progress/locators/fromReferences.ts"
import { locatorToProgressionDocument } from "@/progress/locators/toProgressionDocument.ts"
import { progressionByFormat } from "@/progress/percentages.ts"
import { resolveReferences } from "@/progress/references.ts"
import { type UriReference } from "@/progress/uriReference.ts"
import { uuidv4 } from "@/schemas/uuid.ts"
import {
  type ProgressionDocument,
  ProgressionDocumentSchema,
} from "@/schemas/v3/progress.ts"
import { describeUserAgent } from "@/userAgent"

type Params = Promise<{
  bookId: string
}>

export const POST = withHasPermission<Params>("bookRead")(async (
  request,
  context,
) => {
  if (env.STORYTELLER_DEMO_MODE) {
    return new Response(null, { status: 403 })
  }

  const bookUuidResult = z.safeParse(uuidv4, (await context.params).bookId)
  if (!bookUuidResult.success) {
    return Response.json(flattenError(bookUuidResult.error), { status: 400 })
  }

  const formatResult = z.safeParse(
    z.enum(["ebook", "audiobook", "readaloud"]),
    request.nextUrl.searchParams.get("format"),
  )
  if (!formatResult.success) {
    return Response.json(flattenError(formatResult.error), { status: 400 })
  }

  const format = formatResult.data
  const bookUuid = bookUuidResult.data
  const userId = request.auth.user.id
  const book = await getBook(bookUuid, userId)
  if (!book) {
    return Response.json(
      { message: `Could not find book with id ${bookUuid}` },
      { status: 404 },
    )
  }
  const userAgent = request.headers.get("User-Agent")
  const from = await safeSnapshot(() =>
    snapshotV3Progression(userId, bookUuid, format),
  )

  const body: unknown = await request.json()
  const progressionDocumentResult = z.safeParse(ProgressionDocumentSchema, body)
  if (!progressionDocumentResult.success) {
    await logPositionUpdate({
      userId,
      bookUuid,
      api: "v3",
      format,
      outcome: "rejected",
      reason: "Invalid progression document",
      deviceName: describeUserAgent(userAgent),
      userAgent,
      from,
    })
    return Response.json(flattenError(progressionDocumentResult.error), {
      status: 400,
    })
  }

  const progressionDocument = progressionDocumentResult.data
  const logEntry = {
    userId,
    bookUuid,
    api: "v3" as const,
    format,
    deviceId: progressionDocument.device.id,
    deviceName: progressionDocument.device.name,
    userAgent,
    clientModified: new Date(progressionDocument.modified).toISOString(),
    from,
    toProgression: progressionDocument.progression,
    toLocation:
      progressionDocument.title ?? progressionDocument.references[0] ?? null,
  }

  const references = await resolveReferences(
    book,
    format,
    progressionDocument.references,
  )

  const { references: _, ...progression } = progressionDocument

  let locator: Awaited<ReturnType<typeof locatorFromReferences>> = null
  try {
    locator = await locatorFromReferences(book, references)
  } catch (e) {
    logger.debug({
      msg: "Failed to downgrade progression document to v2 locator",
      err: e,
    })
  }

  const progressions = await progressionByFormat(
    book,
    references,
    { format, progression: progression.progression },
    locator?.locations?.totalProgression,
  )
  const progressionDocuments = Object.fromEntries(
    entries(references).map(([key, refs]) => [
      key,
      {
        ...progression,
        progression: progressions[key] ?? progression.progression,
        references: refs,
      },
    ]),
  ) as Record<
    "ebook" | "audiobook" | "readaloud",
    typeof progression & { references: UriReference[] }
  >

  const result = progressionDocuments[format]

  try {
    await upsertProgression(userId, bookUuid, format, progressionDocuments)
  } catch (e) {
    if (e instanceof ProgressionConflictError) {
      await logPositionUpdate({
        ...logEntry,
        outcome: "rejected",
        reason: "Server has a newer position",
      })
      return Response.json({ message: e.message }, { status: 409 })
    }
    if (e instanceof ProgressionNoopError) {
      await logPositionUpdate({ ...logEntry, outcome: "unchanged" })
      return Response.json(result, { status: 200 })
    }

    await logPositionUpdate({
      ...logEntry,
      outcome: "error",
      reason: e instanceof Error ? e.message : String(e),
    })
    throw e
  }

  await logPositionUpdate({ ...logEntry, outcome: "accepted" })

  const modified = new Date(progressionDocument.modified)

  // Formats this position couldn't be converted to would otherwise keep
  // their previous, older position and serve it as current.
  try {
    await deleteStaleProgressions(
      userId,
      bookUuid,
      (["ebook", "readaloud", "audiobook"] as const).filter(
        (other) => !references[other],
      ),
      modified,
    )
  } catch (e) {
    logger.error({ msg: "Failed to clear stale progressions", err: e })
  }

  try {
    // If the v3 progression write succeeds without conflict, also write
    // the equivalent v2 position
    if (locator) {
      try {
        await upsertPosition(userId, bookUuid, locator, modified.valueOf())
      } catch (e) {
        if (e instanceof PositionConflictError) {
          // ignore
        } else {
          throw e
        }
      }
    } else {
      // Same for the v2 position (the mobile app's read-aloud position)
      await deletePositionIfOlder(userId, bookUuid, modified.valueOf())
    }
  } catch (e) {
    logger.error({ msg: "Failed to update the v2 position", err: e })
  }

  return Response.json(
    {
      ...result,
      references: result.references.map((ref) => ref.href),
    } satisfies ProgressionDocument,
    { status: 201 },
  )
})

export const GET = withHasPermission<Params>("bookRead")(async (
  request,
  context,
) => {
  if (env.STORYTELLER_DEMO_MODE) {
    return new Response(null, { status: 403 })
  }

  const bookUuidResult = z.safeParse(uuidv4, (await context.params).bookId)
  if (!bookUuidResult.success) {
    return Response.json(flattenError(bookUuidResult.error), { status: 400 })
  }

  const formatResult = z.safeParse(
    z.enum(["ebook", "audiobook", "readaloud"]),
    request.nextUrl.searchParams.get("format"),
  )
  if (!formatResult.success) {
    return Response.json(flattenError(formatResult.error), { status: 400 })
  }

  const format = formatResult.data
  const bookUuid = bookUuidResult.data
  const userId = request.auth.user.id

  let progressionDocument = await getProgressionDocument(
    userId,
    bookUuid,
    format,
  )
  if (!progressionDocument) {
    // If there's no v3 progression, check if we have a v2 progression.
    // If we do, convert it on the fly
    const position = await getPosition(userId, bookUuid)

    if (!position) {
      // Not an error, just means start at the beginning
      return Response.json({ message: "No progression found" }, { status: 404 })
    }

    const book = await getBook(bookUuid, userId)
    if (!book) {
      return Response.json(
        { message: `Could not find book with id ${bookUuid}` },
        { status: 400 },
      )
    }
    const fallbackOrigin =
      request.headers.get("Origin") ?? request.nextUrl.origin
    let progressionResult!: Awaited<
      ReturnType<typeof locatorToProgressionDocument>
    >
    try {
      const baseUrl = await getStorytellerBaseUrl(fallbackOrigin)
      progressionResult = await locatorToProgressionDocument(
        book,
        position.locator,
        position.timestamp,
        { id: baseUrl, name: "Unknown" },
      )
      if (!progressionResult) {
        return Response.json(
          { message: "No progression found" },
          { status: 404 },
        )
      }
    } catch {
      // If we throw while attempting to upgrade the
      // v2 position, just return not found as if there
      // waa no v2 position
      return Response.json({ message: "No progression found" }, { status: 404 })
    }
    try {
      await upsertProgression(userId, bookUuid, null, progressionResult)
    } catch (e) {
      // ignore
      logger.debug({ msg: `Failed to save newly migrated v3`, err: e })
    }

    const converted = progressionResult[format]
    if (!converted) {
      // The position couldn't be placed in this format, for example the
      // ebook format of a book that only has a read-aloud EPUB.
      return Response.json({ message: "No progression found" }, { status: 404 })
    }

    progressionDocument = {
      ...converted,
      references: converted.references.map((ref) => ref.href),
    }
  }

  return Response.json(progressionDocument)
})
