import { Directory, File } from "expo-file-system"
import * as FileSystem from "expo-file-system/legacy"
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake"
import * as SecureStore from "expo-secure-store"
import { sql } from "kysely"

import { getBookPreferences } from "@/database/bookPreferences"
import { getBook, removeBookDownloads } from "@/database/books"
import { db, rawDb } from "@/database/db"
import { PLACEHOLDER_POSITION_TIMESTAMP } from "@/database/positions"
import { getServer } from "@/database/servers"
import { describeError } from "@/describeError"
import {
  audiobookVersionToRequest,
  serverAudiobooks,
} from "@/lib/audiobookVersions"
import { getDownloadUrl } from "@/lib/downloadUrl"
import { routeServerUrl } from "@/lib/serverRoute"
import { logger } from "@/logger"
import { beginTransfer, endTransfer } from "@/modules/keepalive"
import {
  type ReadiumManifest,
  Storyteller,
  buildAudiobookManifest,
  extractArchive,
  forgetPublication,
  getPositions,
  openPublication,
} from "@/modules/readium"
import type {
  ReadiumClip,
  ReadiumLocator,
} from "@/modules/readium/src/Readium.types"
import { localApi } from "@/store/localApi"
import { serverApi } from "@/store/serverApi"
import {
  deleteLocalBookFiles,
  getLocalBookArchiveUrl,
  getLocalBookExtractedUrl,
} from "@/store/persistence/files"
import { transferFeedbackSlice } from "@/store/slices/transferFeedbackSlice"
import { recordVoiceDownload, voiceToDownload } from "@/store/voiceDownloads"
import { randomUUID } from "@/uuid"

import { createDownloadProgressHandler } from "./downloadProgress"
import { startAppListening } from "./listenerMiddleware"

startAppListening({
  matcher: localApi.endpoints.downloadBook.matchFulfilled,
  effect: async (action, listenerApi) => {
    function updateCachedDownloadState(state: {
      downloadStatus?: "ERROR" | "DOWNLOADED" | "DOWNLOADING"
      downloadProgress?: number
    }) {
      const { bookUuid, format } = action.meta.arg.originalArgs

      listenerApi.dispatch(
        localApi.util.updateQueryData("getBook", { uuid: bookUuid }, (book) => {
          if (!book?.[format]) return
          Object.assign(book[format], state)
        }),
      )
    }

    listenerApi.unsubscribe()

    // A cancelled download rejects, but it is not a failure worth telling the
    // user about.
    let downloadCancelled = false

    const transferKey = `download.${action.meta.arg.originalArgs.bookUuid}.${action.meta.arg.originalArgs.format}`

    try {
      const { bookUuid, format } = action.meta.arg.originalArgs

      logger.debug(`Starting download for ${bookUuid} (${format})`)
      const book = (await getBook(bookUuid))!
      // Keeps the download going if the user switches to another app
      beginTransfer(transferKey, book.title)
      if (!book.serverUuid) {
        throw new Error(
          `Attempted to download a book that did not originate from a server`,
        )
      }

      logger.debug(`Getting server for ${bookUuid} (${format})`)
      const server = await getServer(book.serverUuid)
      const token = await SecureStore.getItemAsync(
        `server.${server.uuid}.token`,
      )

      logger.debug(`Getting local book archive URI for ${bookUuid} (${format})`)
      const localBookArchiveUri = getLocalBookArchiveUrl(book.uuid, format)

      logger.debug(`Creating parent directory for ${localBookArchiveUri}`)
      new File(localBookArchiveUri).parentDirectory.create({
        idempotent: true,
        intermediates: true,
      })

      logger.debug(`Creating download resumable for ${bookUuid} (${format})`)
      const downloadProgress = createDownloadProgressHandler(
        async (isActive, progressData: FileSystem.DownloadProgressData) => {
          logger.debug(
            `Progress: ${progressData.totalBytesWritten} / ${progressData.totalBytesExpectedToWrite}`,
          )
          const progress = Math.round(
            (progressData.totalBytesWritten /
              progressData.totalBytesExpectedToWrite) *
              100,
          )
          logger.debug(`Progress: ${progress}`)
          await db.transaction().execute(async (tr) => {
            logger.debug(`Updating download status for ${bookUuid} (${format})`)
            const { downloadStatus } = await tr
              .selectFrom(format)
              .select(["downloadStatus"])
              .where("bookUuid", "=", bookUuid)
              .executeTakeFirstOrThrow()
            if (!isActive() || downloadStatus === "DOWNLOADED") return

            logger.debug(`Updating download status for ${bookUuid} (${format})`)
            await tr
              .updateTable(format)
              .set({
                downloadStatus: "DOWNLOADING",
                downloadProgress: progress,
              })
              .where("bookUuid", "=", bookUuid)
              .execute()
          })

          if (!isActive()) return

          logger.debug(
            `Updating cached download state for ${bookUuid} (${format})`,
          )
          updateCachedDownloadState({
            downloadStatus: "DOWNLOADING",
            downloadProgress: progress,
          })

          logger.debug(`Downloading...`)

          // TODO: Support pausing
        },
        250,
      )
      // Fork addition: audio formats fetch the version picked in the Audio
      // version menu (its read-aloud, for a read-aloud), else the main one
      const serverBook =
        format === "ebook"
          ? undefined
          : serverApi.endpoints.listBooks
              .select({ serverUuid: server.uuid })(listenerApi.getState())
              .data?.find((serverBook) => serverBook.uuid === bookUuid)
      const preferredVersion =
        format === "ebook"
          ? null
          : (await getBookPreferences(bookUuid)).audiobookVersion
      const audiobookVersion =
        format === "ebook"
          ? null
          : audiobookVersionToRequest(
              serverAudiobooks(serverBook),
              preferredVersion,
            )
      const downloadedVoice =
        format === "ebook"
          ? undefined
          : voiceToDownload(serverBook, preferredVersion)
      const download = FileSystem.createDownloadResumable(
        getDownloadUrl(
          routeServerUrl(server.baseUrl),
          bookUuid,
          format,
          audiobookVersion,
        ),
        localBookArchiveUri,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            ...(format === "audiobook" && {
              Accept: "application/audiobook+zip",
            }),
          },
        },
        downloadProgress.update,
      )

      const cancelTask = listenerApi.fork(async () => {
        const [action] = await listenerApi.take(
          localApi.endpoints.cancelDownload.matchPending,
        )

        const { bookUuid: cancelledBookUuid, format: cancelledFormat } =
          action.meta.arg.originalArgs

        if (bookUuid !== cancelledBookUuid || format !== cancelledFormat) return

        downloadCancelled = true
        await download.cancelAsync()
      })

      let result
      try {
        logger.debug(`Activating keep awake for ${bookUuid} (${format})`)
        await activateKeepAwakeAsync(`download.${bookUuid}.${format}`)
        logger.debug(`Starting download for ${bookUuid} (${format})`)
        result = await download.downloadAsync()
      } finally {
        downloadProgress.cancel()
        cancelTask.cancel()
      }

      if (!result) {
        logger.debug(`Download cancelled for ${bookUuid} (${format})`)
        deactivateKeepAwake(`download.${bookUuid}.${format}`)
        listenerApi.subscribe()
        return
      }

      logger.debug(`Download complete for ${bookUuid} (${format})`)
      logger.debug(`Extracting archive for ${bookUuid} (${format})`)

      const localExtractedUri = getLocalBookExtractedUrl(bookUuid, format)
      logger.debug(`Getting extracted directory for ${localExtractedUri}`)
      const extractedDirectory = new Directory(localExtractedUri)
      logger.debug(
        `Checking if extracted directory exists for ${localExtractedUri}`,
      )
      if (extractedDirectory.exists) {
        extractedDirectory.delete()
      }
      logger.debug(`Creating extracted directory for ${localExtractedUri}`)
      extractedDirectory.create({
        idempotent: true,
        intermediates: true,
      })

      logger.debug(
        `Extracting archive for ${localBookArchiveUri} to ${extractedDirectory.uri}`,
      )
      await extractArchive(localBookArchiveUri, extractedDirectory.uri)

      new File(localBookArchiveUri).delete()

      if (format === "audiobook") {
        logger.debug(`Reading audiobook manifest for ${bookUuid} (${format})`)
        const manifestFile = new File(
          extractedDirectory,
          "manifest.audiobook-manifest",
        )
        const manifestText = await manifestFile.text()
        const manifest = JSON.parse(manifestText) as ReadiumManifest

        logger.debug(`Updating audiobook manifest for ${bookUuid} (${format})`)
        await db
          .updateTable("audiobook")
          .set({
            manifest: JSON.stringify(manifest) as unknown as ReadiumManifest,
          })
          .where("bookUuid", "=", bookUuid)
          .execute()
      } else {
        logger.debug(`Reading EPUB manifest`)
        // A read-aloud of another audio version may have been opened at this
        // same path before
        await forgetPublication(bookUuid)
        const epubManifest = await openPublication(
          bookUuid,
          getLocalBookExtractedUrl(bookUuid, format),
        )
        logger.debug(`Building audiobook manifest`)
        const audioManifest = await buildAudiobookManifest(bookUuid)

        if (format === "readaloud" && !audioManifest.readingOrder.length) {
          // The audio tracks are derived from the media overlays, so an empty
          // reading order means they were never parsed. Caching that would leave
          // the book readable with dead audio, so fail the download instead.
          throw new Error(`Readaloud for book ${bookUuid} has no audio tracks`)
        }

        logger.debug("Retrieving overlay clips")
        const clips = await Storyteller.getOverlayClips(bookUuid)
        logger.debug("Retrieving positions")
        const positions = await getPositions(bookUuid)

        await db
          .updateTable(format)
          .set({
            ...(format === "ebook"
              ? {
                  manifest: JSON.stringify(
                    epubManifest,
                  ) as unknown as ReadiumManifest,
                }
              : {
                  epubManifest: JSON.stringify(
                    epubManifest,
                  ) as unknown as ReadiumManifest,
                  audioManifest: JSON.stringify(
                    audioManifest,
                  ) as unknown as ReadiumManifest,
                  clips: JSON.stringify(clips) as unknown as ReadiumClip[],
                }),
            positions: JSON.stringify(positions) as unknown as ReadiumLocator[],
          })
          .where("bookUuid", "=", bookUuid)
          .execute()

        logger.debug("Cached publication metadata in local db")

        if (!book.position) {
          logger.info(
            `No local position for ${bookUuid}, starting at beginning`,
          )
          await db
            .insertInto("position")
            .values({
              uuid: randomUUID(),
              bookUuid,
              locator: JSON.stringify(
                positions[0]!,
              ) as unknown as ReadiumLocator,
              timestamp: PLACEHOLDER_POSITION_TIMESTAMP,
            })
            .execute()
        }
      }

      await db
        .updateTable(format)
        .set({
          downloadProgress: 100,
          downloadStatus: "DOWNLOADED",
        })
        .where("bookUuid", "=", bookUuid)
        .execute()

      if (format !== "ebook" && downloadedVoice) {
        await recordVoiceDownload(bookUuid, format, downloadedVoice)
      }

      await rawDb.flushPendingReactiveQueries()

      updateCachedDownloadState({
        downloadStatus: "DOWNLOADED",
        downloadProgress: 100,
      })
      deactivateKeepAwake(`download.${bookUuid}.${format}`)
      logger.debug(`Download complete`)

      if (format === "readaloud") {
        logger.debug(`Removing standalone formats of ${bookUuid}`)

        for (const standaloneFormat of ["ebook", "audiobook"] as const) {
          await removeBookDownloads(bookUuid, standaloneFormat)
          await deleteLocalBookFiles(bookUuid, standaloneFormat)
        }
      }

      listenerApi.dispatch(
        localApi.util.invalidateTags([{ type: "Books", id: bookUuid }]),
      )

      const next = await db
        .selectFrom("audiobook")
        .select([
          "bookUuid",
          "downloadQueuePosition",
          sql.lit("audiobook").as("format"),
        ])
        .where("audiobook.downloadStatus", "=", "QUEUED")
        .union(
          db
            .selectFrom("ebook")
            .select([
              "bookUuid",
              "downloadQueuePosition",
              sql.lit("ebook").as("format"),
            ])
            .where("ebook.downloadStatus", "=", "QUEUED"),
        )
        .union(
          db
            .selectFrom("readaloud")
            .select([
              "bookUuid",
              "downloadQueuePosition",
              sql.lit("readaloud").as("format"),
            ])
            .where("readaloud.downloadStatus", "=", "QUEUED"),
        )
        .orderBy("downloadQueuePosition", "asc")
        .limit(1)
        .executeTakeFirst()

      listenerApi.subscribe()

      if (next) {
        listenerApi.dispatch(
          localApi.endpoints.downloadBook.initiate({
            bookUuid: next.bookUuid,
            format: next.format as "readaloud" | "ebook" | "audiobook",
          }),
        )
      }
    } catch (e) {
      logger.error(`Failed to download book`)
      logger.error(describeError(e))
      const { bookUuid, format } = action.meta.arg.originalArgs
      void deactivateKeepAwake(transferKey)

      await db
        .updateTable(format)
        .set({ downloadStatus: "ERROR" })
        .where("bookUuid", "=", bookUuid)
        .execute()

      await rawDb.flushPendingReactiveQueries()

      updateCachedDownloadState({
        downloadStatus: "ERROR",
      })

      if (!downloadCancelled) {
        listenerApi.dispatch(
          transferFeedbackSlice.actions.bookTransferFailed(
            `Failed to download ${format}: ${describeError(e)}`,
          ),
        )
      }

      listenerApi.subscribe()
    } finally {
      endTransfer(transferKey)
    }
  },
})
