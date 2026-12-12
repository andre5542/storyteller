import { NextResponse } from "next/server"

import { withHasPermission } from "@/auth/auth"
import { catalogUrl, getCatalog } from "@/catalogs/catalogs"
import { CatalogFetchError } from "@/catalogs/fetchCatalog"
import { importFromCatalog } from "@/catalogs/importFromCatalog"
import { logger } from "@/logging"
import { type UUID } from "@/uuid"

export const dynamic = "force-dynamic"

type Params = Promise<{ catalogId: string }>

/**
 * Download an EPUB that a catalog page linked to and add it to the library.
 * Answers with the new book.
 */
export const POST = withHasPermission<Params>("bookCreate")(async (
  request,
  context,
) => {
  const { catalogId } = await context.params
  const catalog = getCatalog(catalogId)
  if (!catalog) {
    return NextResponse.json({ message: "Unknown catalog" }, { status: 404 })
  }

  const body = (await request.json().catch(() => null)) as {
    url?: unknown
    collection?: unknown
  } | null

  const url = typeof body?.url === "string" ? body.url : null
  if (!url || !catalogUrl(catalog, url)) {
    return NextResponse.json(
      { message: `Expected a ${catalog.title} download address` },
      { status: 400 },
    )
  }
  const collection =
    typeof body?.collection === "string" ? (body.collection as UUID) : undefined

  try {
    const book = await importFromCatalog(catalog, url, { collection })
    return NextResponse.json(book)
  } catch (e) {
    if (e instanceof CatalogFetchError) {
      return NextResponse.json({ message: e.message }, { status: e.status })
    }
    if (e instanceof Error && e.name === "TimeoutError") {
      return NextResponse.json(
        { message: `${catalog.title} took too long to send the book` },
        { status: 504 },
      )
    }
    logger.error(e)
    return NextResponse.json(
      { message: `Couldn't add the book from ${catalog.title}` },
      { status: 500 },
    )
  }
})
