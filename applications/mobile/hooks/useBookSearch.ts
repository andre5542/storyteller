import { useDeferredValue, useMemo } from "react"

import { type BookWithRelations } from "@/database/books"
import { buildSearchIndex, searchBooks } from "@/lib/bookSearch"
import { useListBooksQuery } from "@/store/localApi"

const EMPTY_BOOKS: BookWithRelations[] = []

/**
 * Scores every book in the library against the query, matching title,
 * authors, series and tags, and returns matches sorted by relevance.
 * All query terms must match at least one field for a book to be included.
 *
 * The index is rebuilt only when the library changes, and the query is
 * deferred so typing stays responsive while a large library is scored.
 */
export function useBookSearch(query: string): BookWithRelations[] {
  const { data: books = EMPTY_BOOKS } = useListBooksQuery()

  const index = useMemo(() => buildSearchIndex(books), [books])
  const deferredQuery = useDeferredValue(query)

  return useMemo(
    () => searchBooks(index, deferredQuery),
    [index, deferredQuery],
  )
}
