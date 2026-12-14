import { randomBytes } from "node:crypto"
import { mkdir, readdir, rm } from "node:fs/promises"
import { basename, extname, join } from "node:path"

import { FileStore } from "@tus/file-store"
import { Server } from "@tus/server"
import { type NextRequest } from "next/server"

import {
  AudiobookVersionError,
  addAudiobookVersionFromDirectory,
} from "@/assets/audiobookVersions"
import { move } from "@/assets/fs"
import { isAudioFile } from "@/audio"
import { withHasPermission } from "@/auth/auth"
import { parseAudiobookVersionDetails } from "@/database/audiobookVersions"
import { getBook, getBookUuid, touchBook } from "@/database/books"
import { UPLOADS_DIR } from "@/directories"
import { logger } from "@/logging"

/*
 * Fork addition: upload a new audio version (for example a text to speech
 * render next to a narrated recording) to an existing book. Uses the tus
 * protocol like the other uploads. Each file's metadata carries:
 *   filename         the audio file's name (required)
 *   label            optional name for the version
 *   kind             optional "narrated" or "tts"
 *   batchId          groups the files of one version; needed for more than
 *                    one file
 *   totalAudioFiles  how many files the version has (default 1)
 * The version is created once every file of the batch has arrived. The main
 * audiobook and the read-aloud are not touched.
 */

const UPLOAD_SEGMENT = "/audiobooks/upload"
const BATCH_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

const inProgressBatches = new Set<string>()

const randomName = () => randomBytes(16).toString("hex")

function uploadBasePath(url: string) {
  const pathname = new URL(url, "http://localhost").pathname
  const index = pathname.indexOf(UPLOAD_SEGMENT)
  return index === -1
    ? pathname
    : pathname.slice(0, index + UPLOAD_SEGMENT.length)
}

function bookIdFromUrl(url: string) {
  const pathname = new URL(url, "http://localhost").pathname
  const match = /\/api\/v2\/books\/([^/]+)\/audiobooks\/upload/.exec(pathname)
  return match?.[1] ? decodeURIComponent(match[1]) : null
}

function batchDirectory(bookUuid: string, batchId: string) {
  return join(UPLOADS_DIR, "audio-versions", bookUuid, batchId)
}

const server = new Server({
  path: "/api/v2/books",
  respectForwardedHeaders: true,
  allowedCredentials: true,

  getFileIdFromRequest(_req, lastPath) {
    if (!lastPath || lastPath === "upload") return undefined
    return lastPath
  },

  generateUrl(req, { id }) {
    return `${uploadBasePath(req.url)}/${id}`
  },

  onResponseError(_req, err) {
    if ("status_code" in err && err.status_code === 404) return undefined
    logger.error("Audio version upload server encountered an error")
    logger.error(err)
    return undefined
  },

  datastore: new FileStore({ directory: UPLOADS_DIR }),

  namingFunction(_req, metadata) {
    const extension = metadata?.["filename"]
      ? extname(metadata["filename"])
      : ""
    return `${randomName()}${extension}`
  },

  onUploadFinish: async (req, upload) => {
    try {
      const metadata = upload.metadata ?? {}
      const filename = metadata["filename"]
        ? basename(metadata["filename"])
        : ""
      if (!filename || !isAudioFile(filename)) {
        return {
          status_code: 400,
          body: "Each file needs a filename and must be an audio file",
        }
      }

      const parsed = parseAudiobookVersionDetails({
        label: metadata["label"] || null,
        kind: metadata["kind"] || null,
      })
      if (!parsed.ok) return { status_code: 400, body: parsed.message }

      const bookId = bookIdFromUrl(req.url)
      const book = bookId ? await getBook(await getBookUuid(bookId)) : null
      if (!book) return { status_code: 404, body: "Book not found" }

      const totalRaw = metadata["totalAudioFiles"]
      const total = totalRaw && /^\d+$/.test(totalRaw) ? Number(totalRaw) : 1
      const batchId = metadata["batchId"] || (total === 1 ? randomName() : "")
      if (!BATCH_ID_PATTERN.test(batchId)) {
        return {
          status_code: 400,
          body: "A version with more than one file needs a batchId (letters, digits, - or _)",
        }
      }

      const directory = batchDirectory(book.uuid, batchId)
      await mkdir(directory, { recursive: true })
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      await move(upload.storage!.path, join(directory, filename))

      const arrived = (await readdir(directory)).filter(isAudioFile).length
      if (arrived < total || inProgressBatches.has(batchId)) return {}

      inProgressBatches.add(batchId)
      try {
        await addAudiobookVersionFromDirectory(book, directory, {
          label: parsed.details.label ?? null,
          kind: parsed.details.kind ?? null,
        })
        await touchBook(book.uuid)
      } catch (error) {
        await rm(directory, { recursive: true, force: true })
        if (error instanceof AudiobookVersionError) {
          return { status_code: error.status, body: error.message }
        }
        throw error
      } finally {
        inProgressBatches.delete(batchId)
      }

      return {}
    } catch (error) {
      logger.error(error)
      throw error
    } finally {
      if (upload.storage?.path) {
        await rm(upload.storage.path, { force: true })
        await rm(`${upload.storage.path}.json`, { force: true })
      }
    }
  },
})

type Params = Promise<{ bookId: string }>

function handler() {
  return withHasPermission<Params>("bookUpdate")(
    async (req: NextRequest, ctx) => {
      const { bookId } = await ctx.params
      await getBookUuid(bookId)
      return server.handleWeb(req)
    },
  )
}

export const GET = handler()
export const PATCH = handler()
export const POST = handler()
export const DELETE = handler()
export const OPTIONS = handler()
export const HEAD = handler()
