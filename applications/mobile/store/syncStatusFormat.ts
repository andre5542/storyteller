import { formatPercent } from "./positionHistoryFormat"
import {
  type BookSyncState,
  type BookSyncStatus,
} from "./slices/syncStatusSlice"

/** "just now", "5 min ago", "3 h ago", "2 days ago" */
export function formatAgo(then: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - then) / 1000))
  if (seconds < 60) return "just now"
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  const days = Math.floor(hours / 24)
  return days === 1 ? "1 day ago" : `${days} days ago`
}

function lastSynced(status: BookSyncStatus, now: number) {
  return status.syncedAt === null
    ? "Not synced yet this session."
    : `Last synced ${formatAgo(status.syncedAt, now)}.`
}

/** One line on how a book's position stands with the server. */
export function describeSyncStatus(
  status: BookSyncStatus | null | undefined,
  { linked, now }: { linked: boolean; now: number },
): string {
  if (!linked) return "Not linked to a server, position stays on this phone."
  if (!status) return "Not checked with the server yet."

  switch (status.state) {
    case "synced": {
      const at =
        status.syncedProgress === null
          ? ""
          : ` at ${formatPercent(status.syncedProgress)}`
      return `Synced${at}, ${formatAgo(status.syncedAt ?? status.checkedAt, now)}.`
    }
    case "waiting":
      return "The server has a different position. Waiting for your answer."
    case "kept-local":
      return "Kept this phone's position over the server's. Your next page turn syncs it."
    case "offline":
      return `Can't reach the server. ${lastSynced(status, now)}`
    case "failed":
      return `The server returned an error. ${lastSynced(status, now)}`
  }
}

/**
 * "offline" when the request never got an answer (no network, timeout),
 * "failed" when the server answered with an error.
 */
export function syncFailureState(error: unknown): BookSyncState {
  if (typeof error === "object" && error !== null && "status" in error) {
    return typeof error.status === "number" || error.status === "PARSING_ERROR"
      ? "failed"
      : "offline"
  }
  return "failed"
}
