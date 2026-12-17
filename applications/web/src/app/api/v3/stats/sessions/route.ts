import { flattenError, z } from "zod"

import { withHasPermission } from "@/auth/auth.ts"
import { upsertReadingSessions } from "@/database/readingSessions.ts"
import { env } from "@/env.ts"
import {
  ReadingSessionBatchSchema,
  type ReadingSessionInput,
  ReadingSessionInputSchema,
  type ReadingSessionUpsertResult,
} from "@/schemas/v3/readingSessions.ts"

export const dynamic = "force-dynamic"

/**
 * Fork addition: a device sends the reading and listening sessions it
 * recorded. Sending a session again, with a later end or a larger total,
 * updates it; time is never added twice. Each session gets its own result,
 * so one bad session doesn't stop the rest.
 */
export const PUT = withHasPermission("bookRead")(async (request) => {
  if (env.STORYTELLER_DEMO_MODE) {
    return new Response(null, { status: 403 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ message: "Body must be JSON" }, { status: 400 })
  }

  const batch = z.safeParse(ReadingSessionBatchSchema, body)
  if (!batch.success) {
    return Response.json(flattenError(batch.error), { status: 400 })
  }

  const valid: ReadingSessionInput[] = []
  const rejected = new Map<number, ReadingSessionUpsertResult>()

  batch.data.sessions.forEach((item, index) => {
    const parsed = z.safeParse(ReadingSessionInputSchema, item)
    if (parsed.success) {
      valid.push(parsed.data)
      return
    }
    const uuid =
      typeof item === "object" &&
      item !== null &&
      "uuid" in item &&
      typeof item.uuid === "string"
        ? item.uuid
        : null
    rejected.set(index, {
      uuid,
      status: "rejected",
      error: z.prettifyError(parsed.error),
    })
  })

  const saved = await upsertReadingSessions(request.auth.user.id, valid)

  const results: ReadingSessionUpsertResult[] = []
  let next = 0
  for (let index = 0; index < batch.data.sessions.length; index++) {
    const rejection = rejected.get(index)
    if (rejection) {
      results.push(rejection)
    } else {
      // oxlint-disable-next-line typescript/no-non-null-assertion
      results.push(saved[next++]!)
    }
  }

  return Response.json({ results })
})
