import { type Metadata } from "next"
import { getTranslations } from "next-intl/server"

import { withPageAuth } from "@v3/_/server/page-auth-wrapper"

import {
  getReadingSessions,
  getStreakMinimumMinutes,
} from "@/database/readingSessions"
import { getReadingHistory } from "@/database/readingStats"

import { StatsPage } from "./statsPage"

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("ReadingStatsPage")
  return { title: t("title") }
}

export default withPageAuth([])(async (_props, user) => {
  const [{ points, titles }, sessions, streakMinimumMinutes] =
    await Promise.all([
      getReadingHistory(user.id),
      getReadingSessions(user.id),
      getStreakMinimumMinutes(user.id),
    ])
  return (
    <StatsPage
      points={points}
      titles={titles}
      sessions={sessions.sessions}
      sessionTitles={sessions.titles}
      streakMinimumMinutes={streakMinimumMinutes}
    />
  )
})
