import { type Kysely, sql } from "kysely"

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable("position_history")
    .addColumn("id", "integer", (col) => col.primaryKey().autoIncrement())
    .addColumn("book_uuid", "text", (col) =>
      col.notNull().references("book.uuid").onDelete("cascade"),
    )
    .addColumn("locator", "text", (col) => col.notNull())
    // The position's own timestamp, as synced with the server
    .addColumn("timestamp", "real", (col) => col.notNull())
    // When this device saved it
    .addColumn("recorded_at", "real", (col) => col.notNull())
    .addColumn("cause", "text", (col) => col.notNull())
    .addColumn("created_at", "text", (col) =>
      col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`),
    )
    .execute()

  await db.schema
    .createIndex("position_history_book_uuid_recorded_at")
    .on("position_history")
    .columns(["book_uuid", "recorded_at"])
    .execute()
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable("position_history").execute()
}
