import { randomUUID } from "node:crypto"

import { describe, expect, it } from "vitest"

import {
  type TestDbContext,
  seedUser,
  setupTestDb,
} from "@/__tests__/harness/testDb"
import { pruneExpiredSessions, runSessionPruning } from "@/sessionPruning"
import { type UUID } from "@/uuid"

const NOW = new Date("2026-12-31T12:00:00.000Z")

async function addSessions(ctx: TestDbContext, expiries: string[]) {
  const userId = randomUUID() as UUID
  seedUser(ctx, userId)
  await ctx.db
    .insertInto("session")
    .values(
      expiries.map((expires) => ({
        userId,
        sessionToken: `until ${expires}`,
        expires: new Date(expires),
      })),
    )
    .execute()
}

async function sessions(ctx: TestDbContext) {
  const rows = await ctx.db
    .selectFrom("session")
    .select("sessionToken")
    .orderBy("expires")
    .execute()
  return rows.map((row) => row.sessionToken)
}

describe("expired sign-ins", () => {
  it("are deleted, and the ones that still work stay", async () => {
    using ctx = setupTestDb()
    await addSessions(ctx, [
      "2026-10-01T08:00:00.000Z",
      "2026-12-31T11:59:59.999Z",
      "2026-12-31T12:00:00.001Z",
      "2027-01-30T12:00:00.000Z",
      // An app sign-in, which lasts 35 years
      "2061-11-20T12:00:00.000Z",
    ])

    expect(await pruneExpiredSessions(NOW)).toBe(2)
    expect(await sessions(ctx)).toEqual([
      "until 2026-12-31T12:00:00.001Z",
      "until 2027-01-30T12:00:00.000Z",
      "until 2061-11-20T12:00:00.000Z",
    ])
    expect(await pruneExpiredSessions(NOW)).toBe(0)
  })

  it("don't stop the server when they can't be deleted", async () => {
    using ctx = setupTestDb()
    ctx.sqlite.exec("drop table session")

    await expect(runSessionPruning()).resolves.toBeUndefined()
  })
})
