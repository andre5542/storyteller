import { File } from "expo-file-system"

import { db } from "@/database/db"
import { PLACEHOLDER_POSITION_TIMESTAMP } from "@/database/positions"
import { getProgression } from "@/database/progressions"
import { describeError } from "@/describeError"
import { logger } from "@/logger"
import {
  type ReadiumManifest,
  Storyteller,
  getClip,
  openPublication,
} from "@/modules/readium"
import {
  type ReadiumClip,
  type ReadiumLocator,
  type StorytellerTrack,
} from "@/modules/readium/src/Readium.types"
import { progressSyncRequested } from "@/store/actions"
import { localApi } from "@/store/localApi"
import {
  audiobookTotalProgression,
  describePosition,
  firstClipInResource,
  isStandaloneAudiobookLocator,
  positionForProgression,
} from "@/store/locatorFormat"
import { getLocalBookExtractedUrl } from "@/store/persistence/files"
import { getPlaybackRateFromAudioPreferences } from "@/store/selectors/bookshelfSelectors"
import { bookshelfSlice } from "@/store/slices/bookshelfSlice"
import { generateTracks } from "@/store/tracks"
import { randomUUID } from "@/uuid"

import { startAppListening } from "./listenerMiddleware"

startAppListening({
  actionCreator: bookshelfSlice.actions.bookOpened,
  effect: async (action, listenerApi) => {
    listenerApi.cancelActiveListeners()

    const { bookUuid, format, reloadAndPlay } = action.payload
    logger.debug(
      reloadAndPlay
        ? `Reloading ${bookUuid}: the playback session was gone`
        : `Book opened: ${bookUuid}`,
    )

    const {
      currentlyPlayingBookUuid: previouslyPlayingBookUuid,
      currentlyPlayingFormat: previouslyPlayingFormat,
      tracks: currentTracks,
    } = listenerApi.getOriginalState().bookshelf

    if (
      !reloadAndPlay &&
      previouslyPlayingBookUuid === bookUuid &&
      previouslyPlayingFormat === format
    ) {
      logger.debug(`Book already opened and loaded, doing nothing`)
      listenerApi.dispatch(
        bookshelfSlice.actions.playerQueued({ tracks: currentTracks }),
      )
      return
    }

    // always unload to handle race conditions where a previous
    // swipe-away unload may still be in-flight
    logger.debug(`Unloading audio player before loading new book`)
    await Storyteller.pause()
    await Storyteller.unload()

    listenerApi.throwIfCancelled()

    let book = await listenerApi
      .dispatch(
        localApi.endpoints.getBook.initiate(
          { uuid: bookUuid },
          { subscribe: false },
        ),
      )
      .unwrap()

    if (!book) {
      listenerApi.dispatch(
        bookshelfSlice.actions.playerQueued({ tracks: currentTracks }),
      )
      return
    }

    listenerApi.throwIfCancelled()

    const progression = book.position
      ? undefined
      : await getProgression(book.uuid, format)
    const shouldStartAtBeginning =
      !progression || progression.locator.type?.startsWith("audio/") === true

    let clips: ReadiumClip[] = []

    if (format === "audiobook") {
      if (!book.position && shouldStartAtBeginning) {
        logger.info(
          `No local position for audiobook ${bookUuid}, starting at beginning`,
        )
        const manifestFile = new File(
          getLocalBookExtractedUrl(book.uuid, format),
          "manifest.audiobook-manifest",
        )
        const manifestText = await manifestFile.text()
        const manifest = JSON.parse(manifestText) as ReadiumManifest

        await db
          .insertInto("position")
          .values({
            uuid: randomUUID(),
            bookUuid,
            locator: JSON.stringify({
              href: manifest.readingOrder[0]!.href,
              type: manifest.readingOrder[0]!.type,
              locations: {
                fragments: ["t=0"],
                progression: 0,
                totalProgression: 0,
              },
            }) as unknown as ReadiumLocator,
            timestamp: PLACEHOLDER_POSITION_TIMESTAMP,
          })
          .execute()
      }
    } else {
      logger.debug("Opening Readium publication")

      const storedClips =
        format === "readaloud"
          ? await listenerApi
              .dispatch(
                localApi.endpoints.getBookOverlayClips.initiate(
                  { bookUuid },
                  { forceRefetch: true, subscribe: false },
                ),
              )
              .unwrap()
          : undefined

      await openPublication(
        book.uuid,
        getLocalBookExtractedUrl(book.uuid, format),
        // An empty clip list can mean the publication was cached while it was
        // parsed as another format, so passing undefined lets the native side parse the
        // overlays out of the publication on disk instead of trusting the cache.
        storedClips?.length ? storedClips : undefined,
      )

      if (format === "readaloud") {
        clips = await Storyteller.getOverlayClips(bookUuid)

        if (!storedClips?.length && clips.length) {
          logger.debug(`Parsed ${clips.length} clips from media overlay`)

          await db
            .updateTable("readaloud")
            .set({ clips: JSON.stringify(clips) as unknown as ReadiumClip[] })
            .where("bookUuid", "=", bookUuid)
            .execute()
        }
      }

      if (!book.position && shouldStartAtBeginning) {
        logger.info(`No local position for ${bookUuid}, starting at beginning`)

        const positions = await listenerApi
          .dispatch(
            localApi.endpoints.getBookPositions.initiate(
              { bookUuid, format },
              { forceRefetch: true, subscribe: false },
            ),
          )
          .unwrap()

        await db
          .insertInto("position")
          .values({
            uuid: randomUUID(),
            bookUuid,
            locator: JSON.stringify(
              positions![0]!,
            ) as unknown as ReadiumLocator,
            timestamp: PLACEHOLDER_POSITION_TIMESTAMP,
          })
          .execute()
      }
    }

    listenerApi.throwIfCancelled()

    let positions: ReadiumLocator[] | null = null
    if (format !== "audiobook") {
      positions = await listenerApi
        .dispatch(
          localApi.endpoints.getBookPositions.initiate(
            { bookUuid, format },
            { forceRefetch: false, subscribe: false },
          ),
        )
        .unwrap()
    }

    if (
      book.position &&
      positions &&
      isStandaloneAudiobookLocator(
        book.position.locator,
        book.audiobook?.manifest?.readingOrder.map((link) => link.href) ?? [],
      )
    ) {
      const remapped = positionForProgression(
        positions,
        book.position.locator.locations?.totalProgression ??
          audiobookTotalProgression(
            book.position.locator,
            book.audiobook?.manifest?.readingOrder,
          ),
      )

      if (remapped) {
        logger.info(
          `Saved position of ${bookUuid} belongs to the standalone audiobook, remapping ${describePosition(book.position.locator, book.position.timestamp)} to ${describePosition(remapped)}`,
        )

        await listenerApi
          .dispatch(
            localApi.endpoints.updatePosition.initiate(
              {
                bookUuid,
                format,
                locator: remapped,
                timestamp: book.position.timestamp,
                cause: "remap",
              },
              { track: false },
            ),
          )
          .unwrap()
      }
    }

    book = await listenerApi
      .dispatch(
        localApi.endpoints.getBook.initiate(
          { uuid: bookUuid },
          { subscribe: false },
        ),
      )
      .unwrap()

    if (!book) {
      logger.error(`Book not found: ${bookUuid}, queueing current tracks`)

      listenerApi.dispatch(
        bookshelfSlice.actions.playerQueued({ tracks: currentTracks }),
      )
      return
    }

    let tracks: StorytellerTrack[] = []
    if (format !== "ebook") {
      logger.debug(`Generating track listing for ${format}`)
      tracks = await generateTracks(book, format)
      logger.debug(`Generated ${tracks.length} tracks`)

      listenerApi.throwIfCancelled()

      let clip: { relativeUrl: string; start: number } | null = null
      if (book.position) {
        try {
          clip = await getClip(book, format, book.position.locator, positions)
        } catch (e) {
          // A position that cannot be resolved must not keep the book from opening
          logger.debug(`Could not resolve a clip for the saved position`)
          logger.debug(describeError(e))
        }

        // A remapped or e-reader position names a resource but not a fragment
        // within it, so resume as far into the resource as its progression says.
        clip =
          clip ??
          firstClipInResource(
            clips,
            book.position.locator.href,
            book.position.locator.locations?.progression,
          )
      }

      listenerApi.throwIfCancelled()

      const bookPreferences = await listenerApi
        .dispatch(
          localApi.endpoints.getBookPreferences.initiate(
            { uuid: bookUuid },
            { subscribe: false },
          ),
        )
        .unwrap()

      listenerApi.throwIfCancelled()

      const playerSpeed = getPlaybackRateFromAudioPreferences(
        bookPreferences.audio,
        listenerApi.getState().bookshelf.playbackSpeedContext,
      )
      logger.debug(`Loading tracks into audio player`)
      await Storyteller.loadTracks(tracks)
      logger.debug(`Setting playback rate to ${playerSpeed}`)
      await Storyteller.setRate(playerSpeed)

      // Dispatch playerQueued before seekTo so that state.tracks contains the
      // new book's tracks when the native trackChanged event fires. Otherwise
      // audioTrackChanged picks up the old book's track (and its duration).
      listenerApi.dispatch(bookshelfSlice.actions.playerQueued({ tracks }))

      if (clip) {
        logger.info(
          `Seeking ${bookUuid} to local position, ${clip.start}s at ${clip.relativeUrl}`,
        )
        await Storyteller.seekTo(clip.relativeUrl, clip.start, true)
      } else if (tracks[0]) {
        logger.info(
          `No clip found for ${bookUuid} at ${describePosition(book.position?.locator, book.position?.timestamp)}, seeking to start of first track`,
        )
        await Storyteller.seekTo(tracks[0].relativeUri, 0, true)
      }
      logger.debug("Audio queued")

      if (reloadAndPlay) {
        listenerApi.throwIfCancelled()
        await Storyteller.play(false)
      }
    } else {
      listenerApi.dispatch(bookshelfSlice.actions.playerQueued({ tracks }))
    }

    listenerApi.dispatch(progressSyncRequested({ bookUuid, format }))
    logger.debug(`Book opened`)
  },
})
