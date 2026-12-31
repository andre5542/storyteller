import { mkdir, readdir, stat } from "node:fs/promises"
import { basename, dirname, extname, join, resolve, sep } from "node:path"

import { CredentialsSignin } from "next-auth"
import { NextRequest } from "next/server"

import { GET as listenGET } from "@/app/api/v2/books/[bookId]/listen/[...path]/route"
import { GET as booksGET } from "@/app/api/v2/books/route"
import { POST as deviceStartPOST } from "@/app/api/v2/device/start/route"
import { POST as deviceTokenPOST } from "@/app/api/v2/device/token/route"
import {
  GET as progressGET,
  POST as progressPOST,
} from "@/app/api/v3/books/[bookId]/progress/route"
import { getProcessedAudioFilepath } from "@/assets/paths"
import { getTrackChapters, splitTrack } from "@/audio"
import {
  type AppRouteHandlerFn,
  createUserToken,
  passTrust,
  trustRequest,
  withHasPermission,
} from "@/auth/auth"
import { getApiTokenUser } from "@/database/apiTokens"
import { getBook } from "@/database/books"
import { getDeviceAuthorizationByDeviceCode } from "@/database/deviceAuthorizations"
import { getSetting } from "@/database/settings"
import { getUserByUsernameOrEmail } from "@/database/users"
import { logger } from "@/logging"
import { getChapterIdFromFilename } from "@/utils/audioManifest"
import { type UUID } from "@/uuid"

import { downloadAccess, isDownloadToken } from "./download"
import {
  type WatchProgressBody,
  type WatchTrack,
  audioBooks,
  continueBooks,
  filesFromManifest,
  filterBooks,
  groupsFromBooks,
  isChapterHref,
  progressionFromWatch,
  watchProgressFromProgression,
} from "./mapping"
import {
  SPEEDS,
  TranscodeError,
  transcodeChunk,
  watchAudioKbps,
} from "./transcode"

/**
 * The WatchShelf Garmin watch app's API, served by Storyteller itself under
 * /api/watch, so the watch needs no separate helper. Each route answers in
 * the shape the watch already reads; the data comes from Storyteller's own
 * route handlers, called in-process with the watch's credential, so sign-in,
 * permissions and position sync behave exactly as for any other client.
 *
 * The watch sends its credential as ?token= (Garmin image and audio requests
 * can't carry headers); it is turned into a Bearer header before anything
 * else sees the request.
 */

const LIB_ID = "storyteller"
// Storyteller wants a URL naming the device that saved a position.
const DEVICE = {
  id: process.env["WATCH_DEVICE_ID"] || "https://watchshelf.invalid/garmin",
  name: "Garmin watch",
}
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const NUM_RE = /^[0-9]{1,9}$/
const MANIFEST_TTL_MS = 10 * 60 * 1000
const MANIFEST_CACHE_MAX = 50

// All that a download token opens: what the watch asks for during a sync.
const DOWNLOAD_PATHS = new Set(["transcode", "progress"])

const noStore = { "Cache-Control": "no-store" }

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: noStore })
// Errors stay JSON: the watch asks for JSON, and a non-JSON body shows on the
// watch as an opaque parse error instead of the real status.
const fail = (status: number, error: string) => json({ error }, status)

type Ctx = { params: Promise<unknown> }

function withToken(request: NextRequest, body?: string) {
  const headers = new Headers(request.headers)
  const token = request.nextUrl.searchParams.get("token")
  if (token && !headers.get("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`)
  }
  return new NextRequest(request.url, {
    method: request.method,
    headers,
    ...(body !== undefined && { body }),
  })
}

/** Calls one of Storyteller's own route handlers with the watch's credential. */
async function callRoute(
  handler: AppRouteHandlerFn,
  from: NextRequest,
  path: string,
  params: Record<string, unknown>,
  init: { method?: string; body?: unknown } = {},
) {
  const headers = new Headers()
  const auth = from.headers.get("Authorization")
  if (auth) headers.set("Authorization", auth)
  const ua = from.headers.get("User-Agent")
  if (ua) headers.set("User-Agent", ua)
  if (init.body !== undefined) headers.set("Content-Type", "application/json")
  const request = new NextRequest(new URL(path, from.nextUrl.origin), {
    method: init.method ?? "GET",
    headers,
    ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
  })
  passTrust(from, request)
  const response = await handler(request, { params: Promise.resolve(params) })
  if (!response) throw new Error(`No response from ${path}`)
  return response
}

class UpstreamError extends Error {
  constructor(readonly status: number) {
    super(`Storyteller ${status}`)
  }
}

async function jsonFrom(response: Response) {
  if (!response.ok) {
    await response.body?.cancel()
    throw new UpstreamError(response.status)
  }
  return (await response.json()) as unknown
}

async function books(request: NextRequest) {
  return audioBooks(
    await jsonFrom(await callRoute(booksGET, request, "/api/v2/books", {})),
  )
}

const manifestCache = new Map<
  string,
  { at: number; tracks: WatchTrack[]; manifest: unknown }
>()

async function tracks(request: NextRequest, bookId: string) {
  const cached = manifestCache.get(bookId)
  if (cached && Date.now() - cached.at < MANIFEST_TTL_MS) return cached
  const manifest = await jsonFrom(
    await callRoute(
      listenGET,
      request,
      `/api/v2/books/${bookId}/listen/manifest.json`,
      {
        bookId,
        path: ["manifest.json"],
      },
    ),
  )
  const entry = {
    at: Date.now(),
    manifest,
    tracks: filesFromManifest(manifest, watchAudioKbps).tracks,
  }
  if (manifestCache.size >= MANIFEST_CACHE_MAX) {
    const oldest = manifestCache.keys().next().value
    if (oldest !== undefined) manifestCache.delete(oldest)
  }
  manifestCache.set(bookId, entry)
  return entry
}

async function savedProgress(
  request: NextRequest,
  bookId: string,
  t: WatchTrack[],
) {
  const response = await callRoute(
    progressGET,
    request,
    `/api/v3/books/${bookId}/progress?format=audiobook`,
    { bookId },
  )
  if (response.status === 404) {
    await response.body?.cancel()
    return null
  }
  return watchProgressFromProgression(await jsonFrom(response), t)
}

async function isFile(path: string) {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

function decode(s: string) {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/** The .m4b's own href, for a book that is one .m4b; null otherwise. */
async function m4bHref(bookId: string, userId: UUID) {
  const book = await getBook(bookId as UUID, userId)
  const dir = book?.audiobook?.filepath
  if (!dir) return null
  try {
    const m4bs = (await readdir(dir)).filter(
      (f) => extname(f).toLowerCase() === ".m4b",
    )
    return m4bs.length === 1 && m4bs[0] ? encodeURIComponent(m4bs[0]) : null
  } catch {
    return null
  }
}

/** The local file holding one track, cutting a chapter out of a .m4b first if needed. */
async function trackSource(bookId: string, userId: UUID, track: WatchTrack) {
  const book = await getBook(bookId as UUID, userId)
  const dir = book?.audiobook?.filepath
  if (!book || !dir) return null
  const href = decode(track.href)
  const root = resolve(dir)
  const original = resolve(root, href)
  if (original.startsWith(root + sep) && (await isFile(original)))
    return original
  const processed = getProcessedAudioFilepath(book, basename(href))
  if (await isFile(processed)) return processed
  if (!isChapterHref(href)) return null
  // A chapter of a single .m4b, cut the same way Storyteller's listen route
  // cuts it, into the same place, so either one can reuse it.
  const m4bs = (await readdir(root)).filter(
    (f) => extname(f).toLowerCase() === ".m4b",
  )
  const m4b = m4bs.length === 1 ? m4bs[0] : undefined
  if (!m4b) return null
  const m4bPath = join(root, m4b)
  const [chapters, codec, bitrate] = await Promise.all([
    getTrackChapters(m4bPath),
    getSetting("codec"),
    getSetting("bitrate"),
  ])
  const chapter = chapters.find(
    (c) => c.id === getChapterIdFromFilename(basename(href)),
  )
  if (!chapter) return null
  await mkdir(dirname(processed), { recursive: true })
  const ok = await splitTrack(
    m4bPath,
    chapter.startTime,
    chapter.endTime,
    processed,
    codec ?? "mp3",
    bitrate ?? null,
  )
  return ok && (await isFile(processed)) ? processed : null
}

const idParam = (request: NextRequest, key: string) => {
  const v = request.nextUrl.searchParams.get(key)
  return v && ID_RE.test(v) ? v : null
}

function errorResponse(e: unknown) {
  if (e instanceof UpstreamError) {
    return fail(
      e.status === 401 || e.status === 403 || e.status === 404 ? e.status : 502,
      e.message,
    )
  }
  if (e instanceof TranscodeError) return fail(e.status, e.message)
  logger.error({ msg: "Watch API error", err: e })
  return fail(500, "internal error")
}

type Authed = NextRequest & { auth: { user: { id: UUID } } }

async function authedRoute(
  request: Authed,
  path: string,
  body: string | undefined,
): Promise<Response> {
  const userId = request.auth.user.id
  const get = request.method === "GET"

  if (path === "libraries" && get) {
    return json({
      libraries: [
        {
          id: LIB_ID,
          name: "Storyteller",
          mediaType: "book",
          sourceMediaType: "book",
        },
      ],
    })
  }
  if (path === "list" && get) {
    const out = filterBooks(await books(request), {
      author: idParam(request, "author"),
      series: idParam(request, "series"),
      collection: idParam(request, "collection"),
    })
    return json({ books: out })
  }
  if (path === "continue" && get) {
    return json({ books: continueBooks(await books(request)) })
  }
  if (
    (path === "authors" || path === "series" || path === "collections") &&
    get
  ) {
    return json({ [path]: groupsFromBooks(await books(request))[path] })
  }
  if ((path === "files" || path === "progress") && get) {
    const item = idParam(request, "item")
    if (!item) return fail(400, "bad params")
    const t = await tracks(request, item)
    const progress = await savedProgress(request, item, t.tracks)
    if (path === "progress") return json(progress ?? {})
    const book = await getBook(item as UUID, userId)
    const author = (book?.authors ?? [])
      .map((a) => a.name)
      .filter(Boolean)
      .join(", ")
    const { watch } = filesFromManifest(t.manifest, watchAudioKbps, author)
    return json({ ...watch, progress })
  }
  if (path === "progress" && request.method === "POST") {
    let parsed: unknown
    try {
      parsed = JSON.parse(body ?? "")
    } catch {
      return fail(400, "bad body")
    }
    const b = parsed as Partial<WatchProgressBody> | null
    if (
      !b ||
      typeof b.itemId !== "string" ||
      !ID_RE.test(b.itemId) ||
      typeof b.currentTime !== "number"
    ) {
      return fail(400, "bad body")
    }
    const t = await tracks(request, b.itemId)
    const m4b = t.tracks.every((x) => isChapterHref(x.href))
      ? await m4bHref(b.itemId, userId)
      : null
    const doc = progressionFromWatch(
      b as WatchProgressBody,
      t.tracks,
      DEVICE,
      m4b,
    )
    if (!doc) return fail(409, "position cannot be saved for this book")
    const response = await callRoute(
      progressPOST,
      request,
      `/api/v3/books/${b.itemId}/progress?format=audiobook`,
      { bookId: b.itemId },
      { method: "POST", body: doc },
    )
    await response.body?.cancel()
    // 409: another device saved a newer position; the watch reads it before playing.
    if (response.ok || response.status === 409)
      return json({ ok: true, stale: response.status === 409 })
    return fail(
      response.status === 401 ? 401 : 502,
      `Storyteller ${response.status}`,
    )
  }
  if (path === "transcode" && get) {
    const q = request.nextUrl.searchParams
    const item = idParam(request, "item")
    const file = q.get("file") ?? ""
    const fmt = (q.get("fmt") ?? "").toLowerCase()
    const speed = Number(q.get("speed") ?? "100")
    const start = q.get("start")
    const end = q.get("end")
    if (
      !item ||
      !NUM_RE.test(file) ||
      (fmt !== "m4a2" && fmt !== "m4a3") ||
      !SPEEDS.has(speed)
    ) {
      return fail(400, "bad params")
    }
    if (
      (start !== null && !NUM_RE.test(start)) ||
      (end !== null && !NUM_RE.test(end))
    ) {
      return fail(400, "bad range")
    }
    const t = await tracks(request, item)
    const track = t.tracks[Number(file)]
    if (!track) return fail(404, "audio file not found")
    const source = await trackSource(item, userId, track)
    if (!source) return fail(404, "audio file not found")
    const chunk = await transcodeChunk(
      source,
      start === null ? null : Number(start),
      end === null ? null : Number(end),
      speed,
    )
    // A real Content-Length up front: the watch's downloader can't size a chunked reply.
    return new Response(new Uint8Array(chunk), {
      headers: {
        ...noStore,
        "Content-Type": "audio/mp4",
        "Content-Length": String(chunk.length),
      },
    })
  }
  if (path === "podcasts/candidates" && get)
    return fail(404, "no podcasts on Storyteller")
  return fail(404, "not found")
}

const authed = withHasPermission("bookRead")(async (request, context) => {
  const { path, body } = (await context.params) as {
    path: string
    body?: string
  }
  try {
    return await authedRoute(request, path, body)
  } catch (e) {
    return errorResponse(e)
  }
})

/** Runs one of the routes above with the watch's token, of either kind. */
async function dispatch(request: NextRequest, path: string, body?: string) {
  const inner = withToken(request)
  const token = request.nextUrl.searchParams.get("token")
  if (token && isDownloadToken(token)) {
    if (!DOWNLOAD_PATHS.has(path)) return fail(403, "downloads only")
    const credential = await getApiTokenUser(token)
    if (!credential) return fail(401, "unauthorized")
    trustRequest(inner, credential)
  }
  const response = await authed(inner, {
    params: Promise.resolve({ path, body }),
  })
  return response ?? fail(500, "internal error")
}

async function login(request: NextRequest) {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return fail(400, "bad body")
  }
  const b = body as {
    username?: unknown
    password?: unknown
    download?: unknown
  } | null
  if (!b || typeof b.username !== "string" || typeof b.password !== "string") {
    return fail(400, "bad body")
  }
  try {
    const token = await createUserToken(b.username, b.password)
    const user =
      b.download === true ? await getUserByUsernameOrEmail(b.username) : null
    return json({
      user: { token: token.access_token },
      ...(user && { download: await downloadAccess(request, user.id) }),
    })
  } catch (e) {
    if (e instanceof CredentialsSignin) return fail(401, "unauthorized")
    throw e
  }
}

/**
 * Sign-in with a device code, so nothing is typed on the watch: the watch
 * shows a short code, the reader approves it on Storyteller's own /device
 * page (signed in on their phone), and the watch picks up a session token.
 * Both routes wrap Storyteller's standard device authorization routes and
 * answer in a shape the watch can read: always 200 with a status, because a
 * Garmin watch can't count on reading the body of an error reply.
 */
async function deviceStart(request: NextRequest) {
  const response = await deviceStartPOST(request)
  const body = (await response.json()) as {
    device_code: string
    user_code: string
    verification_uri: string
    expires_in: number
    interval: number
  }
  return json({
    deviceCode: body.device_code,
    code: body.user_code,
    url: body.verification_uri,
    expiresIn: body.expires_in,
    interval: body.interval,
  })
}

const DEVICE_STATUS: Record<string, string> = {
  authorization_pending: "pending",
  slow_down: "pending",
  access_denied: "denied",
  expired_token: "expired",
  invalid_grant: "expired",
}

async function deviceToken(request: NextRequest) {
  let sent: { deviceCode?: unknown; download?: unknown } | null
  try {
    sent = (await request.json()) as typeof sent
  } catch {
    return fail(400, "bad body")
  }
  const deviceCode = sent?.deviceCode
  if (typeof deviceCode !== "string" || !deviceCode) {
    return fail(400, "bad body")
  }
  const response = await deviceTokenPOST(
    new Request(request.url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device_code: deviceCode }),
    }),
  )
  const body = (await response.json()) as {
    access_token?: string
    error?: string
  }
  if (response.ok && body.access_token) {
    const userId =
      sent?.download === true
        ? (await getDeviceAuthorizationByDeviceCode(deviceCode))
            ?.approvedByUserId
        : null
    return json({
      status: "approved",
      user: { token: body.access_token },
      ...(userId && { download: await downloadAccess(request, userId) }),
    })
  }
  const status = body.error && DEVICE_STATUS[body.error]
  if (status) return json({ status })
  return fail(500, "internal error")
}

async function pathOf(context: Ctx) {
  const { path } = (await context.params) as { path?: string[] }
  return (path ?? []).join("/")
}

export async function watchGET(request: NextRequest, context: Ctx) {
  const path = await pathOf(context)
  // CONTRACT: the watch's login preflight needs status 200, text/plain and a
  // body of exactly "ok"; it is how it tells this API apart from anything else.
  if (path === "health") {
    return new Response("ok", {
      headers: { ...noStore, "Content-Type": "text/plain" },
    })
  }
  return dispatch(request, path)
}

export async function watchPOST(request: NextRequest, context: Ctx) {
  const path = await pathOf(context)
  if (path === "login") return login(request)
  if (path === "device/start") return deviceStart(request)
  if (path === "device/token") return deviceToken(request)
  return dispatch(request, path, await request.text())
}
