import {
  type Document,
  type Node,
  getXhtmlBody,
  isText,
  isElement,
} from "@storyteller/epub"

/**
 * The DOM point `chars` characters into the body. A count that falls between
 * two text nodes gives the start of the next one, unless `preferEnd` is set:
 * then it gives the end of the text just read, which is where a range that
 * ends there ends (and not in the whitespace between two paragraphs, which
 * some readers, such as KOReader, don't keep).
 */
export function domPointFromCharacterCount(
  doc: Document,
  chars: number,
  { preferEnd = false }: { preferEnd?: boolean } = {},
): { node: Node; offset: number } | null {
  const body = getXhtmlBody(doc)

  const stack = [...body.childNodes]
  let last: Node | undefined
  let head: Node | undefined
  let remaining = chars
  while ((head = stack.shift())) {
    last = head
    if (isText(head)) {
      if (
        remaining < head.data.length ||
        (preferEnd && remaining > 0 && remaining === head.data.length)
      ) {
        return { node: head, offset: remaining }
      }
      remaining -= head.data.length
      continue
    }
    if (!isElement(head)) continue
    if (head.childNodes.length) {
      stack.unshift(...head.childNodes)
    } else if (remaining < 1) {
      return { node: head, offset: 0 }
    } else {
      // Leaf elements increment the "char" count by 1
      remaining -= 1
    }
  }

  if (!last) return null

  return {
    node: last,
    offset:
      isText(last) || last.childNodes.length
        ? (last.textContent?.length ?? 0)
        : 1,
  }
}
