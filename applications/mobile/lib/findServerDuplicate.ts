type BookLike = {
  title: string
  authors: { name: string }[]
}

function normalize(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
}

/**
 * The server can't tell that an uploaded EPUB is a book it already has, so the
 * app checks first: same title, and at least one author in common when both
 * sides list authors.
 */
export function findServerDuplicate<T extends BookLike>(
  serverBooks: readonly T[],
  book: BookLike,
): T | null {
  const title = normalize(book.title)
  if (!title) return null
  const authors = new Set(book.authors.map((a) => normalize(a.name)))

  return (
    serverBooks.find((candidate) => {
      if (normalize(candidate.title) !== title) return false
      if (!authors.size || !candidate.authors.length) return true
      return candidate.authors.some((a) => authors.has(normalize(a.name)))
    }) ?? null
  )
}
