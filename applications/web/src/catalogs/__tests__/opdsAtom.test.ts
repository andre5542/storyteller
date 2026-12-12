import { describe, expect, it } from "vitest"

import { OpdsParseError, parseOpdsAtom } from "@/catalogs/opdsAtom"

// Shaped like Project Gutenberg's OPDS 1 search results
const SEARCH_FEED = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom"
      xmlns:dcterms="http://purl.org/dc/terms/"
      xmlns:opds="http://opds-spec.org/">
  <id>https://www.gutenberg.org/ebooks/search.opds/?query=alice</id>
  <title>Books: alice (sorted by popularity)</title>
  <link rel="self" type="application/atom+xml;profile=opds-catalog" href="/ebooks/search.opds/?query=alice"/>
  <link rel="search" type="application/opensearchdescription+xml" href="https://www.gutenberg.org/catalog/osd-books.xml"/>
  <link rel="next" type="application/atom+xml;profile=opds-catalog" href="/ebooks/search.opds/?query=alice&amp;start_index=26"/>
  <entry>
    <id>https://www.gutenberg.org/ebooks/search.opds/?query=alice&amp;sort_order=title</id>
    <title>Sort Alphabetically by Title</title>
    <link type="application/atom+xml;profile=opds-catalog" rel="http://opds-spec.org/sort/new" href="/ebooks/search.opds/?query=alice&amp;sort_order=title"/>
  </entry>
  <entry>
    <id>https://www.gutenberg.org/ebooks/11.opds</id>
    <title>Alice's Adventures in Wonderland</title>
    <content type="text">Lewis Carroll</content>
    <link type="application/atom+xml;profile=opds-catalog" rel="subsection" href="/ebooks/11.opds"/>
    <link type="image/jpeg" rel="http://opds-spec.org/image/thumbnail" href="/cache/epub/11/pg11.cover.small.jpg"/>
  </entry>
</feed>`

// Shaped like the feed for one Gutenberg book
const BOOK_FEED = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:dcterms="http://purl.org/dc/terms/">
  <id>https://www.gutenberg.org/ebooks/11.opds</id>
  <title>Alice's Adventures in Wonderland by Lewis Carroll</title>
  <entry>
    <id>urn:gutenberg:11:2</id>
    <title>Alice's Adventures in Wonderland</title>
    <author><name>Carroll, Lewis</name></author>
    <dcterms:language>en</dcterms:language>
    <content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml">
      <p>This edition has images.</p>
      <p>A girl falls down a rabbit hole.</p></div></content>
    <link type="application/epub+zip" rel="http://opds-spec.org/acquisition" title="EPUB (no images, older E-readers)" href="/ebooks/11.epub.noimages"/>
    <link type="application/epub+zip" rel="http://opds-spec.org/acquisition" title="EPUB (older E-readers)" href="/ebooks/11.epub.images"/>
    <link type="application/epub+zip" rel="http://opds-spec.org/acquisition" title="EPUB3 (E-readers incl. Send-to-Kindle)" href="/ebooks/11.epub3.images"/>
    <link type="application/x-mobipocket-ebook" rel="http://opds-spec.org/acquisition" href="/ebooks/11.kf8.images"/>
    <link type="image/jpeg" rel="http://opds-spec.org/image" href="/cache/epub/11/pg11.cover.medium.jpg"/>
    <link type="text/html" rel="alternate" href="https://www.gutenberg.org/ebooks/11"/>
  </entry>
  <entry>
    <id>https://www.gutenberg.org/ebooks/11/also/</id>
    <title>Readers also downloaded…</title>
    <link type="application/atom+xml;profile=opds-catalog" rel="related" href="/ebooks/11/also/.opds"/>
  </entry>
</feed>`

describe("parseOpdsAtom", () => {
  it("reads search results as links to each book's page", () => {
    const feed = parseOpdsAtom(
      SEARCH_FEED,
      "https://www.gutenberg.org/ebooks/search.opds/?query=alice",
    )

    expect(feed.title).toBe("Books: alice (sorted by popularity)")
    expect(feed.nextUrl).toBe(
      "https://www.gutenberg.org/ebooks/search.opds/?query=alice&start_index=26",
    )
    expect(feed.previousUrl).toBeNull()
    expect(feed.entries).toHaveLength(2)

    const [sort, alice] = feed.entries
    expect(sort?.navigationUrl).toBe(
      "https://www.gutenberg.org/ebooks/search.opds/?query=alice&sort_order=title",
    )
    expect(sort?.epubUrls).toEqual([])

    expect(alice).toMatchObject({
      id: "https://www.gutenberg.org/ebooks/11.opds",
      title: "Alice's Adventures in Wonderland",
      summary: "Lewis Carroll",
      navigationUrl: "https://www.gutenberg.org/ebooks/11.opds",
      thumbnailUrl:
        "https://www.gutenberg.org/cache/epub/11/pg11.cover.small.jpg",
      coverUrl: null,
      epubUrls: [],
    })
  })

  it("reads a book's page with its EPUB downloads, EPUB 3 first", () => {
    const feed = parseOpdsAtom(
      BOOK_FEED,
      "https://www.gutenberg.org/ebooks/11.opds",
    )
    const [book, related] = feed.entries

    expect(book).toMatchObject({
      id: "urn:gutenberg:11:2",
      authors: ["Carroll, Lewis"],
      language: "en",
      summary: "This edition has images. A girl falls down a rabbit hole.",
      coverUrl: "https://www.gutenberg.org/cache/epub/11/pg11.cover.medium.jpg",
      navigationUrl: null,
      epubUrls: [
        "https://www.gutenberg.org/ebooks/11.epub3.images",
        "https://www.gutenberg.org/ebooks/11.epub.images",
        "https://www.gutenberg.org/ebooks/11.epub.noimages",
      ],
    })
    // "Readers also downloaded" isn't a page for this entry
    expect(related?.navigationUrl).toBeNull()
  })

  it("drops links that aren't web addresses", () => {
    const feed = parseOpdsAtom(
      `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>x</title>
        <link rel="http://opds-spec.org/acquisition" type="application/epub+zip" href="javascript:alert(1)"/>
        <link rel="http://opds-spec.org/acquisition" type="application/epub+zip" href="file:///etc/passwd"/>
      </entry></feed>`,
      "https://www.gutenberg.org/ebooks/1.opds",
    )
    expect(feed.entries[0]?.epubUrls).toEqual([])
  })

  it("rejects pages that aren't Atom feeds", () => {
    expect(() =>
      parseOpdsAtom("<html><body>Busy</body></html>", "https://x.test/"),
    ).toThrow(OpdsParseError)
    expect(() => parseOpdsAtom("not xml <<", "https://x.test/")).toThrow(
      OpdsParseError,
    )
  })
})
