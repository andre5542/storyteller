import { existsSync } from "node:fs"

import { format } from "date-fns"
import { type NextRequest } from "next/server"

import { READING_SCOPE, createApiToken } from "@/database/apiTokens"
import { getLanAddress } from "@/deviceAuthorization"
import { type UUID } from "@/uuid"

/**
 * What a watch needs to download over its own Wi-Fi when it only reaches this
 * server through a phone: the server's address on the home network, and a
 * token that is safer to send there.
 *
 * That address is plain http, which anyone on the same Wi-Fi can read. So the
 * token only opens the two routes a sync uses (see DOWNLOAD_PATHS in
 * routes.ts), and no other part of Storyteller knows its prefix. It is listed
 * with the reader's API tokens, where it can be revoked.
 */
const TOKEN_PREFIX = "stw_"
const TOKEN_IDLE_DAYS = 90

export function isDownloadToken(token: string) {
  return token.startsWith(TOKEN_PREFIX)
}

function createDownloadToken(userId: UUID) {
  return createApiToken(
    userId,
    `Garmin watch downloads, ${format(new Date(), "yyyy-MM-dd")}`,
    READING_SCOPE,
    { idleTimeoutDays: TOKEN_IDLE_DAYS },
    TOKEN_PREFIX,
  )
}

// Docker and Podman each leave one of these.
function inContainer() {
  return existsSync("/.dockerenv") || existsSync("/run/.containerenv")
}

/**
 * This server's watch API on the home network, or null when it can't be told.
 * A container only sees its own network, so there it has to be set. An IP
 * address, not a `.local` name: a real watch didn't reach one over Wi-Fi.
 */
export function homeApiUrl(request: Pick<NextRequest, "nextUrl">) {
  const set = process.env["WATCH_HOME_URL"]?.trim()
  if (set) {
    try {
      const url = new URL(set)
      if (url.protocol !== "http:" && url.protocol !== "https:") return null
      return `${url.origin}${url.pathname.replace(/\/+$/, "")}/api/watch`
    } catch {
      return null
    }
  }
  if (inContainer()) return null
  const address = getLanAddress()
  const { port } = request.nextUrl
  return address ? `http://${address}${port ? `:${port}` : ""}/api/watch` : null
}

/** The `download` part of a sign-in reply, for a watch that asked for it. */
export async function downloadAccess(request: NextRequest, userId: UUID) {
  const url = homeApiUrl(request)
  return { token: await createDownloadToken(userId), ...(url && { url }) }
}
