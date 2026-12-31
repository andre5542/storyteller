import { Epub, MemoryAdapter } from "@storyteller/epub"
import { MediaType } from "@storyteller/media-types"

import { type BookWithRelations } from "@/database/books.ts"
import { type ReadiumLocator } from "@/database/positions.ts"
import { entries } from "@/objects.ts"
import { locatorFromReferences } from "@/progress/locators/fromReferences.ts"
import { locatorToCharacterCount } from "@/progress/locators/toChar.ts"
import { progressionByFormat } from "@/progress/percentages.ts"
import { getAvailableAsset, resolveReferences } from "@/progress/references.ts"
import { type UriReference } from "@/progress/uriReference.ts"
import { type ProgressionDocument } from "@/schemas/v3/progress.ts"

export async function locatorToProgressionDocument(
  book: BookWithRelations,
  locator: ReadiumLocator,
  timestamp: number,
  device: { id: string; name: string },
): Promise<Partial<
  Record<
    "ebook" | "audiobook" | "readaloud",
    Omit<ProgressionDocument, "references"> & {
      references: UriReference[]
    }
  >
> | null> {
  let inputReference!: string
  let inputFormat!: "ebook" | "audiobook" | "readaloud"
  const mediaType = MediaType.fromMime(locator.type)
  if (mediaType?.kind === "audio") {
    const timeFragment = locator.locations?.fragments?.[0]
    if (!timeFragment) return null

    inputReference = `${locator.href}#${timeFragment}`
    inputFormat = "audiobook"
  } else {
    const readaloud = getAvailableAsset(book, "readaloud")
    const ebook = getAvailableAsset(book, "ebook")
    // A link into a chapter also gives an ebook's locator a fragment, so only
    // a book that has a readaloud can be at a place in one.
    const hasFragments = !!locator.locations?.fragments?.length
    inputFormat = hasFragments && readaloud ? "readaloud" : "ebook"
    if (!ebook && readaloud) {
      inputFormat = "readaloud"
    }

    const epubFilepath =
      inputFormat === "readaloud"
        ? readaloud?.filepath
        : (ebook?.filepath ?? readaloud?.filepath)
    if (!epubFilepath) return null

    using epub = await Epub.using(MemoryAdapter).from(epubFilepath)

    const chars = await locatorToCharacterCount(
      epub,
      locator,
      readaloud ? "fragments" : "progression",
    )

    if (chars === null) return null

    inputReference = `${locator.href}#char=${chars}`
  }

  const references = await resolveReferences(book, inputFormat, [
    inputReference,
  ])

  const total = locator.locations?.totalProgression ?? 0
  const text =
    inputFormat === "audiobook" && (references.ebook ?? references.readaloud)
      ? await locatorFromReferences(book, references).catch(() => null)
      : null
  const progressions = await progressionByFormat(
    book,
    references,
    { format: inputFormat, progression: total },
    text?.locations?.totalProgression,
  )

  return Object.fromEntries(
    entries(references).map(([format, refs]) => [
      format,
      {
        title: locator.title,
        modified: new Date(timestamp).toISOString(),
        device,
        progression: progressions[format] ?? total,
        references: refs,
      },
    ]),
  )
}
