import { removeAudiobookVersion } from "@/assets/audiobookVersions"
import { withHasPermission } from "@/auth/auth"
import {
  parseAudiobookVersionDetails,
  setAudiobookPrimaryInfo,
  updateAudiobookVersion,
} from "@/database/audiobookVersions"
import { getBook, getBookUuid, touchBook } from "@/database/books"
import { type UUID } from "@/uuid"

type Params = Promise<{ bookId: string; audiobookId: string }>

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

  const parsed = parseAudiobookVersionDetails(
    await request.json().catch(() => null),
  )
  if (!parsed.ok) {
    return Response.json({ message: parsed.message }, { status: 400 })
  }

  if (book.audiobook?.uuid === audiobookId) {
    await setAudiobookPrimaryInfo(book.uuid, parsed.details)
  } else {
    const found = await updateAudiobookVersion(
      book.uuid,
      audiobookId as UUID,
      parsed.details,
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
