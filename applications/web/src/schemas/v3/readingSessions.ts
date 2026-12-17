import { z } from "zod"

import { uuidv4 } from "@/schemas/uuid.ts"
import { DeviceObjectSchema } from "@/schemas/v3/progress.ts"
import { type UUID } from "@/uuid.ts"

// Fork addition: reading and listening sessions sent by devices, for the
// unified stats. See docs/reading-stats-sync.md for the protocol.

/** Bumped when the stats API changes in a way devices must notice */
export const STATS_API_VERSION = 1

export const SESSION_KINDS = ["read", "listen"] as const
export type SessionKind = (typeof SESSION_KINDS)[number]

export const SESSION_FORMATS = ["ebook", "audiobook", "readaloud"] as const
export type SessionFormat = (typeof SESSION_FORMATS)[number]

export const MAX_SESSION_BATCH_SIZE = 500

/** No single session can be longer than a day */
export const MAX_SESSION_SECONDS = 24 * 60 * 60

/**
 * The user setting that holds how many minutes of reading or listening a day
 * needs to count toward the streak.
 */
export const STREAK_MINIMUM_SETTING = "statsStreakMinimumMinutes"
export const DEFAULT_STREAK_MINIMUM_MINUTES = 5

const SessionIdSchema = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    "Must be a UUID",
  )
  .transform((value) => value.toLowerCase() as UUID)

/**
 * One reading or listening session as a device sends it. The device keeps
 * the id it made for the session and may send the session again, with a
 * later end and a larger total, while it is still open. `seconds` is active
 * time in real clock seconds, with idle pauses left out; for listening it is
 * never audio time at the playback speed.
 */
export const ReadingSessionInputSchema = z
  .object({
    uuid: SessionIdSchema,
    book: uuidv4,
    kind: z.enum(SESSION_KINDS),
    format: z.enum(SESSION_FORMATS).nullish(),
    device: DeviceObjectSchema,
    started: z.iso.datetime({ offset: true }),
    ended: z.iso.datetime({ offset: true }),
    seconds: z.number().int().min(0).max(MAX_SESSION_SECONDS),
    /** Minutes east of UTC on the device when the session started */
    utcOffset: z.number().int().min(-840).max(840).nullish(),
    startProgression: z.number().min(0).max(1).nullish(),
    endProgression: z.number().min(0).max(1).nullish(),
    pages: z.number().int().min(0).max(100_000).nullish(),
  })
  .superRefine((value, ctx) => {
    const started = Date.parse(value.started)
    const ended = Date.parse(value.ended)
    if (ended < started) {
      ctx.addIssue({
        code: "custom",
        path: ["ended"],
        message: "A session can't end before it starts.",
      })
    } else if (ended - started > MAX_SESSION_SECONDS * 1000) {
      ctx.addIssue({
        code: "custom",
        path: ["ended"],
        message: "A session can't last longer than a day.",
      })
    }
    if (value.kind === "read" && value.format === "audiobook") {
      ctx.addIssue({
        code: "custom",
        path: ["format"],
        message: "Reading can't happen in the audiobook.",
      })
    }
  })
  .transform((value) => ({
    ...value,
    // Without a format, reading is in the ebook and listening in the
    // audiobook. Read-along sends "readaloud" and counts as listening.
    format: (value.format ??
      (value.kind === "read" ? "ebook" : "audiobook")) as SessionFormat,
  }))

export type ReadingSessionInput = z.infer<typeof ReadingSessionInputSchema>

export const ReadingSessionBatchSchema = z.object({
  sessions: z.array(z.unknown()).max(MAX_SESSION_BATCH_SIZE),
})

export type ReadingSessionUpsertStatus =
  | "created"
  | "updated"
  | "unchanged"
  | "rejected"

export type ReadingSessionUpsertResult = {
  uuid: string | null
  status: ReadingSessionUpsertStatus
  error?: string
}
