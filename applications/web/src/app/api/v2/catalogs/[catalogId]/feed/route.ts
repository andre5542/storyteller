import { NextResponse } from "next/server"

import { withHasPermission } from "@/auth/auth"
import { getCatalog } from "@/catalogs/catalogs"
import { CatalogFetchError, fetchCatalogText } from "@/catalogs/fetchCatalog"
import { OpdsParseError, parseOpdsAtom } from "@/catalogs/opdsAtom"
import { logger } from "@/logging"

export const dynamic = "force-dynamic"

const MAX_FEED_BYTES = 5 * 1024 * 1024
const FEED_TIMEOUT_MS = 30_000
const MAX_QUERY_LENGTH = 200

type Params = Promise<{ catalogId: string }>

/**
 * One page of a catalog, as JSON. Pass `q` to search, `url` to open a feed
 * that an earlier page linked to, or neither for the catalog's start page.
 */
export const GET = withHasPermission<Params>("bookCreate")(async (
  request,
  context,
) => {
  const { catalogId } = await context.params
  const catalog = getCatalog(catalogId)
  if (!catalog) {
    return NextResponse.json({ message: "Unknown catalog" }, { status: 404 })
  }

  const params = request.nextUrl.searchParams
  const query = params.get("q")?.trim()
  const url = query
    ? catalog.searchUrl(query.slice(0, MAX_QUERY_LENGTH))
    : (params.get("url") ?? catalog.rootUrl)

  try {
    const fetched = await fetchCatalogText(catalog, url, {
      maxBytes: MAX_FEED_BYTES,
      timeoutMs: FEED_TIMEOUT_MS,
    })
    return NextResponse.json(parseOpdsAtom(fetched.text, fetched.url), {
      headers: { "Cache-Control": "private, no-store" },
    })
  } catch (e) {
    if (e instanceof CatalogFetchError) {
      return NextResponse.json({ message: e.message }, { status: e.status })
    }
    if (e instanceof OpdsParseError) {
      logger.warn(`Couldn't read ${catalog.title} feed ${url}: ${e.message}`)
      return NextResponse.json(
        { message: `${catalog.title} sent a page Storyteller can't read` },
        { status: 502 },
      )
    }
    if (e instanceof Error && e.name === "TimeoutError") {
      return NextResponse.json(
        { message: `${catalog.title} took too long to answer` },
        { status: 504 },
      )
    }
    logger.error(e)
    return NextResponse.json(
      { message: `Couldn't reach ${catalog.title}` },
      { status: 502 },
    )
  }
})
