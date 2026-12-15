import { flattenError, z } from "zod"

import { scheduleAnnotationResolution } from "@/annotations/anchoring.ts"
import { withHasPermission } from "@/auth/auth.ts"
import { listAnnotations, upsertAnnotations } from "@/database/annotations.ts"
import { env } from "@/env.ts"
import { uuidv4 } from "@/schemas/uuid.ts"
import {
  ANNOTATION_KINDS,
  AnnotationBatchSchema,
  type AnnotationInput,
  AnnotationInputSchema,
  type AnnotationUpsertResult,
} from "@/schemas/v3/annotations.ts"

export const dynamic = "force-dynamic"

const ListQuerySchema = z.object({
  book: uuidv4.nullish(),
  kind: z
    .string()
    .nullish()
    .transform((value) => (value ? value.split(",") : null))
    .pipe(z.array(z.enum(ANNOTATION_KINDS)).nullable()),
  search: z.string().max(200).nullish(),
  device: z.string().max(200).nullish(),
  sort: z.enum(["created", "modified", "book"]).nullish(),
  limit: z.coerce.number().int().min(1).max(500).nullish(),
  offset: z.coerce.number().int().min(0).nullish(),
})

/**
 * Fork addition: every highlight, note and bookmark of the signed-in user,
 * across all books, for the web and app "Highlights" views.
 */
export const GET = withHasPermission("bookRead")(async (request) => {
  const params = request.nextUrl.searchParams
  const query = z.safeParse(ListQuerySchema, {
    book: params.get("book"),
    kind: params.get("kind"),
    search: params.get("search"),
    device: params.get("device"),
    sort: params.get("sort"),
    limit: params.get("limit"),
    offset: params.get("offset"),
  })
  if (!query.success) {
    return Response.json(flattenError(query.error), { status: 400 })
  }

  const result = await listAnnotations(request.auth.user.id, {
    bookUuid: query.data.book ?? null,
    kinds: query.data.kind,
    search: query.data.search ?? null,
    deviceName: query.data.device ?? null,
    sort: query.data.sort ?? "created",
    limit: query.data.limit ?? 100,
    offset: query.data.offset ?? 0,
  })

  return Response.json(result, {
    headers: { "Cache-Control": "private, no-store" },
  })
})

/**
 * Fork addition: a device sends the annotations it made or changed since it
 * last synced. Each one gets its own result, so one bad annotation doesn't
 * stop the rest.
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

  const batch = z.safeParse(AnnotationBatchSchema, body)
  if (!batch.success) {
    return Response.json(flattenError(batch.error), { status: 400 })
  }

  const valid: AnnotationInput[] = []
  const rejected = new Map<number, AnnotationUpsertResult>()

  batch.data.annotations.forEach((item, index) => {
    const parsed = z.safeParse(AnnotationInputSchema, item)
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

  const saved = await upsertAnnotations(request.auth.user.id, valid)

  const results: AnnotationUpsertResult[] = []
  let next = 0
  for (let index = 0; index < batch.data.annotations.length; index++) {
    const rejection = rejected.get(index)
    if (rejection) {
      results.push(rejection)
    } else {
      // oxlint-disable-next-line typescript/no-non-null-assertion
      results.push(saved[next++]!)
    }
  }

  void scheduleAnnotationResolution()

  return Response.json({ results })
})
