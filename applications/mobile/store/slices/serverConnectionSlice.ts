import { type PayloadAction, createSlice } from "@reduxjs/toolkit"

import { type UUID } from "@/uuid"

export type ServerConnectionStatus =
  | "connected"
  | "unreachable"
  | "signedOut"
  | "serverError"

export type ServerConnection = {
  status: ServerConnectionStatus
  /** When a request to this server last finished, successfully or not */
  checkedAt: number
  /** When a request last reached the server (any response but 401 or 5xx) */
  lastConnectedAt: number | null
  error: string | null
}

export type ServerConnectionState = Record<UUID, ServerConnection>

const initialState: ServerConnectionState = {}

export const serverConnectionSlice = createSlice({
  name: "serverConnection",
  initialState,
  reducers: {
    serverRequestFinished(
      state,
      action: PayloadAction<{
        serverUuid: UUID
        status: ServerConnectionStatus
        error?: string
        at: number
      }>,
    ) {
      const { serverUuid, status, error, at } = action.payload
      const previous = state[serverUuid]
      state[serverUuid] = {
        status,
        checkedAt: at,
        lastConnectedAt:
          status === "connected" ? at : (previous?.lastConnectedAt ?? null),
        error: error ?? null,
      }
    },
    serverForgotten(state, action: PayloadAction<{ serverUuid: UUID }>) {
      delete state[action.payload.serverUuid]
    },
  },
})

/**
 * Maps the result of an RTK Query fetchBaseQuery call to a connection status.
 * Any HTTP response other than 401 and 5xx means the server was reached and
 * accepted our token, including 404 and the 409 used for position conflicts.
 */
export function connectionStatusFromResult(result: {
  error?: { status: number | string; error?: string } | undefined
}): { status: ServerConnectionStatus; error?: string } {
  const error = result.error
  if (!error) return { status: "connected" }

  if (typeof error.status === "number") {
    if (error.status === 401) {
      return { status: "signedOut", error: "Signed out (401)" }
    }
    if (error.status >= 500) {
      return { status: "serverError", error: `Server error (${error.status})` }
    }
    return { status: "connected" }
  }

  switch (error.status) {
    case "FETCH_ERROR":
      return { status: "unreachable", error: error.error ?? "Network error" }
    case "TIMEOUT_ERROR":
      return { status: "unreachable", error: "Timed out" }
    case "PARSING_ERROR":
      // Usually a captive portal or a proxy answering instead of the server
      return {
        status: "unreachable",
        error: "Unexpected response (not the Storyteller server?)",
      }
    default:
      return { status: "unreachable", error: String(error.status) }
  }
}
