import assert from "node:assert"

import { configureStore } from "@reduxjs/toolkit"
import { afterEach, beforeEach, describe, it, vi } from "vitest"

import { type BookEvent } from "@/events"
import { type UUID } from "@/uuid"

const bookListeners = new Set<(event: BookEvent) => void>()

vi.mock("@/store/eventStream", () => ({
  subscribeToEventStream: (
    channel: string,
    listener: (event: BookEvent) => void,
  ) => {
    if (channel === "book") bookListeners.add(listener)
    return () => bookListeners.delete(listener)
  },
}))

const { api } = await import("@/store/api")

function emitBook(type: "bookCreated" | "bookDeleted") {
  const event = {
    type,
    bookUuid: "00000000-0000-0000-0000-000000000001" as UUID,
    payload: undefined,
  } as unknown as BookEvent
  for (const listener of bookListeners) listener(event)
}

function makeStore() {
  return configureStore({
    reducer: { [api.reducerPath]: api.reducer },
    middleware: (getDefault) =>
      getDefault({ serializableCheck: false }).concat(api.middleware),
  })
}

describe("sidebar library counts", () => {
  let books = 1000
  let countRequests = 0

  beforeEach(() => {
    books = 1000
    countRequests = 0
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
    vi.stubGlobal(
      "fetch",
      vi.fn((input: Request | string) => {
        const url = typeof input === "string" ? input : input.url
        if (url.endsWith("/api/v2/library/counts")) {
          countRequests++
          return Promise.resolve(
            new Response(
              JSON.stringify({
                books,
                collections: {},
                shelves: {},
                shelfIssues: {},
              }),
              { headers: { "Content-Type": "application/json" } },
            ),
          )
        }
        return Promise.resolve(new Response("{}", { status: 404 }))
      }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("refetches when a book is added, even if no book list was ever opened", async () => {
    const store = makeStore()
    // Only the sidebar's counts query is subscribed, as on the home page.
    const sub = store.dispatch(api.endpoints.getLibraryCounts.initiate())
    await sub

    assert.strictEqual(
      api.endpoints.getLibraryCounts.select()(store.getState()).data?.books,
      1000,
    )

    books = 1009
    emitBook("bookCreated")

    await vi.waitFor(
      () => {
        assert.strictEqual(
          api.endpoints.getLibraryCounts.select()(store.getState()).data?.books,
          1009,
        )
      },
      { timeout: 3000 },
    )
    assert.strictEqual(countRequests, 2)

    sub.unsubscribe()
  })
})
