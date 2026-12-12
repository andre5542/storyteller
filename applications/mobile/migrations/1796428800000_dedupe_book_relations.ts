import { type Kysely, sql } from "kysely"

/**
 * Importing a book on the phone used to link it to every creator, series and
 * tag with a matching name, so a book could list its author once per earlier
 * import. Keep one link per name (and role, for creators) on each book,
 * preferring the featured series and a row from the book's own server.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    DELETE FROM book_to_creator WHERE uuid IN (
      SELECT uuid FROM (
        SELECT btc.uuid, ROW_NUMBER() OVER (
          PARTITION BY btc.book_uuid, c.name, btc.role
          ORDER BY (c.server_uuid IS NOT b.server_uuid), c.created_at, c.uuid
        ) AS n
        FROM book_to_creator btc
        JOIN creator c ON c.uuid = btc.creator_uuid
        JOIN book b ON b.uuid = btc.book_uuid
      ) WHERE n > 1
    )
  `.execute(db)

  await sql`
    DELETE FROM book_to_series WHERE uuid IN (
      SELECT uuid FROM (
        SELECT bts.uuid, ROW_NUMBER() OVER (
          PARTITION BY bts.book_uuid, s.name
          ORDER BY (bts.featured = 'true') DESC,
            (s.server_uuid IS NOT b.server_uuid), s.created_at, s.uuid
        ) AS n
        FROM book_to_series bts
        JOIN series s ON s.uuid = bts.series_uuid
        JOIN book b ON b.uuid = bts.book_uuid
      ) WHERE n > 1
    )
  `.execute(db)

  await sql`
    DELETE FROM book_to_tag WHERE uuid IN (
      SELECT uuid FROM (
        SELECT btt.uuid, ROW_NUMBER() OVER (
          PARTITION BY btt.book_uuid, t.name
          ORDER BY (t.server_uuid IS NOT b.server_uuid), t.created_at, t.uuid
        ) AS n
        FROM book_to_tag btt
        JOIN tag t ON t.uuid = btt.tag_uuid
        JOIN book b ON b.uuid = btt.book_uuid
      ) WHERE n > 1
    )
  `.execute(db)
}

export async function down(): Promise<void> {
  // the removed links were duplicates; there's nothing to restore
}
