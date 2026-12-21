import assert from "node:assert/strict"

import { describe, test } from "vitest"

import {
  audiobookKindsByBook,
  bookIndexLetters,
  filterBooks,
  languageGroup,
  libraryLanguages,
  groupBooks,
  indexLetter,
  letterOffsets,
  matchesName,
  sortBooks,
  sortBySeries,
  sortBySeriesPosition,
  titleSortKey,
} from "./library"
import { type UUID } from "@/uuid"

import { makeBook, makeLibrary } from "./testBooks"

const titles = (books: { title: string }[]) => books.map((b) => b.title)

describe("titleSortKey", () => {
  test("ignores English and German leading articles", () => {
    assert.equal(titleSortKey("The Hobbit", "en"), "hobbit")
    assert.equal(
      titleSortKey("A Wizard of Earthsea", "en-US"),
      "wizard of earthsea",
    )
    assert.equal(titleSortKey("Der Process", "de"), "process")
  })

  test("keeps articles of languages it does not know", () => {
    assert.equal(titleSortKey("Le Petit Prince", "fr"), "le petit prince")
  })

  test("treats a missing language as English, like the web app's default", () => {
    assert.equal(titleSortKey("The Road", null), "road")
  })

  test("folds accents, special letters, spacing and leading punctuation", () => {
    assert.equal(titleSortKey("The  Hobbit ", "en"), "hobbit")
    assert.equal(titleSortKey("Łódź", "pl"), "lodz")
    assert.equal(titleSortKey("Straße", "de"), "strasse")
    assert.equal(titleSortKey("Ærø Œuvre", "da"), "aero oeuvre")
    assert.equal(titleSortKey("Þórr Đorđe", "is"), "thorr dorde")
    assert.equal(titleSortKey("'Salem's Lot", "en"), "salem's lot")
    assert.equal(titleSortKey("» The Road «", "en"), "road «")
    assert.equal(titleSortKey("¿Qué?", "es"), "que?")
  })

  test("pads numbers so they sort naturally", () => {
    assert.ok(titleSortKey("Book 9", "en") < titleSortKey("Book 10", "en"))
    assert.ok(titleSortKey("2001", "en") < titleSortKey("10000", "en"))
  })
})

describe("indexLetter", () => {
  const letter = (title: string) => indexLetter(titleSortKey(title, "en"))

  test("gives Latin letters A–Z, accents and special letters folded", () => {
    assert.equal(letter("élan"), "E")
    assert.equal(letter("zebra"), "Z")
    assert.equal(letter("Łódź"), "L")
    assert.equal(letter("Øya"), "O")
    assert.equal(letter("ßtrange"), "S")
    assert.equal(letter("¡hola"), "H")
  })

  test("puts digits and symbols under # and other scripts under •", () => {
    assert.equal(letter("1984"), "#")
    assert.equal(letter("..."), "#")
    assert.equal(letter(""), "#")
    assert.equal(letter("Война и мир"), "•")
    assert.equal(letter("三体"), "•")
  })
})

describe("sortBooks", () => {
  const books = [
    makeBook({
      title: "The Zebra",
      createdAt: "2026-01-03T00:00:00Z",
      authors: [{ uuid: "b", name: "Bea Young", fileAs: "Young, Bea" }],
    }),
    makeBook({
      title: "apple pie",
      createdAt: "2026-01-01 10:00:00",
      authors: [{ uuid: "a", name: "Al Abara", fileAs: "Abara, Al" }],
      timestamp: 5,
    }),
    makeBook({
      title: "Book 10",
      createdAt: "2026-01-02T00:00:00Z",
      timestamp: 9,
    }),
    makeBook({ title: "Book 9", createdAt: "2026-01-04T00:00:00Z" }),
  ]

  test("by title ignores case and articles and orders numbers naturally", () => {
    assert.deepEqual(titles(sortBooks(books, "title")), [
      "apple pie",
      "Book 9",
      "Book 10",
      "The Zebra",
    ])
  })

  test("by author uses 'file as' and puts books without an author last", () => {
    assert.deepEqual(titles(sortBooks(books, "author")), [
      "apple pie",
      "The Zebra",
      "Book 9",
      "Book 10",
    ])
  })

  test("by date added reads both ISO and SQLite timestamps", () => {
    assert.deepEqual(titles(sortBooks(books, "added")), [
      "Book 9",
      "The Zebra",
      "Book 10",
      "apple pie",
    ])
  })

  test("by recently read puts unopened books last, newest first", () => {
    assert.deepEqual(titles(sortBooks(books, "recent")), [
      "Book 10",
      "apple pie",
      "Book 9",
      "The Zebra",
    ])
  })

  test("default keeps the given order and never mutates the input", () => {
    const before = titles(books)
    sortBooks(books, "title")
    assert.deepEqual(titles(sortBooks(books, "default")), before)
    assert.deepEqual(titles(books), before)
  })
})

describe("series ordering", () => {
  const saga = { uuid: "s1", name: "Saga" }
  const books = [
    makeBook({ title: "Third", series: [{ ...saga, position: 3 }] }),
    makeBook({ title: "Standalone" }),
    makeBook({ title: "First", series: [{ ...saga, position: 1 }] }),
    makeBook({
      title: "Other one",
      series: [{ uuid: "s0", name: "Another", position: 1 }],
    }),
  ]

  test("sortBySeriesPosition follows the series numbers", () => {
    assert.deepEqual(
      titles(sortBySeriesPosition(books.slice(0, 3), "s1" as UUID)).slice(0, 2),
      ["First", "Third"],
    )
  })

  test("sortBySeries groups series A to Z and leaves standalones last", () => {
    assert.deepEqual(titles(sortBySeries(books)), [
      "Other one",
      "First",
      "Third",
      "Standalone",
    ])
  })
})

describe("filterBooks", () => {
  const books = [
    makeBook({ title: "a", status: "Reading", downloaded: true }),
    makeBook({ title: "b", status: "Read" }),
    makeBook({ title: "c", status: "Reading" }),
  ]

  test("returns the same array when nothing is filtered", () => {
    assert.equal(filterBooks(books, "all", false), books)
  })

  test("combines a status with 'on device'", () => {
    assert.deepEqual(titles([...filterBooks(books, "reading", false)]), [
      "a",
      "c",
    ])
    assert.deepEqual(titles([...filterBooks(books, "reading", true)]), ["a"])
    assert.deepEqual(titles([...filterBooks(books, "all", true)]), ["a"])
  })

  test("filters by format like the server's smart shelf rule", () => {
    const formatBooks = [
      makeBook({ title: "ebook", formats: ["ebook"] }),
      makeBook({ title: "audio", formats: ["audiobook"] }),
      makeBook({
        title: "aligned",
        formats: ["ebook", "audiobook", "readaloud"],
      }),
      makeBook({
        title: "aligning",
        formats: ["ebook", "audiobook", "readaloud-unaligned"],
      }),
    ]
    const by = (format: "ebook" | "audiobook" | "readaloud") =>
      titles([...filterBooks(formatBooks, "all", false, format)])
    assert.deepEqual(by("ebook"), ["ebook", "aligned", "aligning"])
    assert.deepEqual(by("audiobook"), ["audio", "aligned", "aligning"])
    assert.deepEqual(by("readaloud"), ["aligned"])
  })

  test("filters by audio type like the server's audiobookKind rule", () => {
    const audioBooks = [
      makeBook({ uuid: "n", title: "narrated", formats: ["audiobook"] }),
      makeBook({ uuid: "t", title: "tts", formats: ["audiobook"] }),
      makeBook({ uuid: "m", title: "mixed", formats: ["audiobook"] }),
      makeBook({ uuid: "u", title: "unset", formats: ["audiobook"] }),
      makeBook({ uuid: "o", title: "old server", formats: ["audiobook"] }),
      makeBook({ uuid: "e", title: "ebook", formats: ["ebook"] }),
    ]
    const kinds = audiobookKindsByBook([
      [
        { uuid: "n", audiobooks: [{ kind: "narrated" }] },
        { uuid: "t", audiobooks: [{ kind: "tts" }] },
        { uuid: "m", audiobooks: [{ kind: "narrated" }, { kind: "tts" }] },
        { uuid: "u", audiobooks: [{ kind: null }] },
        { uuid: "e", audiobooks: [] },
      ],
      // A server without audio versions sends no list
      [{ uuid: "o" }],
      undefined,
    ])
    const by = (kind: "narrated" | "tts" | "unset") =>
      titles([...filterBooks(audioBooks, "all", false, "all", kind, kinds)])

    assert.deepEqual(by("narrated"), ["narrated", "mixed"])
    assert.deepEqual(by("tts"), ["tts", "mixed"])
    assert.deepEqual(by("unset"), ["unset", "old server"])
  })

  test("hides nothing by audio type until the kinds have loaded", () => {
    const audioBooks = [
      makeBook({ title: "audio", formats: ["audiobook"] }),
      makeBook({ title: "ebook", formats: ["ebook"] }),
    ]
    assert.deepEqual(
      titles([
        ...filterBooks(audioBooks, "all", false, "all", "narrated", undefined),
      ]),
      ["audio"],
    )
  })
})

describe("groupBooks", () => {
  test("lists each collection once with its books and read count", () => {
    const fiction = { uuid: "c1", name: "fiction" }
    const awards = { uuid: "c2", name: "Awards", description: "Winners" }
    const books = [
      makeBook({ title: "a", collections: [fiction, awards], status: "Read" }),
      makeBook({ title: "b", collections: [fiction, fiction] }),
      makeBook({ title: "c" }),
    ]

    const groups = groupBooks(books, "collection")

    assert.deepEqual(
      groups.map((g) => [g.name, titles(g.books), g.readCount, g.description]),
      [
        ["Awards", ["a"], 1, "Winners"],
        ["fiction", ["a", "b"], 1, null],
      ],
    )
  })

  test("sorts authors by 'file as'", () => {
    const books = [
      makeBook({
        title: "x",
        authors: [{ uuid: "1", name: "Zoe Adams", fileAs: "Adams, Zoe" }],
      }),
      makeBook({
        title: "y",
        authors: [{ uuid: "2", name: "Al Baker", fileAs: "Baker, Al" }],
      }),
    ]
    assert.deepEqual(
      groupBooks(books, "author").map((g) => [g.name, g.letter]),
      [
        ["Zoe Adams", "A"],
        ["Al Baker", "B"],
      ],
    )
  })
})

describe("letter index", () => {
  test("finds the first row for each letter", () => {
    const books = sortBooks(
      [
        makeBook({ title: "Bravo" }),
        makeBook({ title: "alpha" }),
        makeBook({ title: "Beta" }),
        makeBook({ title: "42" }),
      ],
      "title",
    )
    const letters = bookIndexLetters(books, "title")!
    assert.deepEqual(letterOffsets(letters), [
      { letter: "#", index: 0 },
      { letter: "A", index: 1 },
      { letter: "B", index: 2 },
    ])
  })

  test("follows the sort order for mixed scripts and symbols", () => {
    const mixed = [
      "Zebra",
      "Война и мир",
      "Łódź Stories",
      "The  Hobbit",
      "2001",
      "Æsop",
      "Ödön",
      "Åsa",
      "Lamb",
      "...And Then",
      "Oak",
      "三体",
      "ﬁsh",
      "Straße",
      "10 Things",
      "Éclair",
      "Hobbes",
    ].map((title) => makeBook({ title, language: "en" }))
    const sorted = sortBooks(mixed, "title")
    const letters = bookIndexLetters(sorted, "title")!

    assert.deepEqual(titles(sorted), [
      "10 Things",
      "2001",
      "Æsop",
      "...And Then",
      "Åsa",
      "Éclair",
      "ﬁsh",
      "Hobbes",
      "The  Hobbit",
      "Lamb",
      "Łódź Stories",
      "Oak",
      "Ödön",
      "Straße",
      "Zebra",
      "Война и мир",
      "三体",
    ])
    const rail = letterOffsets(letters).map(({ letter }) => letter)
    // Each letter is one block, and the blocks come in the rail's order
    assert.equal(rail.length, new Set(letters).size)
    assert.deepEqual(rail, ["#", "A", "E", "F", "H", "L", "O", "S", "Z", "•"])
  })

  test("puts books without an author under the last letter, like the sort", () => {
    const books = sortBooks(
      [
        makeBook({ title: "x" }),
        makeBook({ title: "y", authors: [{ uuid: "1", name: "Ann Lee" }] }),
        makeBook({ title: "z", authors: [{ uuid: "2", name: "1st Author" }] }),
      ],
      "author",
    )
    assert.deepEqual(titles(books), ["z", "y", "x"])
    assert.deepEqual(bookIndexLetters(books, "author"), ["#", "A", "•"])
  })

  test("is only offered for alphabetical sorts", () => {
    assert.equal(bookIndexLetters([], "added"), null)
    assert.equal(bookIndexLetters([], "default"), null)
  })
})

test("matchesName ignores case and accents", () => {
  assert.ok(matchesName("Émile Zola", "emile"))
  assert.ok(matchesName("Anything", "  "))
  assert.ok(!matchesName("Zola", "hugo"))
})

describe("a library of 5,000 books", () => {
  const library = makeLibrary(5000)

  test("sorts, filters, groups and indexes it quickly", () => {
    const start = performance.now()
    for (const sort of ["title", "author", "added", "recent"] as const) {
      const sorted = sortBooks(filterBooks(library, "all", false), sort)
      assert.equal(sorted.length, 5000)
      const letters = bookIndexLetters(sorted, sort)
      if (letters) letterOffsets(letters)
    }
    for (const kind of [
      "collection",
      "series",
      "author",
      "narrator",
      "tag",
    ] as const) {
      groupBooks(library, kind)
    }
    const elapsed = performance.now() - start
    // Generous ceiling for slow CI machines; locally this takes ~100 ms
    assert.ok(elapsed < 2000, `took ${elapsed.toFixed(0)} ms`)
  })

  test("title order agrees with the letter index", () => {
    const sorted = sortBooks(library, "title")
    const letters = bookIndexLetters(sorted, "title")!
    const offsets = letterOffsets(letters)
    // Each letter's block is contiguous: no letter shows up again later
    assert.equal(
      offsets.length,
      new Set(letters).size,
      "a letter appears in two separate places",
    )
  })

  test("every book is in each of its collections exactly once", () => {
    const groups = groupBooks(library, "collection")
    const memberships = library.reduce(
      (sum, book) => sum + new Set(book.collections.map((c) => c.uuid)).size,
      0,
    )
    assert.equal(
      groups.reduce((sum, g) => sum + g.books.length, 0),
      memberships,
    )
  })
})

describe("languages", () => {
  test("groups every spelling of a language like the server does", () => {
    for (const value of ["en", "en-US", "EN_gb", "eng", "English"]) {
      assert.equal(languageGroup(value), "en", value)
    }
    for (const value of ["fr", "fr-CA", "fre", "fra", "French", "Français"]) {
      assert.equal(languageGroup(value), "fr", value)
    }
    for (const value of [null, "", "  ", "und", "UND"]) {
      assert.equal(languageGroup(value), null, String(value))
    }
    assert.equal(languageGroup("Klingon"), "klingon")
  })

  test("filters by language, with none for books without one", () => {
    const books = [
      makeBook({ title: "english", language: "en-US" }),
      makeBook({ title: "anglais", language: "eng" }),
      makeBook({ title: "french", language: "fr-CA" }),
      makeBook({ title: "unknown", language: null }),
    ]
    const by = (language: string) =>
      titles([
        ...filterBooks(books, "all", false, "all", "all", undefined, language),
      ])

    assert.deepEqual(by("en"), ["english", "anglais"])
    assert.deepEqual(by("fr"), ["french"])
    assert.deepEqual(by("none"), ["unknown"])
    assert.equal(by("all").length, 4)
  })

  test("offers languages most books first, none last, only when mixed", () => {
    const books = [
      makeBook({ title: "a", language: null }),
      makeBook({ title: "b", language: "fr" }),
      makeBook({ title: "c", language: "en" }),
      makeBook({ title: "d", language: "en-GB" }),
    ]
    assert.deepEqual(libraryLanguages(books), ["en", "fr", "none"])
    assert.deepEqual(
      libraryLanguages([
        makeBook({ title: "a", language: "en" }),
        makeBook({ title: "b", language: "eng" }),
      ]),
      [],
    )
  })
})
