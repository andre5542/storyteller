import { type Kysely, type Transaction } from "kysely"

import { type UUID } from "@/uuid"

import { db } from "./connection"
import type { DB } from "./schema"

export const AUDIOBOOK_KINDS = ["narrated", "tts"] as const
export type AudiobookKind = (typeof AUDIOBOOK_KINDS)[number]

export function isAudiobookKind(value: unknown): value is AudiobookKind {
  return (AUDIOBOOK_KINDS as readonly unknown[]).includes(value)
}

/**
 * One audio version of a book, as clients see it. The first entry is always
 * the book's own audiobook (the primary one), which is what older clients,
 * the read-aloud and OPDS use.
 */
const MAX_LABEL_LENGTH = 200

export type AudiobookVersionDetails = {
  label?: string | null
  kind?: AudiobookKind | null
}

/**
 * Checks a client's label and kind for an audio version. Labels are trimmed,
 * and an empty label means none.
 */
export function parseAudiobookVersionDetails(
  input: unknown,
):
  | { ok: true; details: AudiobookVersionDetails }
  | { ok: false; message: string } {
  if (typeof input !== "object" || input === null) {
    return { ok: false, message: "Expected a JSON object" }
  }
  const { label, kind } = input as Record<string, unknown>
  const details: AudiobookVersionDetails = {}

  if (label !== undefined) {
    if (label !== null && typeof label !== "string") {
      return { ok: false, message: "label must be a string or null" }
    }
    const trimmed = label?.trim() ?? ""
    if (trimmed.length > MAX_LABEL_LENGTH) {
      return {
        ok: false,
        message: `label must be at most ${MAX_LABEL_LENGTH} characters`,
      }
    }
    details.label = trimmed || null
  }

  if (kind !== undefined) {
    if (kind !== null && !isAudiobookKind(kind)) {
      return { ok: false, message: 'kind must be "narrated", "tts" or null' }
    }
    details.kind = kind
  }

  return { ok: true, details }
}

export type AudiobookListEntry = {
  uuid: UUID
  label: string | null
  kind: AudiobookKind | null
  primary: boolean
  duration: number | null
  fileSize: number | null
  /**
   * Whether this version has a read-aloud aligned to it. For the main
   * audiobook that is the book's own read-aloud; another version keeps the
   * read-aloud it had when it was last the main one.
   */
  aligned: boolean
}

export type AudiobookVersionRow = {
  uuid: UUID
  label: string | null
  kind: AudiobookKind | null
  duration: number | null
  fileSize: number | null
  createdAt: string
  readaloudAlignedAt: string | null
}

export type AudiobookVersionReadaloud = {
  readaloudAlignedAt: string | null
  readaloudAlignedWith: string | null
  readaloudAlignedByStorytellerVersion: string | null
}

const VERSION_COLUMNS = [
  "uuid",
  "label",
  "kind",
  "duration",
  "fileSize",
  "createdAt",
  "readaloudAlignedAt",
] as const

export function buildAudiobookList(
  primary: {
    uuid: UUID
    duration: number | null
    fileSize: number | null
  } | null,
  primaryInfo: { label: string | null; kind: AudiobookKind | null } | null,
  versions: AudiobookVersionRow[],
  primaryAligned = false,
): AudiobookListEntry[] {
  if (!primary) return []
  return [
    {
      uuid: primary.uuid,
      label: primaryInfo?.label ?? null,
      kind: primaryInfo?.kind ?? null,
      primary: true,
      duration: primary.duration,
      fileSize: primary.fileSize,
      aligned: primaryAligned,
    },
    ...versions.map((version) => ({
      uuid: version.uuid,
      label: version.label,
      kind: version.kind,
      primary: false,
      duration: version.duration,
      fileSize: version.fileSize,
      aligned: !!version.readaloudAlignedAt,
    })),
  ]
}

type Executor = Kysely<DB> | Transaction<DB>

export async function listAudiobookVersions(
  bookUuid: UUID,
  executor: Executor = db,
): Promise<AudiobookVersionRow[]> {
  return await executor
    .selectFrom("audiobookVersion")
    .select(VERSION_COLUMNS)
    .where("bookUuid", "=", bookUuid)
    .orderBy("createdAt", "asc")
    .orderBy("uuid", "asc")
    .execute()
}

export async function getAudiobookVersion(
  bookUuid: UUID,
  uuid: UUID,
  executor: Executor = db,
): Promise<AudiobookVersionRow | null> {
  const row = await executor
    .selectFrom("audiobookVersion")
    .select(VERSION_COLUMNS)
    .where("bookUuid", "=", bookUuid)
    .where("uuid", "=", uuid)
    .executeTakeFirst()
  return row ?? null
}

export async function insertAudiobookVersion(
  values: {
    uuid: UUID
    bookUuid: UUID
    label: string | null
    kind: AudiobookKind | null
    duration: number | null
    fileSize: number | null
  } & Partial<AudiobookVersionReadaloud>,
  executor: Executor = db,
) {
  await executor.insertInto("audiobookVersion").values(values).execute()
}

export async function updateAudiobookVersion(
  bookUuid: UUID,
  uuid: UUID,
  update: { label?: string | null; kind?: AudiobookKind | null },
  executor: Executor = db,
): Promise<boolean> {
  if (update.label === undefined && update.kind === undefined) {
    return (await getAudiobookVersion(bookUuid, uuid, executor)) !== null
  }
  const result = await executor
    .updateTable("audiobookVersion")
    .set({ ...update, updatedAt: new Date().toISOString() })
    .where("bookUuid", "=", bookUuid)
    .where("uuid", "=", uuid)
    .executeTakeFirst()
  return result.numUpdatedRows > 0n
}

export async function setAudiobookPrimaryInfo(
  bookUuid: UUID,
  update: { label?: string | null; kind?: AudiobookKind | null },
  executor: Executor = db,
) {
  const existing = await executor
    .selectFrom("audiobookPrimaryInfo")
    .select(["label", "kind"])
    .where("bookUuid", "=", bookUuid)
    .executeTakeFirst()

  const label =
    update.label === undefined ? (existing?.label ?? null) : update.label
  const kind =
    update.kind === undefined ? (existing?.kind ?? null) : update.kind

  await executor
    .insertInto("audiobookPrimaryInfo")
    .values({ bookUuid, label, kind })
    .onConflict((oc) =>
      oc.column("bookUuid").doUpdateSet({
        label,
        kind,
        updatedAt: new Date().toISOString(),
      }),
    )
    .execute()
}

export async function deleteAudiobookVersion(
  bookUuid: UUID,
  uuid: UUID,
  executor: Executor = db,
): Promise<boolean> {
  const result = await executor
    .deleteFrom("audiobookVersion")
    .where("bookUuid", "=", bookUuid)
    .where("uuid", "=", uuid)
    .executeTakeFirst()
  return result.numDeletedRows > 0n
}

/** The alignment details of the read-aloud a version keeps, if any. */
export async function getAudiobookVersionReadaloud(
  bookUuid: UUID,
  uuid: UUID,
  executor: Executor = db,
): Promise<AudiobookVersionReadaloud | null> {
  const row = await executor
    .selectFrom("audiobookVersion")
    .select([
      "readaloudAlignedAt",
      "readaloudAlignedWith",
      "readaloudAlignedByStorytellerVersion",
    ])
    .where("bookUuid", "=", bookUuid)
    .where("uuid", "=", uuid)
    .executeTakeFirst()
  return row ?? null
}
