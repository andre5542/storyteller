/**
 * Which server addresses go through the Tailscale relay on this phone.
 *
 * With "Use in Storyteller+" on, a server on a port the relay forwards (say
 * http://storyteller.local:8001) is reached at http://127.0.0.1:8001 while the
 * relay is connected, and at its own address otherwise. One server entry then
 * works at home without the relay and away through it.
 *
 * Pure functions, so they can be tested without the native module.
 */

interface RoutingConfig {
  enabled: boolean
  shareLocal: boolean
  useInApp: boolean
  ports: readonly number[]
}

interface RoutingStatus {
  state: string
  forwards: readonly { listen: string; listening: boolean }[]
}

/** Ports the relay is serving on 127.0.0.1 right now, for the app to use */
export function relayLocalPorts(
  config: RoutingConfig,
  status: RoutingStatus,
): number[] {
  if (!config.enabled || !config.useInApp || !config.shareLocal) return []
  if (status.state !== "Running") return []
  return status.forwards
    .filter((forward) => forward.listening)
    .map((forward) =>
      Number(forward.listen.slice(forward.listen.lastIndexOf(":") + 1)),
    )
    .filter((port) => Number.isInteger(port) && config.ports.includes(port))
}

// scheme, host (or [IPv6]), optional port, then the rest of the URL
const URL_PARTS = /^(https?):\/\/(\[[^\]]*\]|[^/?#:]*)(?::(\d+))?([/?#].*)?$/i

function isLoopback(host: string) {
  const lower = host.toLowerCase()
  return lower === "localhost" || lower.startsWith("127.") || lower === "[::1]"
}

/**
 * The address to use for a server. Only plain http servers are switched: an
 * https server's certificate wouldn't match 127.0.0.1.
 */
export function routeThroughRelay(
  baseUrl: string,
  localPorts: readonly number[],
): string {
  if (!localPorts.length) return baseUrl

  const match = URL_PARTS.exec(baseUrl.trim())
  if (!match) return baseUrl
  const [, scheme = "", host = "", port, rest = "/"] = match

  if (scheme.toLowerCase() !== "http" || isLoopback(host)) return baseUrl

  const portNumber = port ? Number(port) : 80
  if (!localPorts.includes(portNumber)) return baseUrl

  return `http://127.0.0.1:${portNumber}${rest}`
}
