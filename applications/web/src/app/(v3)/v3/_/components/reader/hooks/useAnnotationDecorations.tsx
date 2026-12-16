import type { Decoration, EpubNavigator } from "@readium/navigator"
import { Locator, type Publication } from "@readium/shared"
import { useEffect } from "react"

import {
  type AnnotationDocument,
  type AnnotationFormat,
} from "@/schemas/v3/annotations"
import { getPublication } from "@/store/readerRegistry"

const GROUP = "annotations"

const TINT = "rgba(255, 213, 0, 0.45)"

const PAGE_SIZE = 500

/** Every highlight and note of one book that hasn't been deleted. */
async function fetchLiveAnnotations(bookUuid: string) {
  const live = new Map<string, AnnotationDocument>()
  let since = "0"
  for (;;) {
    const query = new URLSearchParams({
      book: bookUuid,
      since,
      limit: String(PAGE_SIZE),
    })
    const response = await fetch(`/api/v3/annotations/changes?${query}`, {
      cache: "no-store",
    })
    if (!response.ok) {
      throw new Error(`Couldn't load annotations: ${response.status}`)
    }
    const page = (await response.json()) as {
      annotations: AnnotationDocument[]
      cursor: string
      more: boolean
    }
    for (const annotation of page.annotations) {
      if (annotation.deleted) live.delete(annotation.uuid)
      else live.set(annotation.uuid, annotation)
    }
    if (!page.more || page.cursor === since) break
    since = page.cursor
  }
  return [...live.values()].filter(
    (annotation) => annotation.kind !== "bookmark" && annotation.quote,
  )
}

/** The reading order item a stored Readium href points at. */
function resourceHref(publication: Publication, href: string) {
  const decoded = decodeURI(href).replace(/^\/+/, "")
  const exact = publication.readingOrder.findWithHref(decoded)
  if (exact) return exact.href
  const item = publication.readingOrder.items.find((link) => {
    const candidate = decodeURI(link.href.split("#")[0] ?? "")
    return candidate.endsWith(decoded) || decoded.endsWith(candidate)
  })
  return item?.href ?? null
}

function toDecoration(
  publication: Publication,
  annotation: AnnotationDocument,
  format: AnnotationFormat,
): Decoration | null {
  const other: AnnotationFormat = format === "ebook" ? "readaloud" : "ebook"
  const position = annotation.readium[format] ?? annotation.readium[other]
  if (!position || !annotation.quote) return null
  const href = resourceHref(publication, position.href)
  if (!href) return null
  const locator = Locator.deserialize({
    href,
    type: "application/xhtml+xml",
    locations: {
      ...(position.progression != null && {
        progression: position.progression,
      }),
      ...(position.cssSelector && { cssSelector: position.cssSelector }),
    },
    text: {
      highlight: annotation.quote,
      ...(annotation.prefix && { before: annotation.prefix }),
      ...(annotation.suffix && { after: annotation.suffix }),
    },
  })
  if (!locator) return null
  return {
    id: annotation.uuid,
    locator,
    style: { type: "highlight", tint: TINT },
  }
}

/**
 * Shows the book's highlights and notes, from every device, in the reader.
 * They're read again whenever the page comes back into view.
 */
export function useAnnotationDecorations({
  bookUuid,
  format,
  navigatorRef,
  ready,
}: {
  bookUuid: string
  format: AnnotationFormat
  navigatorRef: React.RefObject<EpubNavigator | null>
  ready: boolean
}) {
  useEffect(() => {
    if (!ready) return
    let cancelled = false

    const refresh = async () => {
      try {
        const annotations = await fetchLiveAnnotations(bookUuid)
        const navigator = navigatorRef.current
        const publication = getPublication()
        if (cancelled || !navigator || !publication) return
        const decorations: Decoration[] = []
        for (const annotation of annotations) {
          const decoration = toDecoration(publication, annotation, format)
          if (decoration) decorations.push(decoration)
        }
        navigator.applyDecorations(decorations, GROUP)
      } catch (error) {
        console.warn("Couldn't show highlights", error)
      }
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void refresh()
    }

    void refresh()
    document.addEventListener("visibilitychange", onVisibilityChange)
    return () => {
      cancelled = true
      document.removeEventListener("visibilitychange", onVisibilityChange)
    }
  }, [bookUuid, format, navigatorRef, ready])
}
