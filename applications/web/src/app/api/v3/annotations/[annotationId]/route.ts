import { flattenError, z } from "zod"

import { withHasPermission } from "@/auth/auth.ts"
import { deleteAnnotation } from "@/database/annotations.ts"
import { env } from "@/env.ts"
import { type UUID } from "@/uuid.ts"

export const dynamic = "force-dynamic"

type Params = Promise<{
  annotationId: string
}>

const AnnotationIdSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
  .transform((value) => value.toLowerCase() as UUID)

/**
 * Fork addition: removes a highlight, note or bookmark from every device
 * (used by the web Highlights page).
 */
export const DELETE = withHasPermission<Params>("bookRead")(async (
  request,
  context,
) => {
  if (env.STORYTELLER_DEMO_MODE) {
    return new Response(null, { status: 403 })
  }

  const id = z.safeParse(
    AnnotationIdSchema,
    (await context.params).annotationId,
  )
  if (!id.success) {
    return Response.json(flattenError(id.error), { status: 400 })
  }

  const deleted = await deleteAnnotation(request.auth.user.id, id.data)
  if (!deleted) {
    return Response.json({ message: "Not found" }, { status: 404 })
  }
  return new Response(null, { status: 204 })
})
