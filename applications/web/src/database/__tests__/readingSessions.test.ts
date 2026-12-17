import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { setupTestDb, type TestDbContext } from "@/__tests__/harness/testDb"
import {
  getReadingSessions,
  getStreakMinimumMinutes,
  upsertReadingSessions,
} from "@/database/readingSessions"
import { setUserSetting } from "@/database/userSettings"
import {
  type ReadingSessionInput,
  ReadingSessionInputSchema,
} from "@/schemas/v3/readingSessions"
import { STREAK_MINIMUM_SETTING } from "@/stats/sessionStats"
import { type UUID } from "@/uuid"

let ctx!: TestDbContext
let userId!: UUID
let otherUserId!: UUID
let bookUuid!: UUID
let otherBookUuid!: UUID

const KINDLE = {
  id: "https://storyteller.example/device/kindle",
  name: "Kindle",
}
const PHONE = { id: "https://storyteller.example/device/phone", name: "Phone" }

async function createUser(username: string) {
  const permission = await ctx.db
    .insertInto("userPermission")
    .values({ bookRead: true, bookList: true })
    .returning("uuid as uuid")
    .executeTakeFirstOrThrow()
  const user = await ctx.db
    .insertInto("user")
    .values({
      username,
      name: username,
      email: `${username}@example.com`,
      userPermissionUuid: permission.uuid,
    })
    .returning("id as id")
    .executeTakeFirstOrThrow()
  return user.id
}

async function createBook(title: string) {
  const { uuid } = await ctx.db
    .insertInto("book")
    .values({ title, assetDir: title.toLowerCase().replace(/\W+/g, "-") })
    .returning("uuid")
    .executeTakeFirstOrThrow()
  return uuid
}

let counter = 0

function reading(overrides: Record<string, unknown> = {}): ReadingSessionInput {
  counter++
  return ReadingSessionInputSchema.parse({
    uuid: `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`,
    book: bookUuid,
    kind: "read",
    device: KINDLE,
    started: "2026-12-16T15:00:00.000Z",
    ended: "2026-12-16T15:30:00.000Z",
    seconds: 25 * 60,
    utcOffset: -300,
    startProgression: 0.1,
    endProgression: 0.15,
    ...overrides,
  })
}

beforeEach(async () => {
  counter = 0
  ctx = setupTestDb()
  userId = await createUser("reader")
  otherUserId = await createUser("other")
  bookUuid = await createBook("Moby-Dick")
  otherBookUuid = await createBook("Emma")
})

afterEach(() => {
  ctx[Symbol.dispose]()
})

describe("ReadingSessionInputSchema", () => {
  it("reads in the ebook and listens to the audiobook by default", () => {
    expect(reading().format).toBe("ebook")
    expect(
      reading({ kind: "listen", device: PHONE, format: undefined }).format,
    ).toBe("audiobook")
    expect(reading({ kind: "listen", format: "readaloud" }).format).toBe(
      "readaloud",
    )
  })

  it("refuses a session that ends before it starts", () => {
    const result = ReadingSessionInputSchema.safeParse({
      ...reading(),
      ended: "2026-12-16T14:00:00.000Z",
    })
    expect(result.success).toBe(false)
  })

  it("refuses reading in the audiobook", () => {
    const result = ReadingSessionInputSchema.safeParse({
      ...reading(),
      format: "audiobook",
    })
    expect(result.success).toBe(false)
  })
})

describe("upsertReadingSessions", () => {
  it("saves a new session", async () => {
    const results = await upsertReadingSessions(userId, [reading()])
    expect(results).toEqual([
      { uuid: "00000000-0000-4000-8000-000000000001", status: "created" },
    ])

    const { sessions, titles } = await getReadingSessions(userId)
    expect(sessions).toHaveLength(1)
    expect(sessions[0]).toMatchObject({
      bookUuid,
      kind: "read",
      format: "ebook",
      deviceName: "Kindle",
      seconds: 1500,
      utcOffset: -300,
      startProgression: 0.1,
      endProgression: 0.15,
      started: Date.parse("2026-12-16T15:00:00.000Z"),
      ended: Date.parse("2026-12-16T15:30:00.000Z"),
    })
    expect(titles[bookUuid]).toBe("Moby-Dick")
  })

  it("never adds time twice when a session is sent again", async () => {
    const first = reading()
    await upsertReadingSessions(userId, [first])

    const retry = await upsertReadingSessions(userId, [first])
    expect(retry[0]?.status).toBe("unchanged")

    const grown = {
      ...first,
      ended: "2026-12-16T15:45:00.000Z",
      seconds: 40 * 60,
      endProgression: 0.2,
    }
    const update = await upsertReadingSessions(userId, [grown])
    expect(update[0]?.status).toBe("updated")

    // An older copy arriving late changes nothing
    const late = await upsertReadingSessions(userId, [first])
    expect(late[0]?.status).toBe("unchanged")

    const { sessions } = await getReadingSessions(userId)
    expect(sessions).toHaveLength(1)
    expect(sessions[0]).toMatchObject({
      seconds: 2400,
      endProgression: 0.2,
      ended: Date.parse("2026-12-16T15:45:00.000Z"),
    })
  })

  it("caps active time at the time between start and end", async () => {
    await upsertReadingSessions(userId, [reading({ seconds: 3 * 60 * 60 })])
    const { sessions } = await getReadingSessions(userId)
    // 30 minutes open plus a minute of slack for rounding
    expect(sessions[0]?.seconds).toBe(31 * 60)
  })

  it("refuses a book the user can't see", async () => {
    const results = await upsertReadingSessions(userId, [
      reading({ book: "99999999-9999-4999-8999-999999999999" }),
    ])
    expect(results[0]?.status).toBe("rejected")
    expect((await getReadingSessions(userId)).sessions).toHaveLength(0)
  })

  it("refuses an id another user already has", async () => {
    const session = reading()
    await upsertReadingSessions(otherUserId, [session])
    const results = await upsertReadingSessions(userId, [session])
    expect(results[0]).toMatchObject({ status: "rejected" })
    expect((await getReadingSessions(userId)).sessions).toHaveLength(0)
  })

  it("refuses moving a session to another book", async () => {
    const session = reading()
    await upsertReadingSessions(userId, [session])
    const results = await upsertReadingSessions(userId, [
      { ...session, book: otherBookUuid, seconds: 29 * 60 },
    ])
    expect(results[0]?.status).toBe("rejected")
  })

  it("keeps each user's sessions apart", async () => {
    await upsertReadingSessions(userId, [reading()])
    await upsertReadingSessions(otherUserId, [
      reading({ device: PHONE, kind: "listen" }),
    ])
    expect((await getReadingSessions(userId)).sessions).toHaveLength(1)
    expect((await getReadingSessions(otherUserId)).sessions).toHaveLength(1)
  })
})

describe("getStreakMinimumMinutes", () => {
  it("is 5 minutes until the user changes it", async () => {
    expect(await getStreakMinimumMinutes(userId)).toBe(5)
    await setUserSetting(userId, STREAK_MINIMUM_SETTING, 15)
    expect(await getStreakMinimumMinutes(userId)).toBe(15)
    await setUserSetting(userId, STREAK_MINIMUM_SETTING, "nonsense")
    expect(await getStreakMinimumMinutes(userId)).toBe(5)
  })
})
