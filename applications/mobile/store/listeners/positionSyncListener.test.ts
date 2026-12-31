import assert from "node:assert/strict"
import { beforeEach, test, vi } from "vitest"

/**
 * Drives "Sync now" against a fake server that only has the position
 * endpoints every Storyteller server has (GET and POST
 * /books/:uuid/positions, 404 when there's no position, 409 when the posted
 * one is older), i.e. a server that hasn't been updated with this app.
 */
const { fake, alert } = vi.hoisted(() => {
  type Locator = {
    href: string
    type: string
    locations: { totalProgression: number }
  }
  type Pos = { locator: Locator; timestamp: number }
  const fake = {
    local: null as Pos | null,
    server: null as Pos | null,
    serverDown: false as false | "network" | "500",
    linked: true,
    playingBook: null as string | null,
    sent: 0,
    actions: [] as { type: string; payload?: unknown }[],
    positionSyncPreference: { forward: "prompt", backward: "prompt" } as {
      forward: string
      backward: string
    } | null,
    appState: "active" as "active" | "background",
    dirtyStatuses: [] as { bookUuid: string; name: string }[],
    statusPuts: [] as (string | null)[],
    serverRefusesNoStatus: false,
    cleanedStatuses: [] as string[],
    databaseFailures: 0,
    listeners: [] as {
      effect: (action: unknown, listenerApi: unknown) => Promise<void>
    }[],
  }
  const alert = vi.fn()
  return { fake, alert }
})

vi.mock("react-native", () => ({
  Alert: { alert },
  AppState: {
    get currentState() {
      return fake.appState
    },
    addEventListener: vi.fn(),
  },
}))
vi.mock("@/logger", () => ({
  logger: { info: vi.fn(), debug: vi.fn(), error: vi.fn(), warn: vi.fn() },
}))
vi.mock("@/modules/readium", () => ({
  areLocatorsEqual: (
    a: { href: string; locations?: { totalProgression?: number } },
    b: { href: string; locations?: { totalProgression?: number } },
  ) =>
    a.href === b.href &&
    a.locations?.totalProgression === b.locations?.totalProgression,
}))
vi.mock("./listenerMiddleware", () => ({
  startAppListening: (listener: (typeof fake.listeners)[number]) => {
    fake.listeners.push(listener)
  },
}))
vi.mock("@/database/books", () => ({
  getBook: async () => ({
    uuid: "book",
    title: "Revelation Space",
    serverUuid: "server",
  }),
}))
vi.mock("@/database/statuses", () => ({
  getDirtyStatuses: async () => fake.dirtyStatuses,
  isNoStatus: (status: { name: string } | null | undefined) =>
    status?.name === "None",
  setBookStatusClean: async (bookUuid: string) => {
    fake.cleanedStatuses.push(bookUuid)
  },
}))
vi.mock("@/database/preferences", () => ({
  getPreference: async () => {
    // Before the preference row exists, reading it throws
    if (!fake.positionSyncPreference) throw new Error("no result")
    return fake.positionSyncPreference
  },
}))
vi.mock("@/database/positions", () => ({
  getBookPosition: async () => fake.local,
  getDownloadedPositions: async () => {
    // Before the first migration has run, the table isn't there
    if (fake.databaseFailures > 0) {
      fake.databaseFailures--
      throw new Error("no such table: position")
    }
    return fake.local && fake.linked
      ? [{ bookUuid: "book", serverUuid: "server", ...fake.local }]
      : []
  },
}))
vi.mock("@/store/selectors/bookshelfSelectors", () => ({
  getIsPlaying: () => false,
  getCurrentlyPlayingBookUuid: () => fake.playingBook,
}))
vi.mock("@/store/placeFormat", () => ({
  getPlaceFormat: async () => "readaloud",
}))
vi.mock("@/store/slices/bookshelfSlice", () => ({
  bookshelfSlice: { actions: { isPlayingChanged: { type: "isPlaying" } } },
}))
vi.mock("@/store/localApi", () => ({
  localApi: {
    endpoints: {
      updateStatus: { matchFulfilled: () => false },
      getBook: {
        initiate: () => () => ({
          unwrap: async () => ({
            uuid: "book",
            serverUuid: fake.linked ? "server" : null,
            position: fake.local,
          }),
        }),
      },
      updatePosition: {
        initiate:
          (arg: { locator: unknown; timestamp: number; cause: string }) =>
          () => ({
            unwrap: async () => {
              fake.local = arg as typeof fake.local
              fake.actions.push({ type: `local/${arg.cause}`, payload: arg })
              return null
            },
          }),
      },
    },
  },
}))
vi.mock("@/store/serverApi", () => {
  const failure = () =>
    fake.serverDown === "network"
      ? { status: "FETCH_ERROR", error: "Network request failed" }
      : { status: 500, data: null }
  return {
    serverApi: {
      endpoints: {
        listStatuses: {
          initiate: () => () => ({
            unwrap: async () => [
              { uuid: "server-to-read", name: "To read" },
              { uuid: "server-reading", name: "Reading" },
            ],
          }),
        },
        updateStatus: {
          initiate: (arg: { statusUuid: string | null }) => () => ({
            unwrap: async () => {
              if (fake.serverDown) throw failure()
              // Servers before v3 can't store a book without a status
              if (arg.statusUuid === null && fake.serverRefusesNoStatus) {
                throw { status: 500, data: null }
              }
              fake.statusPuts.push(arg.statusUuid)
              return null
            },
          }),
        },
        getPosition: {
          initiate: () => () => ({
            unwrap: async () => {
              if (fake.serverDown) throw failure()
              if (!fake.server) throw { status: 404, data: null }
              return { ...fake.server }
            },
          }),
        },
        updatePosition: {
          initiate:
            (arg: {
              locator: NonNullable<typeof fake.server>["locator"]
              timestamp: number
            }) =>
            () => ({
              unwrap: async () => {
                fake.sent++
                if (fake.serverDown) throw failure()
                if (fake.server && fake.server.timestamp >= arg.timestamp) {
                  throw { status: 409, data: null }
                }
                fake.server = {
                  locator: arg.locator,
                  timestamp: arg.timestamp,
                }
                return null
              },
            }),
        },
      },
    },
  }
})

import {
  forgetPositionChecks,
  readerOpened,
  requestPositionSync,
  syncBookNow,
} from "./positionSyncListener"
import { type UUID } from "@/uuid"

const BOOK = "book" as UUID
const at = (totalProgression: number) => ({
  href: "ch1.xhtml",
  type: "application/xhtml+xml",
  locations: { totalProgression },
})

function dispatch(action: unknown): unknown {
  if (typeof action === "function") return action(dispatch, () => ({}))
  fake.actions.push(action as { type: string })
  return action
}

const statuses = () =>
  fake.actions
    .filter((a) => a.type === "syncStatus/bookSyncChecked")
    .map((a) => (a.payload as { state: string }).state)

beforeEach(() => {
  fake.local = null
  fake.server = null
  fake.serverDown = false
  fake.linked = true
  fake.playingBook = null
  fake.sent = 0
  fake.actions = []
  fake.positionSyncPreference = { forward: "prompt", backward: "prompt" }
  fake.appState = "active"
  fake.dirtyStatuses = []
  fake.statusPuts = []
  fake.serverRefusesNoStatus = false
  fake.cleanedStatuses = []
  fake.databaseFailures = 0
  alert.mockReset()
  forgetPositionChecks()
})

/** Sends one place, then syncs again after `later` milliseconds. */
async function sentAgainAfter(later: number, meanwhile: () => void = () => {}) {
  const sent = () => fake.sent
  vi.useFakeTimers({ toFake: ["Date"] })
  try {
    fake.local = { locator: at(0.3), timestamp: 1000 }
    await requestPositionSync(dispatch as never)
    assert.equal(sent(), 1)
    meanwhile()
    vi.setSystemTime(Date.now() + later)
    await requestPositionSync(dispatch as never)
    return sent() === 2
  } finally {
    vi.useRealTimers()
  }
}

test("the same place is not sent again every few seconds", async () => {
  assert.equal(await sentAgainAfter(3_000), false)
})

test("the same place is checked again after a few minutes", async () => {
  assert.equal(await sentAgainAfter(3 * 60_000), true)
})

test("a new place is sent right away", async () => {
  const turnedPage = () => {
    fake.local = { locator: at(0.31), timestamp: 2000 }
  }
  assert.equal(await sentAgainAfter(3_000, turnedPage), true)
  assert.equal(fake.server?.locator.locations.totalProgression, 0.31)
})

test("the loaded book is always checked", async () => {
  const loaded = () => {
    fake.playingBook = "book"
  }
  assert.equal(await sentAgainAfter(3_000, loaded), true)
})

test("the open book is always checked, and hears that a Kindle moved", async () => {
  fake.positionSyncPreference = null // the default follows it silently
  fake.local = { locator: at(0.2), timestamp: 1000 }
  await requestPositionSync(dispatch as never)
  fake.server = { locator: at(0.6), timestamp: 2000 }

  const close = readerOpened(dispatch as never, BOOK)
  await vi.waitFor(() => {
    assert.ok(fake.actions.some((a) => a.type === "serverPositionUpdated"))
  })
  close()
})

test("a place that didn't reach the server is sent again", async () => {
  fake.local = { locator: at(0.3), timestamp: 1000 }
  fake.serverDown = "network"
  await requestPositionSync(dispatch as never)
  fake.serverDown = false
  await requestPositionSync(dispatch as never)
  assert.equal(fake.server?.locator.locations.totalProgression, 0.3)
})

test("keeps syncing every few seconds after a failure at startup", async () => {
  fake.databaseFailures = 1
  fake.local = { locator: at(0.3), timestamp: 100 }
  // The first listener in the file is the one that starts the loop
  const { effect } = fake.listeners[0]!

  let rounds = 0
  const stopped = new Error("stopped")
  const delay = async () => {
    if (++rounds === 2) throw stopped
  }
  await effect(
    { type: "start" },
    {
      dispatch,
      unsubscribe: () => {},
      fork: (task: (api: unknown) => Promise<void>) => ({
        result: task({ delay }).catch((e: unknown) => {
          assert.equal(e, stopped)
        }),
      }),
    },
  )

  assert.equal(fake.server?.locator.locations.totalProgression, 0.3)
})

test("a status change is sent as the server's status", async () => {
  fake.dirtyStatuses = [{ bookUuid: "book", name: "Reading" }]

  await requestPositionSync(dispatch as never)

  assert.deepEqual(fake.statusPuts, ["server-reading"])
  assert.deepEqual(fake.cleanedStatuses, ["book"])
})

test("None is sent as no status", async () => {
  fake.dirtyStatuses = [{ bookUuid: "book", name: "None" }]

  await requestPositionSync(dispatch as never)

  assert.deepEqual(fake.statusPuts, [null])
  assert.deepEqual(fake.cleanedStatuses, ["book"])
})

test("None on an older server: stops retrying once the server refuses", async () => {
  fake.dirtyStatuses = [{ bookUuid: "book", name: "None" }]
  fake.serverRefusesNoStatus = true

  await requestPositionSync(dispatch as never)

  assert.deepEqual(fake.statusPuts, [])
  assert.deepEqual(fake.cleanedStatuses, ["book"])
})

test("None while the server is unreachable: kept to send later", async () => {
  fake.dirtyStatuses = [{ bookUuid: "book", name: "None" }]
  fake.serverDown = "network"

  await requestPositionSync(dispatch as never)

  assert.deepEqual(fake.cleanedStatuses, [])
})

test("in sync: reports synced without a dialog", async () => {
  fake.local = { locator: at(0.4), timestamp: 1000 }
  fake.server = { locator: at(0.4), timestamp: 1000 }

  await syncBookNow(dispatch as never, BOOK)

  assert.equal(alert.mock.calls.length, 0)
  assert.equal(statuses().at(-1), "synced")
})

test("server has nothing yet (404): sends this phone's position", async () => {
  fake.local = { locator: at(0.3), timestamp: 1000 }
  fake.linked = true

  await syncBookNow(dispatch as never, BOOK)

  assert.deepEqual(fake.server, { locator: at(0.3), timestamp: 1000 })
  assert.equal(statuses().at(-1), "synced")
})

test("server further ahead: asks, and Use server offers Take me back", async () => {
  fake.local = { locator: at(0.2), timestamp: 1000 }
  fake.server = { locator: at(0.6), timestamp: 2000 }

  await syncBookNow(dispatch as never, BOOK)

  assert.equal(alert.mock.calls.length, 1)
  assert.equal(statuses().at(-1), "waiting")
  const buttons = alert.mock.calls[0]![2] as {
    text: string
    onPress: () => void
  }[]
  buttons.find((b) => b.text === "Use server")!.onPress()

  const moved = fake.actions.find((a) => a.type === "serverPositionUpdated")
  assert.ok(moved)
  const payload = moved.payload as {
    locator: unknown
    previousLocator: unknown
    movedAt: number
  }
  assert.deepEqual(payload.locator, at(0.6))
  assert.deepEqual(payload.previousLocator, at(0.2))
  assert.equal(typeof payload.movedAt, "number")
  assert.equal(statuses().at(-1), "synced")
})

test("Sync now asks again even with a Never setting", async () => {
  fake.positionSyncPreference = { forward: "never", backward: "never" }
  fake.local = { locator: at(0.2), timestamp: 1000 }
  fake.server = { locator: at(0.6), timestamp: 2000 }

  await syncBookNow(dispatch as never, BOOK)

  // The automatic pass skipped it, the manual check asks
  assert.ok(statuses().includes("kept-local"))
  assert.equal(alert.mock.calls.length, 1)
  const buttons = alert.mock.calls[0]![2] as {
    text: string
    onPress: () => void
  }[]
  buttons.find((b) => b.text === "Keep local and sync")!.onPress()
  await vi.waitFor(() => {
    assert.equal(fake.server?.locator.locations.totalProgression, 0.2)
  })
})

test("silent setting: moves without asking, still offers the way back", async () => {
  fake.positionSyncPreference = { forward: "silent", backward: "prompt" }
  fake.local = { locator: at(0.2), timestamp: 1000 }
  fake.server = { locator: at(0.6), timestamp: 2000 }

  await syncBookNow(dispatch as never, BOOK)

  assert.equal(alert.mock.calls.length, 0)
  const moved = fake.actions.find((a) => a.type === "serverPositionUpdated")
  assert.ok(moved)
  assert.deepEqual(
    (moved.payload as { previousLocator: unknown }).previousLocator,
    at(0.2),
  )
})

test("same place, newer server time: no Take me back offer", async () => {
  fake.positionSyncPreference = { forward: "silent", backward: "silent" }
  fake.local = { locator: at(0.5), timestamp: 1000 }
  fake.server = { locator: at(0.5), timestamp: 2000 }

  await syncBookNow(dispatch as never, BOOK)

  const moved = fake.actions.find((a) => a.type === "serverPositionUpdated")
  assert.ok(moved)
  assert.equal(
    (moved.payload as { previousLocator?: unknown }).previousLocator,
    undefined,
  )
})

test("offline and server errors show in the status", async () => {
  fake.local = { locator: at(0.2), timestamp: 1000 }
  fake.server = { locator: at(0.2), timestamp: 1000 }

  fake.serverDown = "network"
  await syncBookNow(dispatch as never, BOOK)
  assert.equal(statuses().at(-1), "offline")

  fake.serverDown = "500"
  await syncBookNow(dispatch as never, BOOK)
  assert.equal(statuses().at(-1), "failed")
  assert.equal(alert.mock.calls.length, 0)
})

test("book not linked to a server: says so", async () => {
  fake.linked = false
  fake.local = { locator: at(0.2), timestamp: 1000 }

  await syncBookNow(dispatch as never, BOOK)

  assert.equal(alert.mock.calls.length, 1)
  assert.match(String(alert.mock.calls[0]![1]), /isn't linked/)
})

type AlertButton = { text: string; onPress: () => void }

test("default setting: a Kindle position is followed in the background, with Take me back", async () => {
  fake.positionSyncPreference = null // falls back to the default
  fake.appState = "background"
  fake.local = { locator: at(0.2), timestamp: 1000 }
  fake.server = { locator: at(0.6), timestamp: 2000 }

  await requestPositionSync(dispatch as never)

  assert.equal(alert.mock.calls.length, 0)
  const moved = fake.actions.find((a) => a.type === "serverPositionUpdated")
  assert.ok(moved)
  const payload = moved.payload as {
    locator: unknown
    previousLocator: unknown
    chosen?: boolean
  }
  assert.deepEqual(payload.locator, at(0.6))
  // Shown as the in-book "Take me back" banner
  assert.deepEqual(payload.previousLocator, at(0.2))
  assert.equal(payload.chosen, undefined)
  assert.equal(statuses().at(-1), "synced")
})

test("Prompt setting: waits until the book is open, then names it", async () => {
  fake.local = { locator: at(0.492), timestamp: 1000 }
  fake.server = { locator: at(0.503), timestamp: 2000 }

  // Not open: nothing asked, nothing moved, nothing overwritten
  await requestPositionSync(dispatch as never)
  assert.equal(alert.mock.calls.length, 0)
  assert.equal(statuses().at(-1), "waiting")
  assert.equal(fake.server.locator.locations.totalProgression, 0.503)
  assert.ok(!fake.actions.some((a) => a.type === "serverPositionUpdated"))

  const close = readerOpened(dispatch as never, BOOK)
  await vi.waitFor(() => {
    assert.equal(alert.mock.calls.length, 1)
  })
  const [title, message, buttons] = alert.mock.calls[0]! as [
    string,
    string,
    AlertButton[],
  ]
  assert.equal(title, "Sync reading position")
  assert.match(message, /^Revelation Space\n/)
  assert.match(message, /50\.3%.*49\.2%/)
  // Any Take me back banner is put away while the prompt is up
  assert.ok(fake.actions.some((a) => a.type === "syncPromptShown"))

  // Picked "Use server": the way back is kept, without a banner as well
  buttons.find((b) => b.text === "Use server")!.onPress()
  const moved = fake.actions.find((a) => a.type === "serverPositionUpdated")
  assert.ok(moved)
  assert.equal((moved.payload as { chosen?: boolean }).chosen, true)
  close()
})

test("Prompt setting: a closed reader stops prompting again", async () => {
  fake.local = { locator: at(0.2), timestamp: 1000 }
  fake.server = { locator: at(0.6), timestamp: 2000 }

  const close = readerOpened(dispatch as never, BOOK)
  close()
  await requestPositionSync(dispatch as never)

  assert.equal(alert.mock.calls.length, 0)
  assert.equal(statuses().at(-1), "waiting")
})
