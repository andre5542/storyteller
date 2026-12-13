import { removeAudiobookVersion } from "@/assets/audiobookVersions"
import { withHasPermission } from "@/auth/auth"
import {
  type AudiobookKind,
  isAudiobookKind,
  setAudiobookPrimaryInfo,
  updateAudiobookVersion,
} from "@/database/audiobookVersions"
import { getBook, getBookUuid, touchBook } from "@/database/books"
import { type UUID } from "@/uuid"

type Params = Promise<{ bookId: string; audiobookId: string }>

const MAX_LABEL_LENGTH = 200

function parseUpdate(
  body: unknown,
):
  | { ok: true; update: { label?: string | null; kind?: AudiobookKind | null } }
  | { ok: false; message: string } {
  if (typeof body !== "object" || body === null) {
    return { ok: false, message: "Expected a JSON object" }
  }
  const { label, kind } = body as Record<string, unknown>
  const update: { label?: string | null; kind?: AudiobookKind | null } = {}

  if (label !== undefined) {
    if (label !== null && typeof label !== "string") {
      return { ok: false, message: "label must be a string or null" }
    }
    const trimmed = label?.trim() ?? ""
    if (trimmed.length > MAX_LABEL_LENGTH) {
      return {
        ok: false,
        message: `label must be at most ${MAX_LABEL_LENGTH} characters`,
      }
    }
    update.label = trimmed || null
  }

  if (kind !== undefined) {
    if (kind !== null && !isAudiobookKind(kind)) {
      return { ok: false, message: 'kind must be "narrated", "tts" or null' }
    }
    update.kind = kind
  }

  return { ok: true, update }
}

// Touching the book bumps its updated_at, so clients that sync changed
// books pick up the new version list, and tells open web pages.
async function emitUpdated(bookUuid: UUID, userId: UUID) {
  return await touchBook(bookUuid, userId)
}

/**
 * @summary Change an audio version's label or kind
 * @desc Fork addition. Body: { label?: string | null, kind?: "narrated" |
 *       "tts" | null }. Works for the main audiobook too.
 */
export const PATCH = withHasPermission<Params>("bookUpdate")(async (
  request,
  context,
) => {
  const { bookId, audiobookId } = await context.params
  const book = await getBook(await getBookUuid(bookId), request.auth.user.id)
  if (!book) {
    return Response.json(
      { message: `Could not find book with id ${bookId}` },
      { status: 404 },
    )
  }

  const parsed = parseUpdate(await request.json().catch(() => null))
  if (!parsed.ok) {
    return Response.json({ message: parsed.message }, { status: 400 })
  }

  if (book.audiobook?.uuid === audiobookId) {
    await setAudiobookPrimaryInfo(book.uuid, parsed.update)
  } else {
    const found = await updateAudiobookVersion(
      book.uuid,
      audiobookId as UUID,
      parsed.update,
    )
    if (!found) {
      return Response.json(
        { message: `Could not find audiobook ${audiobookId}` },
        { status: 404 },
      )
    }
  }

  const updated = await emitUpdated(book.uuid, request.auth.user.id)
  return Response.json(updated.audiobooks)
})

/**
 * @summary Delete an extra audio version
 * @desc Fork addition. Deletes the version and its files. The main
 *       audiobook can't be deleted here; remove it from the book's files
 *       instead once it has no other versions.
 */
export const DELETE = withHasPermission<Params>("bookUpdate")(async (
  request,
  context,
) => {
  const { bookId, audiobookId } = await context.params
  const book = await getBook(await getBookUuid(bookId), request.auth.user.id)
  if (!book) {
    return Response.json(
      { message: `Could not find book with id ${bookId}` },
      { status: 404 },
    )
  }

  if (book.audiobook?.uuid === audiobookId) {
    return Response.json(
      { message: "The main audiobook can't be deleted here" },
      { status: 409 },
    )
  }

  const deleted = await removeAudiobookVersion(book, audiobookId as UUID)
  if (!deleted) {
    return Response.json(
      { message: `Could not find audiobook ${audiobookId}` },
      { status: 404 },
    )
  }

  await emitUpdated(book.uuid, request.auth.user.id)
  return new Response(null, { status: 204 })
})
