import { withHasPermission } from "@/auth/auth.ts"
import {
  getReadingSessions,
  getStreakMinimumMinutes,
} from "@/database/readingSessions.ts"
import { isValidTimeZone, summarizeSessions } from "@/stats/sessionStats.ts"

export const dynamic = "force-dynamic"

/**
 * Fork addition: reading and listening stats for the signed-in user, from
 * the sessions every device sent: today, this week, the streak, each day,
 * each book and each device. `timeZone` (an IANA name such as
 * America/Toronto) sets which day "today" is, and the day of sessions that
 * didn't send their own offset from UTC.
 */
export const GET = withHasPermission("bookRead")(async (request) => {
  const timeZone = request.nextUrl.searchParams.get("timeZone") ?? "UTC"
  if (!isValidTimeZone(timeZone)) {
    return Response.json(
      { message: `Unknown time zone ${timeZone}` },
      { status: 400 },
    )
  }

  const userId = request.auth.user.id
  const [{ sessions, titles }, streakMinimumMinutes] = await Promise.all([
    getReadingSessions(userId),
    getStreakMinimumMinutes(userId),
  ])

  const summary = summarizeSessions(sessions, titles, {
    now: Date.now(),
    timeZone,
    streakMinimumMinutes,
  })

  return Response.json(summary, {
    headers: { "Cache-Control": "private, no-store" },
  })
})
