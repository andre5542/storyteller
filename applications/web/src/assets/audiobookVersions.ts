import { randomUUID } from "node:crypto"
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises"
import { dirname, join } from "node:path"

import { pathBelongsTo } from "@/assets/library/paths"
import { getTrackDuration, isAudioFile } from "@/audio"
import {
  type AudiobookKind,
  deleteAudiobookVersion,
  getAudiobookVersion,
  getAudiobookVersionReadaloud,
  insertAudiobookVersion,
  listAudiobookVersions,
  setAudiobookPrimaryInfo,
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
import {
  getAudiobookVersionDirectory,
  getAudiobookVersionReadaloudFilepath,
} from "./paths"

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
 * Moves another book's extra audio versions, with the read-alouds they keep,
 * to `target`. A merge deletes the source book, and its versions with it.
 */
export async function moveAudiobookVersions(
  target: BookWithRelations,
  source: BookWithRelations,
) {
  for (const { uuid } of await listAudiobookVersions(source.uuid)) {
    const moves: [from: string, to: string][] = []
    try {
      for (const pathFor of [
        getAudiobookVersionDirectory,
        getAudiobookVersionReadaloudFilepath,
      ]) {
        const from = pathFor(source, uuid)
        const to = pathFor(target, uuid)
        if (from === to || !(await exists(from))) continue
        await moveDirectory(from, to)
        moves.push([from, to])
      }
      await db
        .updateTable("audiobookVersion")
        .set({ bookUuid: target.uuid, updatedAt: new Date().toISOString() })
        .where("uuid", "=", uuid)
        .execute()
    } catch (error) {
      logger.error({
        msg: `Could not move audio version ${uuid} to ${target.uuid}, putting its files back`,
        err: error,
      })
      for (const [from, to] of moves.reverse()) {
        await moveDirectory(to, from).catch((moveError: unknown) => {
          logger.error({
            msg: `Could not move ${to} back to ${from}`,
            err: moveError,
          })
        })
      }
      throw error
    }
  }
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

export type MakeMainResult = {
  /** The uuid the old main audiobook has now, as an extra version */
  previousMainVersionUuid: UUID
  /**
   * What happened to the read-aloud: "restored" when the new main
   * audiobook brought back the read-aloud aligned to it, "kept" when the
   * old read-aloud was set aside with the old main audiobook and the book
   * has none now, "none" when there was no finished read-aloud either way.
   */
  readaloud: "restored" | "kept" | "none"
}

async function exists(path: string) {
  return (await stat(path).catch(() => null)) !== null
}

/**
 * Makes an extra audio version the book's main audiobook. The files trade
 * places: the version's files move into the main audiobook's folder, and the
 * old main audiobook's files become a new version (with a new uuid) that
 * keeps its label and kind. The main audiobook row keeps its uuid and path,
 * so older clients, OPDS and upstream Storyteller simply see the new audio.
 *
 * The read-aloud follows its audio: a finished read-aloud is set aside with
 * the old main audiobook, and the read-aloud the new main audiobook had
 * when it was last the main one (if any) takes its place. A book whose new
 * main audiobook was never aligned is left without a read-aloud, so nothing
 * plays audio that doesn't match the main audiobook.
 *
 * The caller rescans the main audiobook (and a restored read-aloud)
 * afterwards, so their manifests, fingerprints and covers match the files.
 */
export async function swapAudiobookVersionWithMain(
  book: BookWithRelations,
  versionUuid: UUID,
  readaloudFilepath: string,
): Promise<MakeMainResult> {
  const audiobook = book.audiobook
  if (!audiobook) {
    throw new AudiobookVersionError(`"${book.title}" has no audiobook`, 409)
  }
  if (audiobook.uuid === versionUuid) {
    throw new AudiobookVersionError("That's already the main audiobook", 409)
  }
  if (!pathBelongsTo(ASSETS_DIR, audiobook.filepath)) {
    throw new AudiobookVersionError(
      `The audiobook of "${book.title}" is in a watch folder. Move it into the library first, then try again.`,
      409,
    )
  }
  const status = book.readaloud?.status
  if (status === "QUEUED" || status === "PROCESSING") {
    throw new AudiobookVersionError(
      "The read-aloud is being made. Wait until it's done or stop it, then try again.",
      409,
    )
  }

  const version = await getAudiobookVersion(book.uuid, versionUuid)
  const versionDir = await getAudiobookVersionFilepath(book, versionUuid)
  const versionReadaloud = await getAudiobookVersionReadaloud(
    book.uuid,
    versionUuid,
  )
  if (!version || !versionDir || !versionReadaloud) {
    throw new AudiobookVersionError(
      `Could not find audiobook ${versionUuid}`,
      404,
    )
  }

  const primaryInfo = await db
    .selectFrom("audiobookPrimaryInfo")
    .select(["label", "kind"])
    .where("bookUuid", "=", book.uuid)
    .executeTakeFirst()

  const mainDir = audiobook.filepath
  const previousMainVersionUuid = randomUUID()
  const previousMainDir = getAudiobookVersionDirectory(
    book,
    previousMainVersionUuid,
  )

  const currentReadaloud =
    status === "ALIGNED" &&
    book.readaloud?.filepath &&
    (await exists(book.readaloud.filepath))
      ? book.readaloud.filepath
      : null
  const keptReadaloud = getAudiobookVersionReadaloudFilepath(book, versionUuid)
  const restoreReadaloud =
    !!versionReadaloud.readaloudAlignedAt && (await exists(keptReadaloud))
  const restoredReadaloudPath = currentReadaloud ?? readaloudFilepath

  // Every move done so far, so a failure can put the files back
  const moves: [from: string, to: string][] = []
  async function moveAndRecord(from: string, to: string) {
    await moveDirectory(from, to)
    moves.push([from, to])
  }
  async function undoMoves() {
    for (const [from, to] of moves.reverse()) {
      await moveDirectory(to, from).catch((error: unknown) => {
        logger.error({
          msg: `Could not move ${to} back to ${from}`,
          err: error,
        })
      })
    }
  }

  try {
    await moveAndRecord(mainDir, previousMainDir)
    await moveAndRecord(versionDir, mainDir)
    if (currentReadaloud) {
      await moveAndRecord(
        currentReadaloud,
        getAudiobookVersionReadaloudFilepath(book, previousMainVersionUuid),
      )
    }
    if (restoreReadaloud) {
      await moveAndRecord(keptReadaloud, restoredReadaloudPath)
    }
  } catch (error) {
    logger.error({
      msg: `Could not swap audio version ${versionUuid} with the main audiobook of ${book.uuid}, putting the files back`,
      err: error,
    })
    await undoMoves()
    throw error
  }

  try {
    await db.transaction().execute(async (tr) => {
      await insertAudiobookVersion(
        {
          uuid: previousMainVersionUuid,
          bookUuid: book.uuid,
          label: primaryInfo?.label ?? null,
          kind: primaryInfo?.kind ?? null,
          duration: audiobook.duration,
          fileSize: audiobook.fileSize,
          ...(currentReadaloud && {
            readaloudAlignedAt: book.alignedAt,
            readaloudAlignedWith: book.alignedWith,
            readaloudAlignedByStorytellerVersion:
              book.alignedByStorytellerVersion,
          }),
        },
        tr,
      )
      await deleteAudiobookVersion(book.uuid, versionUuid, tr)
      await setAudiobookPrimaryInfo(
        book.uuid,
        { label: version.label, kind: version.kind },
        tr,
      )
      await tr
        .updateTable("audiobook")
        .set({
          duration: version.duration,
          fileSize: version.fileSize,
          updatedAt: new Date().toISOString(),
        })
        .where("uuid", "=", audiobook.uuid)
        .execute()

      if (restoreReadaloud) {
        await tr
          .updateTable("book")
          .set({
            alignedAt: versionReadaloud.readaloudAlignedAt,
            alignedWith: versionReadaloud.readaloudAlignedWith,
            alignedByStorytellerVersion:
              versionReadaloud.readaloudAlignedByStorytellerVersion,
          })
          .where("uuid", "=", book.uuid)
          .execute()
        if (book.readaloud) {
          await tr
            .updateTable("readaloud")
            .set({
              filepath: restoredReadaloudPath,
              status: "ALIGNED",
              missing: false,
              updatedAt: new Date().toISOString(),
            })
            .where("uuid", "=", book.readaloud.uuid)
            .execute()
        } else {
          await tr
            .insertInto("readaloud")
            .values({
              bookUuid: book.uuid,
              filepath: restoredReadaloudPath,
              status: "ALIGNED",
              currentStage: "SYNC_CHAPTERS",
            })
            .execute()
        }
      } else if (book.readaloud) {
        // The new main audiobook was never aligned: drop the read-aloud so
        // the book shows "Create readaloud" for it
        await tr
          .deleteFrom("readaloud")
          .where("uuid", "=", book.readaloud.uuid)
          .execute()
        await tr
          .updateTable("book")
          .set({
            alignedAt: null,
            alignedWith: null,
            alignedByStorytellerVersion: null,
          })
          .where("uuid", "=", book.uuid)
          .execute()
      }
    })
  } catch (error) {
    logger.error({
      msg: `Failed to record the new main audiobook for ${book.uuid}, moving the files back`,
      err: error,
    })
    await undoMoves()
    throw error
  }

  return {
    previousMainVersionUuid,
    readaloud: restoreReadaloud
      ? "restored"
      : currentReadaloud
        ? "kept"
        : "none",
  }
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
  const readaloud = getAudiobookVersionReadaloudFilepath(book, versionUuid)
  suppressPrefix(directory)
  suppressPrefix(readaloud)
  try {
    await rm(directory, { recursive: true, force: true })
    await rm(readaloud, { force: true })
  } finally {
    releasePrefixAfterSettle(directory)
    releasePrefixAfterSettle(readaloud)
  }
  return true
}
