// Fork addition: works out where a synced annotation sits in each copy of
// the book (ebook and read-aloud), checking the device's references against
// the quoted text and searching for the text when they don't match.

import { dirname, join, relative } from "node:path/posix"

import { chapterIndexOf } from "@storyteller/crengine-xpointer"
import {
  type Document,
  type EpubReader,
  Epub,
  MemoryAdapter,
  getXhtmlBody,
  isElement,
  isText,
  type Node,
  parse,
} from "@storyteller/epub"

import {
  type AnnotationAnchorRow,
  type AnnotationRow,
  READIUM_KIND,
  type ResolvedAnchor,
  getPendingAnnotations,
  parseReadiumPosition,
  readiumPositionValue,
  saveResolvedAnchors,
} from "@/database/annotations.ts"
import { getBook } from "@/database/books.ts"
import { logger } from "@/logging.ts"
import { countAllDocumentCharacters } from "@/progress/characterCounts/countAllChars.ts"
import { characterCountFromNode } from "@/progress/characterCounts/fromNode.ts"
import { convertEpubDomPointReference } from "@/progress/domPoints/convertEpubDomPointReference.ts"
import { type DomPointReference } from "@/progress/domPoints/domPoint.ts"
import { domPointFromCharacterCount } from "@/progress/domPoints/fromChar.ts"
import { domPointReferenceFromXhtmlReferences } from "@/progress/domPoints/fromXhtmlReferences.ts"
import { domPointReferenceToCharacterReference } from "@/progress/domPoints/toCharacterReference.ts"
import { domPointReferenceToCrengineXPointerReference } from "@/progress/domPoints/toCrengineXPointerReference.ts"
import { domPointReferenceToEpubCfiReference } from "@/progress/domPoints/toEpubCfiReference.ts"
import { locatorCssSelectorFromNode } from "@/progress/locators/fromNode.ts"
import { getAvailableAsset } from "@/progress/references.ts"
import { UriReference } from "@/progress/uriReference.ts"
import { type AnnotationFormat } from "@/schemas/v3/annotations.ts"
import { type UUID } from "@/uuid.ts"

import { contextAround, findQuote, quoteMatchesAt } from "./textMatch.ts"

/**
 * The text of an XHTML body the way Storyteller counts `#char=` positions:
 * every text node in document order, and one placeholder character for
 * each element with no children (images, line breaks).
 */
export function xhtmlCharText(doc: Document): string {
  const body = getXhtmlBody(doc)
  const stack: Node[] = [...body.childNodes]
  let text = ""
  let head: Node | undefined
  while ((head = stack.shift())) {
    if (isText(head)) {
      text += head.data
      continue
    }
    if (!isElement(head)) continue
    if (head.childNodes.length) {
      stack.unshift(...head.childNodes)
    } else {
      text += "￼"
    }
  }
  return text
}

interface LoadedDoc {
  rootHref: string
  doc: Document
  text: string
}

/** One open EPUB, with the chapters read so far kept in memory. */
class BookText {
  private docs = new Map<string, LoadedDoc | null>()
  private spine: string[] | null = null
  private rootDir: string | null = null

  constructor(public readonly epub: EpubReader) {}

  async getRootDir() {
    this.rootDir ??= dirname(await this.epub.getRootfile())
    return this.rootDir
  }

  /** Spine documents, as paths from the root of the EPUB file */
  async getSpine() {
    if (!this.spine) {
      const rootDir = await this.getRootDir()
      const items = await this.epub.getSpineItems()
      this.spine = items.map((item) => join(rootDir, item.href))
    }
    return this.spine
  }

  async load(rootHref: string): Promise<LoadedDoc | null> {
    if (this.docs.has(rootHref)) return this.docs.get(rootHref) ?? null
    let loaded: LoadedDoc | null = null
    try {
      const href = relative(await this.getRootDir(), rootHref)
      const contents = await this.epub.readFileContents(
        href,
        undefined,
        "utf-8",
      )
      const doc = parse(contents, "application/xhtml+xml")
      loaded = { rootHref, doc, text: xhtmlCharText(doc) }
    } catch (error) {
      logger.debug({ msg: "Could not read chapter", rootHref, error })
    }
    this.docs.set(rootHref, loaded)
    return loaded
  }
}

const XHTML_PRIORITY = ["char", "crengine", "epubcfi", "anchor", "href"]

function deviceReferences(
  anchors: AnnotationAnchorRow[],
  format: AnnotationFormat,
  edge: "start" | "end",
): UriReference[] {
  return anchors
    .filter(
      (anchor) =>
        anchor.format === format &&
        anchor.edge === edge &&
        XHTML_PRIORITY.includes(anchor.kind),
    )
    .sort(
      (a, b) => XHTML_PRIORITY.indexOf(a.kind) - XHTML_PRIORITY.indexOf(b.kind),
    )
    .flatMap((anchor) => {
      try {
        return [new UriReference(anchor.value)]
      } catch {
        return []
      }
    })
}

/** The first of the references that points somewhere in this EPUB. */
async function firstDomPoint(
  epub: EpubReader,
  references: UriReference[],
): Promise<DomPointReference | null> {
  for (const reference of references) {
    try {
      const domPoint = await domPointReferenceFromXhtmlReferences(epub, [
        reference,
      ])
      if (domPoint) return domPoint
    } catch (error) {
      logger.debug({
        msg: "Annotation reference did not resolve",
        reference: reference.toString(),
        error,
      })
    }
  }
  return null
}

function decodeHref(href: string) {
  try {
    return decodeURI(href)
  } catch {
    return href
  }
}

/**
 * The character offset a Readium progression points to. Readium counts a run
 * of whitespace as one character.
 */
function charOffsetForProgression(text: string, progression: number) {
  const isSpace = (char: string) => /\s/.test(char)
  let total = 0
  for (let i = 0; i < text.length; i++) {
    if (i > 0 && isSpace(text.charAt(i)) && isSpace(text.charAt(i - 1))) {
      continue
    }
    total++
  }
  let target = Math.floor(total * Math.min(1, Math.max(0, progression)))
  for (let i = 0; i < text.length; i++) {
    if (i > 0 && isSpace(text.charAt(i)) && isSpace(text.charAt(i - 1))) {
      continue
    }
    if (target === 0) return i
    target--
  }
  return text.length
}

/**
 * Where a Readium position from the device points, as a character offset.
 * Readium readers only know how far into the chapter it is, so this is
 * close but not exact.
 */
async function readiumStart(
  book: BookText,
  anchors: AnnotationAnchorRow[],
  format: AnnotationFormat,
): Promise<{ rootHref: string; start: number } | null> {
  const anchor = anchors.find(
    (candidate) =>
      candidate.format === format &&
      candidate.edge === "start" &&
      candidate.kind === READIUM_KIND,
  )
  const position = anchor ? parseReadiumPosition(anchor.value) : null
  if (!position) return null
  const rootHref = decodeHref(position.href).replace(/^\/+/, "")
  const doc = await book.load(rootHref)
  if (!doc) return null
  return {
    rootHref,
    start: charOffsetForProgression(doc.text, position.progression ?? 0),
  }
}

/** The Readium position of a point, for the app and other Readium readers. */
function readiumPositionFor(point: DomPointReference): string | null {
  const start = characterCountFromNode(
    point.doc,
    point.domPoint.node,
    point.domPoint.offset,
  )
  const total = countAllDocumentCharacters(point.doc)
  if (start === null || total === 0) return null
  return readiumPositionValue({
    href: encodeURI(point.rootHref),
    progression: Math.min(1, Math.max(0, start / total)),
    cssSelector: locatorCssSelectorFromNode(point.doc, point.domPoint.node),
  })
}

function charOffset(domPoint: DomPointReference): number | null {
  const ref = domPointReferenceToCharacterReference(domPoint)
  if (ref?.fragment.identifier?.kind !== "char") return null
  return ref.fragment.identifier.range.offset
}

export interface Placement {
  rootHref: string
  start: number
  end: number
  status: "exact" | "relocated"
}

/**
 * Finds where an annotation is in one EPUB, from the device's references
 * and the quoted text. Returns null when it can't be placed.
 */
export async function placeAnnotation(
  book: BookText,
  annotation: Pick<
    AnnotationRow,
    "quote" | "prefix" | "suffix" | "progression" | "originFormat"
  >,
  anchors: AnnotationAnchorRow[],
): Promise<Placement | null> {
  const quote = annotation.quote?.trim() ? annotation.quote : null
  const startReferences = deviceReferences(
    anchors,
    annotation.originFormat,
    "start",
  )
  // A device that only names the chapter or an element in it (no exact
  // position) expects the text to be searched for there
  const imprecise =
    startReferences.length > 0 &&
    startReferences.every(
      (reference) =>
        reference.fragmentKind === null || reference.fragmentKind === "anchor",
    )
  const startPoint = await firstDomPoint(book.epub, startReferences)
  const endPoint = await firstDomPoint(
    book.epub,
    deviceReferences(anchors, annotation.originFormat, "end"),
  )

  let nearHref: string | null = null

  // Where the device says it starts: its references, or else the Readium
  // position (close to the spot, so the text is searched for around it)
  const deviceStart = startPoint
    ? {
        rootHref: startPoint.rootHref,
        start: charOffset(startPoint),
        imprecise,
      }
    : await readiumStart(book, anchors, annotation.originFormat).then(
        (found) => (found ? { ...found, imprecise: true } : null),
      )

  if (deviceStart) {
    const start = deviceStart.start
    const doc = await book.load(deviceStart.rootHref)
    nearHref = deviceStart.rootHref
    if (start !== null && doc) {
      if (!quote) {
        // A bookmark can name the text right after it as `suffix` (the X3
        // only knows the chapter, and sends its page's first words): the
        // bookmark goes where that text is, the closest copy to the device's
        // position
        const after = annotation.suffix?.trim()
          ? findQuote(doc.text, annotation.suffix, { near: start })
          : null
        const at = after ? after.start : start
        return {
          rootHref: doc.rootHref,
          start: at,
          end: at,
          status: "exact",
        }
      }
      const endOffset =
        endPoint && endPoint.rootHref === deviceStart.rootHref
          ? charOffset(endPoint)
          : null
      const end = endOffset ?? start + quote.length
      const exact = quoteMatchesAt(doc.text, quote, start, end)
      if (exact) {
        return {
          rootHref: doc.rootHref,
          start: exact.start,
          end: exact.end,
          status: "exact",
        }
      }
      const nearby = findQuote(doc.text, quote, {
        prefix: annotation.prefix,
        suffix: annotation.suffix,
        near: start,
      })
      if (nearby) {
        return {
          rootHref: doc.rootHref,
          start: nearby.start,
          end: nearby.end,
          status: deviceStart.imprecise ? "exact" : "relocated",
        }
      }
    }
  }

  // A bookmark the device could not place is found by the words it names
  const after = annotation.suffix?.trim() ? annotation.suffix : null
  const sought = quote ?? after
  if (!sought) return null

  // Search the whole book, starting from where the annotation should be
  const spine = await book.getSpine()
  if (!spine.length) return null
  let first = nearHref ? spine.indexOf(nearHref) : -1
  // A chapter-only reference (as the X3 sends) still names the chapter
  for (const reference of startReferences) {
    if (first !== -1) break
    const identifier = reference.fragment.identifier
    if (identifier?.kind !== "crengine") continue
    const index = chapterIndexOf(identifier.path)
    if (index !== null && index >= 0 && index < spine.length) first = index
  }
  if (first === -1 && annotation.progression != null) {
    first = Math.min(
      spine.length - 1,
      Math.floor(annotation.progression * spine.length),
    )
  }
  if (first === -1) first = 0

  // Stop at the first chapter where the text around the quote matches too;
  // otherwise use the closest chapter that has the quote at all
  let best: Placement | null = null
  let bestContext = -1
  for (let step = 0; step < spine.length * 2; step++) {
    const offset = step % 2 === 0 ? step / 2 : -(step + 1) / 2
    const index = first + offset
    if (index < 0 || index >= spine.length) continue
    // oxlint-disable-next-line typescript/no-non-null-assertion
    const rootHref = spine[index]!
    const doc = await book.load(rootHref)
    if (!doc) continue
    const match = quote
      ? findQuote(doc.text, quote, {
          prefix: annotation.prefix,
          suffix: annotation.suffix,
        })
      : findQuote(doc.text, sought)
    if (!match) continue
    if (match.context > bestContext) {
      best = {
        rootHref,
        start: match.start,
        end: quote ? match.end : match.start,
        status: "relocated",
      }
      bestContext = match.context
    }
    if (match.context >= 0.8) break
  }

  return best
}

async function referencesFor(
  epub: EpubReader,
  point: DomPointReference,
): Promise<{ kind: string; value: string }[]> {
  const references: { kind: string; value: string }[] = []
  const char = domPointReferenceToCharacterReference(point)
  if (char) references.push({ kind: "char", value: char.toString() })
  try {
    const crengine = await domPointReferenceToCrengineXPointerReference(
      epub,
      point,
    )
    if (crengine)
      references.push({ kind: "crengine", value: crengine.toString() })
  } catch (error) {
    logger.debug({ msg: "No crengine reference for annotation", error })
  }
  try {
    const cfi = await domPointReferenceToEpubCfiReference(epub, point)
    if (cfi) references.push({ kind: "epubcfi", value: cfi.toString() })
  } catch (error) {
    logger.debug({ msg: "No EPUB CFI for annotation", error })
  }
  return references
}

function domPointAt(
  doc: LoadedDoc,
  chars: number,
  preferEnd = false,
): DomPointReference | null {
  const domPoint = domPointFromCharacterCount(doc.doc, chars, { preferEnd })
  if (!domPoint) return null
  return { rootHref: doc.rootHref, doc: doc.doc, domPoint }
}

export interface AnnotationResolution {
  status: "exact" | "relocated" | "unanchored"
  anchors: ResolvedAnchor[]
  prefix?: string | null
  suffix?: string | null
  progression?: number | null
}

/**
 * Places one annotation in every copy of the book it has, and lists the
 * references each device kind can use.
 */
export async function resolveAnnotation(
  copies: Partial<Record<AnnotationFormat, BookText>>,
  annotation: Pick<
    AnnotationRow,
    "quote" | "prefix" | "suffix" | "progression" | "originFormat"
  >,
  anchors: AnnotationAnchorRow[],
): Promise<AnnotationResolution> {
  // Place it in the copy the device used; if the server no longer has that
  // copy, the other one has the same text
  const order: AnnotationFormat[] =
    annotation.originFormat === "readaloud"
      ? ["readaloud", "ebook"]
      : ["ebook", "readaloud"]

  let source: { format: AnnotationFormat; placement: Placement } | null = null
  for (const format of order) {
    const copy = copies[format]
    if (!copy) continue
    const placement = await placeAnnotation(copy, annotation, anchors)
    if (placement) {
      source = {
        format,
        placement:
          format === annotation.originFormat
            ? placement
            : { ...placement, status: "relocated" },
      }
      break
    }
  }

  if (!source) return { status: "unanchored", anchors: [] }

  // oxlint-disable-next-line typescript/no-non-null-assertion
  const sourceCopy = copies[source.format]!
  // oxlint-disable-next-line typescript/no-non-null-assertion
  const sourceDoc = (await sourceCopy.load(source.placement.rootHref))!
  // A bookmark at the top of a chapter sits on the white space before the
  // first word, which KOReader and the X3 have no position for: put it on
  // that word
  if (!annotation.quote) {
    let at = source.placement.start
    while (at < sourceDoc.text.length && /\s/.test(sourceDoc.text.charAt(at))) {
      at++
    }
    if (at < sourceDoc.text.length) {
      source.placement = { ...source.placement, start: at, end: at }
    }
  }
  const startPoint = domPointAt(sourceDoc, source.placement.start)
  // The end of a range that ends a paragraph stays in that paragraph
  const endPoint = domPointAt(sourceDoc, source.placement.end, true)

  const resolved: ResolvedAnchor[] = []
  for (const format of order) {
    const copy = copies[format]
    if (!copy) continue
    for (const [edge, point] of [
      ["start", startPoint],
      ["end", endPoint],
    ] as const) {
      if (!point) continue
      const target =
        format === source.format
          ? point
          : await convertEpubDomPointReference(
              sourceCopy.epub,
              copy.epub,
              point,
            )
      if (!target) continue
      for (const reference of await referencesFor(copy.epub, target)) {
        resolved.push({ format, edge, ...reference })
      }
      if (edge === "start") {
        const readium = readiumPositionFor(target)
        if (readium) {
          resolved.push({ format, edge, kind: READIUM_KIND, value: readium })
        }
      }
    }
  }

  const context = annotation.quote
    ? contextAround(sourceDoc.text, source.placement)
    : null

  const spine = await sourceCopy.getSpine()
  const spineIndex = spine.indexOf(source.placement.rootHref)
  const progression =
    spineIndex === -1
      ? null
      : (spineIndex +
          source.placement.start / Math.max(1, sourceDoc.text.length)) /
        spine.length

  return {
    status: source.placement.status,
    anchors: resolved,
    prefix: context?.prefix ?? null,
    suffix: context?.suffix ?? null,
    progression: Math.min(1, Math.max(0, progression ?? 0)),
  }
}

async function openCopies(bookUuid: UUID, userId: UUID) {
  const book = await getBook(bookUuid, userId)
  if (!book) return null
  const copies: Partial<Record<AnnotationFormat, BookText>> = {}
  const close: EpubReader[] = []
  for (const format of ["ebook", "readaloud"] as const) {
    const asset = getAvailableAsset(book, format)
    if (!asset) continue
    try {
      const epub = await Epub.using(MemoryAdapter).from(asset.filepath)
      close.push(epub)
      copies[format] = new BookText(epub)
    } catch (error) {
      logger.warn({
        msg: "Could not open book for annotations",
        bookUuid,
        error,
      })
    }
  }
  return {
    copies,
    [Symbol.dispose]() {
      for (const epub of close) {
        try {
          epub[Symbol.dispose]()
        } catch {
          // already closed
        }
      }
    },
  }
}

/**
 * Checks every annotation that hasn't been placed yet. Returns how many it
 * looked at. Books are opened once per batch.
 */
export async function resolvePendingAnnotations(limit = 200): Promise<number> {
  const pending = await getPendingAnnotations(limit)
  let index = 0
  while (index < pending.length) {
    // oxlint-disable-next-line typescript/no-non-null-assertion
    const { row } = pending[index]!
    const group = []
    while (
      index < pending.length &&
      pending[index]?.row.bookUuid === row.bookUuid &&
      pending[index]?.row.userId === row.userId
    ) {
      // oxlint-disable-next-line typescript/no-non-null-assertion
      group.push(pending[index]!)
      index++
    }

    using opened = await openCopies(row.bookUuid, row.userId)
    for (const item of group) {
      let resolution: AnnotationResolution = {
        status: "unanchored",
        anchors: [],
      }
      if (opened && (opened.copies.ebook || opened.copies.readaloud)) {
        try {
          resolution = await resolveAnnotation(
            opened.copies,
            item.row,
            item.anchors,
          )
        } catch (error) {
          logger.warn({
            msg: "Could not place annotation",
            annotation: item.row.uuid,
            error,
          })
        }
      }
      await saveResolvedAnchors(item.row.uuid, item.row.revision, resolution)
    }
  }
  return pending.length
}

let running: Promise<void> | null = null
let again = false

/**
 * Places new annotations in the background, after the device has had its
 * answer. Safe to call often: only one pass runs at a time.
 */
export function scheduleAnnotationResolution() {
  if (running) {
    again = true
    return running
  }
  running = (async () => {
    try {
      const requestedAgain = () => again
      do {
        again = false
        while ((await resolvePendingAnnotations()) > 0) {
          // keep going until nothing is pending
        }
      } while (requestedAgain())
    } catch (error) {
      logger.error({ msg: "Placing annotations failed", error })
    } finally {
      running = null
    }
  })()
  return running
}

export { BookText }
