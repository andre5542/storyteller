"use client"

import { useMemo, useSyncExternalStore } from "react"

import { SiteHeader } from "@v3/_/components/site-header"
import { buttonVariants } from "@v3/_/components/ui/button"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@v3/_/components/ui/card"
import {
  PageContent,
  PageLayout,
  PageMain,
} from "@v3/_/components/ui/page-layout"
import { V3Link } from "@v3/_/components/v3-link"
import { useTranslation } from "@v3/_/hooks/use-translation"

import { cn } from "@/cn"
import {
  computeReadingStats,
  type DayCount,
  type GroupStats,
  type HistoryPoint,
} from "@/readingStats"
import { type StatsSession } from "@/stats/sessionStats"

import { SessionStatsSection } from "./sessionStatsSection"

const MAX_BOOKS = 20

function subscribeNever() {
  return () => {}
}

function percent(value: number) {
  return `${Math.round(value * 100)}%`
}

function intensity(points: number) {
  // One point is roughly "active in a 5 minute window"
  if (points === 0) return "bg-muted"
  if (points < 3) return "bg-primary/25"
  if (points < 7) return "bg-primary/50"
  if (points < 13) return "bg-primary/75"
  return "bg-primary"
}

function Heatmap({ calendar }: { calendar: DayCount[] }) {
  const first = calendar[0]
  // Pad so each column is one Sunday-to-Saturday week
  const padding = first ? new Date(`${first.date}T12:00:00Z`).getUTCDay() : 0
  return (
    <div className="overflow-x-auto">
      <div className="grid w-max grid-flow-col grid-rows-7 gap-[3px]">
        {Array.from({ length: padding }, (_, i) => (
          <div key={`pad-${i}`} className="size-3" />
        ))}
        {calendar.map((day) => (
          <div
            key={day.date}
            title={`${day.date}: ${day.points}`}
            className={cn("size-3 rounded-[2px]", intensity(day.points))}
          />
        ))}
      </div>
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <Card>
      <CardContent className="flex flex-col gap-1">
        <span className="text-muted-foreground text-xs">{label}</span>
        <span className="text-2xl font-semibold tabular-nums">{value}</span>
      </CardContent>
    </Card>
  )
}

function GroupList({
  title,
  groups,
  label,
}: {
  title: string
  groups: GroupStats[]
  label: (key: string) => string
}) {
  const t = useTranslation("ReadingStatsPage")
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="flex flex-col gap-2 text-sm">
          {groups.map((group) => (
            <li key={group.key} className="flex justify-between gap-4">
              <span className="truncate">{label(group.key)}</span>
              <span className="text-muted-foreground shrink-0 tabular-nums">
                {t("daysLastUsed", {
                  count: group.activeDays,
                  date: group.lastDate,
                })}
              </span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}

export function StatsPage({
  points,
  titles,
  sessions,
  sessionTitles,
  streakMinimumMinutes,
}: {
  points: HistoryPoint[]
  titles: Record<string, string>
  sessions: StatsSession[]
  sessionTitles: Record<string, string>
  streakMinimumMinutes: number
}) {
  const t = useTranslation("ReadingStatsPage")

  // Days and streaks follow the reader's own time zone, which only the
  // browser knows. The server renders without stats, so hydration matches.
  const timeZone = useSyncExternalStore(
    subscribeNever,
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    () => null,
  )
  const stats = useMemo(
    () => (timeZone ? computeReadingStats(points, { timeZone }) : null),
    [points, timeZone],
  )

  const formatLabel = (key: string) => {
    switch (key) {
      case "ebook":
        return t("formats.ebook")
      case "audiobook":
        return t("formats.audiobook")
      case "readaloud":
        return t("formats.readaloud")
      default:
        return t("formats.unknown")
    }
  }

  return (
    <PageLayout>
      <PageMain>
        <SiteHeader breadcrumbs={[{ label: t("title") }]} />
        <PageContent>
          <div className="flex flex-col gap-6 p-6">
            <Card>
              <CardContent className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex max-w-prose flex-col gap-1">
                  <span className="text-sm font-semibold">
                    {t("llmExport.title")}
                  </span>
                  <span className="text-muted-foreground text-sm">
                    {t("llmExport.explainer")}
                  </span>
                </div>
                <a
                  className={buttonVariants({ variant: "outline" })}
                  href={`/api/v3/export/llm?timeZone=${encodeURIComponent(timeZone ?? "UTC")}`}
                  download
                >
                  {t("llmExport.download")}
                </a>
              </CardContent>
            </Card>

            <SessionStatsSection
              sessions={sessions}
              titles={sessionTitles}
              streakMinimumMinutes={streakMinimumMinutes}
            />

            <h2 className="text-lg font-semibold">{t("positionsTitle")}</h2>
            <p className="text-muted-foreground max-w-prose text-sm">
              {t("explainer")}{" "}
              <V3Link href="/stats/sync-log" className="underline">
                {t("syncLogLink")}
              </V3Link>
            </p>

            {points.length === 0 ? (
              <p className="text-sm">{t("empty")}</p>
            ) : !stats ? null : (
              <>
                <div className="grid grid-cols-2 gap-4 md:grid-cols-5">
                  <Stat
                    label={t("currentStreak")}
                    value={stats.currentStreak}
                  />
                  <Stat
                    label={t("longestStreak")}
                    value={stats.longestStreak}
                  />
                  <Stat
                    label={t("activeDaysLast30")}
                    value={stats.activeDaysLast30}
                  />
                  <Stat
                    label={t("totalActiveDays")}
                    value={stats.totalActiveDays}
                  />
                  <Stat
                    label={t("booksFinished")}
                    value={stats.booksFinished}
                  />
                </div>

                <Card>
                  <CardHeader>
                    <CardTitle>{t("lastYear")}</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <Heatmap calendar={stats.calendar} />
                  </CardContent>
                </Card>

                <div className="grid gap-4 md:grid-cols-2">
                  <GroupList
                    title={t("devices")}
                    groups={stats.devices}
                    label={(key) => key}
                  />
                  <GroupList
                    title={t("formatsTitle")}
                    groups={stats.formats}
                    label={formatLabel}
                  />
                </div>

                <Card>
                  <CardHeader>
                    <CardTitle>{t("recentBooks")}</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <ul className="flex flex-col gap-3 text-sm">
                      {stats.books.slice(0, MAX_BOOKS).map((book) => (
                        <li key={book.bookUuid} className="flex flex-col gap-1">
                          <div className="flex justify-between gap-4">
                            <V3Link
                              href={`/books/${book.bookUuid}`}
                              className="truncate hover:underline"
                            >
                              {titles[book.bookUuid] ?? book.bookUuid}
                            </V3Link>
                            <span className="text-muted-foreground shrink-0 tabular-nums">
                              {t("bookProgress", {
                                start: percent(book.startProgression),
                                latest: percent(book.latestProgression),
                                count: book.activeDays,
                              })}
                            </span>
                          </div>
                          <div className="bg-muted relative h-1.5 overflow-hidden rounded-full">
                            <div
                              className="bg-primary/40 absolute inset-y-0 left-0"
                              style={{ width: percent(book.startProgression) }}
                            />
                            <div
                              className="bg-primary absolute inset-y-0"
                              style={{
                                left: percent(book.startProgression),
                                width: percent(
                                  Math.max(
                                    0,
                                    book.latestProgression -
                                      book.startProgression,
                                  ),
                                ),
                              }}
                            />
                          </div>
                        </li>
                      ))}
                    </ul>
                  </CardContent>
                </Card>
              </>
            )}
          </div>
        </PageContent>
      </PageMain>
    </PageLayout>
  )
}
