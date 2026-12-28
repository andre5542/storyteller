import { randomBytes, randomUUID } from "node:crypto"
import {
  mkdir,
  mkdtemp,
  readdir,
  readlink,
  rm,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fromBuffer } from "yauzl"

import {
  type TestDbContext,
  seedBooks,
  setupTestDb,
} from "@/__tests__/harness/testDb"
import { GET } from "@/app/api/v2/books/[bookId]/files/route"
import { getAudiobookVersionDirectory } from "@/assets/paths"
import { insertAudiobookVersion } from "@/database/audiobookVersions"
import { getBook, getBookOrThrow } from "@/database/books"
import { type UUID } from "@/uuid"

const { afterTasks } = vi.hoisted(() => ({
  afterTasks: [] as (() => unknown)[],
}))

// `after` only works inside a real Next.js request, so collect its callbacks
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (task: () => unknown) => {
    afterTasks.push(task)
  },
}))

// The route never decodes these, so any bytes will do. Upstream copies a
// 150 MB recording, which the checks don't download.
const AUDIO = randomBytes(64 * 1024)

let ctx!: TestDbContext
let token!: string
let root!: string
let audioDir!: string
const versionDirs: string[] = []

beforeEach(async () => {
  afterTasks.length = 0
  ctx = setupTestDb()

  const permission = await ctx.db
    .insertInto("userPermission")
    .values({ bookRead: true })
    .returning("uuid as uuid")
    .executeTakeFirstOrThrow()
  const user = await ctx.db
    .insertInto("user")
    .values({
      username: "reader",
      name: "reader",
      email: "reader@example.com",
      userPermissionUuid: permission.uuid,
    })
    .returning("id as id")
    .executeTakeFirstOrThrow()
  token = randomUUID()
  await ctx.db
    .insertInto("session")
    .values({
      userId: user.id,
      sessionToken: token,
      expires: new Date(Date.now() + 60_000),
    })
    .execute()

  root = await mkdtemp(join(tmpdir(), "storyteller-files-route-"))
  audioDir = join(root, "audio")
  await mkdir(audioDir)
})

afterEach(async () => {
  ctx[Symbol.dispose]()
  await rm(root, { recursive: true, force: true })
  for (const directory of versionDirs.splice(0)) {
    await rm(directory, { recursive: true, force: true })
  }
})

function seed(files: { audiobook?: string; ebook?: string }) {
  return seedBooks(ctx, [{ title: "Moby Dick", ...files }])[0] as UUID
}

async function download(
  bookUuid: UUID,
  format: string,
  options: { version?: UUID; method?: string; signal?: AbortSignal } = {},
) {
  const { version, ...init } = options
  const response = await GET(
    new NextRequest(
      `http://localhost/api/v2/books/${bookUuid}/files?format=${format}${version ? `&audiobook=${version}` : ""}`,
      { ...init, headers: { Authorization: `Bearer ${token}` } },
    ),
    { params: Promise.resolve({ bookId: bookUuid }) },
  )
  for (const task of afterTasks) await task()
  return response as Response
}

async function addVersion(bookUuid: UUID, files: string[]) {
  const uuid = randomUUID() as UUID
  await insertAudiobookVersion({
    uuid,
    bookUuid,
    label: "Second narrator",
    kind: null,
    duration: null,
    fileSize: null,
  })
  const directory = getAudiobookVersionDirectory(
    await getBookOrThrow(bookUuid),
    uuid,
  )
  versionDirs.push(directory)
  await mkdir(directory, { recursive: true })
  for (const file of files) await writeFile(join(directory, file), AUDIO)
  return { uuid, directory }
}

/** How many of this process's file descriptors point at `filepath` */
async function openHandles(filepath: string) {
  let count = 0
  for (const fd of await readdir("/proc/self/fd")) {
    const target = await readlink(`/proc/self/fd/${fd}`).catch(() => null)
    if (target === filepath) count++
  }
  return count
}

async function isAudiobookMissing(bookUuid: UUID) {
  return (await getBook(bookUuid))?.audiobook?.missing
}

function zipEntryNames(data: Buffer) {
  return new Promise<string[]>((resolve, reject) => {
    fromBuffer(data, (err, zip) => {
      if (err) {
        reject(err)
        return
      }
      const names: string[] = []
      zip.on("entry", (entry: { fileName: string }) => {
        names.push(entry.fileName)
      })
      zip.on("end", () => {
        resolve(names)
      })
      zip.on("error", reject)
    })
  })
}

describe("GET /api/v2/books/:bookId/files", () => {
  it("downloads a single-file audiobook as the file itself", async () => {
    await writeFile(join(audioDir, "book.m4b"), AUDIO)
    const bookUuid = seed({ audiobook: audioDir })

    const response = await download(bookUuid, "audiobook")

    expect(response.status).toBe(200)
    expect(response.headers.get("Content-Type")).toBe("audio/mp4")
    const body = Buffer.from(await response.arrayBuffer())
    expect(body.equals(AUDIO)).toBe(true)
    expect(await isAudiobookMissing(bookUuid)).toBe(false)
  })

  it("downloads a multi-file audiobook as a zip", async () => {
    await writeFile(join(audioDir, "part1.m4b"), AUDIO)
    await writeFile(join(audioDir, "part2.m4b"), AUDIO)
    const bookUuid = seed({ audiobook: audioDir })

    const response = await download(bookUuid, "audiobook")

    expect(response.status).toBe(200)
    expect(response.headers.get("Content-Type")).toBe("application/zip")
    const body = Buffer.from(await response.arrayBuffer())
    expect(await zipEntryNames(body)).toEqual(["part1.m4b", "part2.m4b"])
  })

  it("marks the audiobook missing when its folder is gone", async () => {
    const bookUuid = seed({ audiobook: join(root, "deleted") })

    const response = await download(bookUuid, "audiobook")

    expect(response.status).toBe(404)
    expect(await isAudiobookMissing(bookUuid)).toBe(true)
  })

  it("marks the ebook missing when its file is gone", async () => {
    const bookUuid = seed({ ebook: join(root, "deleted.epub") })

    const response = await download(bookUuid, "ebook")

    expect(response.status).toBe(404)
    expect((await getBook(bookUuid))?.ebook?.missing).toBe(true)
  })

  it("does not mark the audiobook missing when only the ebook is gone", async () => {
    await writeFile(join(audioDir, "book.m4b"), AUDIO)
    const bookUuid = seed({
      audiobook: audioDir,
      ebook: join(root, "deleted.epub"),
    })

    const response = await download(bookUuid, "audiobook-rpf")

    expect(response.status).toBe(500)
    expect(await isAudiobookMissing(bookUuid)).toBe(false)
  })

  // Fork addition: a book can have several audio versions
  it("downloads a single-file audio version as the file itself", async () => {
    await writeFile(join(audioDir, "part1.m4b"), randomBytes(16))
    await writeFile(join(audioDir, "part2.m4b"), randomBytes(16))
    const bookUuid = seed({ audiobook: audioDir })
    const version = await addVersion(bookUuid, ["other.m4b"])

    const response = await download(bookUuid, "audiobook", {
      version: version.uuid,
    })

    expect(response.status).toBe(200)
    expect(response.headers.get("Content-Type")).toBe("audio/mp4")
    const body = Buffer.from(await response.arrayBuffer())
    expect(body.equals(AUDIO)).toBe(true)
  })

  it("leaves the main audiobook alone when an audio version fails", async () => {
    await writeFile(join(audioDir, "book.m4b"), AUDIO)
    const bookUuid = seed({ audiobook: audioDir })
    // A folder without audio files, which getAudiobookTracks refuses
    const version = await addVersion(bookUuid, [])

    const response = await download(bookUuid, "audiobook", {
      version: version.uuid,
    })

    expect(response.status).toBe(500)
    expect(await isAudiobookMissing(bookUuid)).toBe(false)
  })
})

describe.skipIf(process.platform !== "linux")("open files", () => {
  // Larger than what the streams buffer, so an unread download stays open
  const EBOOK = randomBytes(4 * 1024 * 1024)
  let ebook!: string
  let bookUuid!: UUID

  beforeEach(async () => {
    ebook = join(root, "book.epub")
    await writeFile(ebook, EBOOK)
    bookUuid = seed({ ebook })
  })

  it("closes the file when the download is cancelled", async () => {
    const controller = new AbortController()
    const response = await download(bookUuid, "ebook", {
      signal: controller.signal,
    })
    const reader = response.body?.getReader()
    await reader?.read()
    expect(await openHandles(ebook)).toBe(1)

    controller.abort()

    await expect
      .poll(() => openHandles(ebook), { timeout: 2_000 })
      .toBe(0)
  })

  it("leaves no file open after a HEAD request", async () => {
    const response = await download(bookUuid, "ebook", { method: "HEAD" })

    expect(response.status).toBe(200)
    expect(response.headers.get("Content-Length")).toBe(String(EBOOK.length))
    expect(response.body).toBeNull()
    await expect
      .poll(() => openHandles(ebook), { timeout: 2_000 })
      .toBe(0)
  })

  it("closes the file once a download is complete", async () => {
    const response = await download(bookUuid, "ebook")

    const body = Buffer.from(await response.arrayBuffer())
    expect(body.equals(EBOOK)).toBe(true)
    await expect
      .poll(() => openHandles(ebook), { timeout: 2_000 })
      .toBe(0)
  })
})
