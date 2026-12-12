import { useEffect, useState } from "react"

import { useAppDispatch } from "@/store/appState"
import { useListServersQuery } from "@/store/localApi"
import { type CatalogSummary, serverApi } from "@/store/serverApi"
import { type UUID } from "@/uuid"

export type CatalogServer = { serverUuid: UUID; catalog: CatalogSummary }

/**
 * The first server that can browse a book catalog for this user, with its
 * first catalog. Null while checking, and when no server can: older servers
 * don't have catalogs, and only users who can add books may use them.
 */
export function useCatalogServer(): CatalogServer | null {
  const dispatch = useAppDispatch()
  const { data: servers } = useListServersQuery()
  const [found, setFound] = useState<CatalogServer | null>(null)

  useEffect(() => {
    let cancelled = false

    void (async () => {
      for (const server of servers ?? []) {
        const request = dispatch(
          serverApi.endpoints.listCatalogs.initiate({
            serverUuid: server.uuid,
          }),
        )
        const { data } = await request
        request.unsubscribe()
        const catalog = data?.[0]
        if (catalog) {
          if (!cancelled) setFound({ serverUuid: server.uuid, catalog })
          return
        }
      }
      if (!cancelled) setFound(null)
    })()

    return () => {
      cancelled = true
    }
  }, [dispatch, servers])

  return found
}
