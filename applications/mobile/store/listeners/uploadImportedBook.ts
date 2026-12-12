import { File } from "expo-file-system"
import * as SecureStore from "expo-secure-store"

import { describeError } from "@/describeError"
import { findServerDuplicate } from "@/lib/findServerDuplicate"
import { routeServerUrl } from "@/lib/serverRoute"
import { type ChunkReader, TusUploadError, tusUpload } from "@/lib/tusUpload"
import { logger } from "@/logger"
import { type AppDispatch } from "@/store/appState"
import { localApi } from "@/store/localApi"
import { getLocalBookArchiveUrl } from "@/store/persistence/files"
import { serverApi } from "@/store/serverApi"
import { transferFeedbackSlice } from "@/store/slices/transferFeedbackSlice"
import { type UUID } from "@/uuid"

// The web uploader sends the whole file at once unless the server sets a
// chunk size. A phone reads each chunk into memory, so cap it.
const DEFAULT_CHUNK_SIZE = 5 * 1024 * 1024
const MAX_CHUNK_SIZE = 20 * 1024 * 1024

export type ImportedBookInfo = {
  uuid: UUID
  title: string
  authors: { name: string }[]
  /** The name of the file the user picked, if it had one. */
  sourceName: string | null
}

function uploadFilename(book: ImportedBookInfo): string {
  if (book.sourceName?.toLowerCase().endsWith(".epub")) {
    const cleaned = book.sourceName.replace(/[/\\\p{Cc}]/gu, "").trim()
    if (cleaned.length > ".epub".length) return cleaned
  }
  const stem = book.title
    .replace(/[/\\:*?"<>|\p{Cc}]/gu, "")
    .trim()
    .slice(0, 120)
  return `${stem || book.uuid}.epub`
}

async function getChunkSize(baseUrl: string, token: string): Promise<number> {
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

function openReader(uri: string): ChunkReader {
  const handle = new File(uri).open()
  return {
    size: handle.size ?? 0,
    read: (length) => handle.readBytes(length),
    close: () => {
      handle.close()
    },
  }
}

/**
 * Send a book that was just imported on this phone to the user's server, so
 * it syncs to their other devices. The server keeps the phone's book id, so
 * the next library sync links the two copies and the phone keeps its
 * download. Never throws: the book is already saved on the phone, and any
 * problem is shown as a message.
 */
export async function uploadImportedBook(
  dispatch: AppDispatch,
  book: ImportedBookInfo,
): Promise<void> {
  const { actions } = transferFeedbackSlice

  const { data: servers = [] } = await dispatch(
    localApi.endpoints.listServers.initiate(undefined, { subscribe: false }),
  )

  let lastFailure: string | null = null

  for (const server of servers) {
    const token = await SecureStore.getItemAsync(`server.${server.uuid}.token`)
    if (!token) continue

    const baseUrl = routeServerUrl(server.baseUrl)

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
            `"${book.title}" is already on your server, so it was only added to this phone.`,
          ),
        )
        return
      }

      const chunkSize = await getChunkSize(baseUrl, token)
      const reader = openReader(getLocalBookArchiveUrl(book.uuid, "readaloud"))
      dispatch(actions.bookUploadProgressed(0))
      try {
        await tusUpload({
          baseUrl,
          token,
          reader,
          chunkSize,
          metadata: {
            bookUuid: book.uuid,
            filename: uploadFilename(book),
            filetype: "application/epub+zip",
          },
          onProgress: (fraction) =>
            dispatch(actions.bookUploadProgressed(fraction)),
        })
      } finally {
        reader.close()
      }

      logger.info(
        `Uploaded imported book ${book.uuid} to server ${server.uuid}`,
      )
      dispatch(
        serverApi.endpoints.listBooks.initiate(
          { serverUuid: server.uuid },
          { subscribe: false, forceRefetch: true },
        ),
      )
      return
    } catch (e) {
      logger.error(`Failed to upload imported book ${book.uuid}`)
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
      dispatch(actions.bookUploadSettled())
    }
  }

  if (lastFailure) {
    dispatch(
      actions.bookTransferFailed(
        `"${book.title}" was saved on this phone, but not uploaded: ${lastFailure}`,
      ),
    )
  }
}
