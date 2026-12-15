import { type Insertable, type Selectable } from "kysely"

import { type UUID } from "@/uuid"

import { db } from "./db"
import { type DB } from "./schema"

export type Bookmark = Selectable<DB["bookmark"]>
export type NewBookmark = Omit<Insertable<DB["bookmark"]>, "locator"> & {
  locator: string
}

export async function getBookBookmarks(bookUuid: UUID) {
  return await db
    .selectFrom("bookmark")
    .selectAll()
    .where("bookUuid", "=", bookUuid)
    .execute()
}

export async function createBookmark(bookmark: NewBookmark) {
  await db
    .insertInto("bookmark")
    .values({
      modifiedAt: new Date().toISOString(),
      ...bookmark,
    } as unknown as Insertable<DB["bookmark"]>)
    .execute()
}

/** Deletes bookmarks here, and everywhere else at the next sync. */
export async function deleteBookmarks(bookUuid: UUID, bookmarkUuids: UUID[]) {
  if (!bookmarkUuids.length) return
  await db.transaction().execute(async (tr) => {
    const existing = await tr
      .selectFrom("bookmark")
      .select("uuid")
      .where("bookUuid", "=", bookUuid)
      .where("uuid", "in", bookmarkUuids)
      .execute()
    if (!existing.length) return
    const deletedAt = new Date().toISOString()
    await tr
      .insertInto("annotationDeletion")
      .values(existing.map(({ uuid }) => ({ uuid, bookUuid, deletedAt })))
      .onConflict((oc) => oc.doNothing())
      .execute()
    await tr
      .deleteFrom("bookmark")
      .where("bookUuid", "=", bookUuid)
      .where("uuid", "in", bookmarkUuids)
      .execute()
  })
}
