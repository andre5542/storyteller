import { type Kysely } from "kysely"

import { type DB } from "@/database/schema"

const PROMPT_BOTH = JSON.stringify({ forward: "prompt", backward: "prompt" })
const SILENT_BOTH = JSON.stringify({ forward: "silent", backward: "silent" })

/**
 * The default became "Silently" (follow the server, offer "Take me back").
 * Installs still on the previous default ("Prompt" both ways) move to it;
 * anyone who picked something else keeps it.
 */
export async function up(db: Kysely<DB>): Promise<void> {
  await db
    .updateTable("preferences")
    .set({ value: SILENT_BOTH })
    .where("name", "=", "positionSync")
    .where("value", "=", PROMPT_BOTH)
    .execute()
}

export async function down(db: Kysely<DB>): Promise<void> {
  await db
    .updateTable("preferences")
    .set({ value: PROMPT_BOTH })
    .where("name", "=", "positionSync")
    .where("value", "=", SILENT_BOTH)
    .execute()
}
