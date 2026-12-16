import { type Insertable, type Selectable, type Updateable } from "kysely"

import { type UUID } from "@/uuid"

import { db } from "./db"
import { type DB } from "./schema"

export type Highlight = Selectable<DB["highlight"]>
export type HighlightUpdate = Updateable<DB["highlight"]>
export type NewHighlight = Omit<Insertable<DB["highlight"]>, "locator"> & {
  locator: string
}

export async function getHighlight(uuid: UUID) {
  return (
    (await db
      .selectFrom("highlight")
      .selectAll()
      .where("uuid", "=", uuid)
      .executeTakeFirst()) ?? null
  )
}

export async function getBookHighlights(bookUuid: UUID) {
  return await db
    .selectFrom("highlight")
    .selectAll()
    .where("bookUuid", "=", bookUuid)
    .execute()
}

export async function createHighlight(highlight: NewHighlight) {
  await db
    .insertInto("highlight")
    .values({
      modifiedAt: new Date().toISOString(),
      ...highlight,
    } as unknown as Insertable<DB["highlight"]>)
    .execute()
}

/** A change made on this device; it's sent to the server at the next sync. */
export async function updateHighlight(uuid: UUID, update: HighlightUpdate) {
  await db
    .updateTable("highlight")
    .set({ ...update, dirty: "true", modifiedAt: new Date().toISOString() })
    .where("uuid", "=", uuid)
    .execute()
}

/** Deletes a highlight here, and everywhere else at the next sync. */
export async function deleteHighlight(uuid: UUID) {
  await db.transaction().execute(async (tr) => {
    const highlight = await tr
      .selectFrom("highlight")
      .select("bookUuid")
      .where("uuid", "=", uuid)
      .executeTakeFirst()
    if (!highlight) return
    await tr
      .insertInto("annotationDeletion")
      .values({
        uuid,
        bookUuid: highlight.bookUuid,
        deletedAt: new Date().toISOString(),
      })
      .onConflict((oc) => oc.doNothing())
      .execute()
    await tr.deleteFrom("highlight").where("uuid", "=", uuid).execute()
  })
}
