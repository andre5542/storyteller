/**
 * Fork addition: keeps each audio version's downloads of a book on the phone.
 *
 * The rest of the app reads a book's audiobook and read-aloud from one place
 * per format. The version in use sits there; the others wait under
 * books/voices/<book>/<folder>/ with the database fields they need, and
 * picking another version swaps them, without downloading again.
 */
import { type AudiobookListEntry } from "@storyteller/web/src/database/audiobookVersions"
import * as FileSystem from "expo-file-system/legacy"

import {
  getBookPreferences,
  updateBookPreference,
} from "@/database/bookPreferences"
import { getBook, removeBookDownloads } from "@/database/books"
import { db } from "@/database/db"
import {
  chosenAudiobookVersion,
  serverAudiobooks,
} from "@/lib/audiobookVersions"
import {
  orphanedVoiceDownloads,
  planVoiceSwitch,
  type VoiceDownload,
  type VoiceFormat,
} from "@/lib/voiceDownloads"
import { logger } from "@/logger"
import { forgetPublication } from "@/modules/readium"
import type {
  ReadiumClip,
  ReadiumLocator,
  ReadiumManifest,
} from "@/modules/readium/src/Readium.types"
import {
  getLocalBookExtractedUrl,
  getVoiceDownloadsDirectoryUrl,
} from "@/store/persistence/files"
import { randomUUID, type UUID } from "@/uuid"

type KeptFields =
  | { format: "audiobook"; manifest: ReadiumManifest | null }
  | {
      format: "readaloud"
      audioManifest: ReadiumManifest | null
      epubManifest: ReadiumManifest | null
      positions: ReadiumLocator[] | null
      clips: ReadiumClip[] | null
    }

function withoutTrailingSlash(url: string) {
  return url.replace(/\/+$/, "")
}

function folderUrl(bookUuid: UUID, folder: string) {
  return `${getVoiceDownloadsDirectoryUrl(bookUuid)}${folder}/`
}

function parsed<T>(value: T | string | null): T | null {
  return typeof value === "string" ? (JSON.parse(value) as T) : value
}

async function readFields(
  bookUuid: UUID,
  format: VoiceFormat,
): Promise<KeptFields> {
  if (format === "audiobook") {
    const row = await db
      .selectFrom("audiobook")
      .select(["manifest"])
      .where("bookUuid", "=", bookUuid)
      .executeTakeFirst()
    return { format, manifest: parsed(row?.manifest ?? null) }
  }
  const row = await db
    .selectFrom("readaloud")
    .select(["audioManifest", "epubManifest", "positions", "clips"])
    .where("bookUuid", "=", bookUuid)
    .executeTakeFirst()
  return {
    format,
    audioManifest: parsed(row?.audioManifest ?? null),
    epubManifest: parsed(row?.epubManifest ?? null),
    positions: parsed(row?.positions ?? null),
    clips: parsed(row?.clips ?? null),
  }
}

async function writeFields(bookUuid: UUID, fields: KeptFields) {
  const json = <T>(value: T) => JSON.stringify(value) as unknown as T
  if (fields.format === "audiobook") {
    await db
      .updateTable("audiobook")
      .set({
        manifest: json(fields.manifest),
        downloadStatus: "DOWNLOADED",
        downloadProgress: 100,
      })
      .where("bookUuid", "=", bookUuid)
      .execute()
    return
  }
  await db
    .updateTable("readaloud")
    .set({
      audioManifest: json(fields.audioManifest),
      epubManifest: json(fields.epubManifest),
      positions: json(fields.positions),
      clips: json(fields.clips),
      downloadStatus: "DOWNLOADED",
      downloadProgress: 100,
    })
    .where("bookUuid", "=", bookUuid)
    .execute()
}

/** Moves the download in use aside, into a new folder of its own */
async function park(bookUuid: UUID, format: VoiceFormat): Promise<string> {
  const folder = randomUUID()
  const destination = folderUrl(bookUuid, folder)
  await FileSystem.makeDirectoryAsync(destination, { intermediates: true })

  const fields = await readFields(bookUuid, format)
  await FileSystem.moveAsync({
    from: withoutTrailingSlash(getLocalBookExtractedUrl(bookUuid, format)),
    to: `${destination}extracted`,
  })
  await FileSystem.writeAsStringAsync(
    `${destination}fields.json`,
    JSON.stringify(fields),
  )
  await removeBookDownloads(bookUuid, format)
  return folder
}

/** Puts a kept download back where the app reads the format from */
async function restore(bookUuid: UUID, download: VoiceDownload) {
  const source = folderUrl(bookUuid, download.folder!)
  const fields = JSON.parse(
    await FileSystem.readAsStringAsync(`${source}fields.json`),
  ) as KeptFields

  const active = getLocalBookExtractedUrl(bookUuid, download.format)
  await FileSystem.deleteAsync(active, { idempotent: true })
  await FileSystem.makeDirectoryAsync(active.replace(/[^/]+\/$/, ""), {
    intermediates: true,
  })
  await FileSystem.moveAsync({
    from: `${source}extracted`,
    to: withoutTrailingSlash(active),
  })
  await writeFields(bookUuid, fields)
  await FileSystem.deleteAsync(source, { idempotent: true })
}

async function discardActive(bookUuid: UUID, format: VoiceFormat) {
  await FileSystem.deleteAsync(getLocalBookExtractedUrl(bookUuid, format), {
    idempotent: true,
  })
  await removeBookDownloads(bookUuid, format)
}

function isBusy(status: string | undefined) {
  return status === "QUEUED" || status === "DOWNLOADING" || status === "PAUSED"
}

/**
 * Whether a download of this book's audio is under way, which keeps the
 * voice from changing until it ends.
 */
export async function isVoiceDownloadBusy(bookUuid: UUID) {
  const book = await getBook(bookUuid)
  return (
    isBusy(book?.audiobook?.downloadStatus) ||
    isBusy(book?.readaloud?.downloadStatus)
  )
}

/**
 * Makes `target` the version this phone plays and downloads for the book:
 * the downloads of the version in use are kept aside, and the target's kept
 * downloads, if any, come back. Nothing is downloaded or deleted, except
 * downloads of versions the server no longer has.
 */
export async function switchVoice(
  bookUuid: UUID,
  target: AudiobookListEntry,
  audiobooks: AudiobookListEntry[],
) {
  const book = await getBook(bookUuid)
  if (!book) return
  const preferences = await getBookPreferences(bookUuid)
  let downloads = preferences.voiceDownloads ?? []

  const steps = planVoiceSwitch({
    downloads,
    audiobooks,
    target,
    downloaded: {
      audiobook: book.audiobook?.downloadStatus === "DOWNLOADED",
      readaloud: book.readaloud?.downloadStatus === "DOWNLOADED",
    },
    legacy: {
      // Before downloads were kept per version, an audiobook download was
      // the version picked at the time, and a read-aloud was the main one's
      audiobook: chosenAudiobookVersion(
        audiobooks,
        preferences.audiobookVersion,
      ),
      readaloud: audiobooks.find((entry) => entry.primary),
    },
  })

  for (const step of steps) {
    downloads = downloads.filter(
      (download) => !(download.format === step.format && !download.folder),
    )
    if (step.park) {
      const folder = await park(bookUuid, step.format)
      downloads.push({ format: step.format, ...step.park, folder })
      logger.info(
        `Kept the ${step.format} of ${bookUuid} for audio version ${step.park.uuid}`,
      )
    } else if (step.discard) {
      await discardActive(bookUuid, step.format)
    }

    if (step.restore) {
      await restore(bookUuid, step.restore)
      downloads = downloads.filter((download) => download !== step.restore)
      downloads.push({
        format: step.format,
        uuid: target.uuid,
        duration: target.duration,
        folder: null,
      })
      logger.info(
        `Restored the ${step.format} of ${bookUuid} for audio version ${target.uuid}`,
      )
    }
  }

  for (const orphan of orphanedVoiceDownloads(downloads, audiobooks)) {
    await FileSystem.deleteAsync(folderUrl(bookUuid, orphan.folder!), {
      idempotent: true,
    })
    downloads = downloads.filter((download) => download !== orphan)
  }

  if (steps.some((step) => step.format === "readaloud")) {
    await forgetPublication(bookUuid)
  }

  await updateBookPreference(bookUuid, "voiceDownloads", downloads)
  await updateBookPreference(
    bookUuid,
    "audiobookVersion",
    target.primary ? null : target.uuid,
  )
}

/** Records which version a finished download of the book holds */
export async function recordVoiceDownload(
  bookUuid: UUID,
  format: VoiceFormat,
  entry: Pick<AudiobookListEntry, "uuid" | "duration">,
) {
  const preferences = await getBookPreferences(bookUuid)
  const downloads = (preferences.voiceDownloads ?? []).filter(
    (download) => !(download.format === format && !download.folder),
  )
  downloads.push({
    format,
    uuid: entry.uuid,
    duration: entry.duration,
    folder: null,
  })
  await updateBookPreference(bookUuid, "voiceDownloads", downloads)
}

/**
 * Forgets the download in use of a format (it was removed), or with no
 * format, every kept download of the book too.
 */
export async function forgetVoiceDownloads(
  bookUuid: UUID,
  format?: "ebook" | VoiceFormat,
) {
  if (format === "ebook") return
  const preferences = await getBookPreferences(bookUuid)
  if (!preferences.voiceDownloads?.length) return
  const downloads = format
    ? preferences.voiceDownloads.filter(
        (download) => !(download.format === format && !download.folder),
      )
    : []
  if (!format) {
    await FileSystem.deleteAsync(getVoiceDownloadsDirectoryUrl(bookUuid), {
      idempotent: true,
    })
  }
  await updateBookPreference(bookUuid, "voiceDownloads", downloads)
}

/**
 * The version a new download of the book should fetch, as the server lists
 * it: the one picked in the Audio version menu, else the main one.
 */
export function voiceToDownload(
  serverBook: Parameters<typeof serverAudiobooks>[0],
  preference: string | null | undefined,
) {
  return chosenAudiobookVersion(serverAudiobooks(serverBook), preference)
}
