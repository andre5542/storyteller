import { stat } from "node:fs/promises"

import {
  MediaDimensions,
  MediaTemporalDimension,
  UriFragment,
} from "@storyteller/uri-fragment"

import { getAudiobookVersionDirectory } from "@/assets/paths.ts"
import { listAudiobookVersions } from "@/database/audiobookVersions.ts"
import { type BookWithRelations } from "@/database/books.ts"
import {
  type AudiobookDurations,
  getAudioFolderDurations,
  getAudiobookDurations,
} from "@/progress/audio/durations.ts"
import { getAvailableAsset } from "@/progress/references.ts"
import { UriReference } from "@/progress/uriReference.ts"

/**
 * Carries a time in one recording of a book over to another recording of the
 * same book (another narrator, or another text-to-speech voice). When both
 * have the same number of files, they are taken to hold the same chapters,
 * and the time lands as far into the same file. Otherwise it lands as far
 * through the whole book.
 */
export function mapAudioTime(
  from: AudiobookDurations,
  to: AudiobookDurations,
  href: string,
  time: number,
): { href: string; time: number } | null {
  const index = from.entries.findIndex((entry) => entry.href === href)
  const source = from.entries[index]
  if (!source) return null

  const target = to.entries[index]
  if (from.entries.length === to.entries.length && target) {
    const fraction =
      source.duration > 0 ? Math.min(Math.max(time / source.duration, 0), 1) : 0
    return { href: target.href, time: fraction * target.duration }
  }

  if (!(from.total > 0) || !to.entries.length) return null
  let before = 0
  for (const entry of from.entries.slice(0, index)) before += entry.duration
  const fraction = Math.min(Math.max((before + time) / from.total, 0), 1)

  let remaining = fraction * to.total
  for (const entry of to.entries) {
    if (remaining <= entry.duration) {
      return { href: entry.href, time: remaining }
    }
    remaining -= entry.duration
  }
  const last = to.entries.at(-1)
  return last ? { href: last.href, time: last.duration } : null
}

function temporalReference(href: string, time: number) {
  const dimensions = new MediaDimensions()
  dimensions.temporal = new MediaTemporalDimension()
  dimensions.temporal.timeStart = time.toString()
  const fragment = new UriFragment()
  fragment.setIdentifier("media", { media: dimensions })
  return new UriReference(href, fragment)
}

/**
 * Fork addition. A phone listening to one of the book's extra audio versions
 * saves positions in that version's files. This carries such a position over
 * to the main audiobook, so the read-aloud, the ebook and other devices can
 * follow it. Returns null when the reference already names the main
 * audiobook's files, or no version has that file.
 */
export async function audioReferenceToMainAudiobook(
  book: BookWithRelations,
  audioReference: UriReference,
): Promise<UriReference | null> {
  const main = getAvailableAsset(book, "audiobook")
  if (!main) return null

  const identifier = audioReference.fragment.identifier
  if (identifier?.kind !== "media" || !identifier.media.temporal) return null
  const time = identifier.media.temporal.parsedTimeStart
  const href = audioReference.hrefPathname

  const mainDurations = await getAudiobookDurations(main)
  if (mainDurations.entries.some((entry) => entry.href === href)) return null

  for (const version of await listAudiobookVersions(book.uuid)) {
    const directory = getAudiobookVersionDirectory(book, version.uuid)
    const info = await stat(directory).catch(() => null)
    if (!info?.isDirectory()) continue

    const durations = await getAudioFolderDurations(
      directory,
      `${version.uuid}-${version.fileSize}-${version.duration}`,
    )
    const mapped = mapAudioTime(durations, mainDurations, href, time)
    if (mapped) return temporalReference(mapped.href, mapped.time)
  }

  return null
}
