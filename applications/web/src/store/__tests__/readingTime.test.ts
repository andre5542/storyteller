// Reading and listening in the web reader, from the store's actions to what is
// sent to the server.
import assert from "node:assert/strict"

import type { EpubNavigator } from "@readium/navigator"
import type { Locator } from "@readium/shared"
import { afterEach, beforeEach, describe, it, vi } from "vitest"

import type { BookWithRelations } from "@/database/books"
import type { SessionPayload } from "@/store/readingTime"
import type { UUID } from "@/uuid"

vi.mock("@/store/eventStream", () => ({
  subscribeToEventStream: () => () => {},
}))

const { configureStore } = await import("@reduxjs/toolkit")
const { api } = await import("@/store/api")
const { listenerMiddleware } =
  await import("@/store/listeners/listenerMiddleware")
const { readerTabBack, readerTabLeft } =
  await import("@/store/listeners/readingTimeListeners")
const { webReaderName } = await import("@/store/readingTime")
const { registerNavigator } = await import("@/store/readerRegistry")
const { audioPlayerReducer, audioPlayerSlice } =
  await import("@/store/slices/audioPlayerSlice")
const { preferencesReducer } = await import("@/store/slices/preferencesSlice")
const { uiSettingsReducer } = await import("@/store/slices/uiSettingsSlice")
const { readingSessionReducer, readingSessionSlice } =
  await import("@/store/slices/readingSessionSlice")
const { readerClosed, readerOpened, syncPosition } =
  await import("@/store/actions")

const SECOND = 1_000
const MINUTE = 60 * SECOND
const BOOK = "00000000-0000-4000-8000-000000000001" as UUID
const OTHER = "00000000-0000-4000-8000-000000000002" as UUID

let sent!: SessionPayload[][]
let answer!: () => Promise<Response>
let tab!: { visibilityState: string }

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
let store!: ReturnType<typeof makeStore>

function place(totalProgression: number) {
  return {
    href: "text/ch1.xhtml",
    locations: { progression: totalProgression, totalProgression },
  } as Locator
}

function startBook(mode: "epub" | "readaloud" | "audiobook", uuid = BOOK) {
  store.dispatch(
    readingSessionSlice.actions.startBook({
      book: {
        uuid,
        title: "Moby Dick",
        ...(mode === "readaloud"
          ? { readaloud: { status: "ALIGNED" } }
          : { ebook: {}, audiobook: {} }),
      } as unknown as BookWithRelations,
      requestedMode: mode,
    }),
  )
}

/** The reader with a page on the screen */
function openReader(mode: "epub" | "readaloud", at: number, uuid = BOOK) {
  startBook(mode, uuid)
  registerNavigator({} as EpubNavigator)
  store.dispatch(readerOpened({ bookUuid: uuid, locator: place(at) }))
}

function closeReader() {
  registerNavigator(null)
  store.dispatch(readerClosed())
}

function turnTo(at: number, uuid = BOOK) {
  store.dispatch(
    syncPosition({
      bookUuid: uuid,
      locator: place(at),
      timestamp: Date.now(),
      noServer: true,
    }),
  )
}

function setPlaying(playing: boolean) {
  store.dispatch(audioPlayerSlice.actions.setState({ playing }))
}

/** The audio plays for a while, and the player says so every second */
function listenFor(ms: number) {
  for (let i = 0; i < ms / SECOND; i++) {
    vi.advanceTimersByTime(SECOND)
    store.dispatch(
      audioPlayerSlice.actions.setState({ currentTime: Date.now() }),
    )
  }
}

async function settle() {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

/** Each session as the server ends up with it: the last one sent wins */
async function sessions() {
  await settle()
  const byId = new Map(sent.flat().map((session) => [session.uuid, session]))
  return [...byId.values()]
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "Date"],
    now: new Date("2026-05-01T20:00:00Z"),
  })
  sent = []
  answer = () => Promise.resolve(new Response("{}", { status: 200 }))
  tab = { visibilityState: "visible" }
  const kept = new Map<string, string>()
  vi.stubGlobal("document", tab)
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => kept.set(key, value),
    },
    navigator: { userAgent: "Mozilla/5.0 Gecko/20100101 Firefox/140.0" },
    setTimeout: globalThis.setTimeout,
  })
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    assert.equal(url, "/api/v3/stats/sessions")
    assert.equal(init.method, "PUT")
    assert.equal(init.keepalive, true)
    sent.push(
      (JSON.parse(init.body as string) as { sessions: SessionPayload[] })
        .sessions,
    )
    return answer()
  })
  store = makeStore()
})

afterEach(async () => {
  setPlaying(false)
  closeReader()
  store.dispatch(readingSessionSlice.actions.closeBook())
  answer = () => Promise.resolve(new Response("{}", { status: 200 }))
  readerTabLeft(store.dispatch)
  await settle()
  vi.advanceTimersByTime(60 * MINUTE)
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe("reading in the web reader", () => {
  it("counts the pages, the first and the last one too", async () => {
    openReader("epub", 0.1)
    for (const at of [0.11, 0.12, 0.13]) {
      vi.advanceTimersByTime(40 * SECOND)
      turnTo(at)
    }
    vi.advanceTimersByTime(20 * SECOND)
    closeReader()

    const [session, ...rest] = await sessions()
    assert.deepEqual(rest, [])
    assert.equal(session?.book, BOOK)
    assert.equal(session.kind, "read")
    assert.equal(session.format, "ebook")
    assert.equal(session.seconds, 140)
    assert.equal(session.pages, 3)
    assert.equal(session.startProgression, 0.1)
    assert.equal(session.endProgression, 0.13)
    assert.equal(session.started, "2026-05-01T20:00:00.000Z")
    assert.equal(session.ended, "2026-05-01T20:02:20.000Z")
    assert.match(session.device.id, /^urn:uuid:[0-9a-f-]{36}$/)
    assert.equal(session.device.name, "Web reader (Firefox)")
  })

  it("adds two minutes at most for a page left open", async () => {
    openReader("epub", 0.1)
    vi.advanceTimersByTime(9 * MINUTE)
    turnTo(0.11)
    closeReader()
    assert.equal((await sessions())[0]?.seconds, 120)
  })

  it("starts a new session after a pause of ten minutes", async () => {
    openReader("epub", 0.1)
    vi.advanceTimersByTime(MINUTE)
    turnTo(0.11)
    vi.advanceTimersByTime(30 * MINUTE)
    turnTo(0.12)
    vi.advanceTimersByTime(MINUTE)
    turnTo(0.13)
    closeReader()
    assert.deepEqual(
      (await sessions()).map((s) => [s.seconds, s.startProgression]),
      [
        [60, 0.1],
        [60, 0.12],
      ],
    )
  })

  it("does not count the time in another tab", async () => {
    openReader("epub", 0.1)
    vi.advanceTimersByTime(MINUTE)
    tab.visibilityState = "hidden"
    readerTabLeft(store.dispatch)
    // Sent at once: the browser may close the tab
    assert.equal((await sessions())[0]?.seconds, 60)

    vi.advanceTimersByTime(5 * MINUTE)
    readerTabLeft(store.dispatch)
    tab.visibilityState = "visible"
    readerTabBack(store.dispatch, store.getState())
    vi.advanceTimersByTime(MINUTE)
    turnTo(0.11)
    closeReader()

    const all = await sessions()
    assert.equal(all.length, 1)
    assert.equal(all[0]?.seconds, 120)
  })

  it("does not count a glance, or the same place again", async () => {
    openReader("epub", 0.1)
    vi.advanceTimersByTime(20 * SECOND)
    closeReader()
    assert.deepEqual(await sessions(), [])

    openReader("epub", 0.1)
    vi.advanceTimersByTime(MINUTE)
    turnTo(0.1)
    turnTo(0.11)
    closeReader()
    assert.equal((await sessions())[0]?.pages, 1)
  })

  it("keeps the time of two books apart", async () => {
    openReader("epub", 0.1)
    vi.advanceTimersByTime(MINUTE)
    openReader("epub", 0.5, OTHER)
    vi.advanceTimersByTime(MINUTE)
    turnTo(0.51, OTHER)
    closeReader()
    assert.deepEqual(
      (await sessions()).map((s) => [s.book, s.seconds]),
      [
        [BOOK, 60],
        [OTHER, 60],
      ],
    )
  })
})

describe("listening in the web reader", () => {
  it("counts from play to pause, also with another tab in front", async () => {
    startBook("audiobook")
    turnTo(0.2)
    setPlaying(true)
    listenFor(2 * MINUTE)
    tab.visibilityState = "hidden"
    readerTabLeft(store.dispatch)
    listenFor(MINUTE)
    turnTo(0.22)
    setPlaying(false)

    const all = await sessions()
    assert.equal(all.length, 1)
    assert.equal(all[0]?.kind, "listen")
    assert.equal(all[0].format, "audiobook")
    assert.equal(all[0].seconds, 180)
    assert.equal(all[0].pages, undefined)
    assert.equal(all[0].startProgression, 0.2)
    assert.equal(all[0].endProgression, 0.22)
  })

  it("goes on in the same session with the next track", async () => {
    startBook("audiobook")
    turnTo(0.2)
    setPlaying(true)
    listenFor(20 * SECOND)
    setPlaying(false)
    vi.advanceTimersByTime(2 * SECOND)
    setPlaying(true)
    listenFor(20 * SECOND)
    setPlaying(false)
    const all = await sessions()
    assert.equal(all.length, 1)
    assert.equal(all[0]?.seconds, 40)
  })

  it("does not count a page twice while the audio turns it", async () => {
    openReader("readaloud", 0.1)
    vi.advanceTimersByTime(40 * SECOND)
    setPlaying(true)
    listenFor(MINUTE)
    turnTo(0.11)
    listenFor(MINUTE)
    turnTo(0.12)
    setPlaying(false)
    vi.advanceTimersByTime(5 * SECOND)
    turnTo(0.13)
    vi.advanceTimersByTime(MINUTE)
    turnTo(0.14)
    closeReader()
    assert.deepEqual(
      (await sessions()).map((s) => [s.kind, s.format, s.seconds]),
      [
        ["read", "readaloud", 40],
        ["listen", "readaloud", 120],
        ["read", "readaloud", 60],
      ],
    )
  })
})

describe("sending the time", () => {
  it("sends a long session every minute, so a crash loses little", async () => {
    startBook("audiobook")
    setPlaying(true)
    for (let i = 0; i < 5; i++) {
      listenFor(MINUTE)
      await settle()
    }
    assert.equal(sent.length, 5)
    assert.equal(sent.at(-1)?.[0]?.seconds, 300)
    assert.equal((await sessions()).length, 1)
  })

  it("keeps what could not be sent, and sends it later", async () => {
    answer = () => Promise.reject(new TypeError("no network"))
    openReader("epub", 0.1)
    vi.advanceTimersByTime(MINUTE)
    closeReader()
    await settle()
    assert.equal(sent.length, 1)

    answer = () => Promise.resolve(new Response("{}", { status: 200 }))
    readerTabBack(store.dispatch, store.getState())
    await settle()
    assert.deepEqual(sent[1], sent[0])

    readerTabBack(store.dispatch, store.getState())
    await settle()
    assert.equal(sent.length, 2)
  })

  it("gives up on what the server refuses", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    answer = () => Promise.resolve(new Response(null, { status: 403 }))
    openReader("epub", 0.1)
    vi.advanceTimersByTime(MINUTE)
    closeReader()
    await settle()
    readerTabBack(store.dispatch, store.getState())
    await settle()
    assert.equal(sent.length, 1)
  })
})

describe("the name of this device", () => {
  it("has the browser", () => {
    const chrome = "Mozilla/5.0 AppleWebKit/537.36 Chrome/140.0 Safari/537.36"
    assert.equal(webReaderName(chrome), "Web reader (Chrome)")
    assert.equal(
      webReaderName(chrome.replace("Chrome/", "HeadlessChrome/")),
      "Web reader (Chrome)",
    )
    assert.equal(webReaderName(`${chrome} Edg/140.0`), "Web reader (Edge)")
    assert.equal(
      webReaderName("Mozilla/5.0 AppleWebKit/605 Version/18.0 Safari/605"),
      "Web reader (Safari)",
    )
    assert.equal(webReaderName("curl/8"), "Web reader")
  })
})
