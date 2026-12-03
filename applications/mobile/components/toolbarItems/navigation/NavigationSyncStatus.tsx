import { SyncStatusLine } from "@/components/SyncStatusLine"
import { useGetBookQuery } from "@/store/localApi"
import { type UUID } from "@/uuid"

/** The book's sync status and a Sync now button, in the Contents sheet. */
export function NavigationSyncStatus({ bookUuid }: { bookUuid: UUID }) {
  const { data: book } = useGetBookQuery({ uuid: bookUuid })
  if (!book) return null

  return (
    <SyncStatusLine
      bookUuid={bookUuid}
      linked={!!book.serverUuid}
      className="border-border border-b px-3 py-1"
    />
  )
}
