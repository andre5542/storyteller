import { describe, expect, it } from "vitest"

import {
  type ExportableAnnotation,
  annotationsToCsv,
  annotationsToMarkdown,
} from "@/annotations/export.ts"

function annotation(
  overrides: Partial<ExportableAnnotation>,
): ExportableAnnotation {
  return {
    uuid: "11111111-1111-4111-8111-111111111111",
    book: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    bookTitle: "Moby-Dick",
    kind: "highlight",
    chapter: "Loomings",
    quote: "Call me Ishmael.",
    note: null,
    color: "yellow",
    created: "2026-12-01T10:00:00.000Z",
    progression: 0.01,
    device: { id: "https://example.com/kindle", name: "Kindle" },
    ...overrides,
  }
}

describe("annotationsToMarkdown", () => {
  it("groups by book and chapter in reading order", () => {
    const markdown = annotationsToMarkdown([
      annotation({
        uuid: "22222222-2222-4222-8222-222222222222",
        chapter: "The Carpet-Bag",
        quote: "I stuffed a shirt or two",
        progression: 0.02,
        note: "Packing light",
      }),
      annotation({}),
      annotation({
        uuid: "33333333-3333-4333-8333-333333333333",
        book: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        bookTitle: "Emma",
        chapter: null,
        kind: "bookmark",
        quote: null,
        progression: 0.5,
        device: { id: "https://example.com/x3", name: "X3" },
      }),
    ])

    expect(markdown).toBe(
      [
        "# Emma",
        "",
        "Bookmark at 50%",
        "",
        "*2026-12-01 · X3*",
        "",
        "# Moby-Dick",
        "",
        "## Loomings",
        "",
        "> Call me Ishmael.",
        "",
        "*2026-12-01 · Kindle*",
        "",
        "## The Carpet-Bag",
        "",
        "> I stuffed a shirt or two",
        "",
        "Packing light",
        "",
        "*2026-12-01 · Kindle*",
        "",
      ].join("\n"),
    )
  })
})

describe("annotationsToCsv", () => {
  it("quotes cells that need it and defuses formulas", () => {
    const csv = annotationsToCsv([
      annotation({ quote: 'He said "hi", then left', note: "=SUM(A1)" }),
    ])
    const [header, row] = csv.split("\r\n")
    expect(header).toBe(
      "book,chapter,kind,quote,note,color,progression,created,device,id",
    )
    expect(row).toBe(
      'Moby-Dick,Loomings,highlight,"He said ""hi"", then left",\'=SUM(A1),yellow,0.01,2026-12-01T10:00:00.000Z,Kindle,11111111-1111-4111-8111-111111111111',
    )
  })
})
