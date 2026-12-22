import { readFile } from "node:fs/promises"

import { sql } from "kysely"

import { getAlignmentReportFilepath } from "@/assets/paths"
import {
  type AnyReport,
  createAlignmentReport,
} from "@/database/alignmentReports"
import { type Book } from "@/database/books"
import { db } from "@/database/connection"
import { logger } from "@/logging"

/**
 * Migrations 95 and 96 import the report file of every book aligned before
 * reports moved into the database. They share `createAlignmentReport` with the
 * running server, which by now also needs the columns of migration 117 and the
 * table of migration 120. On a server that runs them all in one go, those
 * don't exist yet, so every import failed with a line in the log and the book
 * was left without a report. The files are still there, so import them now
 * that the schema is complete.
 *
 * Only touches aligned books without any report, and reads the files without
 * changing them.
 */
export default async function migrate() {
  const books = await db
    .selectFrom("book")
    .innerJoin("readaloud", "readaloud.bookUuid", "book.uuid")
    .leftJoin("alignmentReport", "alignmentReport.bookUuid", "book.uuid")
    .select(["book.uuid", "book.assetDir", "book.title", "book.alignedAt"])
    .where("readaloud.status", "=", "ALIGNED")
    .where("alignmentReport.uuid", "is", null)
    .execute()

  if (books.length === 0) return

  let restored = 0
  for (const book of books) {
    try {
      const report = JSON.parse(
        await readFile(getAlignmentReportFilepath(book as Book), {
          encoding: "utf-8",
        }),
      ) as AnyReport

      const { report: row } = await createAlignmentReport({
        bookUuid: book.uuid,
        jobUuid: null,
        report,
      })

      // Date it to the alignment it describes, not to this upgrade
      await db
        .updateTable("alignmentReport")
        .set({
          createdAt: sql<string>`coalesce(datetime(${book.alignedAt}), created_at)`,
        })
        .where("uuid", "=", row.uuid)
        .execute()

      restored++
    } catch (err) {
      logger.warn({
        msg: `No alignment report to restore for "${book.title}". Align the book again to get one.`,
        bookUuid: book.uuid,
        err,
      })
    }
  }

  logger.info({
    msg: `Restored ${restored} of ${books.length} missing alignment reports`,
  })
}
