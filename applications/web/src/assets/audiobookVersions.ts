import { randomUUID } from "node:crypto"
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises"
import { dirname, join } from "node:path"

import { pathBelongsTo } from "@/assets/library/paths"
import { getTrackDuration, isAudioFile } from "@/audio"
import {
  type AudiobookKind,
  deleteAudiobookVersion,
  getAudiobookVersion,
  insertAudiobookVersion,
} from "@/database/audiobookVersions"
import { type BookWithRelations } from "@/database/books"
import { db } from "@/database/connection"
import { ASSETS_DIR } from "@/directories"
import { logger } from "@/logging"
import { type UUID } from "@/uuid"

import { move } from "./fs"
import {
  releasePrefixAfterSettle,
  suppressPrefix,
} from "./library/scanner/write-intent"
import { getAudiobookVersionDirectory } from "./paths"

export class AudiobookVersionError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

async function moveDirectory(from: string, to: string) {
  await mkdir(dirname(to), { recursive: true })
  suppressPrefix(from)
  suppressPrefix(to)
  try {
    try {
      await rename(from, to)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error
      await move(from, to)
    }
  } finally {
    releasePrefixAfterSettle(from)
    releasePrefixAfterSettle(to)
  }
}

/**
 * Turns another book's audiobook into an extra audio version of `target`.
 * The files move into the target book's version folder and the source
 * book's audiobook row is removed, so a following merge only carries over
 * the source book's other formats. Only library-owned files can move;
 * audiobooks that live in a watch folder have to be moved into the library
 * first.
 */
export async function moveAudiobookIntoVersion(
  target: BookWithRelations,
  source: BookWithRelations,
  options?: { label?: string | null; kind?: AudiobookKind | null },
): Promise<UUID> {
  const audiobook = source.audiobook
  if (!audiobook) {
    throw new AudiobookVersionError(
      `"${source.title}" has no audiobook to add`,
      400,
    )
  }
  if (!pathBelongsTo(ASSETS_DIR, audiobook.filepath)) {
    throw new AudiobookVersionError(
      `The audiobook of "${source.title}" is in a watch folder. Move it into the library first, then try again.`,
      409,
    )
  }

  const versionUuid = randomUUID()
  const destination = getAudiobookVersionDirectory(target, versionUuid)

  await moveDirectory(audiobook.filepath, destination)

  const narrators = source.narrators.map((narrator) => narrator.name)
  const label =
    options?.label !== undefined
      ? options.label
      : narrators.length
        ? narrators.join(", ")
        : null

  try {
    await db.transaction().execute(async (tr) => {
      await insertAudiobookVersion(
        {
          uuid: versionUuid,
          bookUuid: target.uuid,
          label,
          kind: options?.kind ?? null,
          duration: audiobook.duration,
          fileSize: audiobook.fileSize,
        },
        tr,
      )
      await tr
        .deleteFrom("audiobook")
        .where("uuid", "=", audiobook.uuid)
        .execute()
    })
  } catch (error) {
    logger.error({
      msg: `Failed to record audio version for ${target.uuid}, moving the files back`,
      err: error,
    })
    await moveDirectory(destination, audiobook.filepath).catch(
      (moveError: unknown) => {
        logger.error({
          msg: `Could not move ${destination} back to ${audiobook.filepath}`,
          err: moveError,
        })
      },
    )
    throw error
  }

  return versionUuid
}

/**
 * Adds the audio files in `sourceDirectory` (an upload batch) to `book` as a
 * new audio version. The main audiobook and the read-aloud are left alone.
 * The book needs a main audiobook first, so that older clients and upstream
 * Storyteller always have one to fall back to.
 */
export async function addAudiobookVersionFromDirectory(
  book: BookWithRelations,
  sourceDirectory: string,
  options: { label: string | null; kind: AudiobookKind | null },
): Promise<UUID> {
  if (!book.audiobook) {
    throw new AudiobookVersionError(
      `"${book.title}" has no audiobook yet. Upload this one as its audiobook instead.`,
      409,
    )
  }

  const entries = await readdir(sourceDirectory, { withFileTypes: true })
  const audioFiles = entries
    .filter((entry) => entry.isFile() && isAudioFile(entry.name))
    .map((entry) => join(sourceDirectory, entry.name))
  if (audioFiles.length === 0) {
    throw new AudiobookVersionError(
      "No audio files to add. Zip archives aren't accepted for audio versions; upload the audio files themselves.",
      400,
    )
  }

  let fileSize = 0
  let duration: number | null = 0
  for (const file of audioFiles) {
    fileSize += (await stat(file)).size
    if (duration === null) continue
    try {
      duration += await getTrackDuration(file)
    } catch (error) {
      logger.warn({ msg: `Could not read the duration of ${file}`, err: error })
      duration = null
    }
  }

  const versionUuid = randomUUID()
  const destination = getAudiobookVersionDirectory(book, versionUuid)
  await moveDirectory(sourceDirectory, destination)

  try {
    await insertAudiobookVersion({
      uuid: versionUuid,
      bookUuid: book.uuid,
      label: options.label,
      kind: options.kind,
      duration,
      fileSize,
    })
  } catch (error) {
    logger.error({
      msg: `Failed to record audio version for ${book.uuid}, removing its files`,
      err: error,
    })
    await rm(destination, { recursive: true, force: true })
    throw error
  }

  return versionUuid
}

/** The folder holding a version's audio files, or null if it isn't there. */
export async function getAudiobookVersionFilepath(
  book: BookWithRelations,
  versionUuid: UUID,
): Promise<string | null> {
  const version = await getAudiobookVersion(book.uuid, versionUuid)
  if (!version) return null
  const directory = getAudiobookVersionDirectory(book, versionUuid)
  const info = await stat(directory).catch(() => null)
  return info?.isDirectory() ? directory : null
}

export async function removeAudiobookVersion(
  book: BookWithRelations,
  versionUuid: UUID,
): Promise<boolean> {
  const deleted = await deleteAudiobookVersion(book.uuid, versionUuid)
  if (!deleted) return false
  const directory = getAudiobookVersionDirectory(book, versionUuid)
  suppressPrefix(directory)
  try {
    await rm(directory, { recursive: true, force: true })
  } finally {
    releasePrefixAfterSettle(directory)
  }
  return true
}
