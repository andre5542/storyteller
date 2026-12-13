import { withHasPermission } from "@/auth/auth"
import { getBook, getBookUuid } from "@/database/books"

type Params = Promise<{ bookId: string }>

/**
 * @summary List a book's audio versions
 * @desc Fork addition. The first entry is the main audiobook, which older
 *       clients, the read-aloud and OPDS use. Download one with
 *       /api/v2/books/{bookId}/files?format=audiobook&audiobook={uuid}.
 */
export const GET = withHasPermission<Params>("bookRead")(async (
  request,
  context,
) => {
  const { bookId } = await context.params
  const book = await getBook(await getBookUuid(bookId), request.auth.user.id)
  if (!book) {
    return Response.json(
      { message: `Could not find book with id ${bookId}` },
      { status: 404 },
    )
  }
  return Response.json(book.audiobooks)
})
