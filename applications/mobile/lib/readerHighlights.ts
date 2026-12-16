import { type Highlight } from "@/database/highlights"

export type ReaderHighlight = Pick<Highlight, "uuid" | "color" | "locator">

/**
 * The highlights to draw in the reader, with only the fields the native reader
 * reads. Its props are typed maps that reject a null value, so one highlight
 * with an empty note or style would make it reject the whole list and draw no
 * highlight at all.
 */
export function readerHighlights(
  highlights: readonly ReaderHighlight[] | undefined,
): ReaderHighlight[] {
  return (highlights ?? []).map(({ uuid, color, locator }) => ({
    uuid,
    color,
    locator,
  }))
}
