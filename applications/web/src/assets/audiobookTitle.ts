/**
 * The title to import from an audiobook's tags, or null if the tag isn't a
 * title.
 *
 * Audible ends most titles with "(Unabridged)", so the audiobook doesn't match
 * its ebook. Some files have the address of an advertisement as their title;
 * null then lets the caller use the file name.
 */
export function cleanAudiobookTitle(title: string | null): string | null {
  const trimmed = title?.trim()
  if (!trimmed || /^(https?:\/\/|www\.)/i.test(trimmed)) return null

  return trimmed.replace(/\s*[([]unabridged[)\]]$/i, "") || trimmed
}
