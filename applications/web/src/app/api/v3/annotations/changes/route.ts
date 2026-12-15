import { flattenError, z } from "zod"

import { scheduleAnnotationResolution } from "@/annotations/anchoring.ts"
import { withHasPermission } from "@/auth/auth.ts"
import { getAnnotationChanges } from "@/database/annotations.ts"
import { uuidv4 } from "@/schemas/uuid.ts"

export const dynamic = "force-dynamic"

const ChangesQuerySchema = z.object({
  since: z.coerce.number().int().min(0).nullish(),
  limit: z.coerce.number().int().min(1).max(500).nullish(),
  book: uuidv4.nullish(),
})

/**
 * Fork addition: what changed since a device last synced, deletions
 * included, oldest change first. The device keeps `cursor` and sends it as
 * `since` next time; while `more` is true it asks again straight away.
 */
export const GET = withHasPermission("bookRead")(async (request) => {
  const params = request.nextUrl.searchParams
  const query = z.safeParse(ChangesQuerySchema, {
    since: params.get("since"),
    limit: params.get("limit"),
    book: params.get("book"),
  })
  if (!query.success) {
    return Response.json(flattenError(query.error), { status: 400 })
  }

  const changes = await getAnnotationChanges(request.auth.user.id, {
    since: query.data.since ?? 0,
    limit: query.data.limit ?? 100,
    bookUuid: query.data.book ?? null,
  })

  // Pick up anything left unplaced, for example after a restart
  void scheduleAnnotationResolution()

  return Response.json(
    {
      annotations: changes.annotations,
      cursor: String(changes.cursor),
      more: changes.more,
    },
    { headers: { "Cache-Control": "private, no-store" } },
  )
})
