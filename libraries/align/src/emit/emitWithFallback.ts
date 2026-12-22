import {
  EmissionServerError,
  type TimingAggregator,
  fetchEmissionCapabilities,
} from "@storyteller/ghost-story"
import {
  type CtcEngine,
  ctcModelLanguages,
} from "@storyteller/ghost-story/constants"

import { type EmitOptions, emit } from "./emit.ts"

/**
 * The only model the fallback runs. It downloads about 190 MB per language and
 * needs a few hundred MB of memory, where MMS downloads 1.3 GB and needs more
 * than a small server may have.
 */
const FALLBACK_MODEL = "quartznet15x5"

const PROBE_TIMEOUT = 10_000

/** What a reverse proxy answers when the server behind it is gone. */
const GATEWAY_ERRORS = [502, 503, 504]

export interface EmitWithFallbackOptions extends EmitOptions {
  /** Do the work on this machine when the ctc-server can't be reached. */
  fallbackToLocal?: boolean | null | undefined
}

export interface EmitWithFallbackResult {
  timing: TimingAggregator
  /** Where the emissions were made in the end. */
  engine: CtcEngine
}

/**
 * Asks the server whether it is there, rather than reading it off the error: a
 * server can go away halfway through an upload or a download, which surfaces in
 * many ways. Any answer at all, a rejected key included, means it is up and the
 * problem is one the user has to see.
 */
async function isServerDown(options: EmitOptions): Promise<boolean> {
  if (!options.serverUrl) return false
  try {
    await fetchEmissionCapabilities(
      {
        url: options.serverUrl,
        apiKey: options.serverApiKey,
        timeout: PROBE_TIMEOUT,
      },
      AbortSignal.timeout(PROBE_TIMEOUT),
    )
    return false
  } catch (error) {
    if (!(error instanceof EmissionServerError)) return false
    const { status } = error
    return status === null || GATEWAY_ERRORS.includes(status)
  }
}

/**
 * Like `emit`, but when the engine is a ctc-server that is down and
 * `fallbackToLocal` is on, makes the emissions on this machine instead. Tracks
 * the server had already finished are kept when it ran the same model.
 */
export async function emitWithFallback(
  input: string,
  output: string,
  options: EmitWithFallbackOptions,
): Promise<EmitWithFallbackResult> {
  const { fallbackToLocal, ...emitOptions } = options
  const engine =
    options.engine ?? (options.serverUrl ? "ctc-server" : "ctc-local")

  try {
    return { timing: await emit(input, output, emitOptions), engine }
  } catch (error) {
    if (
      engine !== "ctc-server" ||
      !fallbackToLocal ||
      options.signal?.aborted ||
      !(await isServerDown(options))
    ) {
      throw error
    }

    const language = options.language?.language
    if (
      !ctcModelLanguages(FALLBACK_MODEL).some((known) => known === language)
    ) {
      options.logger?.error(
        `The transcription server at ${options.serverUrl} is down, and this machine can't take over: there is no small model for ${language ?? "an unknown language"}`,
      )
      throw error
    }

    options.logger?.warn({
      msg: `The transcription server at ${options.serverUrl} is down, transcribing on this machine instead`,
      err: error,
    })

    const timing = await emit(input, output, {
      ...emitOptions,
      engine: "ctc-local",
      // Not the device from the settings: it may never have been tried here
      device: "cpu",
      model: FALLBACK_MODEL,
      dtype: null,
      batchSize: null,
      reuseServerEmissions: true,
    })
    return { timing, engine: "ctc-local" }
  }
}
