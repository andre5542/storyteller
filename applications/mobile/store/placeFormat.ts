import { getBook } from "@/database/books"
import { type ProgressFormat } from "@/database/schema"
import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"
import { type RootState } from "@/store/appState"
import { getPositionFormat } from "@/store/locatorFormat"
import {
  getCurrentlyPlayingBookUuid,
  getCurrentlyPlayingFormat,
} from "@/store/selectors/bookshelfSelectors"
import { type UUID } from "@/uuid"

/**
 * Fork addition: the format a place belongs to, for one that didn't come from
 * the reader or the player, such as the server's or one from the sync history.
 */
export async function getPlaceFormat(
  state: RootState,
  bookUuid: UUID,
  locator: ReadiumLocator,
): Promise<ProgressFormat> {
  const loaded = getCurrentlyPlayingFormat(state)
  if (loaded && getCurrentlyPlayingBookUuid(state) === bookUuid) return loaded

  const book = await getBook(bookUuid)
  const format = getPositionFormat(book, locator)
  if (format) return format
  if (book?.readaloud) return "readaloud"
  return book?.ebook || !book?.audiobook ? "ebook" : "audiobook"
}
