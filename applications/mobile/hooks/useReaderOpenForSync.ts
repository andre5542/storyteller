import { useEffect } from "react"

import { useAppDispatch } from "@/store/appState"
import { annotationReaderOpened } from "@/store/listeners/annotationSyncListener"
import { readerOpened } from "@/store/listeners/positionSyncListener"
import { type UUID } from "@/uuid"

/**
 * Marks this book's reader or player as on screen, so a "Prompt" setting
 * asks about a newer server position now rather than while another book (or
 * none) is open, and so its highlights and bookmarks sync.
 */
export function useReaderOpenForSync(bookUuid: UUID | undefined) {
  const dispatch = useAppDispatch()
  useEffect(() => {
    if (!bookUuid) return
    const closePositions = readerOpened(dispatch, bookUuid)
    // Fork addition: highlights and bookmarks sync while the book is open
    const closeAnnotations = annotationReaderOpened(dispatch, bookUuid)
    return () => {
      closePositions()
      closeAnnotations()
    }
  }, [bookUuid, dispatch])
}
