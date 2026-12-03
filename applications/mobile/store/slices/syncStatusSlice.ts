import { type PayloadAction, createSlice } from "@reduxjs/toolkit"

import { type UUID } from "@/uuid"

/**
 * Where a book's position stands with the server, as of the last check.
 *
 * - synced: the server has the same position as this device
 * - waiting: the server has a different position and the person hasn't
 *   answered the prompt yet
 * - kept-local: the server's different position was turned down (or skipped
 *   by a "Never" setting); this device's next change replaces it
 * - offline: the server couldn't be reached
 * - failed: the server answered with an error
 */
export type BookSyncState =
  | "synced"
  | "waiting"
  | "kept-local"
  | "offline"
  | "failed"

export type BookSyncStatus = {
  state: BookSyncState
  /** When this state was seen */
  checkedAt: number
  /** Last time the server and this device were known to agree */
  syncedAt: number | null
  /** Book progress (0 to 1) of the position that was synced */
  syncedProgress: number | null
}

export type SyncStatusState = {
  books: Record<UUID, BookSyncStatus>
}

const initialState: SyncStatusState = { books: {} }

/** "synced" is refreshed at most this often while nothing else changes. */
const SYNCED_REFRESH_MS = 30_000

export const syncStatusSlice = createSlice({
  name: "syncStatus",
  initialState,
  reducers: {
    bookSyncChecked(
      state,
      action: PayloadAction<{
        bookUuid: UUID
        state: BookSyncState
        at: number
        progress?: number | null
      }>,
    ) {
      const { bookUuid, state: syncState, at, progress } = action.payload
      const previous = state.books[bookUuid]
      const synced = syncState === "synced"

      if (
        previous &&
        previous.state === syncState &&
        (!synced ||
          (at - (previous.syncedAt ?? 0) < SYNCED_REFRESH_MS &&
            (progress ?? null) === previous.syncedProgress))
      ) {
        return
      }

      state.books[bookUuid] = {
        state: syncState,
        checkedAt: at,
        syncedAt: synced ? at : (previous?.syncedAt ?? null),
        syncedProgress: synced
          ? (progress ?? null)
          : (previous?.syncedProgress ?? null),
      }
    },
  },
})

export const { bookSyncChecked } = syncStatusSlice.actions
