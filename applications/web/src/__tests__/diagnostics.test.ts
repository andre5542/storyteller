import assert from "node:assert"
import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, it } from "vitest"

import {
  type DiagnosticsLogLine,
  buildDiagnostics,
  fitLogLines,
  formatLogLine,
  formatLogRecord,
  readDiagnosticsLog,
} from "@/diagnostics"
import { listLogFiles } from "@/logFiles"

function record(level: number, time: number, msg: string, extra = {}) {
  return JSON.stringify({ level, time, msg, pid: 1, hostname: "x", ...extra })
}

describe("diagnostics log reading", () => {
  it("keeps info and above, folds repeats and keeps raw lines", async () => {
    const dir = await mkdtemp(join(tmpdir(), "st-diagnostics-"))
    await writeFile(
      join(dir, "storyteller-2026-12-14.log"),
      [
        record(30, 1000, "Syncing changelog"),
        record(30, 2000, "Syncing changelog"),
        record(30, 3000, "Syncing changelog"),
        record(20, 3500, "debug noise"),
        "▲ Next.js 15 started",
        record(50, 4000, "Transcription failed", {
          ctx: "worker",
          err: {
            type: "Error",
            message: "getaddrinfo ENOTFOUND",
            stack: [
              "Error: x",
              ...Array.from({ length: 12 }, (_, i) => `at f${i}`),
            ].join("\n"),
          },
        }),
      ].join("\n") + "\n",
    )
    const [file] = await listLogFiles(dir)
    assert.ok(file)
    const lines = await readDiagnosticsLog(file)

    assert.strictEqual(lines.length, 3)
    const first = lines[0]
    assert.ok(first)
    assert.strictEqual(first.repeats, 3)
    assert.match(formatLogLine(first), /Syncing changelog \(×3\)$/)
    assert.match(lines[1]?.text ?? "", /Next\.js 15 started/)
    const error = lines[2]?.text ?? ""
    assert.match(error, /^worker Transcription failed/)
    assert.match(error, /error: Error: getaddrinfo ENOTFOUND/)
    assert.match(error, /stack cut/)
    assert.doesNotMatch(error, /at f9/)
  })

  it("formats a record without a message", () => {
    assert.strictEqual(formatLogRecord({ level: 30, time: 1 }), "")
  })
})

describe("fitLogLines", () => {
  const line = (time: number, level: number): DiagnosticsLogLine => ({
    time,
    level,
    text: "x".repeat(100),
    repeats: 1,
  })

  it("keeps everything when it fits", () => {
    const lines = [line(1, 30), line(2, 50)]
    assert.deepStrictEqual(fitLogLines(lines, 10_000), {
      kept: lines,
      dropped: 0,
    })
  })

  it("drops the oldest info lines before any warning", () => {
    const lines = [line(1, 30), line(2, 50), line(3, 30), line(4, 40)]
    const size = Buffer.byteLength(formatLogLine(line(1, 30))) + 1
    const { kept, dropped } = fitLogLines(lines, size * 3)
    assert.strictEqual(dropped, 1)
    assert.deepStrictEqual(
      kept.map((l) => l.time),
      [2, 3, 4],
    )
    const tight = fitLogLines(lines, size * 2)
    assert.deepStrictEqual(
      tight.kept.map((l) => l.time),
      [2, 4],
    )
    const tighter = fitLogLines(lines, size)
    assert.deepStrictEqual(
      tighter.kept.map((l) => l.time),
      [4],
    )
  })
})

describe("buildDiagnostics", () => {
  const base = {
    generatedAt: new Date("2026-12-14T15:00:00Z"),
    days: 3,
    build: { version: "2.12.0", commit: "abc123" },
    logLevel: "info",
    uptimeSeconds: 600,
  }

  it("writes the header, the sync log and the server log", () => {
    const text = buildDiagnostics({
      ...base,
      sync: [
        {
          userName: "andre",
          receivedAt: "2026-12-13T21:16:56.000Z",
          bookTitle: "Le livre",
          api: "v3",
          format: "ebook",
          outcome: "accepted",
          reason: null,
          deviceName: "X3",
          userAgent: null,
          clientModified: "2026-12-13T20:41:40.000Z",
          fromProgression: 0.5,
          fromDeviceName: "Kindle",
          fromLocation: "Chapitre 30",
          toProgression: 0.699,
          toLocation: "Chapitre 32",
        },
      ],
      logLines: [{ time: 0, level: 50, text: "boom", repeats: 1 }],
    })
    assert.match(text, /"commit":"abc123"/)
    assert.match(text, /ACCEPTED · Le livre · v3 ebook · X3 · andre/)
    assert.match(text, /sent 69\.9% at Chapitre 32/)
    assert.match(text, /before: 50\.0% from Kindle at Chapitre 30/)
    assert.match(text, /1970-01-01T00:00:00\.000Z ERROR boom/)
  })

  it("stays under the size limit and says what it left out", () => {
    const logLines = Array.from({ length: 5000 }, (_, i) => ({
      time: i,
      level: i % 10 === 0 ? 50 : 30,
      text: `line ${i} ${"y".repeat(80)}`,
      repeats: 1,
    }))
    const maxBytes = 64 * 1024
    const text = buildDiagnostics({ ...base, sync: [], logLines, maxBytes })
    assert.ok(Buffer.byteLength(text) <= maxBytes)
    assert.match(text, /lines left out to stay small/)
    // The newest error survives; old info lines go first
    assert.match(text, /line 4990 /)
    assert.doesNotMatch(text, /line 1 y/)
  })
})
