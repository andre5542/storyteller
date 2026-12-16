import { type Insertable } from "kysely"

import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"
import {
  type AnnotationFormat,
  type LocalBookmark,
  type LocalDeletion,
  type LocalHighlight,
  type PullChange,
} from "@/store/annotationSyncFormat"
import { type UUID } from "@/uuid"

import { db } from "./db"
import { type DB } from "./schema"

export async function getAnnotationSyncDeviceId() {
  const row = await db
    .selectFrom("annotationSyncDevice")
    .select("id")
    .executeTakeFirst()
  return row?.id ?? null
}

/** The server a book came from, and which copy of it the reader opens */
export async function getAnnotationSyncBook(bookUuid: UUID) {
  const row = await db
    .selectFrom("book")
    .leftJoin("readaloud", "readaloud.bookUuid", "book.uuid")
    .select(["book.serverUuid", "readaloud.downloadStatus"])
    .where("book.uuid", "=", bookUuid)
    .executeTakeFirst()
  if (!row?.serverUuid) return null
  return {
    serverUuid: row.serverUuid,
    // The reader opens the read-aloud copy when it's on the device
    format: (row.downloadStatus === "DOWNLOADED"
      ? "readaloud"
      : "ebook") as AnnotationFormat,
  }
}

export async function getAnnotationSyncState(bookUuid: UUID) {
  return (
    (await db
      .selectFrom("annotationSync")
      .selectAll()
      .where("bookUuid", "=", bookUuid)
      .executeTakeFirst()) ?? null
  )
}

export async function saveAnnotationSyncState(
  bookUuid: UUID,
  cursor: string,
  format: AnnotationFormat,
) {
  const syncedAt = new Date().toISOString()
  await db
    .insertInto("annotationSync")
    .values({ bookUuid, cursor, format, syncedAt })
    .onConflict((oc) =>
      oc.column("bookUuid").doUpdateSet({ cursor, format, syncedAt }),
    )
    .execute()
}

/** This book's highlights, bookmarks and unsent deletions, as the sync sees them */
export async function getLocalAnnotations(bookUuid: UUID): Promise<{
  highlights: LocalHighlight[]
  bookmarks: LocalBookmark[]
  deletions: LocalDeletion[]
}> {
  const [highlights, bookmarks, deletions] = await Promise.all([
    db
      .selectFrom("highlight")
      .selectAll()
      .where("bookUuid", "=", bookUuid)
      .execute(),
    db
      .selectFrom("bookmark")
      .selectAll()
      .where("bookUuid", "=", bookUuid)
      .execute(),
    db
      .selectFrom("annotationDeletion")
      .selectAll()
      .where("bookUuid", "=", bookUuid)
      .execute(),
  ])
  return { highlights, bookmarks, deletions }
}

/**
 * Marks a highlight or bookmark as sent, unless it changed again while it was
 * being sent (then it goes out again next time).
 */
export async function markAnnotationSent(uuid: UUID, sentModified: string) {
  await db
    .updateTable("highlight")
    .set({ dirty: "false", modifiedAt: sentModified })
    .where("uuid", "=", uuid)
    .where((eb) =>
      eb.or([
        eb("modifiedAt", "=", sentModified),
        eb("modifiedAt", "is", null),
      ]),
    )
    .execute()
  await db
    .updateTable("bookmark")
    .set({ dirty: "false", modifiedAt: sentModified })
    .where("uuid", "=", uuid)
    .where((eb) =>
      eb.or([
        eb("modifiedAt", "=", sentModified),
        eb("modifiedAt", "is", null),
      ]),
    )
    .execute()
}

export async function forgetSentDeletion(uuid: UUID) {
  await db.deleteFrom("annotationDeletion").where("uuid", "=", uuid).execute()
}

/** Applies changes from the server. None of them count as changes to send. */
export async function applyPulledAnnotations(
  bookUuid: UUID,
  plan: PullChange[],
) {
  if (!plan.length) return
  await db.transaction().execute(async (tr) => {
    for (const change of plan) {
      switch (change.type) {
        case "deleteHighlight":
          await tr
            .deleteFrom("highlight")
            .where("uuid", "=", change.uuid)
            .execute()
          break
        case "deleteBookmark":
          await tr
            .deleteFrom("bookmark")
            .where("uuid", "=", change.uuid)
            .execute()
          break
        case "addHighlight":
          await tr
            .insertInto("highlight")
            .values({
              uuid: change.uuid,
              bookUuid,
              color: change.color,
              locator: locatorJson(change.locator),
              note: change.note,
              style: change.style,
              modifiedAt: change.modifiedAt,
              dirty: "false",
            } as unknown as Insertable<DB["highlight"]>)
            .onConflict((oc) => oc.doNothing())
            .execute()
          break
        case "updateHighlight":
          await tr
            .updateTable("highlight")
            .set({
              color: change.color,
              note: change.note,
              style: change.style,
              modifiedAt: change.modifiedAt,
              dirty: "false",
              ...(change.locator && {
                locator: locatorJson(
                  change.locator,
                ) as unknown as ReadiumLocator,
              }),
            })
            .where("uuid", "=", change.uuid)
            .where("dirty", "=", "false")
            .execute()
          break
        case "addBookmark":
          await tr
            .insertInto("bookmark")
            .values({
              uuid: change.uuid,
              bookUuid,
              locator: locatorJson(change.locator),
              note: change.note,
              modifiedAt: change.modifiedAt,
              dirty: "false",
            } as unknown as Insertable<DB["bookmark"]>)
            .onConflict((oc) => oc.doNothing())
            .execute()
          break
        case "updateBookmark":
          await tr
            .updateTable("bookmark")
            .set({
              note: change.note,
              modifiedAt: change.modifiedAt,
              dirty: "false",
            })
            .where("uuid", "=", change.uuid)
            .where("dirty", "=", "false")
            .execute()
          break
      }
    }
  })
}

/** Locators are stored as JSON text, like createHighlight does */
function locatorJson(locator: ReadiumLocator) {
  return JSON.stringify(locator)
}
