import { useSyncExternalStore } from "react"

import { TailscaleRelay } from "@/modules/tailscale"

import {
  NO_ROUTE,
  type RelayRoute,
  relayRoute,
  routeThroughRelay,
} from "./relayRouting"

/**
 * Keeps track of what the Tailscale relay serves on 127.0.0.1 for the app
 * (see relayRouting.ts), and switches server addresses to match.
 */

let route: RelayRoute = NO_ROUTE
const listeners = new Set<() => void>()

/** Re-reads the relay's settings and status, e.g. after a setting changed */
export function refreshServerRoute() {
  if (!TailscaleRelay) return
  const next = relayRoute(
    TailscaleRelay.getConfig(),
    TailscaleRelay.getStatus(),
  )
  if (JSON.stringify(next) === JSON.stringify(route)) return
  route = next
  for (const listener of listeners) listener()
}

/** Calls the listener whenever servers switch to or from the relay */
export function subscribeServerRoute(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

if (TailscaleRelay) {
  const relay = TailscaleRelay
  refreshServerRoute()
  // The subscription lives as long as the app
  relay.addStatusListener(refreshServerRoute)

  // The relay restarts by itself after a reboot, but not after an app update
  // or a force stop, so start it when the app opens if it's turned on.
  if (relay.getConfig().enabled && relay.getStatus().state === "Stopped") {
    relay.refresh().catch(() => {
      // Shown on the relay screen; until then servers use their usual address
    })
  }
}

/** The address to reach a server at right now */
export function routeServerUrl(baseUrl: string): string {
  return routeThroughRelay(baseUrl, route)
}

function getRoute() {
  return route
}

/** routeServerUrl that re-renders when the relay connects or disconnects */
export function useServerUrl(baseUrl: string): string
export function useServerUrl(baseUrl: string | undefined): string | undefined
export function useServerUrl(baseUrl: string | undefined) {
  // Computed from the subscribed value (not module state) so memoization,
  // including the React Compiler's, recomputes when the relay changes
  const current = useSyncExternalStore(subscribeServerRoute, getRoute)
  return baseUrl === undefined ? undefined : routeThroughRelay(baseUrl, current)
}
