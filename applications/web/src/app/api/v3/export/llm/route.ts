import { withHasPermission } from "@/auth/auth.ts"
import { getLlmExportData } from "@/llmExport/gather.ts"
import { buildLlmExportMarkdown } from "@/llmExport/markdown.ts"
import { isValidTimeZone, localParts } from "@/stats/sessionStats.ts"

export const dynamic = "force-dynamic"

/**
 * Fork addition: downloads one Markdown file describing the signed-in
 * user's reading (statuses, ratings and reviews, highlights and notes,
 * reading and listening time) and every book in their library, to upload
 * to an AI assistant for book recommendations. `timeZone` (an IANA name
 * such as America/Toronto) sets which day each date falls on.
 */
export const GET = withHasPermission("bookRead")(async (request) => {
  const timeZone = request.nextUrl.searchParams.get("timeZone") ?? "UTC"
  if (!isValidTimeZone(timeZone)) {
    return Response.json(
      { message: `Unknown time zone ${timeZone}` },
      { status: 400 },
    )
  }

  const now = new Date()
  const data = await getLlmExportData(request.auth.user.id, { now, timeZone })
  const body = buildLlmExportMarkdown(data)
  const date = localParts(now.valueOf(), null, timeZone).date

  return new Response(body, {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Content-Disposition": `attachment; filename="storyteller-reading-profile-${date}.md"`,
      "Cache-Control": "private, no-store",
    },
  })
})
