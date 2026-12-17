import { type Kysely } from "kysely"

/**
 * Listening sessions waiting to go to the server's reading stats
 * (docs/reading-stats-sync.md on the server). An open session is saved here
 * every minute under its own uuid, and the server keeps the longest copy, so
 * a session that grows is simply sent again. `revision` goes up with every
 * save, so a send only removes the copy it sent.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable("reading_session_outbox")
    .addColumn("uuid", "text", (col) => col.primaryKey().notNull())
    .addColumn("server_uuid", "text", (col) => col.notNull())
    .addColumn("payload", "text", (col) => col.notNull())
    .addColumn("revision", "integer", (col) => col.notNull().defaultTo(0))
    .addColumn("updated_at", "text", (col) => col.notNull())
    .execute()
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable("reading_session_outbox").execute()
}
