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
    actions: [] as { type: string; payload?: unknown }[],
    positionSyncPreference: { forward: "prompt", backward: "prompt" },
  }
  const alert = vi.fn()
  return { fake, alert }
})

vi.mock("react-native", () => ({
  Alert: { alert },
  AppState: { currentState: "active", addEventListener: vi.fn() },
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
vi.mock("./listenerMiddleware", () => ({ startAppListening: vi.fn() }))
vi.mock("@/database/books", () => ({ getBook: vi.fn() }))
vi.mock("@/database/statuses", () => ({
  getDirtyStatuses: async () => [],
  setBookStatusClean: vi.fn(),
}))
vi.mock("@/database/preferences", () => ({
  getPreference: async () => fake.positionSyncPreference,
}))
vi.mock("@/database/positions", () => ({
  getBookPosition: async () => fake.local,
  getDownloadedPositions: async () =>
    fake.local && fake.linked
      ? [{ bookUuid: "book", serverUuid: "server", ...fake.local }]
      : [],
}))
vi.mock("@/store/selectors/bookshelfSelectors", () => ({
  getIsPlaying: () => false,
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
                if (fake.serverDown) throw failure()
                if (fake.server && fake.server.timestamp >= arg.timestamp) {
                  throw { status: 409, data: null }
                }
                fake.server = { locator: arg.locator, timestamp: arg.timestamp }
                return null
              },
            }),
        },
      },
    },
  }
})

import { syncBookNow } from "./positionSyncListener"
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
  fake.actions = []
  fake.positionSyncPreference = { forward: "prompt", backward: "prompt" }
  alert.mockReset()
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
