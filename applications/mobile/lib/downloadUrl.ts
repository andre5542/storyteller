export function getDownloadUrl(
  baseUrl: string,
  bookUuid: string,
  format: "readaloud" | "audiobook" | "ebook",
  audiobookUuid?: string | null,
) {
  const url = new URL(`/api/v2/books/${bookUuid}/files`, baseUrl)
  url.searchParams.append("format", format)
  // Only ask for a specific audio version when one was chosen, so that
  // servers without audio versions get the exact same request as before.
  if (format === "audiobook" && audiobookUuid) {
    url.searchParams.append("audiobook", audiobookUuid)
  }
  return url.toString()
}
