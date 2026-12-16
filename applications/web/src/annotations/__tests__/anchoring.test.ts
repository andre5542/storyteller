import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterAll, beforeAll, describe, expect, it } from "vitest"

import {
  Epub,
  type EpubReader,
  MemoryAdapter,
  TmpFsAdapter,
} from "@storyteller/epub"

import {
  BookText,
  placeAnnotation,
  resolveAnnotation,
} from "@/annotations/anchoring.ts"
import { type AnnotationAnchorRow } from "@/database/annotations.ts"
import { domPointReferenceFromXhtmlReferences } from "@/progress/domPoints/fromXhtmlReferences.ts"
import { domPointReferenceToCrengineXPointerReference } from "@/progress/domPoints/toCrengineXPointerReference.ts"
import { UriReference } from "@/progress/uriReference.ts"
import { type UUID } from "@/uuid.ts"

const XHTML_NS = "http://www.w3.org/1999/xhtml"
const CHAPTER_1 = "OEBPS/Text/chapter1.xhtml"
const CHAPTER_2 = "OEBPS/Text/chapter2.xhtml"

const CHAPTER_1_SENTENCES = [
  "Call me Ishmael.",
  "Some years ago, never mind how long precisely, having little or no money in my purse, I thought I would sail about a little.",
  "It is a way I have of driving off the spleen.",
]
const CHAPTER_2_SENTENCES = [
  "I stuffed a shirt or two into my old carpet-bag.",
  "It is a way I have, I said again.",
]

function chapter(
  title: string,
  sentences: string[],
  readaloud: boolean,
): string {
  const paragraph = readaloud
    ? sentences
        .map((s, i) => `<span id="${title}-s${i + 1}">${s}</span>`)
        .join(" ")
    : sentences.join(" ")
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<html xmlns="${XHTML_NS}" xml:lang="en"><head><title>${title}</title></head>`,
    `<body><h1>${title}</h1><p>${paragraph}</p><p>The end<br/>of ${title}.</p></body></html>`,
  ].join("")
}

async function buildBook(dir: string, readaloud: boolean) {
  await mkdir(dir, { recursive: true })
  const path = join(dir, readaloud ? "readaloud.epub" : "ebook.epub")
  const epub = await Epub.using(TmpFsAdapter).create(path, {
    title: "Annotation Fixture",
    language: new Intl.Locale("en-US"),
    identifier: `urn:uuid:annotation-fixture-${readaloud ? "ra" : "eb"}`,
  })
  await epub.addManifestItem(
    {
      id: "chapter1",
      href: "Text/chapter1.xhtml",
      mediaType: "application/xhtml+xml",
    },
    chapter("Loomings", CHAPTER_1_SENTENCES, readaloud),
    "utf-8",
  )
  await epub.addManifestItem(
    {
      id: "chapter2",
      href: "Text/chapter2.xhtml",
      mediaType: "application/xhtml+xml",
    },
    chapter("Carpet-Bag", CHAPTER_2_SENTENCES, readaloud),
    "utf-8",
  )
  await epub.addSpineItem("chapter1")
  await epub.addSpineItem("chapter2")
  await epub.saveAndClose()
  return path
}

let dir!: string
let ebook!: EpubReader
let readaloud!: EpubReader

const ANNOTATION = "00000000-0000-4000-8000-000000000001" as UUID

function anchors(
  start: string[],
  end: string[] = [],
  format: "ebook" | "readaloud" = "ebook",
): AnnotationAnchorRow[] {
  const row = (edge: "start" | "end", value: string) => ({
    annotationUuid: ANNOTATION,
    format,
    edge,
    kind: value.includes("#char=")
      ? "char"
      : value.includes("#crengine(")
        ? "crengine"
        : value.includes("#")
          ? "anchor"
          : "href",
    value,
    source: "device" as const,
  })
  return [
    ...start.map((value) => row("start", value)),
    ...end.map((value) => row("end", value)),
  ]
}

function annotation(
  quote: string | null,
  overrides: Partial<{
    prefix: string | null
    suffix: string | null
    progression: number | null
    originFormat: "ebook" | "readaloud"
  }> = {},
) {
  return {
    quote,
    prefix: null,
    suffix: null,
    progression: null,
    originFormat: "ebook" as const,
    ...overrides,
  }
}

function readiumAnchor(
  href: string,
  progression: number | null,
  format: "ebook" | "readaloud" = "ebook",
): AnnotationAnchorRow {
  return {
    annotationUuid: ANNOTATION,
    format,
    edge: "start",
    kind: "readium",
    value: JSON.stringify({ href, progression, cssSelector: null }),
    source: "device",
  }
}

async function textOf(book: BookText, rootHref: string) {
  const doc = await book.load(rootHref)
  return doc?.text ?? ""
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "storyteller-annotations-"))
  ebook = await Epub.using(MemoryAdapter).from(
    await buildBook(join(dir, "ebook"), false),
  )
  readaloud = await Epub.using(MemoryAdapter).from(
    await buildBook(join(dir, "readaloud"), true),
  )
})

afterAll(async () => {
  ebook[Symbol.dispose]()
  readaloud[Symbol.dispose]()
  await rm(dir, { recursive: true, force: true })
})

describe("xhtmlCharText", () => {
  it("counts text the way #char= positions do", async () => {
    const book = new BookText(ebook)
    const text = await textOf(book, CHAPTER_1)
    expect(text.startsWith("LoomingsCall me Ishmael.")).toBe(true)
    // <br/> is one character
    expect(text.endsWith("The end￼of Loomings.")).toBe(true)
  })

  it("gives the same text for the read-aloud copy", async () => {
    expect(await textOf(new BookText(readaloud), CHAPTER_1)).toBe(
      await textOf(new BookText(ebook), CHAPTER_1),
    )
  })
})

describe("placeAnnotation", () => {
  const quote = "never mind how long precisely"

  async function charRange(book: BookText, rootHref: string, text: string) {
    const start = (await textOf(book, rootHref)).indexOf(text)
    return { start, end: start + text.length }
  }

  it("confirms a device's exact references", async () => {
    const book = new BookText(ebook)
    const { start, end } = await charRange(book, CHAPTER_1, quote)
    const placement = await placeAnnotation(
      book,
      annotation(quote),
      anchors([`${CHAPTER_1}#char=${start}`], [`${CHAPTER_1}#char=${end}`]),
    )
    expect(placement).toEqual({
      rootHref: CHAPTER_1,
      start,
      end,
      status: "exact",
    })
  })

  it("accepts an end that is one character off", async () => {
    const book = new BookText(ebook)
    const { start, end } = await charRange(book, CHAPTER_1, quote)
    const placement = await placeAnnotation(
      book,
      annotation(quote),
      anchors([`${CHAPTER_1}#char=${start}`], [`${CHAPTER_1}#char=${end - 1}`]),
    )
    expect(placement).toMatchObject({ start, end, status: "exact" })
  })

  it("understands crengine references from KOReader", async () => {
    const book = new BookText(ebook)
    const { start, end } = await charRange(book, CHAPTER_1, quote)
    const point = await domPointReferenceFromXhtmlReferences(ebook, [
      new UriReference(`${CHAPTER_1}#char=${start}`),
    ])
    expect(point).not.toBeNull()
    // oxlint-disable-next-line typescript/no-non-null-assertion
    const crengine = await domPointReferenceToCrengineXPointerReference(
      ebook,
      point!,
    )
    expect(crengine).not.toBeNull()

    const placement = await placeAnnotation(
      book,
      annotation(quote),
      anchors([String(crengine)]),
    )
    expect(placement).toMatchObject({ start, end, status: "exact" })
  })

  it("moves a highlight whose position is stale but in the right chapter", async () => {
    const book = new BookText(ebook)
    const { start, end } = await charRange(book, CHAPTER_1, quote)
    const placement = await placeAnnotation(
      book,
      annotation(quote),
      anchors([`${CHAPTER_1}#char=5`], [`${CHAPTER_1}#char=20`]),
    )
    expect(placement).toEqual({
      rootHref: CHAPTER_1,
      start,
      end,
      status: "relocated",
    })
  })

  it("finds the text in another chapter", async () => {
    const book = new BookText(ebook)
    const text = "I stuffed a shirt or two"
    const { start } = await charRange(book, CHAPTER_2, text)
    const placement = await placeAnnotation(
      book,
      annotation(text),
      anchors([`${CHAPTER_1}#char=3`]),
    )
    expect(placement).toMatchObject({
      rootHref: CHAPTER_2,
      start,
      status: "relocated",
    })
  })

  it("searches the chapter a device named without a position", async () => {
    const book = new BookText(ebook)
    const { start } = await charRange(book, CHAPTER_1, quote)
    const placement = await placeAnnotation(
      book,
      annotation(quote),
      anchors([CHAPTER_1]),
    )
    expect(placement).toMatchObject({ start, status: "exact" })
  })

  it("uses the surrounding text to pick the right repeat", async () => {
    const book = new BookText(ebook)
    const text = "It is a way I have"
    const { start } = await charRange(book, CHAPTER_2, text)
    const placement = await placeAnnotation(
      book,
      annotation(text, { suffix: ", I said again", progression: 0.1 }),
      [],
    )
    expect(placement).toMatchObject({ rootHref: CHAPTER_2, start })
  })

  it("places text with no references near its progression", async () => {
    const book = new BookText(ebook)
    const text = "It is a way I have"
    const placement = await placeAnnotation(
      book,
      annotation(text, { progression: 0.9 }),
      [],
    )
    expect(placement?.rootHref).toBe(CHAPTER_2)
  })

  it("places a bookmark at its reference", async () => {
    const book = new BookText(ebook)
    const placement = await placeAnnotation(
      book,
      annotation(null),
      anchors([`${CHAPTER_2}#char=12`]),
    )
    expect(placement).toEqual({
      rootHref: CHAPTER_2,
      start: 12,
      end: 12,
      status: "exact",
    })
  })

  it("places a bookmark at the text it names", async () => {
    const book = new BookText(ebook)
    const after = "I said again."
    // As the X3 sends it: the chapter, and the first words of the page
    const placement = await placeAnnotation(
      book,
      annotation(null, { suffix: after }),
      anchors(["#crengine(/body[1]/DocFragment[2]/body[1])"]),
    )
    const at = (await textOf(book, CHAPTER_2)).indexOf(after)
    expect(at).toBeGreaterThan(0)
    expect(placement).toEqual({
      rootHref: CHAPTER_2,
      start: at,
      end: at,
      status: "relocated",
    })
  })

  it("finds a bookmark by its text alone", async () => {
    const book = new BookText(ebook)
    const after = "I said again."
    const placement = await placeAnnotation(
      book,
      annotation(null, { suffix: after }),
      anchors(["#crengine(/body[1]/DocFragment[99]/body[1])"]),
    )
    const at = (await textOf(book, CHAPTER_2)).indexOf(after)
    expect(placement).toEqual({
      rootHref: CHAPTER_2,
      start: at,
      end: at,
      status: "relocated",
    })
  })

  it("finds a highlight near a Readium position", async () => {
    const book = new BookText(ebook)
    const { start, end } = await charRange(book, CHAPTER_1, quote)
    const placement = await placeAnnotation(book, annotation(quote), [
      readiumAnchor(encodeURI(CHAPTER_1), 0.2),
    ])
    expect(placement).toEqual({
      rootHref: CHAPTER_1,
      start,
      end,
      status: "exact",
    })
  })

  it("places a bookmark at a Readium position", async () => {
    const book = new BookText(ebook)
    const placement = await placeAnnotation(book, annotation(null), [
      readiumAnchor(`/${encodeURI(CHAPTER_2)}`, 0.5),
    ])
    expect(placement?.rootHref).toBe(CHAPTER_2)
    const length = (await textOf(book, CHAPTER_2)).length
    expect(placement?.start).toBeGreaterThan(length * 0.3)
    expect(placement?.start).toBeLessThan(length * 0.7)
    expect(placement?.status).toBe("exact")
  })

  it("gives up on text the book doesn't have", async () => {
    const book = new BookText(ebook)
    expect(
      await placeAnnotation(
        book,
        annotation("A whale of a time"),
        anchors([`${CHAPTER_1}#char=0`]),
      ),
    ).toBeNull()
  })
})

describe("resolveAnnotation", () => {
  it("gives references for both copies of the book", async () => {
    const quote = "having little or no money in my purse"
    const ebookText = new BookText(ebook)
    const start = (await textOf(ebookText, CHAPTER_1)).indexOf(quote)

    const resolution = await resolveAnnotation(
      { ebook: ebookText, readaloud: new BookText(readaloud) },
      annotation(quote),
      anchors(
        [`${CHAPTER_1}#char=${start}`],
        [`${CHAPTER_1}#char=${start + quote.length}`],
      ),
    )

    expect(resolution.status).toBe("exact")
    const find = (format: string, edge: string, kind: string) =>
      resolution.anchors.find(
        (a) => a.format === format && a.edge === edge && a.kind === kind,
      )?.value

    expect(find("ebook", "start", "char")).toBe(`${CHAPTER_1}#char=${start}`)
    expect(find("readaloud", "start", "char")).toBe(
      `${CHAPTER_1}#char=${start}`,
    )
    expect(find("readaloud", "end", "char")).toBe(
      `${CHAPTER_1}#char=${start + quote.length}`,
    )
    // crengine paths name the chapter themselves (DocFragment)
    expect(find("ebook", "start", "crengine")).toMatch(
      /^#crengine\(\/body\[1\]\/DocFragment\[1\]\//,
    )
    expect(find("ebook", "start", "epubcfi")).toMatch(/#epubcfi\(/)
    const readium = JSON.parse(
      find("readaloud", "start", "readium") ?? "{}",
    ) as {
      href?: string
      progression?: number
      cssSelector?: string
    }
    expect(readium.href).toBe(encodeURI(CHAPTER_1))
    expect(readium.progression).toBeGreaterThan(0)
    expect(readium.progression).toBeLessThan(1)
    expect(readium.cssSelector).toMatch(/^:nth-child/)
    expect(find("ebook", "end", "readium")).toBeUndefined()
    expect(resolution.prefix?.trimEnd().endsWith("precisely,")).toBe(true)
    expect(resolution.suffix?.startsWith(", I thought")).toBe(true)
    expect(resolution.progression).toBeGreaterThan(0)
    expect(resolution.progression).toBeLessThan(0.5)
  })

  it("ends a whole-paragraph highlight in that paragraph", async () => {
    const quote = CHAPTER_1_SENTENCES.join(" ")
    const ebookText = new BookText(ebook)
    const start = (await textOf(ebookText, CHAPTER_1)).indexOf(quote)

    const resolution = await resolveAnnotation(
      { ebook: ebookText },
      annotation(quote),
      anchors([`${CHAPTER_1}#char=${start}`]),
    )

    const find = (edge: string) =>
      resolution.anchors.find(
        (a) => a.format === "ebook" && a.edge === edge && a.kind === "crengine",
      )?.value
    const node = (value: string | undefined) => value?.replace(/\.\d+\)$/, "")
    // KOReader needs the end in the same text node, not in the next paragraph
    expect(find("end")).toBeDefined()
    expect(node(find("end"))).toBe(node(find("start")))
    expect(find("end")).toMatch(new RegExp(`\\.${quote.length}\\)$`))
  })

  it("uses the read-aloud copy when the device read that", async () => {
    const quote = "driving off the spleen"
    const resolution = await resolveAnnotation(
      { ebook: new BookText(ebook), readaloud: new BookText(readaloud) },
      annotation(quote, { originFormat: "readaloud" }),
      anchors([`${CHAPTER_1}#Loomings-s3`], [], "readaloud"),
    )
    expect(resolution.status).toBe("exact")
    expect(
      resolution.anchors.some(
        (a) => a.format === "ebook" && a.edge === "start" && a.kind === "char",
      ),
    ).toBe(true)
  })

  it("falls back to the other copy when the device's copy is gone", async () => {
    const quote = "Call me Ishmael."
    const resolution = await resolveAnnotation(
      { ebook: new BookText(ebook) },
      annotation(quote, { originFormat: "readaloud" }),
      anchors([`${CHAPTER_1}#char=8`], [], "readaloud"),
    )
    expect(resolution.status).toBe("relocated")
    expect(resolution.anchors.every((a) => a.format === "ebook")).toBe(true)
  })

  it("reports annotations it can't place", async () => {
    const resolution = await resolveAnnotation(
      { ebook: new BookText(ebook) },
      annotation("Nowhere to be found"),
      [],
    )
    expect(resolution).toEqual({ status: "unanchored", anchors: [] })
  })
})
