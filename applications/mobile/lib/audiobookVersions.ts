import { type AudiobookListEntry } from "@storyteller/web/src/database/audiobookVersions"

/**
 * The audio versions a server lists for a book. Servers without audio
 * versions don't send the list, which reads as "only the main audiobook".
 */
export function serverAudiobooks(
  book: { audiobooks?: AudiobookListEntry[] | null } | undefined,
): AudiobookListEntry[] {
  return book?.audiobooks ?? []
}

/**
 * The version that a download of this book would fetch: the one saved in
 * the book's preferences if the server still has it, otherwise the main one.
 */
export function chosenAudiobookVersion(
  audiobooks: AudiobookListEntry[],
  preference: string | null | undefined,
): AudiobookListEntry | undefined {
  return (
    audiobooks.find((entry) => entry.uuid === preference) ??
    audiobooks.find((entry) => entry.primary) ??
    audiobooks[0]
  )
}

/**
 * The version to ask the server for, or null for the main audiobook. A
 * saved choice is only sent while the server still lists that version, so
 * a version removed on the server (or a server rolled back to one without
 * audio versions) falls back to the main audiobook instead of failing.
 */
export function audiobookVersionToRequest(
  audiobooks: AudiobookListEntry[],
  preference: string | null | undefined,
): string | null {
  const entry = audiobooks.find((a) => a.uuid === preference)
  return entry && !entry.primary ? entry.uuid : null
}

/** Where a phone uploads a new audio version of a book. */
export function audioVersionUploadPath(bookUuid: string) {
  return `/api/v2/books/${encodeURIComponent(bookUuid)}/audiobooks/upload`
}

/** The tus metadata for one file of a new audio version. */
export function audioVersionUploadMetadata(options: {
  filename: string
  label: string | null
  kind: "narrated" | "tts" | null
  batchId: string
  totalFiles: number
}): Record<string, string> {
  return {
    filename: options.filename,
    batchId: options.batchId,
    totalAudioFiles: String(options.totalFiles),
    ...(options.label?.trim() && { label: options.label.trim() }),
    ...(options.kind && { kind: options.kind }),
  }
}

function formatDuration(seconds: number) {
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.round((seconds % 3600) / 60)
  if (hours === 0) return `${minutes} min`
  return `${hours} h ${minutes.toString().padStart(2, "0")} min`
}

/** A short, readable name for one version, for a picker. */
export function audiobookVersionLabel(
  entry: AudiobookListEntry,
  index: number,
): string {
  const name =
    entry.label ?? (entry.primary ? "Main audiobook" : `Version ${index + 1}`)
  const details = [
    entry.kind === "tts"
      ? "text to speech"
      : entry.kind === "narrated"
        ? "narrated"
        : null,
    entry.duration ? formatDuration(entry.duration) : null,
  ].filter((detail) => detail !== null)
  return details.length ? `${name} (${details.join(", ")})` : name
}
