import type { Database } from "better-sqlite3"
import {
  CamelCasePlugin,
  Kysely,
  ParseJSONResultsPlugin,
  SqliteDialect,
} from "kysely"

import { env } from "@/env"
import { logger } from "@/logging"
import { languageGroup } from "@/metadata/language"

import { BooleanPlugin } from "./plugins/booleanPlugin"
import { DatePlugin } from "./plugins/datePlugin"
import type { DB } from "./schema"

/**
 * Fork addition: SQL functions the queries rely on, registered on every
 * connection the app or a test builds, so none can miss them.
 *
 * language_group(text) is the book's language without region or script
 * ("en-US", "eng" and "English" are all "en"), for the Language filter.
 */
function registerSqlFunctions(sqlite: Database) {
  sqlite.function("language_group", { deterministic: true }, (value: unknown) =>
    languageGroup(typeof value === "string" ? value : null),
  )
}

export function createKyselyDb(sqlite: Database): Kysely<DB> {
  registerSqlFunctions(sqlite)
  return new Kysely<DB>({
    dialect: new SqliteDialect({ database: sqlite }),
    plugins: [
      new CamelCasePlugin(),
      new ParseJSONResultsPlugin(),
      new DatePlugin(),
      new BooleanPlugin<DB>({
        fields: {
          bookCreate: true,
          bookDelete: true,
          bookDownload: true,
          bookList: true,
          bookProcess: true,
          bookRead: true,
          bookUpdate: true,
          collectionCreate: true,
          featured: true,
          inviteDelete: true,
          inviteList: true,
          isDefault: true,
          missing: true,
          public: true,
          settingsUpdate: true,
          userCreate: true,
          userDelete: true,
          userList: true,
          userPasswordReset: true,
          userRead: true,
          userUpdate: true,
          isEpub2: true,
        },
      }),
    ],
    log(event) {
      if (event.level === "error") {
        logger.error(event.query.sql)
        logger.error(event.error)
      }
      if (
        env.STORYTELLER_LOG_LEVEL === "trace" &&
        event.queryDurationMillis > 10
      ) {
        logger.trace(event.query.sql)
        logger.trace(event.query.parameters)
        logger.trace(`Completed in ${event.queryDurationMillis}ms`)
      }
    },
  })
}
