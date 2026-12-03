import { MediaType } from "@storyteller/media-types"

import { type OutputFormat } from "./derive"

/**
 * The q-value the Accept header gives `mimeType`, from its most specific
 * match (`image/webp`, then `image/*`, then any type). 0 when nothing matches.
 */
export function acceptQuality(accept: string, mimeType: string): number {
  const [type] = mimeType.split("/")
  let best = -1
  let quality = 0
  for (const part of accept.split(",")) {
    const [range = "", ...parameters] = part.split(";")
    const essence = range.trim().toLowerCase()
    const specificity =
      essence === mimeType
        ? 2
        : essence === `${type}/*`
          ? 1
          : essence === "*/*"
            ? 0
            : -1
    if (specificity < best || specificity < 0) continue
    const q = parameters
      .map((parameter) => parameter.trim().split("="))
      .find(([key]) => key?.trim().toLowerCase() === "q")?.[1]
    const parsed = q === undefined ? 1 : Number.parseFloat(q)
    best = specificity
    quality = Number.isNaN(parsed) ? 1 : Math.min(Math.max(parsed, 0), 1)
  }
  return quality
}

/**
 * The stored format (WebP, or AVIF for AVIF sources) by default. JPEG when
 * asked with `format=jpeg`, or when the Accept header rates JPEG above the
 * default format (including refusing it with q=0), so clients without a WebP
 * decoder (e-readers, OPDS apps) still get a cover.
 */
export function outputFormat(
  accept: string | null,
  format: string | null,
  defaultMimeType: string,
): OutputFormat | undefined {
  if (format === "jpeg") return "jpeg"
  if (!accept?.trim()) return undefined
  const preferred = acceptQuality(accept, defaultMimeType)
  const jpeg = acceptQuality(accept, MediaType.JPEG.mime)
  return jpeg > preferred ? "jpeg" : undefined
}

export function etagMatches(header: string | null, etag: string) {
  if (!header) return false
  return header.split(",").some((tag) => {
    const trimmed = tag.trim()
    return trimmed === "*" || trimmed.replace(/^W\//, "") === etag
  })
}
