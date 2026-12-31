import { networkInterfaces } from "node:os"

import { type NextRequest } from "next/server"

import { getSettings } from "@/database/settings"
import { env } from "@/env"

// Addresses that only mean something on the server itself. 0.0.0.0 and [::]
// are what a server listens on (HOSTNAME in the Docker image), never where a
// browser finds it.
const LOCAL_HOSTNAMES = new Set([
  "localhost",
  "127.0.0.1",
  "[::1]",
  "0.0.0.0",
  "[::]",
])

function isLocalhostUrl(candidate: string) {
  try {
    return LOCAL_HOSTNAMES.has(new URL(candidate).hostname)
  } catch {
    return false
  }
}

/**
 * The address the caller reached this server at. Behind `node server.js`,
 * `request.nextUrl.origin` is the address the server listens on instead, such
 * as http://0.0.0.0:8001.
 */
export function getRequestOrigin(
  request: Pick<NextRequest, "headers" | "nextUrl">,
) {
  const origin = request.headers.get("Origin")
  if (origin && origin !== "null") return origin

  const first = (name: string) =>
    request.headers.get(name)?.split(",")[0]?.trim()
  const host = first("X-Forwarded-Host") || first("Host")
  if (!host) return request.nextUrl.origin

  const protocol =
    first("X-Forwarded-Proto") || request.nextUrl.protocol.replace(":", "")
  try {
    return new URL(`${protocol}://${host}`).origin
  } catch {
    return request.nextUrl.origin
  }
}

export function getLanAddress() {
  const interfaces = networkInterfaces()

  for (const addresses of Object.values(interfaces)) {
    for (const address of addresses ?? []) {
      if (address.family !== "IPv4" || address.internal) {
        continue
      }

      if (
        address.address.startsWith("10.") ||
        address.address.startsWith("192.168.") ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(address.address)
      ) {
        return address.address
      }
    }
  }

  return undefined
}

function normalizeDeviceBaseUrl(candidate: string) {
  const parsed = new URL(candidate)

  if (!isLocalhostUrl(parsed.toString())) {
    return parsed.toString()
  }

  const lanAddress = getLanAddress()
  if (!lanAddress) {
    return parsed.toString()
  }

  parsed.hostname = lanAddress
  return parsed.toString()
}

export function getDeviceVerificationPath(deviceCode: string) {
  return `/device?device_code=${encodeURIComponent(deviceCode)}`
}

export function getDeviceEntryPath() {
  return "/device"
}

export async function getDeviceVerificationUrl({
  deviceCode,
  fallbackOrigin,
}: {
  deviceCode: string
  fallbackOrigin?: string
}) {
  const baseUrl = await getStorytellerBaseUrl(fallbackOrigin)
  return new URL(getDeviceVerificationPath(deviceCode), baseUrl).toString()
}

export async function getDeviceEntryUrl(fallbackOrigin?: string) {
  const baseUrl = await getStorytellerBaseUrl(fallbackOrigin)
  return new URL(getDeviceEntryPath(), baseUrl).toString()
}

export async function getDeviceQrCodeUrl({
  deviceCode,
  fallbackOrigin,
}: {
  deviceCode: string
  fallbackOrigin?: string
}) {
  const baseUrl = await getStorytellerBaseUrl(fallbackOrigin)
  return new URL(
    `/api/v2/device/qr/${encodeURIComponent(deviceCode)}`,
    baseUrl,
  ).toString()
}

export async function getStorytellerBaseUrl(fallbackOrigin?: string) {
  const configuredWebUrl = (await getSettings()).webUrl

  const candidates =
    fallbackOrigin &&
    isLocalhostUrl(fallbackOrigin) &&
    configuredWebUrl &&
    !isLocalhostUrl(configuredWebUrl)
      ? [configuredWebUrl, fallbackOrigin, env.AUTH_URL]
      : [fallbackOrigin, configuredWebUrl, env.AUTH_URL]

  for (const candidate of candidates) {
    if (!candidate) {
      continue
    }

    try {
      return normalizeDeviceBaseUrl(candidate)
    } catch {
      continue
    }
  }

  throw new Error("No valid base URL available for device authorization")
}
