import { createHash } from "node:crypto"
import { createWriteStream, existsSync } from "node:fs"
import { type FileHandle, mkdir, open } from "node:fs/promises"
import { relative, dirname, extname, join } from "node:path"

import { createReadableStreamFromReadable } from "@remix-run/node"
import contentDisposition from "content-disposition"
import { after } from "next/server"
import { ZipFile } from "yazl"

import { Audiobook } from "@storyteller/audiobooks"
import { Epub } from "@storyteller/epub"
import { scratchPath } from "@storyteller/fs"
import { MediaType } from "@storyteller/media-types"

import { getAudiobookVersionFilepath } from "@/assets/audiobookVersions"
import { getAudiobookTracks } from "@/assets/audiobooks.ts"
import { getExtractedCover } from "@/assets/covers"
import { computeFileHashCached } from "@/assets/fs"
import { getAudiobookVersionReadaloudFilepath } from "@/assets/paths"
import { getReadaloudWithoutAudio } from "@/assets/readaloudText"
import { withHasPermission } from "@/auth/auth"
import { getAudiobookVersionReadaloud } from "@/database/audiobookVersions"
import {
  type BookWithRelations,
  getBook,
  getBookUuid,
  markFormatMissing,
} from "@/database/books"
import { logger } from "@/logging"
import { type UUID } from "@/uuid"

type Params = Promise<{
  bookId: string
}>

type Format = "readaloud" | "audiobook" | "audiobook-rpf" | "ebook"

function explicitlyAccepts(
  header: string | null,
  mediaType: MediaType,
): boolean {
  if (!header) return false
  return header.split(",").some((part) => {
    const [essence = "", ...parameters] = part.split(";")
    const q = parameters
      .map((parameter) => parameter.trim().split("="))
      .find(([key]) => key?.trim().toLowerCase() === "q")?.[1]
    if (q !== undefined && !(Number.parseFloat(q) > 0)) return false
    return MediaType.fromMime(essence) === mediaType
  })
}

function determineFormat(book: BookWithRelations, format: Format | null) {
  if (format === "audiobook-rpf") {
    return "audiobook"
  }

  return (
    format ??
    (book.readaloud && "readaloud") ??
    (book.audiobook && "audiobook") ??
    (book.ebook && "ebook")
  )
}

async function getFilepath(
  book: BookWithRelations,
  format: Exclude<Format, "audiobook-rpf">,
  rpf: boolean,
  // Fork addition: the folder and id of an extra audio version
  version?: { directory: string; uuid: string },
) {
  const filepath = version?.directory ?? book[format]?.filepath

  if (!filepath) return null

  if (format !== "audiobook") {
    return filepath
  }

  const audioFiles = await getAudiobookTracks(filepath)

  if (audioFiles.length === 1 && !rpf) {
    // We just confirmed there was one of these
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    return join(filepath, audioFiles[0])
  }

  const zipFilepath = scratchPath(
    "storyteller-downloads",
    `${version ? `${book.uuid}-${version.uuid}` : book.uuid}.zip`,
  )
  await mkdir(dirname(zipFilepath), { recursive: true })

  // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
  const { promise, resolve } = Promise.withResolvers<void>()
  const zipfile = new ZipFile()
  const writeStream = createWriteStream(zipFilepath)
  writeStream.on("close", () => {
    resolve()
  })
  using stack = new DisposableStack()
  stack.defer(() => {
    writeStream.close()
  })

  zipfile.outputStream.pipe(writeStream)

  for (const audioFile of audioFiles) {
    zipfile.addFile(audioFile, relative(filepath, audioFile), {
      compress: false,
    })
  }

  if (rpf) {
    const epubPath = book.readaloud?.filepath ?? book.ebook?.filepath
    using epub = epubPath ? await Epub.from(epubPath) : null

    using audiobook = await Audiobook.from(...audioFiles)

    const audiocover = await getExtractedCover(book, "audiobook")
    if (audiocover) {
      zipfile.addBuffer(audiocover.data, audiocover.filename)
    }

    const manifest = {
      "@context": "http:/readium.org/webpub-manifest/context.jsonld",
      metadata: {
        "@type": "http://schema.org/Audiobook",
        conformsTo: "https://readium.org/webpub-manifest/profiles/audiobook",
        identifier: (await epub?.getUniqueIdentifier()) ?? book.audiobook?.uuid,
        title: book.title,
        description: book.description,
        subject: book.tags.map((tag) => tag.name),
        ...(book.authors.length && {
          author:
            book.authors.length === 1
              ? book.authors[0]?.name
              : book.authors.map((author) => author.name),
        }),
        ...(book.narrators.length && {
          narrator:
            book.narrators.length === 1
              ? book.narrators[0]?.name
              : book.narrators.map((narrator) => narrator.name),
        }),
        language: book.language ?? "und",
        published: (await audiobook.getReleaseDate()) ?? undefined,
        duration: await audiobook.getDuration(),
      },
      links: [
        {
          rel: "self",
          href: "manifest.json",
          type: MediaType.AUDIOBOOK_MANIFEST.mime,
        },
      ],
      readingOrder: (await audiobook.getResources()).map(
        ({ filename, ...resource }) => ({
          ...resource,
          href: filename.replace(filepath, "").replace(/^\//, ""),
        }),
      ),
      resources: audiocover
        ? [
            {
              rel: "cover",
              href: audiocover.filename,
              type: audiocover.mimeType,
            },
          ]
        : [],
      toc: (await audiobook.getChapters()).map((chapter) => ({
        href: `${chapter.filename.replace(filepath, "").replace(/^\//, "")}#t=${chapter.start}`,
        title: chapter.title,
      })),
    }

    zipfile.addBuffer(
      Buffer.from(JSON.stringify(manifest)),
      "manifest.audiobook-manifest",
    )
    zipfile.addBuffer(Buffer.from(JSON.stringify(manifest)), "manifest.json")
  }

  zipfile.end()
  await promise

  return zipFilepath
}

/**
 * @summary Get files for a book
 * @desc The format query param should be specified as one of 'readaloud',
 *       'audiobook', or 'ebook'. This endpoint supports resumable downloads via
 *       HTTP Accept-Ranges headers. The optional audiobook query param picks
 *       one of the book's audio versions by uuid (see the book's audiobooks
 *       list); without it the main audiobook is sent. With format=readaloud
 *       it sends the read-aloud aligned to that version instead. With
 *       format=readaloud, audio=false sends the read-aloud without its
 *       narration: the same text and pictures, in a file the size of an
 *       ordinary ebook.
 */
export const GET = withHasPermission<Params>("bookRead", {
  allowBasicAuth: true,
})(async (request, context) => {
  const { bookId } = await context.params
  const bookUuid = await getBookUuid(bookId)
  const book = await getBook(bookUuid, request.auth.user.id)
  if (!book) {
    return Response.json(
      { message: `Could not find book with id ${bookId}` },
      { status: 404 },
    )
  }

  const range = request.headers.get("Range")?.valueOf()
  const ifRange = request.headers.get("If-Range")?.valueOf()
  const rangesString = range?.replace("bytes=", "")
  const rangeStrings = rangesString?.split(",")

  const optionalFormat = request.nextUrl.searchParams.get(
    "format",
  ) as Format | null

  // Fork addition: pick one of the book's audio versions by uuid.
  const requestedAudiobook = request.nextUrl.searchParams.get("audiobook")
  let version: { directory: string; uuid: string } | undefined
  let versionFormat: "audiobook" | "readaloud" = "audiobook"
  if (
    requestedAudiobook &&
    requestedAudiobook !== book.audiobook?.uuid &&
    optionalFormat === "readaloud"
  ) {
    // The read-aloud aligned to that version, kept while another version is
    // the main audiobook
    const readaloud = await getAudiobookVersionReadaloud(
      book.uuid,
      requestedAudiobook as UUID,
    )
    if (!readaloud?.readaloudAlignedAt) {
      return Response.json(
        {
          message: `Audiobook ${requestedAudiobook} has no read-aloud aligned to it`,
        },
        { status: 404 },
      )
    }
    version = {
      directory: getAudiobookVersionReadaloudFilepath(book, requestedAudiobook),
      uuid: requestedAudiobook,
    }
    versionFormat = "readaloud"
  } else if (
    requestedAudiobook &&
    requestedAudiobook !== book.audiobook?.uuid
  ) {
    if (
      optionalFormat &&
      optionalFormat !== "audiobook" &&
      optionalFormat !== "audiobook-rpf"
    ) {
      return Response.json(
        {
          message:
            "The audiobook param only applies to audiobook and read-aloud downloads",
        },
        { status: 400 },
      )
    }
    const directory = await getAudiobookVersionFilepath(
      book,
      requestedAudiobook as UUID,
    )
    if (!directory) {
      return Response.json(
        { message: `Could not find audiobook ${requestedAudiobook}` },
        { status: 404 },
      )
    }
    version = { directory, uuid: requestedAudiobook }
  }

  const format = version ? versionFormat : determineFormat(book, optionalFormat)
  if (!format) {
    return Response.json(
      { message: `Book with id ${bookId} has no valid formats` },
      { status: 404 },
    )
  }

  // Fork addition: the read-aloud's text and pictures, without the narration.
  const withoutAudio = request.nextUrl.searchParams.get("audio") === "false"
  if (withoutAudio && format === "audiobook") {
    return Response.json(
      { message: "An audiobook can't be downloaded without its audio" },
      { status: 400 },
    )
  }

  const rpf =
    explicitlyAccepts(
      request.headers.get("Accept"),
      MediaType.AUDIOBOOK_PACKAGE,
    ) || optionalFormat === "audiobook-rpf"

  const packageExtension = MediaType.AUDIOBOOK_PACKAGE.extension ?? ""

  const normalizedTitle = book.title
    .normalize("NFD")
    .replaceAll(/\p{Diacritic}/gu, "")
    .replaceAll(/[^a-zA-Z0-9-_.~!#$&'()*+,/:;=?@[\] ]/gu, "")

  let filepath: string | null
  try {
    filepath = await getFilepath(book, format, rpf, version)
  } catch {
    if (!version) after(() => markFormatMissing(bookUuid, format))

    return Response.json(
      { message: `Could not open ${format} for book with id ${bookId}` },
      { status: 404 },
    )
  }

  if (!filepath) {
    return Response.json(
      { message: `Could not open ${format} for book with id ${bookId}` },
      { status: 404 },
    )
  }

  // A read-aloud file that has gone missing is left to open() below, which
  // records it. An ebook has no narration to leave out.
  if (withoutAudio && format === "readaloud" && existsSync(filepath)) {
    try {
      filepath = await getReadaloudWithoutAudio(
        filepath,
        version ? `${book.uuid}-${version.uuid}` : book.uuid,
      )
    } catch (e) {
      logger.error({
        msg: `Could not copy the read-aloud of ${bookId} without its audio`,
        err: e,
      })
      return Response.json(
        {
          message: `Could not take the audio out of the read-aloud for book with id ${bookId}`,
        },
        { status: 500 },
      )
    }
  }

  await using stack = new AsyncDisposableStack()
  let file: FileHandle
  try {
    file = stack.use(await open(filepath))
  } catch {
    if (!version) after(() => markFormatMissing(bookUuid, format))

    return Response.json(
      { message: `Could not open ${format} for book with id ${bookId}` },
      { status: 404 },
    )
  }

  const stats = await file.stat()
  const lastModified = new Date(stats.mtime).toISOString()
  const etagBase = `${stats.mtime.valueOf()}-${stats.size}`
  const etag = `"${createHash("md5").update(etagBase).digest("hex")}"`

  let start = 0
  let end = stats.size - 1

  const partialResponse =
    range?.startsWith("bytes=") &&
    // We're only supporting single ranges for now
    rangeStrings?.length === 1 &&
    (!ifRange || ifRange === etag || ifRange === lastModified)

  if (partialResponse) {
    // We already ensured that rangeStrings has a length of 1
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    const firstRangeString = rangeStrings[0]!

    const [startString, endString] = firstRangeString.trim().split("-") as [
      string,
      string,
    ]

    try {
      const parsedStart = parseInt(startString.trim(), 10)
      if (!Number.isNaN(parsedStart)) {
        start = parsedStart
      }
      const parsedEnd = parseInt(endString.trim(), 10)
      if (!Number.isNaN(parsedEnd)) {
        end = parsedEnd
      }
    } catch {
      // If the ranges weren't valid, then leave the defaults
    }
  }

  if (start > stats.size - 1) {
    return new Response(null, {
      status: 416,
      headers: { "Content-Range": `bytes */${stats.size}` },
    })
  }

  const hash = await computeFileHashCached(filepath, stats)

  // dont make this `using`, we want to dispose of it manually
  const owned = stack.move()
  const readStream = file.createReadStream({ start, end })
  readStream.on("error", (error) => {
    const clientAbort =
      error.name === "ResponseAborted" ||
      error.message === "aborted" ||
      ("code" in error && error.code === "ERR_STREAM_PREMATURE_CLOSE")

    if (clientAbort) {
      logger.debug({ msg: "download aborted by client", err: error })
      return
    }
    logger.error({ msg: "download stream error", err: error })
  })
  readStream.once("close", () => void owned.disposeAsync())

  return new Response(createReadableStreamFromReadable(readStream), {
    status: partialResponse ? 206 : 200,
    headers: {
      "Content-Disposition": contentDisposition(
        `${book.title}${rpf ? packageExtension : extname(filepath)}`,
        {
          fallback: `${normalizedTitle}${rpf ? packageExtension : extname(filepath)}`,
        },
      ),
      "Content-Type": rpf
        ? MediaType.AUDIOBOOK_PACKAGE.mime
        : (MediaType.fromPath(filepath) ?? MediaType.OCTET_STREAM).mime,
      "Content-Length": `${end - start + 1}`,
      "Accept-Ranges": "bytes",
      "Last-Modified": new Date(stats.mtime).toISOString(),
      Etag: etag,
      "X-Storyteller-Hash": hash,
      ...(partialResponse && {
        "Content-Range": `bytes ${start}-${end}/${stats.size}`,
      }),
    },
  })
})
