import { type AudiobookListEntry } from "@storyteller/web/src/database/audiobookVersions"
import { useMemo } from "react"

import {
  chosenAudiobookVersion,
  serverAudiobooks,
} from "@/lib/audiobookVersions"
import { useAppSelector } from "@/store/appState"
import { useGetBookPreferencesQuery } from "@/store/localApi"
import { serverApi, useGetBookQuery } from "@/store/serverApi"
import type { UUID } from "@/uuid"

/**
 * Fork addition: the server's audio versions of a book and the one picked
 * in the Audio version menu. Downloads of the audiobook and the read-aloud
 * follow the picked version. With servers that list no versions, both are
 * empty and the book works as before.
 */
export function useSelectedVoice(
  bookUuid: UUID | undefined,
  serverUuid: UUID | null | undefined,
): { audiobooks: AudiobookListEntry[]; selected: AudiobookListEntry | null } {
  // Read the book fresh each time its page opens, so versions added on the
  // server since the library was loaded show up without a manual refresh
  const { data: freshBook } = useGetBookQuery(
    {
      serverUuid: serverUuid ?? ("" as UUID),
      bookUuid: bookUuid ?? ("" as UUID),
    },
    { skip: !serverUuid || !bookUuid, refetchOnMountOrArgChange: true },
  )
  const listedBook = useAppSelector((state) =>
    serverUuid && bookUuid
      ? serverApi.endpoints.listBooks
          .select({ serverUuid })(state)
          .data?.find((book) => book.uuid === bookUuid)
      : undefined,
  )
  const serverBook = freshBook ?? listedBook
  const { data: preferences } = useGetBookPreferencesQuery(
    { uuid: bookUuid ?? ("" as UUID) },
    { skip: !bookUuid },
  )

  return useMemo(() => {
    const audiobooks = serverAudiobooks(serverBook)
    return {
      audiobooks,
      selected:
        chosenAudiobookVersion(audiobooks, preferences?.audiobookVersion) ??
        null,
    }
  }, [serverBook, preferences?.audiobookVersion])
}

/**
 * Whether the read-aloud can be offered for the picked version: another
 * version than the main one has a read-aloud only once one was aligned to
 * it, unless one is already on the phone.
 */
export function voiceOffersReadaloud(
  selected: AudiobookListEntry | null,
  readaloudOnPhone: boolean,
) {
  if (!selected || selected.primary) return null
  return selected.aligned || readaloudOnPhone
}
