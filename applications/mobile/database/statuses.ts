import { type Selectable } from "kysely"

import { type UUID } from "@/uuid"

import { db } from "./db"
import { type DB } from "./schema"

export type Status = Selectable<DB["status"]>

/**
 * The local stand-in for "no reading status" on the server. It syncs as a
 * null status and is listed after the server's statuses, as on the web.
 */
export const NO_STATUS_NAME = "None"

export function isNoStatus(status: { name: string } | null | undefined) {
  return status?.name === NO_STATUS_NAME
}

export function getStatus(uuid: UUID) {
  return db
    .selectFrom("status")
    .selectAll()
    .where("uuid", "=", uuid)
    .executeTakeFirstOrThrow()
}
export function getStatusByName(name: string) {
  return db
    .selectFrom("status")
    .selectAll()
    .where("name", "=", name)
    .executeTakeFirstOrThrow()
}

export async function getStatuses() {
  const statuses = await db.selectFrom("status").selectAll().execute()
  return [
    ...statuses.filter((status) => !isNoStatus(status)),
    ...statuses.filter(isNoStatus),
  ]
}

export function getDirtyStatuses() {
  return db
    .selectFrom("status")
    .selectAll("status")
    .innerJoin("bookToStatus", "bookToStatus.statusUuid", "status.uuid")
    .select(["bookToStatus.bookUuid", "bookToStatus.dirty"])
    .where("bookToStatus.dirty", "=", "true")
    .execute()
}

export async function setBookStatusClean(bookUuid: UUID) {
  await db
    .updateTable("bookToStatus")
    .set({ dirty: "false" })
    .where("bookUuid", "=", bookUuid)
    .execute()
}
