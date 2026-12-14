/**
 * Fork addition: one small text file with what's useful for looking into a
 * problem, so it can be attached to a message instead of several day logs.
 *
 * It holds the server's build, the sync log (every position a device sent,
 * from the database) and the server log lines of the last few days at info
 * level and above, with repeats folded into a count and long stack traces
 * cut. When that is more than the size limit, the oldest info lines go
 * first, then the oldest of the rest. Reading the log changes nothing.
 */
import { createReadStream } from "node:fs"
import { createInterface } from "node:readline"

import { type LogFile, type LogRecord, parseLogLine } from "@/logFiles"

/**
 * Claude's apps take files of up to 30 MB. The export stays far under that,
 * so it also stays quick to read.
 */
export const DIAGNOSTICS_MAX_BYTES = 2 * 1024 * 1024
export const DIAGNOSTICS_DEFAULT_DAYS = 3
export const DIAGNOSTICS_MAX_DAYS = 14

const STACK_LINES = 8
const MAX_MESSAGE = 2000

const LEVEL_NAMES: Record<number, string> = {
  10: "TRACE",
  20: "DEBUG",
  30: "INFO",
  40: "WARN",
  50: "ERROR",
  60: "FATAL",
}

export type DiagnosticsLogLine = {
  time: number
  level: number
  text: string
  /** How many times the same message came in a row */
  repeats: number
}

function levelName(level: number) {
  return LEVEL_NAMES[level] ?? String(level)
}

function iso(time: number) {
  const date = new Date(time)
  return Number.isNaN(date.valueOf()) ? "unknown time" : date.toISOString()
}

function clip(text: string, max = MAX_MESSAGE) {
  return text.length > max ? `${text.slice(0, max)}… (cut)` : text
}

function describeError(err: unknown): string | null {
  if (!err || typeof err !== "object") return null
  const { type, message, stack } = err as Record<string, unknown>
  const head = [type, message].filter((part) => typeof part === "string")
  const stackLines =
    typeof stack === "string"
      ? stack
          .split("\n")
          .slice(1, STACK_LINES + 1)
          .map((line) => `    ${line.trim()}`)
      : []
  const lines = [`  error: ${head.join(": ") || "unknown"}`, ...stackLines]
  if (typeof stack === "string" && stack.split("\n").length > STACK_LINES + 1) {
    lines.push("    … (stack cut)")
  }
  return lines.join("\n")
}

/** One log record as readable text, without its time and level */
export function formatLogRecord(record: LogRecord): string {
  const ctx = typeof record["ctx"] === "string" ? `${record["ctx"]} ` : ""
  const msg =
    typeof record["msg"] === "string"
      ? record["msg"]
      : record["msg"] === undefined
        ? ""
        : JSON.stringify(record["msg"])
  const error = describeError(record["err"])
  return clip([`${ctx}${msg}`.trim(), error].filter(Boolean).join("\n"))
}

/**
 * Reads one day's log file and keeps lines at `minLevel` and above (raw
 * lines that aren't JSON count as warnings), folding a message repeated in
 * a row into one line with a count.
 */
export async function readDiagnosticsLog(
  file: LogFile,
  minLevel = 30,
): Promise<DiagnosticsLogLine[]> {
  const lines: DiagnosticsLogLine[] = []
  const stream = createReadStream(file.path, { encoding: "utf-8" })
  const reader = createInterface({ input: stream, crlfDelay: Infinity })
  let lastTime = file.mtimeMs
  try {
    for await (const raw of reader) {
      const record = parseLogLine(raw, lastTime)
      if (!record) continue
      lastTime = record.time
      if (record.level < minLevel) continue
      const text = formatLogRecord(record)
      const previous = lines.at(-1)
      if (
        previous &&
        previous.text === text &&
        previous.level === record.level
      ) {
        previous.repeats += 1
        continue
      }
      lines.push({
        time: record.time,
        level: record.level,
        text,
        repeats: 1,
      })
    }
  } finally {
    reader.close()
    stream.destroy()
  }
  return lines
}

export function formatLogLine(line: DiagnosticsLogLine) {
  const repeats = line.repeats > 1 ? ` (×${line.repeats})` : ""
  return `${iso(line.time)} ${levelName(line.level).padEnd(5)} ${line.text}${repeats}`
}

/**
 * Drops lines until the rest fit in `maxBytes`: info lines first, oldest
 * first, then the oldest of the others. Returns the kept lines in order and
 * how many were dropped.
 */
export function fitLogLines(
  lines: DiagnosticsLogLine[],
  maxBytes: number,
): { kept: DiagnosticsLogLine[]; dropped: number } {
  const sizes = lines.map(
    (line) => Buffer.byteLength(formatLogLine(line), "utf-8") + 1,
  )
  let total = sizes.reduce((sum, size) => sum + size, 0)
  const keep = lines.map(() => true)

  const dropWhere = (test: (line: DiagnosticsLogLine) => boolean) => {
    for (let i = 0; i < lines.length && total > maxBytes; i++) {
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      const line = lines[i]!
      if (!keep[i] || !test(line)) continue
      keep[i] = false
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      total -= sizes[i]!
    }
  }
  dropWhere((line) => line.level < 40)
  dropWhere(() => true)

  const kept = lines.filter((_, i) => keep[i])
  return { kept, dropped: lines.length - kept.length }
}

export type DiagnosticsSyncEntry = {
  userName?: string | null
  receivedAt: string
  bookTitle: string
  api: string
  format: string | null
  outcome: string
  reason: string | null
  deviceName: string | null
  userAgent: string | null
  clientModified: string | null
  fromProgression: number | null
  fromDeviceName: string | null
  fromLocation: string | null
  toProgression: number | null
  toLocation: string | null
}

function percent(value: number | null) {
  return value === null ? "?" : `${(value * 100).toFixed(1)}%`
}

export function formatSyncEntry(entry: DiagnosticsSyncEntry) {
  const device = entry.deviceName ?? entry.userAgent ?? "unknown device"
  const format = entry.format ? ` ${entry.format}` : ""
  const reason = entry.reason ? ` (${entry.reason})` : ""
  const user = entry.userName ? ` · ${entry.userName}` : ""
  const from =
    entry.fromProgression === null
      ? "nothing stored"
      : `${percent(entry.fromProgression)} from ${entry.fromDeviceName ?? "unknown device"} at ${entry.fromLocation ?? "?"}`
  return [
    `${entry.receivedAt} ${entry.outcome.toUpperCase()}${reason} · ${entry.bookTitle} · ${entry.api}${format} · ${device}${user}`,
    `  sent ${percent(entry.toProgression)} at ${entry.toLocation ?? "?"}, device time ${entry.clientModified ?? "?"}`,
    `  before: ${from}`,
  ].join("\n")
}

export type DiagnosticsInput = {
  generatedAt: Date
  days: number
  build: Record<string, unknown>
  logLevel: string
  uptimeSeconds: number
  sync: DiagnosticsSyncEntry[]
  logLines: DiagnosticsLogLine[]
  maxBytes?: number
}

/** The whole export as text, at most `maxBytes` long */
export function buildDiagnostics(input: DiagnosticsInput): string {
  const maxBytes = input.maxBytes ?? DIAGNOSTICS_MAX_BYTES
  const header = [
    "Storyteller diagnostics",
    `Generated: ${input.generatedAt.toISOString()}`,
    `Covers: the last ${input.days} day(s), times in UTC`,
    `Build: ${JSON.stringify(input.build)}`,
    `Node: ${process.version}`,
    `Log level: ${input.logLevel}`,
    `Up for: ${Math.round(input.uptimeSeconds / 60)} min`,
    "",
  ].join("\n")

  const syncText = [
    `== Sync log: positions devices sent (${input.sync.length}, newest first) ==`,
    ...input.sync.map(formatSyncEntry),
    "",
  ].join("\n")

  const budget = Math.max(
    0,
    maxBytes -
      Buffer.byteLength(header, "utf-8") -
      Buffer.byteLength(syncText, "utf-8") -
      200,
  )
  const { kept, dropped } = fitLogLines(input.logLines, budget)
  const logText = [
    `== Server log: info and above, repeats folded (${kept.length} lines${
      dropped ? `, ${dropped} older or info lines left out to stay small` : ""
    }) ==`,
    ...kept.map(formatLogLine),
    "",
  ].join("\n")

  const text = `${header}\n${syncText}\n${logText}`
  // The sync log alone could pass the limit on a very busy server
  return Buffer.byteLength(text, "utf-8") > maxBytes
    ? `${Buffer.from(text, "utf-8")
        .subarray(0, maxBytes - 40)
        .toString("utf-8")}\n… (cut to stay small)\n`
    : text
}
