import { type Locator } from "@readium/shared"
import { v4 as uuidv4 } from "uuid"

import { isScrollingLayout } from "@/reader/helpers"
import { readerClosed, readerOpened, syncPosition } from "@/store/actions"
import { api } from "@/store/api"
import { type AppDispatch, type RootState } from "@/store/appState"
import { getNavigator } from "@/store/readerRegistry"
import {
  type OpenSession,
  type SessionDevice,
  type SessionPayload,
  READING_BREAK_MS,
  finishReading,
  openSession,
  sessionPayload,
  tick,
  turnPage,
  webReaderName,
} from "@/store/readingTime"
import { selectIsPlaying } from "@/store/slices/audioPlayerSlice"
import { selectPreference } from "@/store/slices/preferencesSlice"
import {
  selectCurrentBook,
  selectReadingMode,
} from "@/store/slices/readingSessionSlice"
import { type UUID } from "@/uuid"

import { startAppListening } from "./listenerMiddleware"

// Fork addition: reading and listening in the web reader counts in the
// reading stats. store/readingTime.ts has the rules. A session is sent every
// minute while it runs, when it ends, and when the tab goes to the back or
// closes. What can't be sent stays in this tab and is sent with the next one.

const SEND_INTERVAL_MS = 60_000
const DEVICE_ID_KEY = "storyteller:web-reader-id"
/** A browser sends at most 64 KB after its tab has closed */
const MAX_BATCH = 50
/** The player stops for a moment between two tracks */
const TRACK_CHANGE_MS = 10_000

let listening: OpenSession | null = null
/** The listening session that just stopped, in case it goes on */
let stopped: OpenSession | null = null
let reading: OpenSession | null = null
/** Another tab is in front; the reading session may go on later */
let away = false
/** The last place reported, and the book it is in */
let place: { bookUuid: UUID; at: string; progression: number | null } | null =
  null
const waiting = new Map<UUID, SessionPayload>()
let lastSentAt = 0
let sending = false
/** Time was added while the last request was on its way */
let sendAgain = false
let device: SessionDevice | null = null

/** The same id for this browser each time, so the stats show it once */
function thisDevice(): SessionDevice {
  if (device) return device
  let id: string | null = null
  try {
    id = window.localStorage.getItem(DEVICE_ID_KEY)
    if (!id) {
      id = uuidv4()
      window.localStorage.setItem(DEVICE_ID_KEY, id)
    }
  } catch {
    // Storage is blocked: this tab gets an id of its own
    id ??= uuidv4()
  }
  device = {
    id: `urn:uuid:${id}`,
    name: webReaderName(window.navigator.userAgent),
  }
  return device
}

function keep(session: OpenSession) {
  const payload = sessionPayload(session, thisDevice())
  if (payload) waiting.set(payload.uuid, payload)
}

/** True if sending the same sessions again can't help */
function isRefused(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof error.status === "number" &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408 &&
    error.status !== 429
  )
}

async function send(dispatch: AppDispatch, closing = false) {
  // A closing tab doesn't wait for an answer: the server never counts the
  // same session twice
  if (waiting.size === 0) return
  if (sending && !closing) {
    sendAgain = true
    return
  }
  const batch = [...waiting.values()].slice(0, MAX_BATCH)
  sending = true
  lastSentAt = Date.now()
  let settled = false
  try {
    await dispatch(
      api.endpoints.putReadingSessions.initiate(
        { sessions: batch },
        { track: false },
      ),
    ).unwrap()
    settled = true
  } catch (error) {
    settled = isRefused(error)
    if (settled) console.error("The server refused the reading time", error)
  } finally {
    sending = false
  }
  if (!settled) {
    sendAgain = false
    return
  }
  for (const payload of batch) {
    // Not if it grew meanwhile
    if (waiting.get(payload.uuid) === payload) waiting.delete(payload.uuid)
  }
  if (sendAgain || batch.length === MAX_BATCH) {
    sendAgain = false
    void send(dispatch)
  }
}

function sendNowAndThen(dispatch: AppDispatch, now: number) {
  if (now - lastSentAt < SEND_INTERVAL_MS) return
  lastSentAt = now
  if (listening) keep(listening)
  if (reading) keep(reading)
  void send(dispatch)
}

function progressionIn(bookUuid: UUID) {
  return place?.bookUuid === bookUuid ? place.progression : null
}

function endListening(dispatch: AppDispatch, now: number) {
  if (!listening) return
  stopped = tick(listening, now, progressionIn(listening.bookUuid))
  listening = null
  keep(stopped)
  void send(dispatch)
}

function endReading(dispatch: AppDispatch, now: number) {
  if (!reading) return
  keep(away ? reading : finishReading(reading, now))
  reading = null
  void send(dispatch)
}

/** Starts, keeps or ends the listening session to match the player */
function followPlayer(dispatch: AppDispatch, state: RootState, now: number) {
  const book = selectCurrentBook(state)
  const mode = selectReadingMode(state)
  const playing = mode !== "epub" && selectIsPlaying(state)

  if (
    listening &&
    (!playing || listening.bookUuid !== book?.uuid || listening.format !== mode)
  ) {
    endListening(dispatch, now)
  }
  if (!playing || !book) return

  const progression = progressionIn(book.uuid)
  if (listening) {
    listening = tick(listening, now, progression)
    sendNowAndThen(dispatch, now)
    return
  }
  // The page that was on screen when play was pressed
  endReading(dispatch, now)
  const pause = stopped ? now - stopped.lastTickAt : -1
  if (
    stopped?.bookUuid === book.uuid &&
    stopped.format === mode &&
    pause >= 0 &&
    pause < TRACK_CHANGE_MS
  ) {
    listening = { ...stopped, lastTickAt: now }
    return
  }
  listening = openSession({
    uuid: uuidv4() as UUID,
    bookUuid: book.uuid,
    kind: "listen",
    format: mode,
    pages: null,
    now,
    progression,
  })
  lastSentAt = now
}

/** A page of the book is on the screen, and the audio isn't turning it */
function isReading(state: RootState, bookUuid: UUID) {
  return (
    selectReadingMode(state) !== "audiobook" &&
    selectCurrentBook(state)?.uuid === bookUuid &&
    getNavigator() !== null &&
    !selectIsPlaying(state) &&
    document.visibilityState !== "hidden"
  )
}

function startReading(state: RootState, bookUuid: UUID, now: number) {
  const mode = selectReadingMode(state)
  if (mode === "audiobook") return
  const scrolls = isScrollingLayout(selectPreference(state, "layout"))
  reading = openSession({
    uuid: uuidv4() as UUID,
    bookUuid,
    kind: "read",
    format: mode === "epub" ? "ebook" : mode,
    pages: scrolls ? null : 0,
    now,
    progression: progressionIn(bookUuid),
  })
  away = false
  lastSentAt = now
}

function pageTurned(
  dispatch: AppDispatch,
  state: RootState,
  bookUuid: UUID,
  now: number,
) {
  if (!isReading(state, bookUuid)) return
  const turned =
    reading?.bookUuid === bookUuid
      ? turnPage(reading, now, progressionIn(bookUuid))
      : null
  if (turned) {
    reading = turned
    sendNowAndThen(dispatch, now)
    return
  }
  // After a long pause the old session ends where it stopped
  endReading(dispatch, now)
  startReading(state, bookUuid, now)
}

/** Remembers the place. False if it is the same one again. */
function moveTo(bookUuid: UUID, locator: Locator) {
  // A new layout, or the place the book opened at, isn't a page turn
  const { progression, totalProgression } = locator.locations
  const at = `${locator.href}#${String(progression ?? totalProgression ?? "")}`
  if (place?.bookUuid === bookUuid && place.at === at) return false
  const known =
    totalProgression !== undefined &&
    totalProgression >= 0 &&
    totalProgression <= 1
  place = { bookUuid, at, progression: known ? totalProgression : null }
  return true
}

startAppListening({
  actionCreator: syncPosition,
  effect: (action, listenerApi) => {
    const { dispatch } = listenerApi
    const { bookUuid, locator } = action.payload
    if (!moveTo(bookUuid, locator)) return
    pageTurned(dispatch, listenerApi.getState(), bookUuid, Date.now())
  },
})

startAppListening({
  actionCreator: readerOpened,
  effect: (action, listenerApi) => {
    const { dispatch } = listenerApi
    const { bookUuid, locator } = action.payload
    // The reader also loads again when a setting changes
    if (reading?.bookUuid === bookUuid) return
    moveTo(bookUuid, locator)
    pageTurned(dispatch, listenerApi.getState(), bookUuid, Date.now())
  },
})

startAppListening({
  actionCreator: readerClosed,
  effect: (_action, { dispatch }) => {
    endReading(dispatch, Date.now())
  },
})

// The player reports every part of a second, so it is the clock while it plays
startAppListening({
  predicate: (_action, state, previous) =>
    state.audioPlayer !== previous.audioPlayer ||
    state.readingSession.currentbook !== previous.readingSession.currentbook ||
    state.readingSession.mode !== previous.readingSession.mode,
  effect: (_action, listenerApi) => {
    followPlayer(listenerApi.dispatch, listenerApi.getState(), Date.now())
  },
})

/** Another tab is in front, or this one closes. The audio may go on. */
export function readerTabLeft(dispatch: AppDispatch) {
  const now = Date.now()
  if (reading && !away) {
    reading = finishReading(reading, now)
    keep(reading)
    away = true
  }
  if (listening) keep(listening)
  void send(dispatch, true)
}

/** The tab is in front again. The time away isn't reading. */
export function readerTabBack(dispatch: AppDispatch, state: RootState) {
  const now = Date.now()
  if (reading && away) {
    if (now - reading.lastTickAt < READING_BREAK_MS) {
      reading = { ...reading, lastTickAt: now }
    } else {
      const { bookUuid } = reading
      reading = null
      if (isReading(state, bookUuid)) startReading(state, bookUuid, now)
    }
    away = false
  }
  void send(dispatch)
}

/** Follows the tab to the back and to the front; the store calls it once */
export function watchReaderTab(store: {
  dispatch: AppDispatch
  getState: () => RootState
}) {
  if (typeof document === "undefined") return
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") readerTabLeft(store.dispatch)
    else readerTabBack(store.dispatch, store.getState())
  })
  window.addEventListener("pagehide", () => {
    readerTabLeft(store.dispatch)
  })
}
