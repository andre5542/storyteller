import assert from "node:assert"
import { mkdir, rm, writeFile } from "node:fs/promises"
import { dirname } from "node:path"

import { afterEach, describe, it } from "vitest"

import {
  type TestDbContext,
  seedBooks,
  setupTestDb,
} from "@/__tests__/harness/testDb"
import { getAlignmentReportFilepath } from "@/assets/paths"
import {
  type LegacyReport,
  createAlignmentReport,
  getAlignmentReportForBook,
} from "@/database/alignmentReports"
import { type Book } from "@/database/books"
import restoreAlignmentReports from "@/database/migrations/136_restore_alignment_reports.sql"
import { ASSETS_DIR } from "@/directories"
import { type UUID } from "@/uuid"

// A report as Storyteller 2 wrote it: every sentence of one chapter matched
const makeReport = (href = "ch1.xhtml"): LegacyReport => ({
  chapters: [
    {
      href,
      firstMatchedSentenceId: 0,
      lastMatchedSentenceId: 9,
      firstMatchedSentenceContext: {
        prevSentence: null,
        matchedSentence: "The lamp was lit.",
        nextSentence: null,
      },
      lastMatchedSentenceContext: {
        prevSentence: null,
        matchedSentence: "The lamp went out.",
        nextSentence: null,
      },
      chapterSentenceCount: 10,
      alignedSentenceCount: 10,
      audioFiles: [{ filepath: "a.mp3", start: 0, end: 60 }],
    },
  ],
  unalignedChapters: [],
  audioFiles: [{ filepath: "a.mp3", duration: 60 }],
  unalignedAudioFiles: [],
})

async function writeReportFile(title: string, contents: string) {
  // seedBooks names the asset folder after the title
  const filepath = getAlignmentReportFilepath({ title } as Book)
  await mkdir(dirname(filepath), { recursive: true })
  await writeFile(filepath, contents)
}

function countReports(ctx: TestDbContext, bookUuid: UUID) {
  const row = ctx.sqlite
    .prepare(
      `SELECT count(*) AS count FROM alignment_report WHERE book_uuid = ?`,
    )
    .get(bookUuid) as { count: number }
  return row.count
}

describe("136_restore_alignment_reports", () => {
  afterEach(async () => {
    await rm(ASSETS_DIR, { recursive: true, force: true })
  })

  it("imports the report file of an aligned book that has no report", async () => {
    using ctx = setupTestDb()
    const [bookUuid] = seedBooks(ctx, [
      { title: "Lost Report", readaloud: "/lost.epub" },
    ]) as [UUID]
    ctx.sqlite
      .prepare(`UPDATE book SET aligned_at = ? WHERE uuid = ?`)
      .run("2026-11-30T20:15:00Z", bookUuid)
    await writeReportFile("Lost Report", JSON.stringify(makeReport()))

    await restoreAlignmentReports()

    const restored = await getAlignmentReportForBook(bookUuid)
    assert.ok(restored?.report)
    assert.strictEqual(restored.grade, "S")
    assert.strictEqual(restored.chapters, 1)
    assert.strictEqual(restored.createdAt, "2026-11-30 20:15:00")
  })

  it("leaves books alone that already have a report", async () => {
    using ctx = setupTestDb()
    const [bookUuid] = seedBooks(ctx, [
      { title: "Has Report", readaloud: "/has.epub" },
    ]) as [UUID]
    const { report: existing } = await createAlignmentReport({
      bookUuid,
      jobUuid: null,
      report: makeReport("current.xhtml"),
    })
    await writeReportFile("Has Report", JSON.stringify(makeReport("old.xhtml")))

    await restoreAlignmentReports()

    assert.strictEqual(countReports(ctx, bookUuid), 1)
    const latest = await getAlignmentReportForBook(bookUuid)
    assert.strictEqual(latest?.uuid, existing.uuid)
  })

  it("skips a missing or broken file and still restores the others", async () => {
    using ctx = setupTestDb()
    const [missing, broken, good, unaligned] = seedBooks(ctx, [
      { title: "No File", readaloud: "/a.epub" },
      { title: "Broken File", readaloud: "/b.epub" },
      { title: "Good File", readaloud: "/c.epub" },
      { title: "Never Aligned" },
    ]) as [UUID, UUID, UUID, UUID]
    await writeReportFile("Broken File", "{ not json")
    await writeReportFile("Good File", JSON.stringify(makeReport()))
    await writeReportFile("Never Aligned", JSON.stringify(makeReport()))

    await restoreAlignmentReports()

    assert.strictEqual(countReports(ctx, missing), 0)
    assert.strictEqual(countReports(ctx, broken), 0)
    assert.strictEqual(countReports(ctx, good), 1)
    assert.strictEqual(countReports(ctx, unaligned), 0)
    // No alignment date to go by, so it keeps the import's
    assert.ok((await getAlignmentReportForBook(good))?.createdAt)
  })
})
