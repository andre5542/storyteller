import assert from "node:assert"

import { it } from "vitest"

import { seedBooks, seedUser, setupTestDb } from "@/__tests__/harness/testDb"
import { upsertProgression } from "@/database/progressions"
import { type UUID } from "@/uuid"

it("a device with a clock one day ahead doesn't block the others", async () => {
  using db = setupTestDb()
  const userId = crypto.randomUUID() as UUID
  seedUser(db, userId)
  const [book] = seedBooks(db, [{ title: "book" }]) as [UUID]
  const save = (name: string, at: number, progression: number) =>
    upsertProgression(userId, book, "ebook", {
      ebook: {
        modified: new Date(at).toISOString(),
        device: { id: `https://x.invalid/${name}`, name },
        progression,
        references: [],
      },
    } as Parameters<typeof upsertProgression>[3])
  const now = Date.now()
  await save("x3", now + 86_400_000, 0.1)
  await assert.doesNotReject(save("phone", now + 3_600_000, 0.2))
})
