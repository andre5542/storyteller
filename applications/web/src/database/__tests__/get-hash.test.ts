import assert from "node:assert"
import { createHash } from "node:crypto"
import { mkdir, open, rm, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { cwd } from "node:process"

import { afterAll, beforeAll, describe, it } from "vitest"

import { computeFileHash, computeFileHashCached } from "@/assets/fs"

const TEST_DIR = join(cwd(), "src", "__fixtures__", "__output__", "hash-tests")

describe("computeFileHash", () => {
  beforeAll(async () => {
    await mkdir(TEST_DIR, { recursive: true })
  })

  afterAll(async () => {
    await rm(TEST_DIR, { recursive: true, force: true })
  })

  it("computes SHA-256 hash for a text file", async () => {
    const testFile = join(TEST_DIR, "test.txt")
    const content = "Hello, World!"
    await writeFile(testFile, content)

    const hash = await computeFileHash(testFile)
    const expectedHash = createHash("sha256").update(content).digest("hex")

    assert.strictEqual(hash, expectedHash)
    assert.strictEqual(hash.length, 64)
  })

  it("computes SHA-256 hash for a binary file", async () => {
    const testFile = join(TEST_DIR, "test.bin")
    const content = Buffer.from([0x00, 0x01, 0x02, 0x03, 0xff, 0xfe, 0xfd])
    await writeFile(testFile, content)

    const hash = await computeFileHash(testFile)
    const expectedHash = createHash("sha256").update(content).digest("hex")

    assert.strictEqual(hash, expectedHash)
  })

  it("produces different hashes for different content", async () => {
    const file1 = join(TEST_DIR, "file1.txt")
    const file2 = join(TEST_DIR, "file2.txt")

    await writeFile(file1, "Content A")
    await writeFile(file2, "Content B")

    const hash1 = await computeFileHash(file1)
    const hash2 = await computeFileHash(file2)

    assert.notStrictEqual(hash1, hash2)
  })

  it("produces same hash for identical content", async () => {
    const file1 = join(TEST_DIR, "identical1.txt")
    const file2 = join(TEST_DIR, "identical2.txt")
    const content = "Identical content"

    await writeFile(file1, content)
    await writeFile(file2, content)

    const hash1 = await computeFileHash(file1)
    const hash2 = await computeFileHash(file2)

    assert.strictEqual(hash1, hash2)
  })

  it("computes hash for empty file", async () => {
    const testFile = join(TEST_DIR, "empty.txt")
    await writeFile(testFile, "")

    const hash = await computeFileHash(testFile)
    const expectedHash = createHash("sha256").update("").digest("hex")

    assert.strictEqual(hash, expectedHash)
    assert.strictEqual(
      hash,
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    )
  })

  it("computes hash for 3GB file", async () => {
    const testFile = join(TEST_DIR, "3gb.bin")
    const hash = createHash("sha256")
    const chunk = Buffer.alloc(1024 * 1024, "A")
    const numChunks = 3 * 1024

    const fileHandle = await open(testFile, "w")
    try {
      for (let i = 0; i < numChunks; i++) {
        await fileHandle.write(chunk)
        hash.update(chunk)
      }
    } finally {
      await fileHandle.close()
    }

    const computedHash = await computeFileHash(testFile)
    const expectedHash = hash.digest("hex")

    assert.strictEqual(computedHash, expectedHash)
  })

  it("throws error for non-existent file", async () => {
    const nonExistentFile = join(TEST_DIR, "does-not-exist.txt")

    await assert.rejects(computeFileHash(nonExistentFile), (err: Error) => {
      assert.ok(err.message.includes("ENOENT"))
      return true
    })
  })
})

describe("computeFileHashCached", () => {
  beforeAll(async () => {
    await mkdir(TEST_DIR, { recursive: true })
  })

  afterAll(async () => {
    await rm(TEST_DIR, { recursive: true, force: true })
  })

  it("reuses the hash while mtime and size are unchanged", async () => {
    const testFile = join(TEST_DIR, "cached.txt")
    await writeFile(testFile, "first")
    const stats = await stat(testFile)

    const first = await computeFileHashCached(testFile, stats)
    assert.strictEqual(first, await computeFileHash(testFile))

    // Same size, and the caller passes the same stats: no new read
    await writeFile(testFile, "other")
    assert.strictEqual(await computeFileHashCached(testFile, stats), first)
  })

  it("reads the file again when its mtime or size changes", async () => {
    const testFile = join(TEST_DIR, "changed.txt")
    await writeFile(testFile, "before")
    const before = await stat(testFile)
    const first = await computeFileHashCached(testFile, before)

    await writeFile(testFile, "after, and longer")
    const after = await stat(testFile)
    const second = await computeFileHashCached(testFile, after)

    assert.notStrictEqual(second, first)
    assert.strictEqual(second, await computeFileHash(testFile))
  })

  it("shares one read between concurrent requests", async () => {
    const testFile = join(TEST_DIR, "concurrent.txt")
    await writeFile(testFile, "shared")
    const stats = await stat(testFile)

    const a = computeFileHashCached(testFile, stats)
    const b = computeFileHashCached(testFile, stats)
    assert.strictEqual(a, b)
    assert.strictEqual(await a, await computeFileHash(testFile))
  })

  it("does not keep a failed read", async () => {
    const missing = join(TEST_DIR, "missing.txt")
    const stats = { mtimeMs: 1, size: 1 }
    await assert.rejects(computeFileHashCached(missing, stats))

    await writeFile(missing, "x")
    assert.strictEqual(
      await computeFileHashCached(missing, stats),
      await computeFileHash(missing),
    )
  })
})
