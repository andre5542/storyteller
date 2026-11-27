import { AppState } from "react-native"

import { localApi } from "@/store/localApi"
import { serverApi } from "@/store/serverApi"
import { serverConnectionSlice } from "@/store/slices/serverConnectionSlice"

import { startAppListening } from "./listenerMiddleware"

/**
 * How stale a server's connection status may get while the app is open
 * before we check it. Position sync already talks to servers every few
 * seconds when books are downloaded; this covers servers with none.
 */
const HEARTBEAT_INTERVAL_MS = 30_000

startAppListening({
  predicate: () => true,
  effect: async (_, listenerApi) => {
    listenerApi.unsubscribe()

    const { result } = listenerApi.fork(async (forkApi) => {
      // eslint-disable-next-line no-constant-condition
      while (true) {
        if (AppState.currentState === "active") {
          const { data: servers = [] } = await listenerApi.dispatch(
            localApi.endpoints.listServers.initiate(undefined, {
              subscribe: false,
            }),
          )
          const connections = listenerApi.getState().serverConnection
          const now = Date.now()

          for (const server of servers) {
            // Still in the middle of logging in
            if (!server.username) continue

            const checkedAt = connections[server.uuid]?.checkedAt ?? 0
            if (now - checkedAt < HEARTBEAT_INTERVAL_MS) continue

            // Any small authenticated request will do; serverApi's baseQuery
            // records the outcome in the serverConnection slice.
            await listenerApi.dispatch(
              serverApi.endpoints.listStatuses.initiate(
                { serverUuid: server.uuid },
                { forceRefetch: true, subscribe: false },
              ),
            )
          }
        }

        await forkApi.delay(5_000)
      }
    })

    await result
  },
})

startAppListening({
  matcher: localApi.endpoints.deleteServer.matchFulfilled,
  effect: (action, listenerApi) => {
    listenerApi.dispatch(
      serverConnectionSlice.actions.serverForgotten({
        serverUuid: action.meta.arg.originalArgs.uuid,
      }),
    )
  },
})
