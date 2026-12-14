import { File } from "expo-file-system"
import * as SecureStore from "expo-secure-store"

import { getBook } from "@/database/books"
import { getServer } from "@/database/servers"
import { describeError } from "@/describeError"
import {
  audioVersionUploadMetadata,
  audioVersionUploadPath,
} from "@/lib/audiobookVersions"
import { routeServerUrl } from "@/lib/serverRoute"
import { TusUploadError, tusUpload } from "@/lib/tusUpload"
import { logger } from "@/logger"
import { audioVersionUploadRequested } from "@/store/actions"
import { type AppDispatch } from "@/store/appState"
import { serverApi } from "@/store/serverApi"
import { transferFeedbackSlice } from "@/store/slices/transferFeedbackSlice"
import { randomUUID } from "@/uuid"

import { startAppListening } from "./listenerMiddleware"
import { getChunkSize, openReader } from "./uploadLocalBook"

const { actions } = transferFeedbackSlice

type Payload = ReturnType<typeof audioVersionUploadRequested>["payload"]

/**
 * Sends audio files picked on the phone to the book's server as a new audio
 * version. Never throws: any problem is shown as a message.
 */
async function uploadAudioVersion(dispatch: AppDispatch, payload: Payload) {
  const { bookUuid, label, kind } = payload
  const files = payload.files.map((picked) => ({
    file: new File(picked.uri),
    name: picked.name,
  }))
  const book = await getBook(bookUuid)
  const title = book?.title ?? "this book"

  try {
    if (!book?.serverUuid) {
      throw new Error("the book isn't on a server")
    }
    const server = await getServer(book.serverUuid)
    const token = await SecureStore.getItemAsync(`server.${server.uuid}.token`)
    if (!token) throw new Error("this phone isn't signed in to the server")

    const baseUrl = routeServerUrl(server.baseUrl)
    const chunkSize = await getChunkSize(baseUrl, token)
    const batchId = randomUUID()
    const totalBytes = files.reduce((sum, { file }) => sum + file.size, 0)
    let sentBytes = 0

    dispatch(actions.bookUploadProgressed(0))
    for (const { file, name } of files) {
      const reader = openReader(file)
      try {
        await tusUpload({
          baseUrl,
          token,
          reader,
          chunkSize,
          path: audioVersionUploadPath(bookUuid),
          metadata: audioVersionUploadMetadata({
            filename: name,
            label,
            kind,
            batchId,
            totalFiles: files.length,
          }),
          onProgress: (fraction) =>
            dispatch(
              actions.bookUploadProgressed(
                totalBytes
                  ? (sentBytes + fraction * reader.size) / totalBytes
                  : 1,
              ),
            ),
        })
      } finally {
        sentBytes += reader.size
        reader.close()
      }
    }

    // Refresh the book so the new version shows in the picker
    const check = await dispatch(
      serverApi.endpoints.getBook.initiate(
        { serverUuid: server.uuid, bookUuid },
        { subscribe: false, forceRefetch: true },
      ),
    )
    const versions = check.data?.audiobooks?.length ?? 0
    dispatch(
      actions.bookTransferNoticed(
        versions > 1
          ? `The new audio version of "${title}" is on your server.`
          : `The files of "${title}" were sent, but the server didn't list a new audio version yet.`,
      ),
    )
    logger.info(`Uploaded an audio version of ${bookUuid}`)
  } catch (e) {
    logger.error(`Failed to upload an audio version of ${bookUuid}`)
    logger.error(describeError(e))
    const reason =
      e instanceof TusUploadError && (e.status === 401 || e.status === 403)
        ? "your account can't change books on the server"
        : e instanceof TusUploadError && e.status === 404
          ? "the server doesn't take audio versions yet. Updating the server fixes this"
          : describeError(e)
    dispatch(
      actions.bookTransferFailed(
        `Couldn't add the audio version of "${title}": ${reason}`,
      ),
    )
  } finally {
    dispatch(actions.bookUploadSettled())
    // The picker copied the files into the cache; they aren't needed now
    for (const { file } of files) {
      try {
        if (file.exists) file.delete()
      } catch {
        // the cache is cleared by the system anyway
      }
    }
  }
}

startAppListening({
  actionCreator: audioVersionUploadRequested,
  effect: async (action, listenerApi) => {
    await uploadAudioVersion(listenerApi.dispatch, action.payload)
  },
})
