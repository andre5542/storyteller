import { NextResponse } from "next/server"

import { withHasPermission } from "@/auth/auth"
import { getRecentPositionUpdates } from "@/database/positionUpdateLog"
import { getServerDetails } from "@/database/servers"
import {
  DIAGNOSTICS_DEFAULT_DAYS,
  DIAGNOSTICS_MAX_DAYS,
  type DiagnosticsLogLine,
  buildDiagnostics,
  readDiagnosticsLog,
} from "@/diagnostics"
import { listLogFiles, todayDateString } from "@/logFiles"
import { logger } from "@/logging"

export const dynamic = "force-dynamic"

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Fork addition: one small text file with the server's build, the sync log
 * and the warnings and errors of the last few days, for attaching to a
 * message when something goes wrong.
 */
export const GET = withHasPermission("settingsUpdate")(async (request) => {
  const url = new URL(request.url)
  const requested = Number(
    url.searchParams.get("days") ?? DIAGNOSTICS_DEFAULT_DAYS,
  )
  if (!Number.isInteger(requested) || requested < 1) {
    return NextResponse.json({ error: "Invalid days" }, { status: 400 })
  }
  const days = Math.min(requested, DIAGNOSTICS_MAX_DAYS)

  const now = new Date()
  const since = new Date(now.getTime() - days * DAY_MS)
  const sinceDate = since.toISOString().slice(0, 10)

  const files = (await listLogFiles())
    .filter((file) => file.date >= sinceDate)
    .sort((a, b) => a.date.localeCompare(b.date))

  const logLines: DiagnosticsLogLine[] = []
  for (const file of files) {
    try {
      const lines = await readDiagnosticsLog(file)
      logLines.push(...lines.filter((line) => line.time >= since.getTime()))
    } catch (err) {
      logger.warn({ msg: `Could not read ${file.date} for diagnostics`, err })
    }
  }

  const [details, sync] = await Promise.all([
    getServerDetails().catch(() => null),
    getRecentPositionUpdates(since).catch((err: unknown) => {
      logger.warn({ msg: "Could not read the sync log for diagnostics", err })
      return []
    }),
  ])

  const text = buildDiagnostics({
    generatedAt: now,
    days,
    build: details
      ? {
          version: details.version,
          commit: details.commit,
          buildDate: details.buildDate,
        }
      : {},
    logLevel: logger.level,
    uptimeSeconds: process.uptime(),
    sync,
    logLines,
  })

  return new Response(text, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Disposition": `attachment; filename="storyteller-diagnostics-${todayDateString()}.txt"`,
      "Cache-Control": "no-store",
    },
  })
})
