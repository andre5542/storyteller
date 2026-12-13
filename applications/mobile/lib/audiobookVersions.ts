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
