import {
  AudiobookVersionError,
  swapAudiobookVersionWithMain,
} from "@/assets/audiobookVersions"
import { deleteProcessed } from "@/assets/fs"
import { filepathFolder } from "@/assets/library/paths"
import { scan } from "@/assets/library/scanner/scan"
import { type ScanFormat } from "@/assets/library/scanner/types"
import {
  getInternalReadaloudFilepath,
  getReadaloudFilepath,
} from "@/assets/paths"
import { withHasPermission } from "@/auth/auth"
import {
  type BookWithRelations,
  getBook,
  getBookUuid,
  touchBook,
} from "@/database/books"
import { getSettings } from "@/database/settings"
import { defaultMetadataFieldOverrides } from "@/database/settingsTypes"
import { logger } from "@/logging"

export const dynamic = "force-dynamic"

type Params = Promise<{ bookId: string; audiobookId: string }>

/**
 * Reads the swapped files back into the book's records (manifest,
 * fingerprint, duration, cover). Book metadata is left as it is, so the
 * audio files' tags don't rename the book or change its narrators.
 */
async function rescan(
  book: BookWithRelations,
  format: ScanFormat,
  filepath: string,
) {
  try {
    await scan({
      source: "api",
      request: {
        kind: "candidates",
        candidates: [
          {
            folder: filepathFolder(filepath),
            format,
            filepath,
            existingBook: book,
          },
        ],
      },
      options: {
        force: true,
        metadataFieldOverrides: defaultMetadataFieldOverrides("skip"),
      },
      // Not tied to the request: a closed page mustn't stop the rescan
      // halfway through
      signal: new AbortController().signal,
    })
  } catch (error) {
    logger.error({
      msg: `Could not rescan the ${format} of ${book.uuid} after changing its main audiobook`,
      err: error,
    })
  }
}

/**
 * @summary Make an audio version the main audiobook
 * @desc Fork addition. The version's files become the book's audiobook, and
 *       the old main audiobook becomes an extra version (with a new uuid).
 *       The read-aloud follows its audio: the old read-aloud is kept with
 *       the old main audiobook, and the new main audiobook brings back the
 *       read-aloud aligned to it, if it has one. Otherwise the book has no
 *       read-aloud until it is aligned again (POST .../process?restart=full).
 *       Responds with { audiobooks, readaloud: "restored" | "kept" | "none" }.
 */
export const POST = withHasPermission<Params>("bookUpdate")(async (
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

  const readaloudFilepath =
    book.readaloud?.filepath ??
    (book.ebook
      ? getReadaloudFilepath(book, await getSettings())
      : getInternalReadaloudFilepath(book))

  let result
  try {
    result = await swapAudiobookVersionWithMain(
      book,
      audiobookId as Parameters<typeof swapAudiobookVersionWithMain>[1],
      readaloudFilepath,
    )
  } catch (error) {
    if (error instanceof AudiobookVersionError) {
      return Response.json({ message: error.message }, { status: error.status })
    }
    throw error
  }

  let swapped = await getBook(book.uuid)
  if (swapped) {
    // The alignment cache (transcoded audio, transcriptions) was made from
    // the old main audiobook, so a later alignment must start fresh
    await deleteProcessed(swapped)
    if (swapped.audiobook) {
      await rescan(swapped, "audiobook", swapped.audiobook.filepath)
    }
    if (result.readaloud === "restored") {
      swapped = (await getBook(book.uuid)) ?? swapped
      await rescan(swapped, "readaloud", readaloudFilepath)
    }
  }

  const updated = await touchBook(book.uuid, request.auth.user.id)
  return Response.json({
    audiobooks: updated.audiobooks,
    readaloud: result.readaloud,
  })
})
