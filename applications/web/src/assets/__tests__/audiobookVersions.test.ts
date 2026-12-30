import assert from "node:assert"
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { describe, it } from "vitest"

import { seedBooks, setupTestDb } from "@/__tests__/harness/testDb"
import {
  AudiobookVersionError,
  addAudiobookVersionFromDirectory,
  getAudiobookVersionFilepath,
  moveAudiobookIntoVersion,
  moveAudiobookVersions,
  removeAudiobookVersion,
  swapAudiobookVersionWithMain,
} from "@/assets/audiobookVersions"
import {
  getAudiobookVersionDirectory,
  getAudiobookVersionReadaloudFilepath,
  getInternalBookDirectory,
} from "@/assets/paths"
import {
  parseAudiobookVersionDetails,
  setAudiobookPrimaryInfo,
  updateAudiobookVersion,
} from "@/database/audiobookVersions"
import { getBookOrThrow } from "@/database/books"
import { ASSETS_DIR, UPLOADS_DIR } from "@/directories"
import { type UUID } from "@/uuid"

async function exists(path: string) {
  return (await stat(path).catch(() => null)) !== null
}

async function seedAudioFolder(title: string, file: string) {
  const directory = join(ASSETS_DIR, title, "audio")
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, file), "audio")
  return directory
}

describe("audiobook versions", () => {
  it("lists only the main audiobook for an ordinary book", async () => {
    using ctx = setupTestDb()
    const [uuid] = seedBooks(ctx, [
      { title: "Plain", audiobook: "/library/Plain/audio" },
    ])
    const book = await getBookOrThrow(uuid as UUID)
    assert.strictEqual(book.audiobooks.length, 1)
    const main = book.audiobooks.at(0)
    assert.ok(main && book.audiobook)
    assert.strictEqual(main.uuid, book.audiobook.uuid)
    assert.strictEqual(main.primary, true)
    assert.strictEqual(main.label, null)
  })

  it("lists nothing for a book without audio", async () => {
    using ctx = setupTestDb()
    const [uuid] = seedBooks(ctx, [{ title: "Text", ebook: "/x/Text.epub" }])
    const book = await getBookOrThrow(uuid as UUID)
    assert.deepStrictEqual(book.audiobooks, [])
  })

  it("moves another book's audiobook in as a version", async () => {
    using ctx = setupTestDb()
    await rm(ASSETS_DIR, { recursive: true, force: true })
    const narratedDir = await seedAudioFolder("Narrated", "01.mp3")
    const ttsDir = await seedAudioFolder("Tts copy", "01.m4b")
    const [targetUuid, sourceUuid] = seedBooks(ctx, [
      { title: "Narrated", audiobook: narratedDir },
      { title: "Tts copy", audiobook: ttsDir },
    ])

    const target = await getBookOrThrow(targetUuid as UUID)
    const source = await getBookOrThrow(sourceUuid as UUID)

    const versionUuid = await moveAudiobookIntoVersion(target, source, {
      label: "Kokoro",
      kind: "tts",
    })

    const versionDir = getAudiobookVersionDirectory(target, versionUuid)
    assert.ok(versionDir.startsWith(getInternalBookDirectory(target)))
    assert.ok(await exists(join(versionDir, "01.m4b")))
    assert.ok(!(await exists(ttsDir)))

    const updatedSource = await getBookOrThrow(sourceUuid as UUID)
    assert.strictEqual(updatedSource.audiobook, null)

    const updatedTarget = await getBookOrThrow(targetUuid as UUID)
    assert.strictEqual(updatedTarget.audiobook?.filepath, narratedDir)
    assert.deepStrictEqual(
      updatedTarget.audiobooks.map((entry) => [
        entry.primary,
        entry.label,
        entry.kind,
      ]),
      [
        [true, null, null],
        [false, "Kokoro", "tts"],
      ],
    )
    assert.strictEqual(
      await getAudiobookVersionFilepath(updatedTarget, versionUuid),
      versionDir,
    )

    await rm(ASSETS_DIR, { recursive: true, force: true })
  })

  it("moves another book's versions and their read-alouds", async () => {
    using ctx = setupTestDb()
    await rm(ASSETS_DIR, { recursive: true, force: true })
    const sourceDir = await seedAudioFolder("Audio", "01.mp3")
    const otherDir = await seedAudioFolder("Other", "01.m4b")
    const [targetUuid, sourceUuid, otherUuid] = seedBooks(ctx, [
      { title: "Text", ebook: join(ASSETS_DIR, "Text", "Text.epub") },
      { title: "Audio", audiobook: sourceDir },
      { title: "Other", audiobook: otherDir },
    ])
    const target = await getBookOrThrow(targetUuid as UUID)
    const source = await getBookOrThrow(sourceUuid as UUID)
    const versionUuid = await moveAudiobookIntoVersion(
      source,
      await getBookOrThrow(otherUuid as UUID),
      { label: "Kokoro", kind: "tts" },
    )
    const keptReadaloud = getAudiobookVersionReadaloudFilepath(
      source,
      versionUuid,
    )
    await mkdir(join(keptReadaloud, ".."), { recursive: true })
    await writeFile(keptReadaloud, "read-aloud")

    await moveAudiobookVersions(target, source)

    assert.ok(
      await exists(
        join(getAudiobookVersionDirectory(target, versionUuid), "01.m4b"),
      ),
    )
    assert.strictEqual(
      await readFile(
        getAudiobookVersionReadaloudFilepath(target, versionUuid),
        "utf8",
      ),
      "read-aloud",
    )
    assert.ok(!(await exists(keptReadaloud)))
    assert.deepStrictEqual(
      ctx.sqlite
        .prepare(`SELECT book_uuid, label, kind FROM audiobook_version`)
        .all(),
      [{ book_uuid: targetUuid, label: "Kokoro", kind: "tts" }],
    )

    await rm(ASSETS_DIR, { recursive: true, force: true })
  })

  it("refuses audiobooks that live in a watch folder", async () => {
    using ctx = setupTestDb()
    const [targetUuid, sourceUuid] = seedBooks(ctx, [
      { title: "Target", audiobook: join(ASSETS_DIR, "Target", "audio") },
      { title: "Outside", audiobook: "/watch/Outside" },
    ])
    const target = await getBookOrThrow(targetUuid as UUID)
    const source = await getBookOrThrow(sourceUuid as UUID)

    await assert.rejects(
      moveAudiobookIntoVersion(target, source),
      (error: unknown) =>
        error instanceof AudiobookVersionError && error.status === 409,
    )
    const after = await getBookOrThrow(sourceUuid as UUID)
    assert.strictEqual(after.audiobook?.filepath, "/watch/Outside")
  })

  it("labels versions and deletes them with their files", async () => {
    using ctx = setupTestDb()
    await rm(ASSETS_DIR, { recursive: true, force: true })
    const mainDir = await seedAudioFolder("Main", "01.mp3")
    const otherDir = await seedAudioFolder("Other", "01.mp3")
    const [targetUuid, sourceUuid] = seedBooks(ctx, [
      { title: "Main", audiobook: mainDir },
      { title: "Other", audiobook: otherDir },
    ])
    const target = await getBookOrThrow(targetUuid as UUID)
    const versionUuid = await moveAudiobookIntoVersion(
      target,
      await getBookOrThrow(sourceUuid as UUID),
    )

    await setAudiobookPrimaryInfo(target.uuid, {
      label: "Audible",
      kind: "narrated",
    })
    assert.ok(
      await updateAudiobookVersion(target.uuid, versionUuid, { kind: "tts" }),
    )
    assert.ok(
      !(await updateAudiobookVersion(target.uuid, target.uuid, {
        kind: "tts",
      })),
    )

    let book = await getBookOrThrow(target.uuid)
    assert.deepStrictEqual(
      book.audiobooks.map((entry) => [entry.label, entry.kind]),
      [
        ["Audible", "narrated"],
        [null, "tts"],
      ],
    )

    assert.ok(await removeAudiobookVersion(book, versionUuid))
    assert.ok(!(await exists(getAudiobookVersionDirectory(book, versionUuid))))
    assert.ok(await exists(mainDir))
    book = await getBookOrThrow(target.uuid)
    assert.strictEqual(book.audiobooks.length, 1)
    assert.ok(!(await removeAudiobookVersion(book, versionUuid)))

    await rm(ASSETS_DIR, { recursive: true, force: true })
  })
  it("adds uploaded audio files as a new version", async () => {
    using ctx = setupTestDb()
    await rm(ASSETS_DIR, { recursive: true, force: true })
    const narratedDir = await seedAudioFolder("Uploaded", "01.mp3")
    const [uuid] = seedBooks(ctx, [
      { title: "Uploaded", audiobook: narratedDir },
    ])
    const book = await getBookOrThrow(uuid as UUID)

    const batch = join(UPLOADS_DIR, "test-batch")
    await mkdir(batch, { recursive: true })
    await writeFile(join(batch, "01.mp3"), "first")
    await writeFile(join(batch, "02.mp3"), "second")
    await writeFile(join(batch, "notes.txt"), "ignored")

    const versionUuid = await addAudiobookVersionFromDirectory(book, batch, {
      label: "Kokoro",
      kind: "tts",
    })

    const versionDir = getAudiobookVersionDirectory(book, versionUuid)
    assert.ok(await exists(join(versionDir, "02.mp3")))
    assert.ok(!(await exists(batch)))
    assert.ok(await exists(join(narratedDir, "01.mp3")))

    const updated = await getBookOrThrow(uuid as UUID)
    assert.strictEqual(updated.audiobook?.uuid, book.audiobook?.uuid)
    assert.deepStrictEqual(
      updated.audiobooks.map((entry) => [
        entry.label,
        entry.kind,
        entry.primary,
      ]),
      [
        [null, null, true],
        ["Kokoro", "tts", false],
      ],
    )
    // Only the audio files count toward the size
    assert.strictEqual(updated.audiobooks.at(1)?.fileSize, 11)
  })

  it("refuses an uploaded version for a book without an audiobook", async () => {
    using ctx = setupTestDb()
    const [uuid] = seedBooks(ctx, [{ title: "Text only", ebook: "/x/T.epub" }])
    const book = await getBookOrThrow(uuid as UUID)
    const batch = join(UPLOADS_DIR, "test-batch-2")
    await mkdir(batch, { recursive: true })
    await writeFile(join(batch, "01.mp3"), "audio")

    await assert.rejects(
      addAudiobookVersionFromDirectory(book, batch, {
        label: null,
        kind: null,
      }),
      (error: unknown) =>
        error instanceof AudiobookVersionError && error.status === 409,
    )
    await rm(batch, { recursive: true, force: true })
  })

  it("makes a version the main audiobook and keeps the old one", async () => {
    using ctx = setupTestDb()
    await rm(ASSETS_DIR, { recursive: true, force: true })
    const mainDir = await seedAudioFolder("Swap", "bella.mp3")
    const [uuid] = seedBooks(ctx, [{ title: "Swap", audiobook: mainDir }])
    const book = await getBookOrThrow(uuid as UUID)
    await setAudiobookPrimaryInfo(book.uuid, { label: "Bella", kind: "tts" })

    const batch = join(UPLOADS_DIR, "swap-batch")
    await mkdir(batch, { recursive: true })
    await writeFile(join(batch, "heart.mp3"), "heart")
    const heartUuid = await addAudiobookVersionFromDirectory(book, batch, {
      label: "Heart",
      kind: "tts",
    })

    const before = await getBookOrThrow(book.uuid)
    const result = await swapAudiobookVersionWithMain(
      before,
      heartUuid,
      join(getInternalBookDirectory(before), "aligned", "Swap.epub"),
    )
    assert.strictEqual(result.readaloud, "none")

    // The main folder now holds the version's files
    assert.ok(await exists(join(mainDir, "heart.mp3")))
    assert.ok(!(await exists(join(mainDir, "bella.mp3"))))
    const oldMainDir = getAudiobookVersionDirectory(
      before,
      result.previousMainVersionUuid,
    )
    assert.ok(await exists(join(oldMainDir, "bella.mp3")))
    assert.ok(!(await exists(getAudiobookVersionDirectory(before, heartUuid))))

    const after = await getBookOrThrow(book.uuid)
    // The main audiobook keeps its uuid and path, so older clients see the
    // new audio in the usual place
    assert.strictEqual(after.audiobook?.uuid, before.audiobook?.uuid)
    assert.strictEqual(after.audiobook?.filepath, mainDir)
    assert.deepStrictEqual(
      after.audiobooks.map((entry) => [entry.label, entry.primary]),
      [
        ["Heart", true],
        ["Bella", false],
      ],
    )
    assert.strictEqual(after.audiobooks.at(0)?.fileSize, 5)
    assert.strictEqual(
      after.audiobooks.at(1)?.uuid,
      result.previousMainVersionUuid,
    )

    await assert.rejects(
      swapAudiobookVersionWithMain(after, heartUuid, "/x.epub"),
      (error: unknown) =>
        error instanceof AudiobookVersionError && error.status === 404,
    )
  })

  it("moves each read-aloud with the audio it was aligned to", async () => {
    using ctx = setupTestDb()
    await rm(ASSETS_DIR, { recursive: true, force: true })
    const mainDir = await seedAudioFolder("Aligned", "bella.mp3")
    const readaloudPath = join(ASSETS_DIR, "Aligned", "aligned", "Aligned.epub")
    await mkdir(join(ASSETS_DIR, "Aligned", "aligned"), { recursive: true })
    await writeFile(readaloudPath, "bella readaloud")
    const [uuid] = seedBooks(ctx, [
      { title: "Aligned", audiobook: mainDir, readaloud: readaloudPath },
    ])
    ctx.sqlite
      .prepare(
        "UPDATE book SET aligned_at = '2026-11-26', aligned_with = 'whisper-server' WHERE uuid = ?",
      )
      .run(uuid)
    const book = await getBookOrThrow(uuid as UUID)

    const batch = join(UPLOADS_DIR, "aligned-batch")
    await mkdir(batch, { recursive: true })
    await writeFile(join(batch, "heart.mp3"), "heart")
    const heartUuid = await addAudiobookVersionFromDirectory(book, batch, {
      label: "Heart",
      kind: "tts",
    })

    // Heart was never aligned: the bella read-aloud is set aside with bella
    const first = await swapAudiobookVersionWithMain(
      await getBookOrThrow(book.uuid),
      heartUuid,
      readaloudPath,
    )
    assert.strictEqual(first.readaloud, "kept")
    assert.ok(!(await exists(readaloudPath)))
    const kept = getAudiobookVersionReadaloudFilepath(
      book,
      first.previousMainVersionUuid,
    )
    assert.strictEqual(await readFile(kept, "utf8"), "bella readaloud")

    const heartMain = await getBookOrThrow(book.uuid)
    assert.strictEqual(heartMain.readaloud, null)
    assert.strictEqual(heartMain.alignedAt, null)
    assert.deepStrictEqual(
      heartMain.audiobooks.map((entry) => entry.aligned),
      [false, true],
    )

    // Making bella main again brings its read-aloud back
    const second = await swapAudiobookVersionWithMain(
      heartMain,
      first.previousMainVersionUuid,
      readaloudPath,
    )
    assert.strictEqual(second.readaloud, "restored")
    assert.strictEqual(await readFile(readaloudPath, "utf8"), "bella readaloud")
    assert.ok(!(await exists(kept)))

    const bellaMain = await getBookOrThrow(book.uuid)
    assert.strictEqual(bellaMain.readaloud?.status, "ALIGNED")
    assert.strictEqual(bellaMain.readaloud.filepath, readaloudPath)
    assert.strictEqual(bellaMain.alignedAt, "2026-11-26")
    assert.strictEqual(bellaMain.alignedWith, "whisper-server")
    assert.ok(await exists(join(mainDir, "bella.mp3")))
    assert.deepStrictEqual(
      bellaMain.audiobooks.map((entry) => [entry.label, entry.aligned]),
      [
        [null, true],
        ["Heart", false],
      ],
    )
  })

  it("won't change the main audiobook while the read-aloud is being made", async () => {
    using ctx = setupTestDb()
    await rm(ASSETS_DIR, { recursive: true, force: true })
    const mainDir = await seedAudioFolder("Busy", "01.mp3")
    const [uuid] = seedBooks(ctx, [
      { title: "Busy", audiobook: mainDir, readaloud: "/x/Busy.epub" },
    ])
    ctx.sqlite
      .prepare("UPDATE readaloud SET status = 'PROCESSING' WHERE book_uuid = ?")
      .run(uuid)
    const book = await getBookOrThrow(uuid as UUID)
    await assert.rejects(
      swapAudiobookVersionWithMain(book, "x" as UUID, "/x/Busy.epub"),
      (error: unknown) =>
        error instanceof AudiobookVersionError && error.status === 409,
    )
  })

  it("checks labels and kinds", () => {
    assert.deepStrictEqual(
      parseAudiobookVersionDetails({ label: "  Kokoro ", kind: "tts" }),
      { ok: true, details: { label: "Kokoro", kind: "tts" } },
    )
    assert.deepStrictEqual(parseAudiobookVersionDetails({ label: "  " }), {
      ok: true,
      details: { label: null },
    })
    assert.strictEqual(
      parseAudiobookVersionDetails({ kind: "robot" }).ok,
      false,
    )
    assert.strictEqual(
      parseAudiobookVersionDetails({ label: "x".repeat(201) }).ok,
      false,
    )
  })
})
