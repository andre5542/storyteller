// A tab left open while another device moves on in the same book: the web
// reader's store against the server's own position route.
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"

import { Locator, LocatorLocations } from "@readium/shared"
import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, it, vi } from "vitest"

import {
  type TestDbContext,
  seedBooks,
  seedUser,
  setupTestDb,
} from "@/__tests__/harness/testDb"
import { GET, POST } from "@/app/api/v2/books/[bookId]/positions/route"
import type { BookWithRelations } from "@/database/books"
import {
  type ReadiumLocator,
  getPosition,
  upsertPosition,
} from "@/database/positions"
import type { UUID } from "@/uuid"

const session = vi.hoisted(() => ({ userId: "" }))

vi.mock("@/auth/auth", () => ({
  withHasPermission:
    () =>
    (handler: (request: NextRequest, context: unknown) => unknown) =>
    (request: NextRequest, context: unknown) =>
      handler(
        Object.assign(request, { auth: { user: { id: session.userId } } }),
        context,
      ),
}))

vi.mock("@/store/eventStream", () => ({
  subscribeToEventStream: () => () => {},
}))

vi.mock("@/services/AudioPlayerService", () => ({
  readerPlayer: () => ({ getState: () => ({ playing: false }) }),
}))

const { configureStore } = await import("@reduxjs/toolkit")
const { api } = await import("@/store/api")
const { listenerMiddleware } =
  await import("@/store/listeners/listenerMiddleware")
await import("@/store/listeners/positionSyncListeners")
const { audioPlayerReducer } = await import("@/store/slices/audioPlayerSlice")
const { preferencesReducer } = await import("@/store/slices/preferencesSlice")
const { uiSettingsReducer } = await import("@/store/slices/uiSettingsSlice")
const {
  readingSessionReducer,
  readingSessionSlice,
  selectNewerServerPosition,
} = await import("@/store/slices/readingSessionSlice")
const {
  newerServerPositionAnswered,
  readerReturnedTo,
  syncPosition,
  userRequestedTextNavigation,
} = await import("@/store/actions")

const HOUR = 3_600_000

let ctx!: TestDbContext
let bookId!: UUID
let now!: number
let posts!: number
let navigatedTo!: (number | undefined)[]
let stopWatching: (() => void) | undefined

function place(totalProgression: number) {
  return new Locator({
    href: `OEBPS/ch${Math.floor(totalProgression * 10)}.xhtml`,
    type: "application/xhtml+xml",
    locations: new LocatorLocations({
      position: Math.round(totalProgression * 100),
      progression: 0.5,
      totalProgression,
    }),
  })
}

/** Another device saves its place on the server. */
async function otherDevice(totalProgression: number, timestamp: number) {
  await upsertPosition(
    session.userId as UUID,
    bookId,
    place(totalProgression).serialize() as ReadiumLocator,
    timestamp,
  )
}

async function onServer() {
  const position = await getPosition(session.userId as UUID, bookId)
  return position?.locator.locations?.totalProgression
}

function makeStore() {
  return configureStore({
    reducer: {
      [api.reducerPath]: api.reducer,
      audioPlayer: audioPlayerReducer,
      preferences: preferencesReducer,
      uiSettings: uiSettingsReducer,
      readingSession: readingSessionReducer,
    },
    middleware: (getDefault) =>
      getDefault({ serializableCheck: false })
        .concat(api.middleware)
        .concat(listenerMiddleware.middleware),
  })
}

/** Opens the book the way the reader does: at the server's place. */
async function openBook() {
  const store = makeStore()
  stopWatching = listenerMiddleware.startListening({
    actionCreator: userRequestedTextNavigation,
    effect: (action) => {
      navigatedTo.push(action.payload.locator.locations.totalProgression)
    },
  })
  store.dispatch(
    readingSessionSlice.actions.startBook({
      book: {
        uuid: bookId,
        title: "Moby Dick",
        ebook: {},
      } as BookWithRelations,
      requestedMode: "epub",
    }),
  )
  await store
    .dispatch(api.endpoints.getPosition.initiate({ uuid: bookId }))
    .catch(() => null)
  return store
}

type Store = Awaited<ReturnType<typeof openBook>>

async function turnTo(store: Store, totalProgression: number) {
  store.dispatch(
    syncPosition({
      locator: place(totalProgression),
      timestamp: Date.now(),
      bookUuid: bookId,
    }),
  )
  await vi.advanceTimersByTimeAsync(3_000)
  await settle()
}

/** The route's database work runs on real time. */
async function settle() {
  await new Promise((resolve) => setImmediate(resolve))
  await vi.waitFor(() => {
    assert.equal(pending, 0)
  })
  await vi.advanceTimersByTimeAsync(2_500)
}

let pending = 0

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] })
  now = Date.now()
  posts = 0
  navigatedTo = []
  ctx = setupTestDb()
  session.userId = randomUUID()
  seedUser(ctx, session.userId as UUID)
  bookId = seedBooks(ctx, [
    { title: "Moby Dick", ebook: "/books/moby.epub" },
  ])[0] as UUID

  vi.stubGlobal("window", globalThis)
  // The api uses a relative base URL, which Node's Request rejects.
  const NodeRequest = globalThis.Request
  vi.stubGlobal(
    "Request",
    class extends NodeRequest {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        super(
          typeof input === "string" && input.startsWith("/")
            ? `http://localhost${input}`
            : input,
          init,
        )
      }
    },
  )
  vi.stubGlobal("fetch", async (request: Request) => {
    pending++
    try {
      if (!request.url.endsWith(`/api/v2/books/${bookId}/positions`)) {
        return new Response("{}", { status: 404 })
      }
      const context = { params: Promise.resolve({ bookId }) }
      if (request.method === "GET") {
        return await GET(new NextRequest(request.url), context)
      }
      posts++
      return await POST(
        new NextRequest(request.url, {
          method: "POST",
          body: await request.text(),
        }),
        context,
      )
    } finally {
      pending--
    }
  })
})

afterEach(() => {
  stopWatching?.()
  ctx[Symbol.dispose]()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe("a page turned in a tab that was left open", () => {
  it("is saved while nothing else moved", async () => {
    await otherDevice(0.3, now - HOUR)
    const store = await openBook()

    await turnTo(store, 0.31)
    await turnTo(store, 0.32)

    assert.equal(await onServer(), 0.32)
    assert.equal(selectNewerServerPosition(store.getState()), null)
  })

  it("is saved in a book nobody has started", async () => {
    const store = await openBook()
    await turnTo(store, 0.01)
    assert.equal(await onServer(), 0.01)
  })

  it("asks instead of replacing a newer place", async () => {
    await otherDevice(0.3, now - HOUR)
    const store = await openBook()
    await turnTo(store, 0.31)
    vi.setSystemTime(now + HOUR)
    await otherDevice(0.6, now + HOUR / 2)

    await turnTo(store, 0.32)
    await turnTo(store, 0.33)

    assert.equal(await onServer(), 0.6)
    assert.equal(
      selectNewerServerPosition(store.getState())?.locator.locations
        ?.totalProgression,
      0.6,
    )
  })

  it("goes to the newer place, and is saved from there", async () => {
    await otherDevice(0.3, now - HOUR)
    const store = await openBook()
    vi.setSystemTime(now + HOUR)
    await otherDevice(0.6, now + HOUR / 2)
    await turnTo(store, 0.31)

    store.dispatch(newerServerPositionAnswered({ goThere: true }))
    await settle()
    assert.equal(selectNewerServerPosition(store.getState()), null)
    assert.deepEqual(navigatedTo, [0.6])
    assert.equal(await onServer(), 0.6)

    await turnTo(store, 0.61)
    assert.equal(await onServer(), 0.61)
  })

  it("stays, and replaces the other place, when told to", async () => {
    await otherDevice(0.3, now - HOUR)
    const store = await openBook()
    vi.setSystemTime(now + HOUR)
    await otherDevice(0.6, now + HOUR / 2)
    await turnTo(store, 0.31)

    store.dispatch(newerServerPositionAnswered({ goThere: false }))
    await settle()

    assert.equal(await onServer(), 0.31)
    await turnTo(store, 0.32)
    assert.equal(await onServer(), 0.32)
  })

  it("asks about a book started elsewhere since it was opened", async () => {
    const store = await openBook()
    await otherDevice(0.4, now + 1)
    vi.setSystemTime(now + HOUR)

    await turnTo(store, 0.01)

    assert.equal(await onServer(), 0.4)
    assert.ok(selectNewerServerPosition(store.getState()))
  })
})

describe("coming back to the tab", () => {
  it("asks before a page is turned", async () => {
    await otherDevice(0.3, now - HOUR)
    const store = await openBook()
    await turnTo(store, 0.31)
    vi.setSystemTime(now + HOUR)
    await otherDevice(0.6, now + HOUR / 2)

    store.dispatch(readerReturnedTo())
    await settle()

    assert.ok(selectNewerServerPosition(store.getState()))
  })

  it("asks nothing when only this tab moved, or both are at one place", async () => {
    await otherDevice(0.3, now - HOUR)
    const store = await openBook()
    await turnTo(store, 0.31)
    store.dispatch(readerReturnedTo())
    await settle()
    assert.equal(selectNewerServerPosition(store.getState()), null)

    vi.setSystemTime(now + HOUR)
    await otherDevice(0.3101, now + HOUR / 2)
    store.dispatch(readerReturnedTo())
    await settle()
    assert.equal(selectNewerServerPosition(store.getState()), null)
    await turnTo(store, 0.32)
    assert.equal(await onServer(), 0.32)
  })
})

it("sends the last of several quick page turns", async () => {
  await otherDevice(0.3, now - HOUR)
  const store = await openBook()

  for (const page of [0.31, 0.32, 0.33]) {
    store.dispatch(
      syncPosition({
        locator: place(page),
        timestamp: Date.now(),
        bookUuid: bookId,
      }),
    )
    await vi.advanceTimersByTimeAsync(100)
  }
  await settle()
  await settle()

  assert.equal(await onServer(), 0.33)
  assert.equal(posts, 2)
})
