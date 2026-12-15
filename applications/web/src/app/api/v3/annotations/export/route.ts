import { flattenError, z } from "zod"

import {
  annotationsToCsv,
  annotationsToMarkdown,
} from "@/annotations/export.ts"
import { withHasPermission } from "@/auth/auth.ts"
import { getAnnotationsForExport } from "@/database/annotations.ts"
import { uuidv4 } from "@/schemas/uuid.ts"

export const dynamic = "force-dynamic"

const ExportQuerySchema = z.object({
  format: z.enum(["markdown", "csv"]).nullish(),
  book: uuidv4.nullish(),
})

/**
 * Fork addition: downloads the signed-in user's highlights, notes and
 * bookmarks, for one book or all of them.
 */
export const GET = withHasPermission("bookRead")(async (request) => {
  const params = request.nextUrl.searchParams
  const query = z.safeParse(ExportQuerySchema, {
    format: params.get("format"),
    book: params.get("book"),
  })
  if (!query.success) {
    return Response.json(flattenError(query.error), { status: 400 })
  }

  const annotations = await getAnnotationsForExport(
    request.auth.user.id,
    query.data.book ?? null,
  )

  const format = query.data.format ?? "markdown"
  const body =
    format === "csv"
      ? annotationsToCsv(annotations)
      : annotationsToMarkdown(annotations)
  const filename = `highlights.${format === "csv" ? "csv" : "md"}`

  return new Response(body, {
    headers: {
      "Content-Type":
        format === "csv"
          ? "text/csv; charset=utf-8"
          : "text/markdown; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
    },
  })
})
