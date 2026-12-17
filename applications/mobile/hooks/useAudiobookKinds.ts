import { useEffect, useMemo, useState } from "react"
import { shallowEqual } from "react-redux"

import { getLastListBooksResponse } from "@/database/servers"
import { describeError } from "@/describeError"
import { type AudiobookKindsByBook, audiobookKindsByBook } from "@/lib/library"
import { logger } from "@/logger"
import { useAppSelector } from "@/store/appState"
import { useListServersQuery } from "@/store/localApi"
import { serverApi } from "@/store/serverApi"
import { type UUID } from "@/uuid"

type SavedList = Awaited<ReturnType<typeof getLastListBooksResponse>>

/**
 * Fork addition: the kind (narrated or text to speech) of each audio version
 * of every book, for the library's audio type filter. Read from the servers'
 * book lists; for a server whose list hasn't loaded (offline, say), from the
 * last list saved on the phone. Only loaded while a filter needs it, and
 * undefined until it has.
 */
export function useAudiobookKinds(
  enabled: boolean,
): AudiobookKindsByBook | undefined {
  const { data: servers } = useListServersQuery()
  const listed = useAppSelector(
    (state) =>
      servers?.map(
        (server) =>
          serverApi.endpoints.listBooks.select({ serverUuid: server.uuid })(
            state,
          ).data,
      ) ?? [],
    shallowEqual,
  )
  const [saved, setSaved] = useState<ReadonlyMap<UUID, SavedList>>()

  const missing = useMemo(
    () =>
      servers
        ?.filter((_server, index) => !listed[index])
        .map((server) => server.uuid) ?? [],
    [servers, listed],
  )

  useEffect(() => {
    if (!enabled || !missing.length) return
    let cancelled = false
    void (async () => {
      const lists = new Map<UUID, SavedList>()
      for (const serverUuid of missing) {
        try {
          lists.set(serverUuid, await getLastListBooksResponse(serverUuid))
        } catch (error) {
          logger.error("Failed to read the saved book list")
          logger.error(describeError(error))
          lists.set(serverUuid, null)
        }
      }
      if (!cancelled) setSaved(lists)
    })()
    return () => {
      cancelled = true
    }
  }, [enabled, missing])

  return useMemo(() => {
    if (!enabled || !servers) return undefined
    const lists = servers.map(
      (server, index) => listed[index] ?? saved?.get(server.uuid),
    )
    // Wait for the saved lists of servers whose list hasn't loaded
    if (missing.some((uuid) => !saved?.has(uuid))) return undefined
    return audiobookKindsByBook(lists)
  }, [enabled, servers, listed, saved, missing])
}
