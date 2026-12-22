import { relative, dirname } from "node:path/posix"

import {
  XPointerError,
  buildChapterXPointer,
  crengineView,
} from "@storyteller/crengine-xpointer"
import {
  type Document,
  type EpubReader,
  type Node,
  getXhtmlBody,
  isElement,
  isText,
} from "@storyteller/epub"
import { UriFragment } from "@storyteller/uri-fragment"

import { getAuthorStylesheets } from "@/progress/characterCounts/crengineView.ts"
import {
  type DomPoint,
  type DomPointReference,
} from "@/progress/domPoints/domPoint.ts"
import { UriReference } from "@/progress/uriReference.ts"

/**
 * crengine drops the blank text between blocks (the line break after <body>,
 * the indentation before </body>), so it has no address for a point in it.
 * The start and the end of a chapter are exactly such points. Move one to the
 * text that follows it, or at the end of the chapter to the text before it.
 */
function toNearestText(doc: Document, domPoint: DomPoint): DomPoint {
  const { node } = domPoint
  if (!isText(node) || node.data.trim()) return domPoint

  let before: Node | undefined
  let passed = false
  const stack = [...getXhtmlBody(doc).childNodes]
  let head: Node | undefined
  while ((head = stack.shift())) {
    if (head === node) {
      passed = true
    } else if (isText(head)) {
      if (!head.data.trim()) continue
      if (passed) return { node: head, offset: 0 }
      before = head
    } else if (isElement(head)) {
      stack.unshift(...head.childNodes)
    }
  }

  return before && isText(before)
    ? { node: before, offset: before.data.trimEnd().length }
    : domPoint
}

export async function domPointReferenceToCrengineXPointerReference(
  epub: EpubReader,
  domPointRef: DomPointReference,
): Promise<UriReference | null> {
  const { domPoint, rootHref, doc } = domPointRef

  const href = relative(dirname(await epub.getRootfile()), rootHref)

  const spine = await epub.getSpineItems()

  const spineIndex = spine.findIndex((item) => item.href === href)
  if (spineIndex === -1) return null

  const stylesheets = await getAuthorStylesheets(epub, href, doc)

  const view = crengineView({
    screenWidth: 600,
    styleSheets: stylesheets.map((css) => ({ css, kind: "author" })),
  })

  let xpointer: string
  try {
    xpointer = buildChapterXPointer(doc, toNearestText(doc, domPoint), {
      view,
      spineIndex,
    })
  } catch (e) {
    // A place crengine can't address (a chapter without text, or text its
    // stylesheet hides) must not take the position's other references with it
    if (e instanceof XPointerError) return null
    throw e
  }

  const fragment = new UriFragment()
  fragment.setIdentifier("crengine", { path: xpointer })

  return new UriReference("/", fragment)
}
