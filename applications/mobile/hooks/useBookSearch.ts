import { useDeferredValue, useMemo } from "react"

import { type BookWithRelations } from "@/database/books"
import { buildSearchIndex, searchBooks } from "@/lib/bookSearch"
import { useListBooksQuery } from "@/store/localApi"

const EMPTY_BOOKS: BookWithRelations[] = []

/**
 * Scores every book in the library against the query, matching title,
 * authors, series and tags, and returns matches sorted by relevance.
 * A book is included when one of those fields matches every query term on
 * its own.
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
