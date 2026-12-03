/**
 * Paged library sync.
 *
 * The server's `GET /books` accepts `limit` and `offset`, so the app asks for
 * the library in pages instead of one large response. Older servers ignore
 * those parameters and return every book on each request; the helpers below
 * notice that and treat the first response as the full library.
 *
 * Paging has one hazard: if a book is removed on the server between two page
 * requests, every later book shifts back by one and a book can fall between
 * pages. Missing a book must never delete it locally, so when a paged sync is
 * missing books the app knew about, it reads the pages a second time and
 * only treats a book as removed when both passes agree.
 */

export const LIST_BOOKS_PAGE_SIZE = 100

/**
 * Stops a server that keeps answering with new books (or a bug) from looping
 * forever. 2,000 pages of 100 is far beyond any real library.
 */
const MAX_PAGES = 2_000

export type PageResult<Book> =
  | { ok: true; books: Book[] }
  | { ok: false; error: unknown }

export type FetchPage<Book> = (
  limit: number,
  offset: number,
) => Promise<PageResult<Book>>

export type FetchAllResult<Book> =
  | {
      ok: true
      books: Book[]
      /**
       * True when the library came back in more than one response. A single
       * response (small library, or an older server that ignores limit and
       * offset) is the full list, exactly as before paging existed.
       */
      paged: boolean
    }
  | { ok: false; error: unknown }

/**
 * Read every page of the library, de-duplicated by uuid in server order.
 */
export async function fetchAllBookPages<Book extends { uuid: string }>(
  fetchPage: FetchPage<Book>,
  pageSize = LIST_BOOKS_PAGE_SIZE,
): Promise<FetchAllResult<Book>> {
  const byUuid = new Map<string, Book>()
  let offset = 0

  for (let pages = 1; pages <= MAX_PAGES; pages++) {
    const result = await fetchPage(pageSize, offset)
    if (!result.ok) return result

    const page = result.books

    // More than we asked for: the server ignored `limit`, so this response
    // is the whole library.
    if (page.length > pageSize) {
      return { ok: true, books: dedupe(page), paged: false }
    }

    let added = 0
    for (const book of page) {
      if (byUuid.has(book.uuid)) continue
      byUuid.set(book.uuid, book)
      added++
    }

    // A short page is the last one.
    if (page.length < pageSize) {
      return { ok: true, books: [...byUuid.values()], paged: pages > 1 }
    }

    // A full page with nothing new: the server ignored `offset` (an older
    // server with exactly `pageSize` books returns the same list again).
    // Stop rather than loop; `paged` stays true so missing books are still
    // double-checked before anything is removed.
    if (pages > 1 && added === 0) {
      return { ok: true, books: [...byUuid.values()], paged: true }
    }

    offset += page.length
  }

  return {
    ok: false,
    error: customError(`Library sync stopped after ${MAX_PAGES} pages`),
  }
}

/**
 * Uuids the app knew about from this server that are absent from `books`.
 */
export function findMissingUuids(
  knownUuids: Iterable<string>,
  books: { uuid: string }[],
): string[] {
  const present = new Set(books.map((book) => book.uuid))
  const missing = new Set<string>()
  for (const uuid of knownUuids) {
    if (!present.has(uuid)) missing.add(uuid)
  }
  return [...missing]
}

/**
 * Fetch the full library, re-reading the pages once when a paged sync is
 * missing books the app already knew about. The result is the union of both
 * passes, so a book only drops out of the list (and is removed locally by the
 * sync listener) when neither pass saw it.
 */
export async function fetchLibrary<Book extends { uuid: string }>(
  fetchPage: FetchPage<Book>,
  getKnownUuids: () => Promise<Iterable<string>>,
  pageSize = LIST_BOOKS_PAGE_SIZE,
): Promise<FetchAllResult<Book>> {
  const first = await fetchAllBookPages(fetchPage, pageSize)
  if (!first.ok || !first.paged) return first

  const missing = findMissingUuids(await getKnownUuids(), first.books)
  if (!missing.length) return first

  const second = await fetchAllBookPages(fetchPage, pageSize)
  // Can't confirm the removals: fail the sync so nothing is deleted. The
  // next sync tries again.
  if (!second.ok) return second

  const byUuid = new Map(first.books.map((book) => [book.uuid, book]))
  for (const book of second.books) {
    // The second pass is newer; prefer its copy.
    byUuid.set(book.uuid, book)
  }

  return { ok: true, books: [...byUuid.values()], paged: true }
}

export type BookListRequest = (
  page: { limit: number; offset: number } | null,
) => Promise<{ data?: unknown; error?: { status: unknown } | undefined }>

/**
 * Turn a `GET /books` request function into a page fetcher. `request(null)`
 * must send the plain request with no paging parameters. If the server
 * rejects the paging parameters (HTTP 400), the fetcher switches to that
 * plain request for the rest of the sync, which is what the app sent before
 * paging existed.
 */
export function pageFetcher<Book>(request: BookListRequest): FetchPage<Book> {
  let legacy = false
  return async (limit, offset) => {
    let response = await request(legacy ? null : { limit, offset })
    if (!legacy && response.error?.status === 400) {
      legacy = true
      response = await request(null)
    }
    if (response.error) return { ok: false, error: response.error }
    if (!Array.isArray(response.data)) {
      return {
        ok: false,
        error: customError("Library response from the server wasn't a list"),
      }
    }
    return { ok: true, books: response.data as Book[] }
  }
}

/** Shaped like RTK Query's FetchBaseQueryError so it can be stored as-is. */
function customError(error: string) {
  return { status: "CUSTOM_ERROR" as const, error }
}

function dedupe<Book extends { uuid: string }>(books: Book[]): Book[] {
  const byUuid = new Map<string, Book>()
  for (const book of books) {
    if (!byUuid.has(book.uuid)) byUuid.set(book.uuid, book)
  }
  return [...byUuid.values()]
}
