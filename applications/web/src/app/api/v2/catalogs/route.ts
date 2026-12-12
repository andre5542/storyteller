import { NextResponse } from "next/server"

import { withHasPermission } from "@/auth/auth"
import { CATALOGS } from "@/catalogs/catalogs"

export const dynamic = "force-dynamic"

/** The public catalogs this server can browse and import books from. */
export const GET = withHasPermission("bookCreate")(() =>
  NextResponse.json(
    CATALOGS.map(({ id, title, rootUrl }) => ({ id, title, rootUrl })),
  ),
)
