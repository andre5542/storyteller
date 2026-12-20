import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { readFile, unlink } from "node:fs/promises"

import { scratchPath } from "@storyteller/fs"

/**
 * Cuts one small chunk of an audiobook file for the watch: AAC in a real M4A
 * container (the moov atom is how Garmin's player learns a track's length),
 * mono 96 kbps by default, every tag stripped (some ID3 text breaks playback
 * on Garmin hardware), speed baked in with atempo because Garmin's player has
 * no speed control. Same output as the WatchShelf sidecar's fmt=m4a3.
 */

export const SPEEDS = new Set([100, 125, 150, 175, 200])

const BITRATE_KBPS = boundedInt(
  process.env["WATCH_AUDIO_BITRATE_KBPS"],
  32,
  320,
  96,
)
const CHANNELS = boundedInt(process.env["WATCH_AUDIO_CHANNELS"], 1, 2, 1)
const TIMEOUT_MS = boundedInt(
  process.env["WATCH_TRANSCODE_TIMEOUT_MS"],
  1000,
  600_000,
  90_000,
)
const CONCURRENCY = boundedInt(
  process.env["WATCH_TRANSCODE_CONCURRENCY"],
  1,
  8,
  2,
)

export const watchAudioKbps = BITRATE_KBPS

function boundedInt(
  raw: string | undefined,
  min: number,
  max: number,
  fallback: number,
) {
  const n = Number(raw)
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback
}

export function chunkArgs(
  source: string,
  out: string,
  start: number | null,
  end: number | null,
  speed: number,
) {
  const args = ["-hide_banner", "-loglevel", "error", "-nostdin"]
  if (start !== null) args.push("-ss", String(start))
  // Bound the INPUT before atempo: an output-side -t is measured after the
  // tempo change, so a 180 s chunk at 1.5x would overlap the next one.
  if (start !== null && end !== null)
    args.push("-t", String(Math.max(0, end - start)))
  else if (end !== null) args.push("-to", String(end))
  args.push("-i", source)
  args.push("-map_metadata", "-1", "-map_chapters", "-1", "-vn")
  if (speed !== 100) args.push("-filter:a", `atempo=${speed / 100}`)
  args.push(
    "-map",
    "0:a:0",
    "-c:a",
    "aac",
    "-b:a",
    `${BITRATE_KBPS}k`,
    "-ac",
    String(CHANNELS),
    "-ar",
    "44100",
    "-movflags",
    "+faststart",
    "-f",
    "ipod",
    "-y",
    out,
  )
  return args
}

let running = 0
const waiting: (() => void)[] = []

async function slot() {
  if (running < CONCURRENCY) {
    running += 1
    return
  }
  await new Promise<void>((resolve) => waiting.push(resolve))
  running += 1
}

function release() {
  running -= 1
  waiting.shift()?.()
}

export class TranscodeError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

/** Runs ffmpeg into a temp file and returns the whole chunk. */
export async function transcodeChunk(
  source: string,
  start: number | null,
  end: number | null,
  speed: number,
): Promise<Buffer> {
  const out = scratchPath(`storyteller-watch-${randomUUID()}.m4a`)
  await slot()
  try {
    await new Promise<void>((resolve, reject) => {
      const ff = spawn("ffmpeg", chunkArgs(source, out, start, end, speed), {
        stdio: ["ignore", "ignore", "pipe"],
      })
      let stderr = ""
      ff.stderr.on("data", (d: Buffer) => {
        if (stderr.length < 4000) stderr += d.toString()
      })
      const timer = setTimeout(() => {
        ff.kill("SIGKILL")
        reject(new TranscodeError("transcode timed out", 504))
      }, TIMEOUT_MS)
      ff.on("error", (e) => {
        clearTimeout(timer)
        reject(new TranscodeError(`ffmpeg error: ${e.message}`, 502))
      })
      ff.on("close", (code) => {
        clearTimeout(timer)
        if (code === 0) resolve()
        else
          reject(
            new TranscodeError(`ffmpeg exited ${code}: ${stderr.trim()}`, 502),
          )
      })
    })
    return await readFile(out)
  } finally {
    release()
    await unlink(out).catch(() => undefined)
  }
}
