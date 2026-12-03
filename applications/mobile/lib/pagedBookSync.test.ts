import assert from "node:assert/strict"

import { describe, test } from "vitest"

import {
  type BookListRequest,
  fetchAllBookPages,
  fetchLibrary,
  findMissingUuids,
  pageFetcher,
} from "./pagedBookSync"

type Book = { uuid: string; title: string }

function library(count: number): Book[] {
  return Array.from({ length: count }, (_, i) => ({
    uuid: `book-${i}`,
    title: `Book ${i}`,
  }))
}

/** A current server: honours limit and offset. */
function pagingServer(books: () => Book[]) {
  const calls: ({ limit: number; offset: number } | null)[] = []
  const request: BookListRequest = async (page) => {
    calls.push(page)
    const all = books()
    if (!page) return { data: all }
    return { data: all.slice(page.offset, page.offset + page.limit) }
  }
  return { request, calls }
}

/** An older server: ignores every query parameter. */
function oldServer(books: Book[]) {
  const calls: ({ limit: number; offset: number } | null)[] = []
  const request: BookListRequest = async (page) => {
    calls.push(page)
    return { data: books }
  }
  return { request, calls }
}

const uuids = (books: { uuid: string }[]) => books.map((b) => b.uuid)

describe("fetchAllBookPages", () => {
  test("reads every page from a server that supports paging", async () => {
    const books = library(250)
    const server = pagingServer(() => books)
    const result = await fetchAllBookPages(
      pageFetcher<Book>(server.request),
      100,
    )
    assert.ok(result.ok)
    assert.deepEqual(uuids(result.books), uuids(books))
    assert.equal(result.paged, true)
    assert.deepEqual(server.calls, [
      { limit: 100, offset: 0 },
      { limit: 100, offset: 100 },
      { limit: 100, offset: 200 },
    ])
  })

  test("a library that fits in one page is one request, not paged", async () => {
    const books = library(40)
    const server = pagingServer(() => books)
    const result = await fetchAllBookPages(
      pageFetcher<Book>(server.request),
      100,
    )
    assert.ok(result.ok)
    assert.equal(result.books.length, 40)
    assert.equal(result.paged, false)
    assert.equal(server.calls.length, 1)
  })

  test("an exact multiple of the page size ends on an empty page", async () => {
    const books = library(200)
    const server = pagingServer(() => books)
    const result = await fetchAllBookPages(
      pageFetcher<Book>(server.request),
      100,
    )
    assert.ok(result.ok)
    assert.equal(result.books.length, 200)
    assert.equal(server.calls.length, 3)
  })

  test("an empty library", async () => {
    const server = pagingServer(() => [])
    const result = await fetchAllBookPages(
      pageFetcher<Book>(server.request),
      100,
    )
    assert.ok(result.ok)
    assert.deepEqual(result.books, [])
    assert.equal(result.paged, false)
  })

  test("older server that ignores limit: first response is the library", async () => {
    const books = library(250)
    const server = oldServer(books)
    const result = await fetchAllBookPages(
      pageFetcher<Book>(server.request),
      100,
    )
    assert.ok(result.ok)
    assert.deepEqual(uuids(result.books), uuids(books))
    assert.equal(result.paged, false)
    assert.equal(server.calls.length, 1)
  })

  test("older server with fewer books than a page", async () => {
    const books = library(12)
    const server = oldServer(books)
    const result = await fetchAllBookPages(
      pageFetcher<Book>(server.request),
      100,
    )
    assert.ok(result.ok)
    assert.equal(result.books.length, 12)
    assert.equal(server.calls.length, 1)
  })

  test("older server with exactly a page of books stops instead of looping", async () => {
    const books = library(100)
    const server = oldServer(books)
    const result = await fetchAllBookPages(
      pageFetcher<Book>(server.request),
      100,
    )
    assert.ok(result.ok)
    assert.deepEqual(uuids(result.books), uuids(books))
    assert.equal(server.calls.length, 2)
  })

  test("a server that rejects the paging parameters gets the plain request", async () => {
    const books = library(150)
    const calls: ({ limit: number; offset: number } | null)[] = []
    const request: BookListRequest = async (page) => {
      calls.push(page)
      if (page) return { error: { status: 400 } }
      return { data: books }
    }
    const result = await fetchAllBookPages(pageFetcher<Book>(request), 100)
    assert.ok(result.ok)
    assert.equal(result.books.length, 150)
    assert.deepEqual(calls, [{ limit: 100, offset: 0 }, null])
  })

  test("a failed page fails the whole sync", async () => {
    const books = library(250)
    const request: BookListRequest = async (page) => {
      if (page && page.offset === 100) return { error: { status: 502 } }
      return { data: books.slice(page!.offset, page!.offset + page!.limit) }
    }
    const result = await fetchAllBookPages(pageFetcher<Book>(request), 100)
    assert.equal(result.ok, false)
  })

  test("a non-list response fails instead of wiping the library", async () => {
    const request: BookListRequest = async () => ({ data: { message: "hi" } })
    const result = await fetchAllBookPages(pageFetcher<Book>(request), 100)
    assert.equal(result.ok, false)
  })
})

describe("findMissingUuids", () => {
  test("lists known books absent from the response", () => {
    assert.deepEqual(findMissingUuids(["a", "b", "c", "a"], [{ uuid: "b" }]), [
      "a",
      "c",
    ])
  })
})

describe("fetchLibrary", () => {
  test("a book that slips between pages is not reported as removed", async () => {
    // book-5 is removed from the server after the first page is read, so
    // everything shifts back one and book-100 falls between the pages.
    let books = library(250)
    let requests = 0
    const request: BookListRequest = async (page) => {
      requests++
      if (requests === 2) books = books.filter((b) => b.uuid !== "book-5")
      return { data: books.slice(page!.offset, page!.offset + page!.limit) }
    }
    const known = uuids(library(250))

    const result = await fetchLibrary(
      pageFetcher<Book>(request),
      async () => known,
      100,
    )
    assert.ok(result.ok)
    const got = new Set(uuids(result.books))
    // Seen in the first pass and still on the server: kept
    assert.ok(got.has("book-100"))
    // Seen on the first page before it was removed; the next sync drops it
    assert.ok(got.has("book-5"))
    for (const uuid of known) assert.ok(got.has(uuid), uuid)
  })

  test("a book removed from the server is missing from both passes", async () => {
    const books = library(250).filter((b) => b.uuid !== "book-42")
    const server = pagingServer(() => books)
    const result = await fetchLibrary(
      pageFetcher<Book>(server.request),
      async () => uuids(library(250)),
      100,
    )
    assert.ok(result.ok)
    assert.equal(result.books.length, 249)
    assert.ok(!uuids(result.books).includes("book-42"))
    // Two full passes: 3 pages each
    assert.equal(server.calls.length, 6)
  })

  test("no second pass when nothing known is missing", async () => {
    const books = library(250)
    const server = pagingServer(() => books)
    const result = await fetchLibrary(
      pageFetcher<Book>(server.request),
      async () => uuids(books),
      100,
    )
    assert.ok(result.ok)
    assert.equal(server.calls.length, 3)
  })

  test("a single-response library never needs a second pass", async () => {
    // Older server: identical to the behaviour before paging
    const books = library(250).filter((b) => b.uuid !== "book-1")
    const server = oldServer(books)
    let askedForKnown = false
    const result = await fetchLibrary(
      pageFetcher<Book>(server.request),
      async () => {
        askedForKnown = true
        return uuids(library(250))
      },
      100,
    )
    assert.ok(result.ok)
    assert.equal(result.books.length, 249)
    assert.equal(server.calls.length, 1)
    assert.equal(askedForKnown, false)
  })

  test("if the confirming pass fails, the sync fails and nothing is removed", async () => {
    const books = library(250).filter((b) => b.uuid !== "book-42")
    let requests = 0
    const request: BookListRequest = async (page) => {
      requests++
      if (requests > 3) return { error: { status: "FETCH_ERROR" } }
      return { data: books.slice(page!.offset, page!.offset + page!.limit) }
    }
    const result = await fetchLibrary(
      pageFetcher<Book>(request),
      async () => uuids(library(250)),
      100,
    )
    assert.equal(result.ok, false)
  })
})
