import { sql } from "kysely"

import { MAX_OUTBOX, type SessionPayload } from "@/store/readingSessionTracker"
import { type UUID } from "@/uuid"

import { db } from "./db"

export type OutboxSession = {
  uuid: UUID
  revision: number
  payload: SessionPayload
}

/** Saves the newest copy of a session, replacing an older one */
export async function saveOutboxSession(
  serverUuid: UUID,
  payload: SessionPayload,
) {
  const now = new Date().toISOString()
  await db
    .insertInto("readingSessionOutbox")
    .values({
      uuid: payload.uuid,
      serverUuid,
      payload: JSON.stringify(payload),
      updatedAt: now,
    })
    .onConflict((oc) =>
      oc.column("uuid").doUpdateSet({
        payload: JSON.stringify(payload),
        revision: sql<number>`revision + 1`,
        updatedAt: now,
      }),
    )
    .execute()

  // Past the cap, the oldest sessions go first
  await db
    .deleteFrom("readingSessionOutbox")
    .where(
      "uuid",
      "not in",
      db
        .selectFrom("readingSessionOutbox")
        .select("uuid")
        .orderBy("updatedAt", "desc")
        .limit(MAX_OUTBOX),
    )
    .execute()
}

export async function getOutboxServers() {
  const rows = await db
    .selectFrom("readingSessionOutbox")
    .select("serverUuid")
    .distinct()
    .execute()
  return rows.map((row) => row.serverUuid)
}

export async function getOutboxSessions(
  serverUuid: UUID,
  limit: number,
): Promise<OutboxSession[]> {
  const rows = await db
    .selectFrom("readingSessionOutbox")
    .select(["uuid", "revision", "payload"])
    .where("serverUuid", "=", serverUuid)
    .orderBy("updatedAt")
    .limit(limit)
    .execute()
  return rows.map((row) => ({
    uuid: row.uuid,
    revision: row.revision,
    // The JSON plugin may already have parsed the column
    payload: (typeof row.payload === "string"
      ? JSON.parse(row.payload)
      : row.payload) as SessionPayload,
  }))
}

/** Removes the copy that was sent, unless a newer one was saved meanwhile */
export async function removeSentSession(uuid: UUID, revision: number) {
  await db
    .deleteFrom("readingSessionOutbox")
    .where("uuid", "=", uuid)
    .where("revision", "=", revision)
    .execute()
}
