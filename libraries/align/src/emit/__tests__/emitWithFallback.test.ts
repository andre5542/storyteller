import { beforeEach, describe, expect, it, vi } from "vitest"

import {
  EmissionServerError,
  createAggregator,
  fetchEmissionCapabilities,
} from "@storyteller/ghost-story"

import { emit } from "../emit.ts"
import {
  type EmitWithFallbackOptions,
  emitWithFallback,
} from "../emitWithFallback.ts"

vi.mock("../emit.ts", () => ({ emit: vi.fn() }))
vi.mock("@storyteller/ghost-story", async (original) => ({
  ...(await original<object>()),
  fetchEmissionCapabilities: vi.fn(),
}))

const mockedEmit = vi.mocked(emit)
const failure = new Error("the server side failed")

const probe = vi.mocked(fetchEmissionCapabilities)

const serverUrl = "http://gpu-box.example:8765"

const run = (options: Partial<EmitWithFallbackOptions> = {}) =>
  emitWithFallback("audio", "emissions", {
    engine: "ctc-server",
    model: "mms",
    dtype: "fp16",
    batchSize: 4,
    device: "webgpu",
    language: new Intl.Locale("en"),
    serverUrl,
    fallbackToLocal: true,
    ...options,
  })

beforeEach(() => {
  mockedEmit.mockReset()
  mockedEmit.mockRejectedValueOnce(failure)
  mockedEmit.mockResolvedValue(createAggregator())
  probe.mockReset()
  probe.mockRejectedValue(new EmissionServerError("connection refused", null))
})

describe("emitWithFallback", () => {
  it("transcribes here with the small model on the cpu when the server is gone", async () => {
    const result = await run()

    expect(result.engine).toBe("ctc-local")
    expect(mockedEmit).toHaveBeenCalledTimes(2)
    expect(mockedEmit.mock.calls[1]?.[2]).toMatchObject({
      engine: "ctc-local",
      device: "cpu",
      model: "quartznet15x5",
      dtype: null,
      batchSize: null,
      reuseServerEmissions: true,
    })
  })

  it("takes a proxy's 503 for a server that is gone", async () => {
    probe.mockRejectedValue(new EmissionServerError("bad gateway", 503))
    const result = await run()
    expect(result.engine).toBe("ctc-local")
  })

  it("stays off unless it was turned on", async () => {
    await expect(run({ fallbackToLocal: null })).rejects.toBe(failure)
    expect(mockedEmit).toHaveBeenCalledTimes(1)
  })

  it("keeps the error when the server still answers", async () => {
    probe.mockReset()
    await expect(run()).rejects.toBe(failure)
    expect(mockedEmit).toHaveBeenCalledTimes(1)
  })

  it("keeps the error when the server rejects the API key", async () => {
    probe.mockRejectedValue(new EmissionServerError("wrong key", 401))
    await expect(run()).rejects.toBe(failure)
    expect(mockedEmit).toHaveBeenCalledTimes(1)
  })

  it("does not download the 1.3 GB model for a language without a small one", async () => {
    await expect(run({ language: new Intl.Locale("sv") })).rejects.toBe(failure)
    expect(mockedEmit).toHaveBeenCalledTimes(1)
  })

  it("does not start again after the user stopped it", async () => {
    const abort = new AbortController()
    abort.abort()
    await expect(run({ signal: abort.signal })).rejects.toBe(failure)
    expect(mockedEmit).toHaveBeenCalledTimes(1)
  })
})
