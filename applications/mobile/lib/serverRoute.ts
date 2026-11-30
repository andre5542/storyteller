import { useSyncExternalStore } from "react"

import { TailscaleRelay } from "@/modules/tailscale"

import { relayLocalPorts, routeThroughRelay } from "./relayRouting"

/**
 * Keeps track of which ports the Tailscale relay serves on 127.0.0.1 for the
 * app (see relayRouting.ts), and switches server addresses to match.
 */

let localPorts: readonly number[] = []
const listeners = new Set<() => void>()

/** Re-reads the relay's settings and status, e.g. after a setting changed */
export function refreshServerRoute() {
  if (!TailscaleRelay) return
  const next = relayLocalPorts(
    TailscaleRelay.getConfig(),
    TailscaleRelay.getStatus(),
  )
  if (next.join() === localPorts.join()) return
  localPorts = next
  for (const listener of listeners) listener()
}

if (TailscaleRelay) {
  refreshServerRoute()
  // The subscription lives as long as the app
  TailscaleRelay.addStatusListener(refreshServerRoute)
}

/** The address to reach a server at right now */
export function routeServerUrl(baseUrl: string): string {
  return routeThroughRelay(baseUrl, localPorts)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getLocalPorts() {
  return localPorts
}

/** routeServerUrl that re-renders when the relay connects or disconnects */
export function useServerUrl(baseUrl: string): string
export function useServerUrl(baseUrl: string | undefined): string | undefined
export function useServerUrl(baseUrl: string | undefined) {
  // Computed from the subscribed value (not module state) so memoization,
  // including the React Compiler's, recomputes when the relay changes
  const ports = useSyncExternalStore(subscribe, getLocalPorts)
  return baseUrl === undefined ? undefined : routeThroughRelay(baseUrl, ports)
}
