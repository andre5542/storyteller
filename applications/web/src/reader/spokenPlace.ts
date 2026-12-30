// Fork addition: which sentence of a chapter to start the audio at. A place
// that the web reader saved without audio says how much of the chapter comes
// before it, not which sentence it is.

const TOKENS =
  /<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1\s*>|<[^>]*>|[^<]+/gi
const ID = /\sid\s*=\s*(?:"([^"]*)"|'([^']*)')/i

/**
 * The spoken sentence at a place, one of `spoken` (ids, in any order): the last
 * one that starts at or before it, so no words are skipped. The place is an id
 * in the chapter if it has one there, or else the share of the text before it.
 * Null if the chapter has none of them.
 */
export function spokenFragmentAt(
  html: string,
  spoken: string[],
  place: { fragment?: string | undefined; progression?: number | undefined },
): string | null {
  const wanted = new Set(spoken)
  if (place.fragment !== undefined && wanted.has(place.fragment)) {
    return place.fragment
  }

  const body = html.search(/<body\b/i)
  const starts: { id: string; at: number }[] = []
  let read = 0
  let target: number | null = null
  for (const [token] of html.slice(Math.max(body, 0)).matchAll(TOKENS)) {
    if (!token.startsWith("<")) {
      read += token.replace(/\s+/g, "").length
      continue
    }
    const match = ID.exec(token.slice(0, token.indexOf(">") + 1))
    const id = match?.[1] ?? match?.[2]
    if (id === undefined) continue
    if (id === place.fragment) target = read
    if (wanted.has(id)) starts.push({ id, at: read })
  }

  const at = target ?? (place.progression ?? 0) * read
  return (starts.findLast((start) => start.at <= at) ?? starts[0])?.id ?? null
}
