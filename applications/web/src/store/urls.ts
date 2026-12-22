export function getDownloadUrl(
  bookUuid: string,
  format: "readaloud" | "audiobook" | "ebook",
  // Fork addition: one of the book's audio versions
  audiobookUuid?: string,
) {
  const searchParams = new URLSearchParams({ format })
  if (audiobookUuid) searchParams.set("audiobook", audiobookUuid)
  return `/api/v2/books/${bookUuid}/files?${searchParams.toString()}`
}

/** Fork addition: the read-aloud's text and pictures, without its narration */
export function getReadaloudWithoutAudioUrl(bookUuid: string) {
  return `${getDownloadUrl(bookUuid, "readaloud")}&audio=false`
}

export function getImageUrl(sha256: string, size?: number | null) {
  if (!size || !Number.isFinite(size) || size <= 0) {
    return `/api/v2/images/${sha256}`
  }

  return `/api/v2/images/${sha256}?s=${Math.round(size)}`
}

export function getCoverUrl(
  bookUuid: string,
  {
    height,
    width,
    updatedAt,
    audio = false,
    format,
  }: {
    height?: number
    width?: number
    audio?: boolean
    // For clients without a WebP decoder; see /api/v2/images/[sha256].
    format?: "jpeg"
    updatedAt: string | Date
  },
) {
  const searchParams = new URLSearchParams()
  if (audio) {
    searchParams.append("audio", "true")
  }

  if (height) {
    searchParams.append("h", height.toString())
  }

  if (width) {
    searchParams.append("w", width.toString())
  }

  if (format) {
    searchParams.append("format", format)
  }

  return `/api/v2/books/${bookUuid}/cover?${searchParams.toString()}&v=${new Date(updatedAt).getTime()}`
}
