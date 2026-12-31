import { z } from "zod"

import {
  AudiobookVersionError,
  moveAudiobookIntoVersion,
  moveAudiobookVersions,
} from "@/assets/audiobookVersions"
import {
  extractAndPersistAudioCover,
  extractAndPersistTextCover,
} from "@/assets/covers"
import { relocateAssetsIntoBook } from "@/assets/fs"
import { pathBelongsTo } from "@/assets/library/paths"
import { withHasPermission } from "@/auth/auth"
import { setAudiobookPrimaryInfo } from "@/database/audiobookVersions"
import { getBook, getBooks, updateBook } from "@/database/books"
import { ASSETS_DIR } from "@/directories"
import { uuidv4 } from "@/schemas/uuid"
import { BookUpdateRequestSchemaV2 } from "@/schemas/v2/book"
import { alignIfReady } from "@/work/autoAlign"
import { queueWritesToFiles } from "@/writeToFiles/queue"

const { shape } = BookUpdateRequestSchemaV2.in

const BodySchema = z.object({
  update: z.object({
    title: shape.title,
    subtitle: shape.subtitle,
    language: shape.language,
    description: shape.description,
    publicationDate: shape.publicationDate,
    releaseDate: shape.releaseDate,
  }),
  relations: z.object({
    creators: shape.creators,
    series: shape.series,
    collections: shape.collections,
    tags: shape.tags,
    status: z.object({ statusUuid: uuidv4 }).optional(),
  }),
  from: z.array(uuidv4),
  /**
   * Fork addition. When more than one of the books has an audiobook, the
   * audiobook of this book stays the main one and the others become extra
   * audio versions. Defaults to the book with the read-aloud, then the one
   * with the ebook, then the first book that has an audiobook.
   */
  primaryAudiobookFrom: uuidv4.optional(),
})

export const POST = withHasPermission("bookCreate")(async (request) => {
  const json = (await request.json().catch(() => null)) as unknown
  const parsed = BodySchema.safeParse(json)
  if (!parsed.success) {
    return Response.json(
      { message: "Invalid request body", issues: parsed.error.issues },
      { status: 400 },
    )
  }

  const {
    update,
    relations: { status, ...relations },
    from,
    primaryAudiobookFrom,
  } = parsed.data

  const books = await getBooks(from, request.auth.user.id)

  if (books.length !== from.length) {
    return Response.json({ message: "Not found" }, { status: 404 })
  }

  if (books.length > 3) {
    return Response.json(
      { message: "Failed to merge books: more than three books specified" },
      { status: 405 },
    )
  }

  if (books.length < 2) {
    return Response.json(
      { message: "Failed to merge books: must specify at least two books" },
      { status: 405 },
    )
  }

  const counts = {
    readaloud: 0,
    ebook: 0,
    audiobook: 0,
  }

  for (const book of books) {
    if (book.ebook) counts.ebook++
    if (book.audiobook) counts.audiobook++
    if (book.readaloud) counts.readaloud++
  }

  if (counts.readaloud > 1 || counts.ebook > 1) {
    return Response.json(
      {
        message:
          "Failed to merge books: more than one of each book format specified",
      },
      { status: 405 },
    )
  }

  // Fork addition: the book with the read-aloud stays, or else the one with the
  // ebook. What the read-aloud was made with belongs to its book.
  let first =
    books.find((book) => book.readaloud) ??
    books.find((book) => book.ebook) ??
    books[0]
  let toMerge = books.filter((book) => book.uuid !== first?.uuid)
  // The book whose audiobook is the main one after the merge
  let mainAudioBook = books.find((book) => book.audiobook)

  // Fork addition: several audiobooks become audio versions of one book.
  if (counts.audiobook > 1) {
    const withAudio = books.filter((book) => book.audiobook)
    const primaryBook =
      (primaryAudiobookFrom &&
        withAudio.find((book) => book.uuid === primaryAudiobookFrom)) ||
      withAudio.find((book) => book.readaloud) ||
      withAudio.find((book) => book.ebook) ||
      withAudio[0]
    mainAudioBook = primaryBook
    const target =
      books.find((book) => book.readaloud) ??
      books.find((book) => book.ebook) ??
      primaryBook
    // We already checked that the length is greater than one above
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    first = target!
    toMerge = books.filter((book) => book.uuid !== first?.uuid)

    const sources = withAudio.filter((book) => book.uuid !== primaryBook?.uuid)
    const external = sources.find(
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      (book) => !pathBelongsTo(ASSETS_DIR, book.audiobook!.filepath),
    )
    if (external) {
      return Response.json(
        {
          message: `Failed to merge books: the audiobook of "${external.title}" is in a watch folder. Move it into the library first.`,
        },
        { status: 409 },
      )
    }

    try {
      for (const source of sources) {
        const main = source.audiobooks.find((entry) => entry.primary)
        await moveAudiobookIntoVersion(first, source, {
          ...(main?.label && { label: main.label }),
          kind: main?.kind ?? null,
        })
      }
    } catch (error) {
      if (error instanceof AudiobookVersionError) {
        return Response.json(
          { message: error.message },
          { status: error.status },
        )
      }
      throw error
    }

    // The target's audiobook may have just become a version of itself.
    first = (await getBook(first.uuid)) ?? first
  }

  if (first) {
    for (const source of toMerge) {
      await moveAudiobookVersions(first, source)
    }
    if (mainAudioBook && mainAudioBook.uuid !== first.uuid) {
      const main = mainAudioBook.audiobooks.find((entry) => entry.primary)
      await setAudiobookPrimaryInfo(first.uuid, {
        label: main?.label ?? null,
        kind: main?.kind ?? null,
      })
    }
  }

  let merged = await updateBook(
    // We already checked that the length is greater than one above
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    first!.uuid,
    update,
    {
      ...relations,
      ...(status && { status: { ...status, userId: request.auth.user.id } }),
      books: toMerge.map((b) => b.uuid),
    },
    request.auth.user.id,
  )

  merged = await relocateAssetsIntoBook(merged)

  const ebookPath = merged.ebook?.filepath ?? null
  const readaloudPath = merged.readaloud?.filepath ?? null
  const audiobookPath = merged.audiobook?.filepath ?? null

  await extractAndPersistTextCover(merged, ebookPath, readaloudPath)
  await extractAndPersistAudioCover(merged, audiobookPath, readaloudPath)

  await queueWritesToFiles(merged.uuid)

  if (!books.some((b) => !!b.ebook && !!b.audiobook)) {
    await alignIfReady(merged.uuid)
  }

  return Response.json(merged)
})
