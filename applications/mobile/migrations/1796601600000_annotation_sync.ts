import { type Kysely, sql } from "kysely"

import { randomUUID } from "@/uuid"

/**
 * Sync highlights and bookmarks with the server (docs/annotation-sync.md).
 *
 * - `dirty` marks a highlight or bookmark this device changed and hasn't sent
 *   yet. Everything already on the device starts dirty, so it is sent the
 *   first time the book syncs.
 * - `modified_at` is when it last changed (ISO 8601), the time the server
 *   uses to keep the newer edit. `updated_at` can't be used: a trigger sets it
 *   on every write, including writes of changes from the server.
 * - `note` and `style` keep what other devices set, so an edit here doesn't
 *   erase them.
 * - `annotation_deletion` remembers deletions until the server has them.
 * - `annotation_sync` is where each book's sync got to.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  for (const table of ["highlight", "bookmark"]) {
    await db.schema
      .alterTable(table)
      .addColumn("dirty", "text", (col) => col.notNull().defaultTo("true"))
      .execute()
    await db.schema.alterTable(table).addColumn("modified_at", "text").execute()
    await db.schema.alterTable(table).addColumn("note", "text").execute()
  }
  await db.schema.alterTable("highlight").addColumn("style", "text").execute()

  await db.schema
    .createTable("annotation_deletion")
    .addColumn("uuid", "text", (col) => col.primaryKey().notNull())
    .addColumn("book_uuid", "text", (col) =>
      col.notNull().references("book.uuid").onDelete("cascade"),
    )
    .addColumn("deleted_at", "text", (col) => col.notNull())
    .execute()

  await db.schema
    .createTable("annotation_sync")
    .addColumn("book_uuid", "text", (col) =>
      col.primaryKey().notNull().references("book.uuid").onDelete("cascade"),
    )
    // The server's cursor for this book's changes
    .addColumn("cursor", "text", (col) => col.notNull().defaultTo("0"))
    // Which copy of the book the cursor was for ("ebook" or "readaloud")
    .addColumn("format", "text")
    .addColumn("synced_at", "text")
    .execute()

  await db.schema
    .createTable("annotation_sync_device")
    .addColumn("id", "text", (col) => col.primaryKey().notNull())
    .addColumn("created_at", "text", (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`),
    )
    .execute()
  await sql`INSERT INTO annotation_sync_device (id) VALUES (${randomUUID()})`.execute(
    db,
  )
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable("annotation_sync_device").execute()
  await db.schema.dropTable("annotation_sync").execute()
  await db.schema.dropTable("annotation_deletion").execute()
  await db.schema.alterTable("highlight").dropColumn("style").execute()
  for (const table of ["highlight", "bookmark"]) {
    await db.schema.alterTable(table).dropColumn("note").execute()
    await db.schema.alterTable(table).dropColumn("modified_at").execute()
    await db.schema.alterTable(table).dropColumn("dirty").execute()
  }
}
