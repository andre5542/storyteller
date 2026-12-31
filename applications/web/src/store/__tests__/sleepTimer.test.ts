// The sleep timer against the real player and its bridge to the store, on a
// stand-in for the browser's audio element.
import assert from "node:assert/strict"

import { afterEach, beforeEach, describe, it, vi } from "vitest"

import { sleepTimerEnd } from "@v3/_/components/reader/preferenceItems/sleepTimerEnd"

import {
  AudioPlayerService,
  READER_AUDIO_PLAYER_ID,
  readerPlayer,
} from "@/services/AudioPlayerService"
import {
  destroyAudioPlayerBridge,
  initializeAudioPlayerBridge,
} from "@/services/audioPlayerBridge"
import {
  readingSessionSlice,
  selectSleepTimer,
} from "@/store/slices/readingSessionSlice"

vi.mock("@/store/eventStream", () => ({
  subscribeToEventStream: () => () => {},
}))

const { configureStore } = await import("@reduxjs/toolkit")
const { listenerMiddleware } =
  await import("@/store/listeners/listenerMiddleware")
await import("@/store/listeners/sleepTimerListener")
const { audioPlayerReducer } = await import("@/store/slices/audioPlayerSlice")
const { readingSessionReducer } =
  await import("@/store/slices/readingSessionSlice")

const SECOND = 1_000
const MINUTE = 60 * SECOND

class FakeAudio extends EventTarget {
  id = READER_AUDIO_PLAYER_ID
  paused = true
  currentTime = 0
  duration = 36_000
  play() {
    this.paused = false
    this.dispatchEvent(new Event("play"))
    return Promise.resolve()
  }
  pause() {
    this.paused = true
    this.dispatchEvent(new Event("pause"))
  }
}

let audio!: FakeAudio
let store!: ReturnType<typeof makeStore>

function makeStore() {
  return configureStore({
    reducer: {
      audioPlayer: audioPlayerReducer,
      readingSession: readingSessionReducer,
    },
    middleware: (getDefault) =>
      getDefault({ serializableCheck: false }).concat(
        listenerMiddleware.middleware,
      ),
  })
}

/** What a press in the timer's menu does; "Off" is no minutes. */
function choose(minutes: number) {
  store.dispatch(
    readingSessionSlice.actions.sleepTimerSet({
      sleepTimer: sleepTimerEnd(minutes),
    }),
  )
}

/** Lets time pass; the audio reports its place while it plays. */
function pass(ms: number) {
  for (let i = 0; i < ms / SECOND; i++) {
    vi.advanceTimersByTime(SECOND)
    if (audio.paused) continue
    audio.currentTime += 1
    audio.dispatchEvent(new Event("timeupdate"))
  }
}

const timer = () =>
  selectSleepTimer(store.getState() as Parameters<typeof selectSleepTimer>[0])

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] })
  store = makeStore()
  audio = new FakeAudio()
  AudioPlayerService.initialize(audio as unknown as HTMLAudioElement)
  initializeAudioPlayerBridge(
    store as unknown as Parameters<typeof initializeAudioPlayerBridge>[0],
  )
  // The player outlives each test, and remembers the time of its last update.
  readerPlayer().seekTo(0)
  await readerPlayer().play()
  pass(2 * SECOND)
})

afterEach(() => {
  destroyAudioPlayerBridge()
  vi.useRealTimers()
})

describe("the sleep timer", () => {
  it("pauses the audio when it runs out", () => {
    choose(5)
    pass(5 * MINUTE - 2 * SECOND)
    assert.equal(audio.paused, false)

    pass(4 * SECOND)
    assert.equal(audio.paused, true)
    assert.equal(timer(), null)
  })

  it("lets the audio go on when it is turned off", () => {
    choose(5)
    pass(MINUTE)
    choose(0)
    assert.equal(timer(), null)

    pass(10 * MINUTE)
    assert.equal(audio.paused, false)
  })

  it("does not stop the audio played after it ran out during a pause", async () => {
    choose(5)
    pass(MINUTE)
    readerPlayer().pause()
    pass(30 * MINUTE)

    await readerPlayer().play()
    assert.equal(timer(), null)
    pass(MINUTE)
    assert.equal(audio.paused, false)
  })

  it("still counts after a pause that ended in time", async () => {
    choose(5)
    pass(MINUTE)
    readerPlayer().pause()
    pass(MINUTE)

    await readerPlayer().play()
    pass(4 * MINUTE)
    assert.equal(audio.paused, true)
  })

  it("pauses when it runs out between two tracks", async () => {
    choose(5)
    pass(5 * MINUTE - SECOND)
    audio.pause()
    pass(3 * SECOND)

    await readerPlayer().play()
    pass(2 * SECOND)
    assert.equal(audio.paused, true)
    assert.equal(timer(), null)
  })
})
