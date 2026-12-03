import { useEffect } from "react"

import { useAppDispatch } from "@/store/appState"
import { readerOpened } from "@/store/listeners/positionSyncListener"
import { type UUID } from "@/uuid"

/**
 * Marks this book's reader or player as on screen, so a "Prompt" setting
 * asks about a newer server position now rather than while another book (or
 * none) is open.
 */
export function useReaderOpenForSync(bookUuid: UUID | undefined) {
  const dispatch = useAppDispatch()
  useEffect(() => {
    if (!bookUuid) return
    return readerOpened(dispatch, bookUuid)
  }, [bookUuid, dispatch])
}
