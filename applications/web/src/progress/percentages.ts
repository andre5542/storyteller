import { type BookWithRelations } from "@/database/books.ts"
import { entries } from "@/objects.ts"
import { getAudiobookDurations } from "@/progress/audio/durations.ts"
import { getAvailableAsset } from "@/progress/references.ts"
import { type UriReference } from "@/progress/uriReference.ts"

type Format = "ebook" | "audiobook" | "readaloud"

function decoded(href: string) {
  try {
    return decodeURIComponent(href)
  } catch {
    return href
  }
}

/** How far through the audiobook its reference is, from 0 to 1. */
export async function audiobookProgression(
  book: BookWithRelations,
  references: UriReference[] | undefined,
): Promise<number | null> {
  const audiobook = getAvailableAsset(book, "audiobook")
  const reference = references?.find((ref) => ref.fragmentKind === "media")
  const identifier = reference?.fragment.identifier
  if (!audiobook || !reference || identifier?.kind !== "media") return null
  if (!identifier.media.temporal) return null

  const durations = await getAudiobookDurations(audiobook)
  if (!(durations.total > 0)) return null

  const href = decoded(reference.hrefPathname)
  let before = 0
  for (const entry of durations.entries) {
    if (decoded(entry.href) === href) {
      const time = before + identifier.media.temporal.parsedTimeStart
      return Math.min(1, time / durations.total)
    }
    before += entry.duration
  }
  return null
}

/**
 * One place, as a share of each format. A share of the text and a share of
 * the audio differ, often by a lot: notes and an index at the end of a book
 * aren't read out. So each format gets its own, or a device that listens
 * seems to jump ahead of one that reads.
 *
 * `input` is the share that the client sent, for the format it sent it for.
 * `text` is the place's share of the text, for a client that sent audio.
 */
export async function progressionByFormat(
  book: BookWithRelations,
  references: Partial<Record<Format, UriReference[]>>,
  input: { format: Format; progression: number },
  text: number | null | undefined,
): Promise<Partial<Record<Format, number>>> {
  const { format: sent, progression } = input
  // Finished is finished, whatever is left unread or unheard.
  const audio =
    sent === "audiobook" || progression >= 1
      ? progression
      : await audiobookProgression(book, references.audiobook).catch(() => null)

  const result: Partial<Record<Format, number>> = {}
  for (const [format] of entries(references)) {
    if (format === "audiobook") {
      result[format] = audio ?? progression
    } else {
      result[format] =
        sent === "audiobook" && progression < 1
          ? (text ?? progression)
          : progression
    }
  }
  return result
}
