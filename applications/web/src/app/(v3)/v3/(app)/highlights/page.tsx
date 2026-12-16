import { type Metadata } from "next"
import { getTranslations } from "next-intl/server"

import { withPageAuth } from "@v3/_/server/page-auth-wrapper"

import { getAnnotatedBooks, listAnnotations } from "@/database/annotations"
import { ANNOTATION_KINDS, type AnnotationKind } from "@/schemas/v3/annotations"
import { type UUID } from "@/uuid"

import { HighlightsPage } from "./highlightsPage"

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("HighlightsPage")
  return { title: t("title") }
}

function firstString(value: unknown) {
  if (typeof value === "string") return value
  if (Array.isArray(value) && typeof value[0] === "string") return value[0]
  return null
}

const SORTS = ["created", "modified", "book"] as const

const HIGHLIGHTS_PAGE_SIZE = 50

export default withPageAuth<{
  searchParams: Promise<Record<string, string | string[] | undefined>>
}>(["bookRead"])(async ({ searchParams }, user) => {
  const params = await searchParams
  const bookParam = firstString(params["book"])
  const bookUuid =
    bookParam && /^[0-9a-f-]{36}$/i.test(bookParam) ? (bookParam as UUID) : null
  const kindParam = firstString(params["kind"])
  const kind = ANNOTATION_KINDS.includes(kindParam as AnnotationKind)
    ? (kindParam as AnnotationKind)
    : null
  const search = firstString(params["search"])?.trim().slice(0, 200) || null
  const sortParam = firstString(params["sort"])
  const sort = SORTS.find((s) => s === sortParam) ?? "created"
  const page = Math.max(
    1,
    Number.parseInt(firstString(params["page"]) ?? "1") || 1,
  )

  const [{ annotations, total }, books] = await Promise.all([
    listAnnotations(user.id, {
      bookUuid,
      kinds: kind ? [kind] : null,
      search,
      sort,
      limit: HIGHLIGHTS_PAGE_SIZE,
      offset: (page - 1) * HIGHLIGHTS_PAGE_SIZE,
    }),
    getAnnotatedBooks(user.id),
  ])

  return (
    <HighlightsPage
      annotations={annotations}
      total={total}
      books={books}
      pageSize={HIGHLIGHTS_PAGE_SIZE}
      filters={{ book: bookUuid, kind, search, sort, page }}
    />
  )
})
