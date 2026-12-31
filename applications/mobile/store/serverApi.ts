import {
  type FetchArgs as BaseFetchArgs,
  type FetchBaseQueryError,
  createApi,
  fetchBaseQuery,
} from "@reduxjs/toolkit/query/react"
import Constants from "expo-constants"
import * as SecureStore from "expo-secure-store"
import { Platform } from "react-native"

import { type CatalogFeed } from "@storyteller/web/src/catalogs/opdsAtom"
import { type BookWithRelations } from "@storyteller/web/src/database/books"
import { type Position } from "@storyteller/web/src/database/positions"
import { type PublicServerInfo } from "@storyteller/web/src/database/servers"
import { type Status } from "@storyteller/web/src/database/statuses"
import { type ProgressionDocument } from "@storyteller/web/src/schemas/v3/progress"
import { type StatsSummary } from "@storyteller/web/src/stats/sessionStats"

import { getServerBookUuids } from "@/database/books"
import { upsertServerBooks } from "@/database/serverBooks"
import { getLastListBooksResponse } from "@/database/servers"
import { fetchLibrary, pageFetcher } from "@/lib/pagedBookSync"
import { routeServerUrl } from "@/lib/serverRoute"
import { appUserAgent } from "@/lib/userAgent"
import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"
import { type AppDispatch } from "@/store/appState"
import { type UUID } from "@/uuid"

import {
  type AnnotationPayload,
  type ServerAnnotation,
} from "./annotationSyncFormat"
import { localApi } from "./localApi"
import {
  type SessionPayload,
  type SessionResult,
} from "./readingSessionTracker"
import {
  connectionStatusFromResult,
  serverConnectionSlice,
} from "./slices/serverConnectionSlice"

/**
 * Timeout for small sync requests, so a hotspot or Wi-Fi with no route to the
 * server fails fast instead of stalling the sync loop.
 */
const SYNC_REQUEST_TIMEOUT_MS = 15_000

export type ServerApiVersion = "v2" | "v3"
export type ProgressFormat = "ebook" | "audiobook" | "readaloud"

interface FetchArgs extends BaseFetchArgs {
  serverUuid: UUID
  /**
   * False for requests whose failure says nothing about the server itself,
   * like a catalog that the server couldn't reach.
   */
  tracksConnection?: boolean
  apiVersion?: ServerApiVersion
}

export type CatalogSummary = { id: string; title: string; rootUrl: string }

export type ServerCapabilities = {
  annotations?: { version: number }
  stats?: { version: number }
}

export type AnnotationResult = {
  uuid: UUID
  status: "created" | "updated" | "unchanged" | "deleted" | "rejected"
  error?: string
}

export type AnnotationListItem = ServerAnnotation & { bookTitle: string }

/** Catalog requests wait on another site too, and imports download a book. */
const CATALOG_FEED_TIMEOUT_MS = 45_000
const CATALOG_IMPORT_TIMEOUT_MS = 6 * 60_000

export const serverApi = createApi({
  reducerPath: "serverApi",
  async baseQuery(
    args: FetchArgs,
    baseQueryApi,
    extraOptions?: { auth?: boolean },
  ) {
    const {
      serverUuid,
      apiVersion = "v2",
      tracksConnection = true,
      ...requestArgs
    } = args

    const { data: servers = [] } = await baseQueryApi.dispatch(
      localApi.endpoints.listServers.initiate(undefined, { subscribe: false }),
    )

    const server = servers.find((server) => server.uuid === serverUuid)

    if (!server) {
      throw new Error("Failed to make server request, no server configured")
    }

    const makeRequest = fetchBaseQuery({
      // Through the Tailscale relay when it's connected (lib/serverRoute.ts)
      baseUrl: new URL(
        `/api/${apiVersion}`,
        routeServerUrl(server.baseUrl),
      ).toString(),
      async prepareHeaders(headers) {
        const name = appUserAgent(Platform.OS, Constants.expoConfig?.version)
        if (name) headers.set("User-Agent", name)

        if (extraOptions?.auth === false) return

        const accessToken = await SecureStore.getItemAsync(
          `server.${server.uuid}.token`,
        )
        if (!accessToken) return

        headers.set("Authorization", `Bearer ${accessToken}`)

        return headers
      },
      // We use token based auth on mobile. We want to
      // prompt users to log in and produce a mobile app token
      // after upgrading, so we specifically prevent sending
      // cookies, even if there was a valid cookie on
      // device from the v1 auth system
      credentials: "omit",
    })

    const result = await makeRequest(
      requestArgs,
      baseQueryApi,
      extraOptions ?? {},
    )

    if (!tracksConnection) return result

    baseQueryApi.dispatch(
      serverConnectionSlice.actions.serverRequestFinished({
        serverUuid,
        ...connectionStatusFromResult(result),
        at: Date.now(),
      }),
    )

    return result
  },
  endpoints: (build) => ({
    getServerInfo: build.query<PublicServerInfo, { serverUuid: UUID }>({
      query: ({ serverUuid }) => ({
        url: "/server/public",
        serverUuid,
      }),
      extraOptions: { auth: false },
    }),
    getProgressV3: build.query<
      ProgressionDocument,
      { bookUuid: UUID; serverUuid: UUID; format: ProgressFormat }
    >({
      query: ({ bookUuid, serverUuid, format }) => ({
        url: `/books/${bookUuid}/progress?format=${format}`,
        serverUuid,
        apiVersion: "v3",
      }),
    }),
    updateProgressV3: build.mutation<
      ProgressionDocument,
      {
        bookUuid: UUID
        serverUuid: UUID
        format: ProgressFormat
        document: ProgressionDocument
      }
    >({
      query: ({ bookUuid, serverUuid, format, document }) => ({
        url: `/books/${bookUuid}/progress?format=${format}`,
        serverUuid,
        apiVersion: "v3",
        method: "POST",
        body: document,
      }),
    }),
    listBooks: build.query<BookWithRelations[], { serverUuid: UUID }>({
      // Paged with limit/offset; an older server that ignores them returns
      // the whole library in the first response (lib/pagedBookSync.ts).
      async queryFn({ serverUuid }, _api, _extraOptions, baseQuery) {
        const result = await fetchLibrary<BookWithRelations>(
          pageFetcher((page) =>
            baseQuery({
              url: "/books",
              serverUuid,
              ...(page && {
                params: {
                  ...page,
                  // Oldest first, so books added during a sync land on later
                  // pages instead of shifting the ones already read
                  orderBy: "createdAt",
                  orderDirection: "asc",
                },
              }),
            }),
          ),
          async () => {
            const known = new Set<string>(await getServerBookUuids(serverUuid))
            const lastResponse = await getLastListBooksResponse(serverUuid)
            for (const book of lastResponse ?? []) known.add(book.uuid)
            return known
          },
        )

        if (!result.ok) {
          return { error: result.error as FetchBaseQueryError }
        }
        return { data: result.books }
      },
    }),
    getBook: build.query<
      BookWithRelations,
      { serverUuid: UUID; bookUuid: UUID }
    >({
      query: ({ bookUuid, serverUuid }) => ({
        url: `/books/${bookUuid}`,
        serverUuid,
      }),
      // onQueryStarted runs for every fetch, so pulling to refresh the book
      // page again saves the new server data too (onCacheEntryAdded only ran
      // for the first fetch of each book)
      async onQueryStarted(
        { bookUuid, serverUuid },
        { queryFulfilled, dispatch },
      ) {
        const result = await queryFulfilled.catch(() => null)
        if (!result) return
        const book = result.data

        dispatch(
          serverApi.util.updateQueryData(
            "listBooks",
            { serverUuid },
            (draft) => {
              const draftBookIndex = draft.findIndex(
                (book) => book.uuid === bookUuid,
              )
              if (draftBookIndex === -1) {
                draft.push(book)
                return
              }
              draft.splice(draftBookIndex, 1, book)
            },
          ),
        )

        await upsertServerBooks([book], serverUuid)

        // The book page reads the book from the local database through a
        // cached query; refresh it so it shows what was just saved.
        dispatch(
          localApi.util.invalidateTags([{ type: "Books", id: bookUuid }]),
        )
      },
    }),
    updatePosition: build.mutation<
      null,
      {
        bookUuid: UUID
        serverUuid: UUID
        locator: ReadiumLocator
        timestamp: number
      }
    >({
      query: ({ bookUuid, serverUuid, locator, timestamp }) => ({
        url: `/books/${bookUuid}/positions`,
        serverUuid,
        method: "POST",
        timeout: SYNC_REQUEST_TIMEOUT_MS,
        body: {
          locator,
          timestamp,
        },
      }),
    }),
    getPosition: build.query<Position, { bookUuid: UUID; serverUuid: UUID }>({
      query: ({ bookUuid, serverUuid }) => ({
        url: `/books/${bookUuid}/positions`,
        serverUuid,
        timeout: SYNC_REQUEST_TIMEOUT_MS,
      }),
    }),
    listStatuses: build.query<Status[], { serverUuid: UUID }>({
      query: ({ serverUuid }) => ({
        url: `/statuses`,
        serverUuid,
        timeout: SYNC_REQUEST_TIMEOUT_MS,
      }),
    }),
    updateStatus: build.mutation<
      void,
      // null clears the book's status ("None"); servers before v3 refuse it.
      { bookUuid: UUID; serverUuid: UUID; statusUuid: UUID | null }
    >({
      query: ({ bookUuid, serverUuid, statusUuid }) => ({
        url: `/books/${bookUuid}/status`,
        serverUuid,
        method: "PUT",
        timeout: SYNC_REQUEST_TIMEOUT_MS,
        body: {
          status: statusUuid,
        },
      }),
    }),
    // Older servers answer 404 for these; the app then hides catalogs.
    listCatalogs: build.query<CatalogSummary[], { serverUuid: UUID }>({
      query: ({ serverUuid }) => ({
        url: "/catalogs",
        serverUuid,
        timeout: SYNC_REQUEST_TIMEOUT_MS,
        tracksConnection: false,
      }),
    }),
    getCatalogFeed: build.query<
      CatalogFeed,
      { serverUuid: UUID; catalogId: string; url?: string; q?: string }
    >({
      query: ({ serverUuid, catalogId, url, q }) => ({
        url: `/catalogs/${encodeURIComponent(catalogId)}/feed`,
        serverUuid,
        params: { ...(q ? { q } : url ? { url } : {}) },
        timeout: CATALOG_FEED_TIMEOUT_MS,
        tracksConnection: false,
      }),
    }),
    // Fork servers only: make an audio version the book's main audiobook.
    // Its read-aloud (if it was ever aligned) comes back with it.
    makeAudiobookVersionMain: build.mutation<
      {
        audiobooks: BookWithRelations["audiobooks"]
        readaloud: "restored" | "kept" | "none"
      },
      { serverUuid: UUID; bookUuid: UUID; audiobookUuid: UUID }
    >({
      query: ({ serverUuid, bookUuid, audiobookUuid }) => ({
        url: `/books/${bookUuid}/audiobooks/${audiobookUuid}/main`,
        serverUuid,
        method: "POST",
      }),
    }),
    // Starts a fresh alignment of the book's read-aloud
    alignBook: build.mutation<null, { serverUuid: UUID; bookUuid: UUID }>({
      query: ({ serverUuid, bookUuid }) => ({
        url: `/books/${bookUuid}/process`,
        serverUuid,
        method: "POST",
        params: { restart: "full" },
      }),
    }),
    importFromCatalog: build.mutation<
      BookWithRelations,
      { serverUuid: UUID; catalogId: string; url: string }
    >({
      query: ({ serverUuid, catalogId, url }) => ({
        url: `/catalogs/${encodeURIComponent(catalogId)}/import`,
        serverUuid,
        method: "POST",
        body: { url },
        timeout: CATALOG_IMPORT_TIMEOUT_MS,
        tracksConnection: false,
      }),
    }),
    // Fork servers only: what the server can do. Older servers answer 404.
    getServerCapabilities: build.query<
      ServerCapabilities,
      { serverUuid: UUID }
    >({
      query: ({ serverUuid }) => ({
        url: "/server/capabilities",
        serverUuid,
        timeout: SYNC_REQUEST_TIMEOUT_MS,
      }),
    }),
    // Fork servers only: highlights, notes and bookmarks
    // (docs/annotation-sync.md on the server)
    putAnnotations: build.mutation<
      { results: AnnotationResult[] },
      { serverUuid: UUID; annotations: AnnotationPayload[] }
    >({
      query: ({ serverUuid, annotations }) => ({
        url: "/annotations",
        apiVersion: "v3",
        serverUuid,
        method: "PUT",
        body: { annotations },
        timeout: SYNC_REQUEST_TIMEOUT_MS,
      }),
    }),
    // Fork servers only: listening time for the reading stats
    // (docs/reading-stats-sync.md on the server)
    putReadingSessions: build.mutation<
      { results: SessionResult[] },
      { serverUuid: UUID; sessions: SessionPayload[] }
    >({
      query: ({ serverUuid, sessions }) => ({
        url: "/stats/sessions",
        apiVersion: "v3",
        serverUuid,
        method: "PUT",
        body: { sessions },
        timeout: SYNC_REQUEST_TIMEOUT_MS,
      }),
    }),
    // Fork servers only: reading and listening time from every device, worked
    // out in the phone's time zone
    getStatsSummary: build.query<
      StatsSummary,
      { serverUuid: UUID; timeZone: string }
    >({
      query: ({ serverUuid, timeZone }) => ({
        url: "/stats/summary",
        apiVersion: "v3",
        serverUuid,
        params: { timeZone },
        timeout: SYNC_REQUEST_TIMEOUT_MS,
      }),
    }),
    // Fork servers only: minutes the rest of a book takes at the reader's own
    // pace, from where this phone is in it
    getTimeLeft: build.query<
      { read: number | null; listen: number | null },
      { serverUuid: UUID; bookUuid: UUID; progression: number }
    >({
      query: ({ serverUuid, bookUuid, progression }) => ({
        url: "/stats/time-left",
        apiVersion: "v3",
        serverUuid,
        params: { book: bookUuid, progression },
        timeout: SYNC_REQUEST_TIMEOUT_MS,
      }),
    }),
    // Fork servers only: one Markdown file about the reader and their
    // library, to share with an AI assistant for book recommendations. A
    // mutation so the file isn't kept in the store's cache.
    getLlmExport: build.mutation<
      string,
      { serverUuid: UUID; timeZone: string }
    >({
      query: ({ serverUuid, timeZone }) => ({
        url: "/export/llm",
        apiVersion: "v3",
        serverUuid,
        params: { timeZone },
        responseHandler: "text",
        timeout: 60_000,
      }),
    }),
    getAnnotationChanges: build.query<
      { annotations: ServerAnnotation[]; cursor: string; more: boolean },
      { serverUuid: UUID; bookUuid: UUID; since: string; limit: number }
    >({
      query: ({ serverUuid, bookUuid, since, limit }) => ({
        url: "/annotations/changes",
        apiVersion: "v3",
        serverUuid,
        params: { book: bookUuid, since, limit },
        timeout: SYNC_REQUEST_TIMEOUT_MS,
      }),
    }),
    listAnnotations: build.query<
      { annotations: AnnotationListItem[]; total: number },
      {
        serverUuid: UUID
        bookUuid?: UUID | null
        search?: string
        limit: number
        offset: number
      }
    >({
      query: ({ serverUuid, bookUuid, search, limit, offset }) => ({
        url: "/annotations",
        apiVersion: "v3",
        serverUuid,
        params: {
          kind: "highlight,note",
          sort: "created",
          limit,
          offset,
          ...(bookUuid && { book: bookUuid }),
          ...(search && { search }),
        },
        timeout: SYNC_REQUEST_TIMEOUT_MS,
      }),
    }),
  }),
})

const PROGRESS_SYNC_CACHE_MS = 60_000

type CachedProgressSyncVersion = {
  baseUrl: string
  expiresAt: number
  version: ServerApiVersion
}

const progressSyncCache = new Map<UUID, CachedProgressSyncVersion>()
const progressSyncProbes = new Map<UUID, Promise<ServerApiVersion>>()
let progressSyncCacheGeneration = 0

export function invalidateProgressSyncCapabilities() {
  progressSyncCacheGeneration += 1
  progressSyncCache.clear()
  progressSyncProbes.clear()
}

export async function getProgressSyncVersion(
  dispatch: AppDispatch,
  serverUuid: UUID,
  { force = false }: { force?: boolean } = {},
): Promise<ServerApiVersion> {
  try {
    const servers = await dispatch(
      localApi.endpoints.listServers.initiate(undefined, {
        forceRefetch: true,
        subscribe: false,
      }),
    ).unwrap()
    const server = servers.find((server) => server.uuid === serverUuid)
    if (!server) return "v2"

    const cached = progressSyncCache.get(serverUuid)
    if (
      !force &&
      cached?.baseUrl === server.baseUrl &&
      cached.expiresAt > Date.now()
    ) {
      return cached.version
    }

    if (force) progressSyncCache.delete(serverUuid)

    const pending = progressSyncProbes.get(serverUuid)
    if (pending) return pending

    const generation = progressSyncCacheGeneration
    const probe = (async () => {
      try {
        const info = await dispatch(
          serverApi.endpoints.getServerInfo.initiate(
            { serverUuid },
            { forceRefetch: true, subscribe: false },
          ),
        ).unwrap()
        const version: ServerApiVersion = info.capabilities.includes(
          "progress-sync/v3",
        )
          ? "v3"
          : "v2"

        if (generation === progressSyncCacheGeneration) {
          progressSyncCache.set(serverUuid, {
            baseUrl: server.baseUrl,
            expiresAt: Date.now() + PROGRESS_SYNC_CACHE_MS,
            version,
          })
        }

        return version
      } catch {
        return "v2"
      }
    })()

    progressSyncProbes.set(serverUuid, probe)
    try {
      return await probe
    } finally {
      if (progressSyncProbes.get(serverUuid) === probe) {
        progressSyncProbes.delete(serverUuid)
      }
    }
  } catch {
    return "v2"
  }
}

export async function refreshProgressSyncCapabilities(
  dispatch: AppDispatch,
): Promise<void> {
  invalidateProgressSyncCapabilities()

  try {
    const { data: servers = [] } = await dispatch(
      localApi.endpoints.listServers.initiate(undefined, {
        forceRefetch: true,
        subscribe: false,
      }),
    )

    await Promise.all(
      servers.map(({ uuid }) =>
        getProgressSyncVersion(dispatch, uuid, { force: true }),
      ),
    )
  } catch {
    return
  }
}

export const {
  useListBooksQuery,
  useGetBookQuery,
  useLazyGetBookQuery,
  useMakeAudiobookVersionMainMutation,
  useAlignBookMutation,
  useGetCatalogFeedQuery,
  useImportFromCatalogMutation,
  useListAnnotationsQuery,
  useGetStatsSummaryQuery,
  useGetTimeLeftQuery,
  useGetLlmExportMutation,
} = serverApi

export const COVER_SIZES = {
  text: { width: 232, height: 352 },
  audio: { width: 232, height: 232 },
} as const

export function getImageUrl(baseUrl: string, sha256: string, size: number) {
  const url = new URL(`/api/v2/images/${sha256}`, baseUrl)
  url.searchParams.append("s", Math.round(size).toString())
  return url.toString()
}

export function getCoverUrl(
  baseUrl: string,
  book: {
    uuid: string
    textCoverSha256: string | null
    audioCoverSha256: string | null
    serverUpdatedAt: string | null
  },
  kind: "text" | "audio",
): string {
  const sha256 = kind === "text" ? book.textCoverSha256 : book.audioCoverSha256

  if (sha256 === null) {
    return getLegacyCoverUrl(baseUrl, book.uuid, {
      width: COVER_SIZES[kind].width,
      height: COVER_SIZES[kind].height,
      audio: kind === "audio",
      serverUpdatedAt: book.serverUpdatedAt,
    })
  }

  return getImageUrl(
    baseUrl,
    sha256,
    Math.max(COVER_SIZES[kind].height, COVER_SIZES[kind].width),
  )
}

export function getLegacyCoverUrl(
  baseUrl: string,
  bookUuid: string,
  {
    height,
    width,
    audio = false,
    serverUpdatedAt,
  }: {
    height?: number
    width?: number
    audio?: boolean
    serverUpdatedAt?: string | null
  } = {},
) {
  const url = new URL(`/api/v2/books/${bookUuid}/cover`, baseUrl)

  if (audio) {
    url.searchParams.append("audio", "true")
  }
  if (height) {
    url.searchParams.append("h", height.toString())
  }
  if (width) {
    url.searchParams.append("w", width.toString())
  }
  if (serverUpdatedAt) {
    url.searchParams.append("v", new Date(serverUpdatedAt).valueOf().toString())
  }
  return url.toString()
}
