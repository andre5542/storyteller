import assert from "node:assert/strict"

import { configureStore } from "@reduxjs/toolkit"
import { beforeEach, test, vi } from "vitest"

import { type StorytellerTrack } from "@/modules/readium/src/Readium.types"

/**
 * Drives the real slice and the real "Back to 3:12:40" listener against a
 * fake player, from the seek to the position that gets saved.
 */
const { fake } = vi.hoisted(() => ({
  fake: {
    seeks: [] as unknown[][],
    saved: [] as {
      locator: { href: string; locations: { fragments: string[] } }
      timestamp: number
      cause: string
    }[],
  },
}))

vi.mock("@/logger", () => ({
  logger: { info: vi.fn(), debug: vi.fn(), error: vi.fn(), warn: vi.fn() },
}))
vi.mock("@/database/books", () => ({}))
vi.mock("@/modules/readium", async () => ({
  ...(await vi.importActual<object>("@/modules/readium/audiobook")),
  getClip: async () => null,
  getFragment: async (_: string, href: string, position: number) => ({
    locator: { href, locations: { fragments: [`sentence-at-${position}`] } },
  }),
  Storyteller: {
    seekTo: async (...args: unknown[]) => {
      fake.seeks.push(args)
    },
    skip: async () => {},
    getTracks: async () => TRACKS,
  },
}))
vi.mock("./listeners/positionSyncListener", () => ({
  requestPositionSync: async () => {},
}))
vi.mock("./listeners/listenerMiddleware", async () => {
  const { createListenerMiddleware } = await import("@reduxjs/toolkit")
  const listenerMiddleware = createListenerMiddleware()
  return {
    listenerMiddleware,
    startAppListening: listenerMiddleware.startListening,
  }
})
vi.mock("@/store/localApi", () => {
  const never = Object.assign(() => false, { match: () => false })
  return {
    localApi: {
      endpoints: {
        deleteBook: { matchFulfilled: never },
        getBook: { initiate: () => () => ({ unwrap: async () => null }) },
        updatePosition: {
          initiate: (position: (typeof fake.saved)[number]) => () => {
            fake.saved.push(position)
            return { unwrap: async () => null }
          },
        },
      },
    },
  }
})

const { listenerMiddleware } = await import("./listeners/listenerMiddleware")
await import("./listeners/syncListeners")
const actions = await import("./actions")
const { bookshelfSlice } = await import("./slices/bookshelfSlice")
const { getReturnToPosition, getSeekReturn } =
  await import("./selectors/bookshelfSelectors")
const { SAME_JUMP_MS, previousTrackPlace } = await import("./seekReturn")

const HOUR = 3600
const BOOK = "00000000-0000-0000-0000-000000000001" as const
const TRACKS = [4 * HOUR, 2 * HOUR, HOUR].map(
  (duration, i) =>
    ({
      bookUuid: BOOK,
      relativeUri: `track-${i}.mp3`,
      title: `Part ${i + 1}`,
      duration,
    }) as StorytellerTrack,
)
/** 3:12:40 */
const HERE = 3 * HOUR + 12 * 60 + 40
const NOW = 1_000_000

function openPlayer({
  format = "audiobook" as "audiobook" | "readaloud",
  index = 0,
} = {}) {
  const store = configureStore({
    reducer: { bookshelf: bookshelfSlice.reducer },
    middleware: (getDefault) =>
      getDefault().prepend(listenerMiddleware.middleware),
  })
  const slice = bookshelfSlice.actions
  store.dispatch(slice.bookOpened({ bookUuid: BOOK, format }))
  store.dispatch(slice.playerQueued({ tracks: TRACKS }))
  store.dispatch(
    slice.audioTrackChanged({ track: TRACKS[index]!, position: HERE, index }),
  )
  type State = Parameters<typeof getSeekReturn>[0]
  return {
    ...store,
    slice,
    offer: () => getSeekReturn(store.getState() as State, BOOK),
    syncReturn: () => getReturnToPosition(store.getState() as State, BOOK),
    seek: (progress: number, timestamp: number) =>
      store.dispatch(actions.playerPositionSeeked({ progress, timestamp })),
  }
}

beforeEach(() => {
  fake.seeks = []
  fake.saved = []
})

void test("a drag offers the place from before its first step", () => {
  const player = openPlayer()
  for (let step = 1; step <= 20; step++) {
    player.seek(HERE - step * 300, NOW + step * 50)
    // The player reports where the drag has taken it so far
    player.dispatch(
      player.slice.audioPositionChanged({ position: HERE - step * 300 }),
    )
  }
  assert.deepEqual(player.offer()?.from, { trackIndex: 0, position: HERE })
  assert.equal(player.offer()?.at, NOW + 1000)
})

void test("a jump of a minute or less is not offered", () => {
  const player = openPlayer()
  player.seek(HERE + 60, NOW)
  assert.equal(player.offer(), null)
  player.seek(HERE + 61, NOW + 50)
  assert.notEqual(player.offer(), null)
  // Dragged back by hand
  player.seek(HERE - 20, NOW + 100)
  assert.equal(player.offer(), null)
})

void test("a later jump starts from where the first one ended", () => {
  const player = openPlayer()
  player.seek(100, NOW)
  // Paused: the player says nothing about the new position
  player.seek(2 * HOUR, NOW + SAME_JUMP_MS)
  assert.deepEqual(player.offer()?.from, { trackIndex: 0, position: 100 })
})

void test("chapter buttons: far is offered, the end of a chapter is not", () => {
  const next = { trackIndex: 1, position: 0 }
  const player = openPlayer()
  player.dispatch(actions.playerChapterJumped({ to: next, timestamp: NOW }))
  assert.deepEqual(player.offer()?.from, { trackIndex: 0, position: HERE })

  const atEnd = openPlayer()
  atEnd.dispatch(atEnd.slice.audioPositionChanged({ position: 4 * HOUR - 30 }))
  atEnd.dispatch(actions.playerChapterJumped({ to: next, timestamp: NOW }))
  assert.equal(atEnd.offer(), null)
})

void test("previous: Android starts the track again, iOS leaves it", () => {
  const current = { trackIndex: 1, position: 500 }
  const start = (trackIndex: number) => ({ trackIndex, position: 0 })
  assert.deepEqual(previousTrackPlace(current, true), start(1))
  assert.deepEqual(previousTrackPlace(current, false), start(0))
  assert.deepEqual(
    previousTrackPlace({ trackIndex: 1, position: 2 }, true),
    start(0),
  )
  assert.deepEqual(
    previousTrackPlace({ trackIndex: 0, position: 2 }, true),
    start(0),
  )
})

void test("listening on, or the skip buttons, offer nothing", () => {
  const player = openPlayer()
  player.dispatch(player.slice.audioPositionChanged({ position: HERE + 300 }))
  assert.equal(player.offer(), null)
})

void test("a sync's way back and a seek's don't replace each other", () => {
  const player = openPlayer()
  const before = { href: "track-0.mp3", type: "audio/mpeg" }
  player.dispatch(
    actions.serverPositionUpdated({
      bookUuid: BOOK,
      locator: { href: "track-1.mp3", type: "audio/mpeg" },
      timestamp: NOW,
      previousLocator: before,
      movedAt: NOW,
    }),
  )
  player.seek(100, NOW + 5000)
  assert.equal(player.syncReturn()?.source, "sync")
  assert.deepEqual(player.syncReturn()?.locator, before)

  player.dispatch(actions.clearReturnPosition({ bookUuid: BOOK }))
  assert.notEqual(player.offer(), null)
})

void test("nothing is offered once the book was moved some other way", () => {
  const format = "audiobook"
  const locator = { href: "track-1.mp3", type: "audio/mpeg" }
  const moves = [
    actions.navItemPressed({
      bookUuid: BOOK,
      format,
      locator,
      timestamp: NOW,
    }),
    actions.bookmarkPressed({
      bookUuid: BOOK,
      format,
      locator,
      timestamp: NOW,
    }),
    actions.returnToPreviousPosition({
      bookUuid: BOOK,
      format,
      timestamp: NOW,
    }),
    actions.seekReturnDismissed(),
    bookshelfSlice.actions.miniPlayerWidgetSwiped(),
  ]
  for (const move of moves) {
    const player = openPlayer()
    player.seek(100, NOW)
    assert.notEqual(player.offer(), null)
    player.dispatch(move)
    assert.equal(player.offer(), null, move.type)
  }
})

void test("going back seeks there and saves that place as the newest", async () => {
  const player = openPlayer({ index: 1 })
  player.seek(100, NOW)
  const pressedAt = Date.now()
  player.dispatch(actions.seekReturnPressed())
  assert.equal(player.offer(), null)

  await vi.waitFor(() => assert.equal(fake.saved.length, 1))
  assert.deepEqual(fake.seeks, [["track-1.mp3", HERE, true]])
  const [saved] = fake.saved
  assert.equal(saved?.locator.href, "track-1.mp3")
  assert.deepEqual(saved?.locator.locations.fragments, [`t=${HERE}`])
  assert.equal(saved?.cause, "return")
  // Newer than what the jump itself may have sent to the server
  assert.ok(saved!.timestamp >= pressedAt)
  assert.equal(player.getState().bookshelf.position, HERE)
})

void test("going back in a readaloud saves the sentence", async () => {
  const player = openPlayer({ format: "readaloud" })
  player.dispatch(
    actions.playerChapterJumped({
      to: { trackIndex: 1, position: 0 },
      timestamp: NOW,
    }),
  )
  player.dispatch(
    player.slice.audioTrackChanged({
      track: TRACKS[1]!,
      position: 0,
      index: 1,
    }),
  )
  player.dispatch(actions.seekReturnPressed())

  await vi.waitFor(() => assert.equal(fake.saved.length, 1))
  assert.deepEqual(fake.seeks, [["track-0.mp3", HERE, true]])
  assert.deepEqual(fake.saved[0]?.locator.locations.fragments, [
    `sentence-at-${HERE}`,
  ])
  // The player says so itself when the track changes
  assert.equal(player.getState().bookshelf.currentTrackIndex, 1)
})
