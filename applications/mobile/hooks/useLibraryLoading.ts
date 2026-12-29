import { isLibraryLoading } from "@/lib/libraryLoading"
import { useAppSelector } from "@/store/appState"
import { useListBooksQuery, useListServersQuery } from "@/store/localApi"
import { serverApi } from "@/store/serverApi"

/**
 * True while the library is empty only because its books are still being read
 * or fetched. Check it before telling anyone that they have no books.
 */
export function useLibraryLoading(): boolean {
  const { data: books, isFetching } = useListBooksQuery()
  const { data: servers, isLoading: isReadingServers } = useListServersQuery()

  return useAppSelector((state) =>
    isLibraryLoading({
      bookCount: books?.length,
      isReading: isFetching,
      servers: isReadingServers
        ? undefined
        : (servers ?? []).map(({ uuid }) => {
            const list = serverApi.endpoints.listBooks.select({
              serverUuid: uuid,
            })(state)
            const connection = state.serverConnection[uuid]
            return {
              bookCount: list.data?.length,
              failed: list.isError,
              offline: !!connection && connection.status !== "connected",
            }
          }),
    }),
  )
}
