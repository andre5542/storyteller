import assert from "node:assert"
import { execFileSync } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { NextRequest } from "next/server"
import { afterAll, afterEach, beforeAll, describe, it, vi } from "vitest"

import { setupTestDb } from "@/__tests__/harness/testDb"
import { GET as booksGET } from "@/app/api/v2/books/route"
import { GET, POST } from "@/app/api/watch/[...path]/route"
import { getTrackInfo } from "@/audio"
import { createSessionTokenForUserId, hashPassword } from "@/auth/auth"
import { deleteApiToken, getApiTokens } from "@/database/apiTokens"
import {
  approveDeviceAuthorization,
  getDeviceAuthorizationByDeviceCode,
  updateDeviceAuthorization,
} from "@/database/deviceAuthorizations"
import { createAdminUser, getUserByUsernameOrEmail } from "@/database/users"

// Two short mp3 tracks, made with ffmpeg so the real transcode path runs.
let audioDir = ""
// One .m4b with two chapters, so the chapter-splitting path runs too.
let m4bDir = ""

beforeAll(async () => {
  audioDir = await mkdtemp(join(tmpdir(), "watch-api-"))
  for (const [name, seconds] of [
    ["Part 01.mp3", 20],
    ["Part 02.mp3", 12],
  ] as const) {
    execFileSync("ffmpeg", [
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      `sine=frequency=440:duration=${seconds}`,
      "-ac",
      "1",
      "-b:a",
      "64k",
      join(audioDir, name),
    ])
  }
  await writeFile(join(audioDir, "notes.txt"), "not audio")

  m4bDir = await mkdtemp(join(tmpdir(), "watch-api-m4b-"))
  const chapters = join(m4bDir, "chapters.txt")
  await writeFile(
    chapters,
    ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=10000\ntitle=One\n" +
      "[CHAPTER]\nTIMEBASE=1/1000\nSTART=10000\nEND=18000\ntitle=Two\n",
  )
  execFileSync("ffmpeg", [
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=330:duration=18",
    "-i",
    chapters,
    "-map_metadata",
    "1",
    "-ac",
    "1",
    "-c:a",
    "aac",
    "-b:a",
    "64k",
    join(m4bDir, "My Book.m4b"),
  ])
  await rm(chapters)
})

afterAll(async () => {
  await rm(audioDir, { recursive: true, force: true })
  await rm(m4bDir, { recursive: true, force: true })
})

async function setup(dir = audioDir) {
  const ctx = setupTestDb()
  await createAdminUser(
    "reader",
    "Reader",
    "reader@example.com",
    await hashPassword("correct horse"),
  )
  const user = await getUserByUsernameOrEmail("reader")
  assert.ok(user)
  const book = ctx.sqlite
    .prepare(`INSERT INTO book (title, asset_dir) VALUES (?, ?) RETURNING uuid`)
    .get("Stand-in Book", "stand-in-book") as { uuid: string }
  ctx.sqlite
    .prepare(`INSERT INTO audiobook (book_uuid, filepath) VALUES (?, ?)`)
    .run(book.uuid, dir)
  const { access_token } = await createSessionTokenForUserId(user.id)
  return { ctx, token: access_token, bookId: book.uuid }
}

const params = (path: string) => ({
  params: Promise.resolve({ path: path.split("/") }),
})

function get(path: string, query: Record<string, string>) {
  const url = new URL(`http://localhost/api/watch/${path}`)
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v)
  return GET(new NextRequest(url), params(path))
}

function post(path: string, body: unknown, query: Record<string, string> = {}) {
  const url = new URL(`http://localhost/api/watch/${path}`)
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v)
  return POST(
    new NextRequest(url, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    }),
    params(path),
  )
}

let probeCount = 0

/** Duration and container of a chunk, read with Storyteller's own ffprobe helper. */
async function probeChunk(buf: Buffer) {
  probeCount += 1
  const path = join(audioDir, `probe-${probeCount}.m4a`)
  await writeFile(path, buf)
  try {
    return await getTrackInfo(path)
  } finally {
    await rm(path, { force: true })
  }
}

describe("watch API", () => {
  it("answers the login preflight with a plain ok", async () => {
    const response = await get("health", {})
    assert.strictEqual(response.status, 200)
    assert.strictEqual(response.headers.get("Content-Type"), "text/plain")
    assert.strictEqual(await response.text(), "ok")
  })

  it("signs in with a Storyteller username and password", async () => {
    using _ = (await setup()).ctx
    const wrong = await post("login", { username: "reader", password: "nope" })
    assert.strictEqual(wrong.status, 401)
    const right = await post("login", {
      username: "reader",
      password: "correct horse",
    })
    assert.strictEqual(right.status, 200)
    const body = (await right.json()) as { user: { token: string } }
    assert.ok(body.user.token)
    const libraries = await get("libraries", { token: body.user.token })
    assert.strictEqual(libraries.status, 200)
  })

  it("signs in with a device code approved on another device", async () => {
    using _ = (await setup()).ctx
    const start = await post("device/start", {})
    assert.strictEqual(start.status, 200)
    const started = (await start.json()) as {
      deviceCode: string
      code: string
      url: string
      interval: number
    }
    assert.match(started.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/)
    // Storyteller swaps localhost for the machine's LAN address, so match the page only.
    assert.match(started.url, /^http:\/\/[^/]+\/device$/)

    const poll = async () => {
      const auth = await getDeviceAuthorizationByDeviceCode(started.deviceCode)
      assert.ok(auth)
      // Skip the poll interval Storyteller enforces between two polls.
      await updateDeviceAuthorization(auth.id, { lastPolledAt: null })
      const response = await post("device/token", {
        deviceCode: started.deviceCode,
      })
      assert.strictEqual(response.status, 200)
      return { auth, body: (await response.json()) as Record<string, unknown> }
    }

    const pending = await poll()
    assert.deepStrictEqual(pending.body, { status: "pending" })

    const user = await getUserByUsernameOrEmail("reader")
    assert.ok(user)
    await approveDeviceAuthorization(pending.auth.id, user.id)
    const approved = await poll()
    assert.strictEqual(approved.body["status"], "approved")
    const token = (approved.body["user"] as { token: string }).token
    assert.strictEqual(
      (await get("libraries", { token })).status,
      200,
      "the token from the device code works on the watch API",
    )

    // A code gives out one token only.
    assert.deepStrictEqual((await poll()).body, { status: "expired" })
    const unknown = await post("device/token", { deviceCode: "nope" })
    assert.deepStrictEqual(await unknown.json(), { status: "expired" })
    assert.strictEqual((await post("device/token", {})).status, 400)
  })

  describe("download token", () => {
    afterEach(() => {
      vi.unstubAllEnvs()
    })

    async function signIn(extra: Record<string, unknown> = { download: true }) {
      const response = await post("login", {
        username: "reader",
        password: "correct horse",
        ...extra,
      })
      assert.strictEqual(response.status, 200)
      return (await response.json()) as {
        user: { token: string }
        download?: { token: string; url?: string }
      }
    }

    const chunk = (item: string, token: string) =>
      get("transcode", {
        item,
        file: "0",
        fmt: "m4a3",
        start: "0",
        end: "5",
        speed: "100",
        token,
      })

    it("is only given to a watch that asks", async () => {
      const { ctx } = await setup()
      using _ = ctx
      assert.strictEqual((await signIn({})).download, undefined)
      assert.ok((await signIn()).download?.token)
    })

    it("comes with a sign-in by code too", async () => {
      const { ctx, bookId } = await setup()
      using _ = ctx
      const start = (await (await post("device/start", {})).json()) as {
        deviceCode: string
      }
      const auth = await getDeviceAuthorizationByDeviceCode(start.deviceCode)
      const user = await getUserByUsernameOrEmail("reader")
      assert.ok(auth && user)
      await approveDeviceAuthorization(auth.id, user.id)
      const body = (await (
        await post("device/token", {
          deviceCode: start.deviceCode,
          download: true,
        })
      ).json()) as { status: string; download?: { token: string } }
      assert.strictEqual(body.status, "approved")
      assert.ok(body.download)
      assert.strictEqual((await chunk(bookId, body.download.token)).status, 200)
    })

    it("fetches audio and exchanges the position", async () => {
      const { ctx, bookId } = await setup()
      using _ = ctx
      const { download } = await signIn()
      assert.ok(download)
      const { token } = download

      const audio = await chunk(bookId, token)
      assert.strictEqual(audio.status, 200)
      assert.ok((await audio.arrayBuffer()).byteLength > 1000)

      const saved = await post(
        "progress",
        { itemId: bookId, currentTime: 25, lastUpdateSec: 1797465600 },
        { token },
      )
      assert.deepStrictEqual(await saved.json(), { ok: true, stale: false })
      const progress = (await (
        await get("progress", { item: bookId, token })
      ).json()) as { currentTime: number }
      assert.ok(Math.abs(progress.currentTime - 25) < 0.01)
    })

    it("opens nothing else", async () => {
      const { ctx, bookId } = await setup()
      using _ = ctx
      const { download } = await signIn()
      assert.ok(download)
      const { token } = download

      for (const path of ["libraries", "list", "continue", "authors"]) {
        assert.strictEqual((await get(path, { token })).status, 403, path)
      }
      assert.strictEqual(
        (await get("files", { item: bookId, token })).status,
        403,
      )
      const elsewhere = await booksGET(
        new NextRequest("http://localhost/api/v2/books", {
          headers: { Authorization: `Bearer ${token}` },
        }),
        { params: Promise.resolve({}) },
      )
      assert.strictEqual(elsewhere?.status, 401)
    })

    it("stops working once revoked, and a made-up one never works", async () => {
      const { ctx, bookId } = await setup()
      using _ = ctx
      const { download } = await signIn()
      assert.ok(download)
      const user = await getUserByUsernameOrEmail("reader")
      assert.ok(user)
      const [listed] = await getApiTokens(user.id)
      assert.ok(listed)
      assert.match(listed.name, /^Garmin watch downloads, /)
      await deleteApiToken(user.id, listed.uuid)
      assert.strictEqual((await chunk(bookId, download.token)).status, 401)
      assert.strictEqual((await chunk(bookId, "stw_made-up")).status, 401)
    })

    it("comes with the home address that is set", async () => {
      const { ctx } = await setup()
      using _ = ctx
      for (const [set, url] of [
        ["http://192.168.1.20:8001/", "http://192.168.1.20:8001/api/watch"],
        [
          "https://books.example.com/st",
          "https://books.example.com/st/api/watch",
        ],
        ["ftp://192.168.1.20", undefined],
        ["not an address", undefined],
      ] as const) {
        vi.stubEnv("WATCH_HOME_URL", set)
        assert.strictEqual((await signIn()).download?.url, url, set)
      }
    })
  })

  it("refuses requests without a valid token", async () => {
    using _ = (await setup()).ctx
    assert.strictEqual((await get("libraries", {})).status, 401)
    assert.strictEqual(
      (await get("list", { token: "not-a-session" })).status,
      401,
    )
  })

  it("lists the book and its tracks", async () => {
    const { ctx, token, bookId } = await setup()
    using _ = ctx
    const list = (await (
      await get("list", { lib: "storyteller", token })
    ).json()) as {
      books: { id: string; title: string }[]
    }
    assert.deepStrictEqual(
      list.books.map((b) => b.id),
      [bookId],
    )

    const files = (await (
      await get("files", { item: bookId, token })
    ).json()) as {
      files: { ino: string; duration: number }[]
      progress: unknown
    }
    assert.deepStrictEqual(
      files.files.map((f) => f.ino),
      ["0", "1"],
    )
    assert.ok(Math.abs((files.files[0]?.duration ?? 0) - 20) < 0.5)
    assert.strictEqual(files.progress, null)
  })

  it("cuts a chunk as m4a with the speed applied", async () => {
    const { ctx, token, bookId } = await setup()
    using _ = ctx
    const response = await get("transcode", {
      item: bookId,
      file: "0",
      fmt: "m4a3",
      start: "2",
      end: "14",
      speed: "150",
      token,
    })
    assert.strictEqual(response.status, 200)
    assert.strictEqual(response.headers.get("Content-Type"), "audio/mp4")
    const buf = Buffer.from(await response.arrayBuffer())
    assert.strictEqual(
      Number(response.headers.get("Content-Length")),
      buf.length,
    )
    const probe = await probeChunk(buf)
    assert.match(probe.formatName, /mp4|m4a/)
    // 12 seconds of source at 1.5x is about 8 seconds.
    assert.ok(Math.abs(probe.duration - 8) < 0.5, String(probe.duration))

    const bad = await get("transcode", {
      item: bookId,
      file: "0",
      fmt: "mp3",
      token,
    })
    assert.strictEqual(bad.status, 400)
    const missing = await get("transcode", {
      item: bookId,
      file: "7",
      fmt: "m4a3",
      token,
    })
    assert.strictEqual(missing.status, 404)
  })

  it("saves a watch position to Storyteller's standard progress and reads it back", async () => {
    const { ctx, token, bookId } = await setup()
    using _ = ctx
    const saved = await post(
      "progress",
      {
        itemId: bookId,
        currentTime: 25,
        duration: 32,
        lastUpdateSec: 1797465600,
      },
      { token },
    )
    assert.strictEqual(saved.status, 200)
    assert.deepStrictEqual(await saved.json(), { ok: true, stale: false })

    const progress = (await (
      await get("progress", { item: bookId, token })
    ).json()) as {
      currentTime: number
      lastUpdate: number
    }
    assert.ok(
      Math.abs(progress.currentTime - 25) < 0.01,
      String(progress.currentTime),
    )
    assert.strictEqual(progress.lastUpdate, 1797465600)

    // An older position from the watch doesn't overwrite a newer one.
    const older = await post(
      "progress",
      { itemId: bookId, currentTime: 5, lastUpdateSec: 1797465000 },
      { token },
    )
    assert.deepStrictEqual(await older.json(), { ok: true, stale: true })
  })

  it("plays and saves positions for a book that is one .m4b", async () => {
    const { ctx, token, bookId } = await setup(m4bDir)
    using _ = ctx
    const files = (await (
      await get("files", { item: bookId, token })
    ).json()) as {
      files: { ino: string; duration: number }[]
    }
    assert.deepStrictEqual(
      files.files.map((f) => Math.round(f.duration)),
      [10, 8],
    )

    const chunk = await get("transcode", {
      item: bookId,
      file: "1",
      fmt: "m4a3",
      start: "0",
      end: "8",
      speed: "100",
      token,
    })
    assert.strictEqual(chunk.status, 200)
    const probe = await probeChunk(Buffer.from(await chunk.arrayBuffer()))
    assert.ok(Math.abs(probe.duration - 8) < 0.5, String(probe.duration))

    const saved = await post(
      "progress",
      { itemId: bookId, currentTime: 12, lastUpdateSec: 1797465600 },
      { token },
    )
    assert.deepStrictEqual(await saved.json(), { ok: true, stale: false })
    const progress = (await (
      await get("progress", { item: bookId, token })
    ).json()) as { currentTime: number }
    assert.ok(
      Math.abs(progress.currentTime - 12) < 0.01,
      String(progress.currentTime),
    )
  })
})
