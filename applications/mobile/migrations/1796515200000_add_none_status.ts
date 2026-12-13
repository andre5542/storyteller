import { type Kysely, sql } from "kysely"

import { type DB } from "@/database/schema"
import { randomUUID } from "@/uuid"

// Kept here, not imported, so this migration stays as it was written.
const NO_STATUS_NAME = "None"

/**
 * The server lets a book have no reading status ("None" on the web), but the
 * app showed those books as "To read" and had no way to pick None. Add a local
 * "None" status, and move books that the last server listing had without a
 * status (and that have no unsynced change) to it.
 */
export async function up(db: Kysely<DB>): Promise<void> {
  const existing = await db
    .selectFrom("status")
    .select("uuid")
    .where("name", "=", NO_STATUS_NAME)
    .executeTakeFirst()

  const noneUuid = existing?.uuid ?? randomUUID()
  if (!existing) {
    await db
      .insertInto("status")
      .values({ uuid: noneUuid, name: NO_STATUS_NAME, isDefault: "false" })
      .execute()
  }

  await sql`
    UPDATE book_to_status SET status_uuid = ${noneUuid}
    WHERE dirty = 'false' AND book_uuid IN (
      SELECT json_extract(listed.value, '$.uuid')
      FROM server, json_each(
        CASE WHEN json_valid(server.last_list_books_response)
          THEN server.last_list_books_response ELSE '[]' END
      ) AS listed
      WHERE coalesce(json_type(listed.value, '$.status'), 'null') = 'null'
    )
  `.execute(db)
}

export async function down(db: Kysely<DB>): Promise<void> {
  const none = await db
    .selectFrom("status")
    .select("uuid")
    .where("name", "=", NO_STATUS_NAME)
    .executeTakeFirst()
  if (!none) return

  const toRead = await db
    .selectFrom("status")
    .select("uuid")
    .where("isDefault", "=", "true")
    .executeTakeFirst()
  if (toRead) {
    await db
      .updateTable("bookToStatus")
      .set({ statusUuid: toRead.uuid })
      .where("statusUuid", "=", none.uuid)
      .execute()
  }

  await db.deleteFrom("status").where("uuid", "=", none.uuid).execute()
}
