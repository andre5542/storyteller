import { type Metadata } from "next"
import { getTranslations } from "next-intl/server"

import { withPageAuth } from "@v3/_/server/page-auth-wrapper"

import {
  POSITION_LOG_PAGE_SIZE,
  getPositionUpdateLog,
  getPositionUpdateLogBooks,
} from "@/database/positionUpdateLog"
import { type UUID } from "@/uuid"

import { SyncLogPage } from "./syncLogPage"

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("SyncLogPage")
  return { title: t("title") }
}

function firstString(value: unknown) {
  if (typeof value === "string") return value
  if (Array.isArray(value) && typeof value[0] === "string") return value[0]
  return null
}

export default withPageAuth<{
  searchParams: Promise<Record<string, string | string[] | undefined>>
}>([])(async ({ searchParams }, user) => {
  const params = await searchParams
  const bookParam = firstString(params["book"])
  const beforeParam = firstString(params["before"])
  const bookUuid =
    bookParam && /^[0-9a-f-]{36}$/i.test(bookParam) ? (bookParam as UUID) : null
  const before =
    beforeParam && !Number.isNaN(new Date(beforeParam).valueOf())
      ? new Date(beforeParam).toISOString()
      : null

  const [entries, books] = await Promise.all([
    getPositionUpdateLog(user.id, { bookUuid, before }),
    getPositionUpdateLogBooks(user.id),
  ])

  return (
    <SyncLogPage
      entries={entries}
      books={books.map((book) => ({ uuid: book.bookUuid, title: book.title }))}
      bookUuid={bookUuid}
      paged={before !== null}
      hasMore={entries.length === POSITION_LOG_PAGE_SIZE}
    />
  )
})
