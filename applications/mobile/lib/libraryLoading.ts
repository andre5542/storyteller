/** What the app knows about one server's book list */
export interface ServerBookList {
  /** Books in the server's last answer; undefined until it has answered */
  bookCount: number | undefined
  /** The request failed, and no new one is under way */
  failed: boolean
  /** Another request showed that this server isn't answering (or signed us out) */
  offline: boolean
}

export interface LibraryState {
  /** Books in the phone's own database; undefined until it has been read */
  bookCount: number | undefined
  /** The phone's database is being read */
  isReading: boolean
  /** Undefined until the list of servers has been read */
  servers: readonly ServerBookList[] | undefined
}

/**
 * Whether an empty library only looks empty because its books are on their
 * way, from the phone's database (every launch) or from a server (the first
 * sync after connecting). Only when this is false may a screen say that there
 * are no books.
 */
export function isLibraryLoading({
  bookCount,
  isReading,
  servers,
}: LibraryState): boolean {
  if (bookCount) return false
  if (isReading) return true
  // The read failed; waiting longer won't help
  if (bookCount === undefined) return false
  if (!servers) return true

  return servers.some((server) => {
    // The server's books are here but not saved on the phone yet
    if (server.bookCount !== undefined) return server.bookCount > 0
    // A server that can't be reached can take minutes to give up
    return !server.failed && !server.offline
  })
}
