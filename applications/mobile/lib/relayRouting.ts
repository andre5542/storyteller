/**
 * Which server addresses go through the Tailscale relay on this phone.
 *
 * With "Switch automatically" on, the relay's own server — saved as
 * http://storyteller.local:8001, or by its Tailscale address — is reached at
 * http://127.0.0.1:8001 while the relay is connected, and at its own address
 * otherwise. One server entry then works at home without the relay and away
 * through it. Other servers are never switched, even on the same port: the
 * relay only leads to its own target.
 *
 * Pure functions, so they can be tested without the native module.
 */

/** The name the relay answers over mDNS (TailscaleRelay.HOTSPOT_NAME) */
export const RELAY_LOCAL_NAME = "storyteller.local"

interface RoutingConfig {
  enabled: boolean
  shareLocal: boolean
  useInApp: boolean
  target: string
  ports: readonly number[]
}

interface RoutingStatus {
  state: string
  forwards: readonly { listen: string; listening: boolean }[]
}

export interface RelayRoute {
  /** Ports the relay serves on 127.0.0.1 right now */
  ports: readonly number[]
  /** Server hosts that mean the relay's target, lower case */
  hosts: readonly string[]
}

export const NO_ROUTE: RelayRoute = { ports: [], hosts: [] }

/** Host part of the relay target, which may be an IP or a MagicDNS name */
function targetHosts(target: string) {
  const host = target
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, "")
    .replace(/[/?#].*$/, "")
    // host:port, but not a bare IPv6 address
    .replace(/^([^:[\]]+):\d+$/, "$1")
    .replace(/\.$/, "")
  if (!host) return []
  // A full MagicDNS name also matches its short form ("desktop.tail1.ts.net"
  // and "desktop")
  const short = host.endsWith(".ts.net") ? host.split(".")[0] : undefined
  return short ? [host, short] : [host]
}

export function relayRoute(
  config: RoutingConfig,
  status: RoutingStatus,
): RelayRoute {
  if (!config.enabled || !config.useInApp || !config.shareLocal) {
    return NO_ROUTE
  }
  if (status.state !== "Running") return NO_ROUTE

  const ports = status.forwards
    .filter((forward) => forward.listening)
    .map((forward) =>
      Number(forward.listen.slice(forward.listen.lastIndexOf(":") + 1)),
    )
    .filter((port) => Number.isInteger(port) && config.ports.includes(port))
  if (!ports.length) return NO_ROUTE

  return { ports, hosts: [RELAY_LOCAL_NAME, ...targetHosts(config.target)] }
}

// scheme, host (or [IPv6]), optional port, then the rest of the URL
const URL_PARTS = /^(https?):\/\/(\[[^\]]*\]|[^/?#:]*)(?::(\d+))?([/?#].*)?$/i

/**
 * The address to use for a server. Only plain http servers are switched: an
 * https server's certificate wouldn't match 127.0.0.1.
 */
export function routeThroughRelay(baseUrl: string, route: RelayRoute): string {
  if (!route.ports.length) return baseUrl

  const match = URL_PARTS.exec(baseUrl.trim())
  if (!match) return baseUrl
  const [, scheme = "", host = "", port, rest = "/"] = match

  if (scheme.toLowerCase() !== "http") return baseUrl
  // Brackets of an IPv6 host and a trailing dot don't change the host
  const bareHost = host
    .toLowerCase()
    .replace(/^\[(.*)\]$/, "$1")
    .replace(/\.$/, "")
  if (!route.hosts.includes(bareHost)) return baseUrl

  const portNumber = port ? Number(port) : 80
  if (!route.ports.includes(portNumber)) return baseUrl

  return `http://127.0.0.1:${portNumber}${rest}`
}
