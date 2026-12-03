import assert from "node:assert/strict"
import { test } from "vitest"

import { bookSyncChecked, syncStatusSlice } from "./slices/syncStatusSlice"
import {
  describeSyncStatus,
  formatAgo,
  syncFailureState,
} from "./syncStatusFormat"
import { type UUID } from "@/uuid"

const book = "b1" as UUID
const reduce = syncStatusSlice.reducer

test("formats elapsed time", () => {
  assert.equal(formatAgo(0, 10_000), "just now")
  assert.equal(formatAgo(0, 5 * 60_000), "5 min ago")
  assert.equal(formatAgo(0, 3 * 3_600_000), "3 h ago")
  assert.equal(formatAgo(0, 24 * 3_600_000), "1 day ago")
  assert.equal(formatAgo(0, 50 * 3_600_000), "2 days ago")
  assert.equal(formatAgo(10_000, 0), "just now")
})

test("describes each state", () => {
  const now = 10 * 60_000
  const opts = { linked: true, now }
  assert.equal(
    describeSyncStatus(null, { linked: false, now }),
    "Not linked to a server, position stays on this phone.",
  )
  assert.equal(
    describeSyncStatus(undefined, opts),
    "Not checked with the server yet.",
  )
  assert.equal(
    describeSyncStatus(
      {
        state: "synced",
        checkedAt: now,
        syncedAt: now - 120_000,
        syncedProgress: 0.453,
      },
      opts,
    ),
    "Synced at 45.3%, 2 min ago.",
  )
  assert.equal(
    describeSyncStatus(
      {
        state: "offline",
        checkedAt: now,
        syncedAt: null,
        syncedProgress: null,
      },
      opts,
    ),
    "Can't reach the server. Not synced yet this session.",
  )
  assert.equal(
    describeSyncStatus(
      { state: "failed", checkedAt: now, syncedAt: 0, syncedProgress: 0.1 },
      opts,
    ),
    "The server returned an error. Last synced 10 min ago.",
  )
})

test("keeps the last synced time when a later check fails", () => {
  let state = reduce(
    undefined,
    bookSyncChecked({
      bookUuid: book,
      state: "synced",
      at: 1000,
      progress: 0.2,
    }),
  )
  state = reduce(
    state,
    bookSyncChecked({ bookUuid: book, state: "offline", at: 5000 }),
  )
  assert.deepEqual(state.books[book], {
    state: "offline",
    checkedAt: 5000,
    syncedAt: 1000,
    syncedProgress: 0.2,
  })
})

test("doesn't churn on repeated synced checks", () => {
  const first = reduce(
    undefined,
    bookSyncChecked({
      bookUuid: book,
      state: "synced",
      at: 1000,
      progress: 0.2,
    }),
  )
  const same = reduce(
    first,
    bookSyncChecked({
      bookUuid: book,
      state: "synced",
      at: 4000,
      progress: 0.2,
    }),
  )
  assert.equal(same, first)
  const moved = reduce(
    first,
    bookSyncChecked({
      bookUuid: book,
      state: "synced",
      at: 4000,
      progress: 0.3,
    }),
  )
  assert.equal(moved.books[book]?.syncedProgress, 0.3)
  const later = reduce(
    first,
    bookSyncChecked({
      bookUuid: book,
      state: "synced",
      at: 40_000,
      progress: 0.2,
    }),
  )
  assert.equal(later.books[book]?.syncedAt, 40_000)
})

test("tells offline from server errors", () => {
  assert.equal(
    syncFailureState({ status: "FETCH_ERROR", error: "x" }),
    "offline",
  )
  assert.equal(
    syncFailureState({ status: "TIMEOUT_ERROR", error: "x" }),
    "offline",
  )
  assert.equal(syncFailureState({ status: 500, data: null }), "failed")
  assert.equal(syncFailureState({ status: "PARSING_ERROR" }), "failed")
  assert.equal(syncFailureState(new Error("no server configured")), "failed")
})
