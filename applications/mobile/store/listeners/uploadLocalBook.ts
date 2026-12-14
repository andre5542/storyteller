import { Directory, File, Paths } from "expo-file-system"
import * as SecureStore from "expo-secure-store"

import { getBook } from "@/database/books"
import { describeError } from "@/describeError"
import { findServerDuplicate } from "@/lib/findServerDuplicate"
import { encodeMultipart } from "@/lib/multipart"
import { routeServerUrl } from "@/lib/serverRoute"
import {
  type ZipEntrySource,
  epubEntryOrder,
  writeStoredZip,
} from "@/lib/storedZip"
import { type ChunkReader, TusUploadError, tusUpload } from "@/lib/tusUpload"
import { logger } from "@/logger"
import { bookUploadRequested } from "@/store/actions"
import { type AppDispatch } from "@/store/appState"
import { localApi } from "@/store/localApi"
import { getLocalBookExtractedUrl } from "@/store/persistence/files"
import { serverApi } from "@/store/serverApi"
import { transferFeedbackSlice } from "@/store/slices/transferFeedbackSlice"
import { type UUID } from "@/uuid"

import { startAppListening } from "./listenerMiddleware"

// The web uploader sends the whole file at once unless the server sets a
// chunk size. A phone reads each chunk into memory, so cap it.
const DEFAULT_CHUNK_SIZE = 5 * 1024 * 1024
const MAX_CHUNK_SIZE = 20 * 1024 * 1024
// Packing reads and writes the book once more; count it as a fifth of the bar.
const PACKING_SHARE = 0.2

const { actions } = transferFeedbackSlice

function uploadFilename(title: string, uuid: UUID): string {
  const stem = title
    .replace(/[/\\:*?"<>|\p{Cc}]/gu, "")
    .trim()
    .slice(0, 120)
  return `${stem || uuid}.epub`
}

export async function getChunkSize(
  baseUrl: string,
  token: string,
): Promise<number> {
  try {
    const response = await fetch(
      new URL("/api/v2/settings/maxUploadChunkSize", baseUrl),
      { headers: { Authorization: `Bearer ${token}` }, credentials: "omit" },
    )
    if (!response.ok) return DEFAULT_CHUNK_SIZE
    const { maxUploadChunkSize } = (await response.json()) as {
      maxUploadChunkSize?: number | null
    }
    if (typeof maxUploadChunkSize === "number" && maxUploadChunkSize > 0) {
      return Math.min(maxUploadChunkSize, MAX_CHUNK_SIZE)
    }
  } catch {
    // an older server, or a hiccup: the default is fine
  }
  return DEFAULT_CHUNK_SIZE
}

export function openReader(file: File): ChunkReader {
  const handle = file.open()
  return {
    size: handle.size ?? 0,
    read: (length) => handle.readBytes(length),
    close: () => {
      handle.close()
    },
  }
}

function listFiles(directory: Directory, prefix = ""): ZipEntrySource[] {
  return directory.list().flatMap((entry): ZipEntrySource[] => {
    const name = `${prefix}${entry.name}`
    if (entry instanceof Directory) return listFiles(entry, `${name}/`)
    return [
      {
        name,
        size: entry.size,
        open: () => {
          const handle = entry.open()
          return {
            read: (length) => handle.readBytes(length),
            close: () => {
              handle.close()
            },
          }
        },
      },
    ]
  })
}

const COVER_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
}

/**
 * Sets the book's cover on the server through the book update endpoint, with
 * no other field changed. Servers have accepted a cover this way since before
 * this fork's first release.
 */
async function sendCover(
  baseUrl: string,
  token: string,
  uuid: UUID,
  relativeCoverPath: string,
) {
  const cover = new File(Paths.document, relativeCoverPath)
  if (!cover.exists) throw new Error("the cover file is missing")
  const extension = cover.extension.toLowerCase()
  const { body, contentType } = encodeMultipart([
    {
      name: "textCover",
      filename: `cover${extension}`,
      type: COVER_TYPES[extension] ?? "application/octet-stream",
      data: await cover.bytes(),
    },
  ])
  const response = await fetch(new URL(`/api/v2/books/${uuid}`, baseUrl), {
    method: "PUT",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": contentType },
    body,
    credentials: "omit",
  })
  if (!response.ok) {
    const message = await response.text().catch(() => "")
    throw new Error(message.trim() || `${response.status}`)
  }
}

/**
 * The phone keeps an imported book only as its extracted folder, so pack it
 * back into an EPUB in the cache folder for the upload.
 */
async function packBook(
  uuid: UUID,
  format: "ebook" | "readaloud",
  onProgress: (fraction: number) => void,
): Promise<File> {
  const source = new Directory(getLocalBookExtractedUrl(uuid, format))
  if (!source.exists) {
    throw new Error("the book's files aren't on this phone")
  }
  const target = new File(Paths.cache, `upload-${uuid}.epub`)
  if (target.exists) target.delete()
  target.create()
  const handle = target.open()
  try {
    await writeStoredZip(
      epubEntryOrder(listFiles(source)),
      { write: (bytes) => handle.writeBytes(bytes) },
      { onProgress },
    )
  } catch (e) {
    handle.close()
    target.delete()
    throw e
  }
  handle.close()
  return target
}

/**
 * Send a book that exists only on this phone to the user's server, so it
 * syncs to their other devices. The server keeps the phone's book id, so the
 * next library sync links the two copies and the phone keeps its download.
 * Never throws: any problem is shown as a message.
 */
async function uploadLocalBook(dispatch: AppDispatch, uuid: UUID) {
  const book = await getBook(uuid)
  if (!book || book.serverUuid) return

  const format =
    book.readaloud?.downloadStatus === "DOWNLOADED" ? "readaloud" : "ebook"

  const { data: servers = [] } = await dispatch(
    localApi.endpoints.listServers.initiate(undefined, { subscribe: false }),
  )

  let lastFailure: string | null = "there's no server signed in on this phone"

  for (const server of servers) {
    const token = await SecureStore.getItemAsync(`server.${server.uuid}.token`)
    if (!token) continue

    const baseUrl = routeServerUrl(server.baseUrl)
    let packed: File | null = null

    try {
      const listing = await dispatch(
        serverApi.endpoints.listBooks.initiate(
          { serverUuid: server.uuid },
          { subscribe: false, forceRefetch: true },
        ),
      )
      if (listing.error || !listing.data) {
        lastFailure = "the server couldn't be reached"
        continue
      }

      if (findServerDuplicate(listing.data, book)) {
        dispatch(
          actions.bookTransferNoticed(
            `"${book.title}" is already on your server, so it wasn't uploaded again.`,
          ),
        )
        return
      }

      dispatch(actions.bookUploadProgressed(0))
      packed = await packBook(uuid, format, (fraction) =>
        dispatch(actions.bookUploadProgressed(fraction * PACKING_SHARE)),
      )

      const chunkSize = await getChunkSize(baseUrl, token)
      const reader = openReader(packed)
      try {
        await tusUpload({
          baseUrl,
          token,
          reader,
          chunkSize,
          metadata: {
            bookUuid: uuid,
            filename: uploadFilename(book.title, uuid),
            filetype: "application/epub+zip",
          },
          onProgress: (fraction) =>
            dispatch(
              actions.bookUploadProgressed(
                PACKING_SHARE + fraction * (1 - PACKING_SHARE),
              ),
            ),
        })
      } finally {
        reader.close()
      }

      // Older servers answer success even when they couldn't add the book,
      // so check that it's there before saying so.
      const check = await dispatch(
        serverApi.endpoints.getBook.initiate(
          { serverUuid: server.uuid, bookUuid: uuid },
          { subscribe: false, forceRefetch: true },
        ),
      )
      if (check.error || !check.data) {
        lastFailure =
          "the server took the file but didn't add the book. Updating the server usually fixes this"
        break
      }

      logger.info(`Uploaded local book ${uuid} to server ${server.uuid}`)

      // Servers from before Dec 4 2026 drop the cover of an uploaded EPUB,
      // and the server may not read one from every book. Send the cover the
      // phone has, the way the web's book editor does.
      const serverCover =
        check.data.ebook?.cover?.sha256 ?? check.data.readaloud?.cover?.sha256
      let coverNote = ""
      if (!serverCover && book.ebookCoverUrl) {
        try {
          await sendCover(baseUrl, token, uuid, book.ebookCoverUrl)
        } catch (e) {
          logger.error(`Failed to send the cover of ${uuid}`)
          logger.error(describeError(e))
          coverNote = ` Its cover couldn't be sent: ${describeError(e)}`
        }
      }

      dispatch(
        actions.bookTransferNoticed(
          `"${book.title}" is on your server now.${coverNote}`,
        ),
      )
      dispatch(
        serverApi.endpoints.listBooks.initiate(
          { serverUuid: server.uuid },
          { subscribe: false, forceRefetch: true },
        ),
      )
      return
    } catch (e) {
      logger.error(`Failed to upload local book ${uuid}`)
      logger.error(describeError(e))
      // The server saved the book but a later step, like reading its cover,
      // failed: it is on the server and will sync, so say what went wrong
      // without calling it a failed upload.
      if (
        e instanceof TusUploadError &&
        e.message.startsWith("Book was imported, but some steps failed")
      ) {
        dispatch(
          actions.bookTransferNoticed(
            `"${book.title}" was uploaded, but the server reported a problem: ${e.message}`,
          ),
        )
        dispatch(
          serverApi.endpoints.listBooks.initiate(
            { serverUuid: server.uuid },
            { subscribe: false, forceRefetch: true },
          ),
        )
        return
      }
      // Not allowed to add books here: try the next server.
      if (
        e instanceof TusUploadError &&
        (e.status === 401 || e.status === 403)
      ) {
        lastFailure = "your account can't add books to the server"
        continue
      }
      lastFailure = describeError(e)
      break
    } finally {
      if (packed?.exists) packed.delete()
      dispatch(actions.bookUploadSettled())
    }
  }

  dispatch(
    actions.bookTransferFailed(
      `Couldn't upload "${book.title}": ${lastFailure}`,
    ),
  )
}

startAppListening({
  actionCreator: bookUploadRequested,
  effect: async (action, listenerApi) => {
    try {
      await uploadLocalBook(listenerApi.dispatch, action.payload.bookUuid)
    } catch (e) {
      logger.error("Upload of a local book stopped unexpectedly")
      logger.error(describeError(e))
      listenerApi.dispatch(
        actions.bookTransferFailed(
          `Couldn't upload the book: ${describeError(e)}`,
        ),
      )
      listenerApi.dispatch(actions.bookUploadSettled())
    }
  },
})
