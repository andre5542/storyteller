import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { loadCtcModel, resolveCtcRun } from "@storyteller/ghost-story"

import { hashAudioStream } from "../../common/ffmpeg.ts"
import { emit } from "../emit.ts"

vi.mock("@storyteller/ghost-story", async (original) => ({
  ...(await original<object>()),
  loadCtcModel: vi.fn(() => Promise.reject(new Error("transcribing again"))),
}))

let root!: string
let audio!: string
let emissions!: string

async function finishedByServer(model: "quartznet15x5" | "mms") {
  const run = resolveCtcRun({ model, language: "en", device: "cpu" })
  await writeFile(join(emissions, "one.emissions"), "from the server")
  await writeFile(
    join(emissions, "one.identity"),
    JSON.stringify({
      engine: "ctc-server",
      model: run.variant,
      // A GPU runs half precision, the fallback's cpu does not
      dtype: "fp16",
      chunkSeconds: run.chunkSeconds,
      startOffsetSeconds: run.startOffsetSeconds,
      endOffsetSeconds: run.endOffsetSeconds,
      audioHash: await hashAudioStream(join(audio, "one.mp3")),
    }),
  )
}

const emitLocally = (reuseServerEmissions: boolean) =>
  emit(audio, emissions, {
    engine: "ctc-local",
    device: "cpu",
    model: "quartznet15x5",
    language: new Intl.Locale("en"),
    reuseServerEmissions,
  })

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "storyteller-align-reuse-"))
  audio = join(root, "audio")
  emissions = join(root, "emissions")
  await mkdir(audio)
  await mkdir(emissions)
  await promisify(execFile)("ffmpeg", [
    ...["-v", "error", "-f", "lavfi", "-i", "sine=duration=1"],
    join(audio, "one.mp3"),
  ])
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

it("keeps a track the server finished with the same model", async () => {
  await finishedByServer("quartznet15x5")
  await emitLocally(true)
  expect(loadCtcModel).not.toHaveBeenCalled()
  expect(await readFile(join(emissions, "one.emissions"), "utf-8")).toBe(
    "from the server",
  )
})

it("transcribes a track again when the server ran another model", async () => {
  await finishedByServer("mms")
  await expect(emitLocally(true)).rejects.toThrow("transcribing again")
})

it("transcribes a server's track again when not asked to keep it", async () => {
  await finishedByServer("quartznet15x5")
  await expect(emitLocally(false)).rejects.toThrow("transcribing again")
})
