import { withHasPermission } from "@/auth/auth.ts"
import { getReadingSessions } from "@/database/readingSessions.ts"
import { bookPace, minutesLeft } from "@/stats/timeLeft.ts"
import { type UUID } from "@/uuid.ts"

export const dynamic = "force-dynamic"

/**
 * Fork addition: how many minutes the rest of a book takes the signed-in user
 * at their own pace, read and listened, from their sessions on every device.
 * `progression` is where they are now, from 0 to 1: the app can know a newer
 * place than the server. Null while there is too little to tell.
 */
export const GET = withHasPermission("bookRead")(async (request) => {
  const params = request.nextUrl.searchParams
  const book = params.get("book")
  const progression = Number(params.get("progression") || NaN)
  if (!book || !(progression >= 0 && progression <= 1)) {
    return Response.json(
      { message: "Send a book and a progression from 0 to 1" },
      { status: 400 },
    )
  }
  const { sessions } = await getReadingSessions(
    request.auth.user.id,
    book as UUID,
  )
  const pace = bookPace(sessions)
  return Response.json(
    {
      read: minutesLeft(pace.read, progression),
      listen: minutesLeft(pace.listen, progression),
    },
    { headers: { "Cache-Control": "private, no-store" } },
  )
})
