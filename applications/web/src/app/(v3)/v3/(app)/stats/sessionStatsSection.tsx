"use client"

import { useRouter } from "next/navigation"
import { useMemo, useState, useSyncExternalStore } from "react"

import { Button } from "@v3/_/components/ui/button"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@v3/_/components/ui/card"
import { Input } from "@v3/_/components/ui/input"
import { V3Link } from "@v3/_/components/v3-link"
import { useTranslation } from "@v3/_/hooks/use-translation"

import { cn } from "@/cn"
import {
  type DayStats,
  type StatsSession,
  type StatsSummary,
  STREAK_MINIMUM_SETTING,
  summarizeSessions,
} from "@/stats/sessionStats"

// Fork addition: reading and listening time from the sessions devices send
// (docs/reading-stats-sync.md), shown above the older position-based stats.

const MAX_BOOKS = 20
const CALENDAR_DAYS = 53 * 7
const MS_PER_DAY = 24 * 60 * 60 * 1000

function subscribeNever() {
  return () => {}
}

function dayNumber(date: string) {
  return Math.floor(Date.parse(`${date}T00:00:00Z`) / MS_PER_DAY)
}

function dateOf(day: number) {
  return new Date(day * MS_PER_DAY).toISOString().slice(0, 10)
}

function useDuration() {
  const t = useTranslation("ReadingStatsPage.sessions")
  return (seconds: number) => {
    const minutes = Math.round(seconds / 60)
    if (minutes < 60) return t("minutes", { minutes })
    return t("hoursMinutes", {
      hours: Math.floor(minutes / 60),
      minutes: minutes % 60,
    })
  }
}

function intensity(seconds: number) {
  const minutes = seconds / 60
  if (minutes <= 0) return "bg-muted"
  if (minutes < 15) return "bg-primary/25"
  if (minutes < 30) return "bg-primary/50"
  if (minutes < 60) return "bg-primary/75"
  return "bg-primary"
}

function Calendar({ summary }: { summary: StatsSummary }) {
  const duration = useDuration()
  const t = useTranslation("ReadingStatsPage.sessions")
  const byDate = new Map<string, DayStats>(
    summary.days.map((day) => [day.date, day]),
  )
  const today = dayNumber(summary.today.date)
  const first = today - CALENDAR_DAYS + 1
  // Pad so each column is one Monday-to-Sunday week
  const padding = (new Date(first * MS_PER_DAY).getUTCDay() + 6) % 7

  return (
    <div className="overflow-x-auto">
      <div className="grid w-max grid-flow-col grid-rows-7 gap-[3px]">
        {Array.from({ length: padding }, (_, i) => (
          <div key={`pad-${i}`} className="size-3" />
        ))}
        {Array.from({ length: CALENDAR_DAYS }, (_, i) => {
          const date = dateOf(first + i)
          const day = byDate.get(date)
          return (
            <div
              key={date}
              title={
                day
                  ? t("dayTitle", {
                      date,
                      read: duration(day.readSeconds),
                      listened: duration(day.listenSeconds),
                    })
                  : date
              }
              className={cn(
                "size-3 rounded-[2px]",
                intensity(day?.totalSeconds ?? 0),
                day?.streakDay && "ring-primary ring-1",
              )}
            />
          )
        })}
      </div>
    </div>
  )
}

function Tile({
  label,
  value,
  detail,
}: {
  label: string
  value: string | number
  detail?: string
}) {
  return (
    <Card>
      <CardContent className="flex flex-col gap-1">
        <span className="text-muted-foreground text-xs">{label}</span>
        <span className="text-2xl font-semibold tabular-nums">{value}</span>
        {detail && (
          <span className="text-muted-foreground text-xs tabular-nums">
            {detail}
          </span>
        )}
      </CardContent>
    </Card>
  )
}

function SplitBar({ read, listen }: { read: number; listen: number }) {
  const total = read + listen
  const readShare = total ? (read / total) * 100 : 0
  return (
    <div className="bg-muted flex h-1.5 overflow-hidden rounded-full">
      <div className="bg-primary" style={{ width: `${readShare}%` }} />
      <div className="bg-primary/40" style={{ width: `${100 - readShare}%` }} />
    </div>
  )
}

function StreakMinimumForm({ minimum }: { minimum: number }) {
  const t = useTranslation("ReadingStatsPage.sessions")
  const router = useRouter()
  const [value, setValue] = useState(String(minimum))
  const [state, setState] = useState<"idle" | "saving" | "failed">("idle")

  const parsed = Number(value)
  const valid =
    value.trim() !== "" &&
    Number.isInteger(parsed) &&
    parsed >= 0 &&
    parsed <= 24 * 60

  return (
    <form
      className="flex flex-wrap items-center gap-2 text-sm"
      onSubmit={(event) => {
        event.preventDefault()
        if (!valid) return
        setState("saving")
        void fetch("/api/v2/user/settings", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ [STREAK_MINIMUM_SETTING]: parsed }),
        })
          .then((response) => {
            if (!response.ok) throw new Error(String(response.status))
            setState("idle")
            router.refresh()
          })
          .catch(() => {
            setState("failed")
          })
      }}
    >
      <label htmlFor="streak-minimum" className="text-muted-foreground">
        {t("streakMinimumLabel")}
      </label>
      <Input
        id="streak-minimum"
        type="number"
        min={0}
        max={24 * 60}
        step={1}
        className="w-20"
        value={value}
        onChange={(event) => {
          setValue(event.target.value)
        }}
      />
      <span className="text-muted-foreground">{t("minutesUnit")}</span>
      <Button
        type="submit"
        variant="outline"
        size="sm"
        disabled={!valid || state === "saving" || parsed === minimum}
      >
        {t("save")}
      </Button>
      {state === "failed" && (
        <span className="text-destructive">{t("saveFailed")}</span>
      )}
    </form>
  )
}

export function SessionStatsSection({
  sessions,
  titles,
  streakMinimumMinutes,
}: {
  sessions: StatsSession[]
  titles: Record<string, string>
  streakMinimumMinutes: number
}) {
  const t = useTranslation("ReadingStatsPage.sessions")
  const duration = useDuration()

  // Days follow the reader's own time zone, which only the browser knows.
  // The server renders without numbers, so hydration matches.
  const timeZone = useSyncExternalStore(
    subscribeNever,
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    () => null,
  )
  const summary = useMemo(
    () =>
      timeZone
        ? summarizeSessions(sessions, titles, {
            now: Date.now(),
            timeZone,
            streakMinimumMinutes,
          })
        : null,
    [sessions, titles, timeZone, streakMinimumMinutes],
  )

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">{t("title")}</h2>
        <p className="text-muted-foreground max-w-prose text-sm">
          {t("explainer")}
        </p>
        <StreakMinimumForm minimum={streakMinimumMinutes} />
      </div>

      {sessions.length === 0 ? (
        <p className="text-sm">{t("empty")}</p>
      ) : !summary ? null : (
        <>
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            <Tile
              label={t("today")}
              value={duration(summary.today.totalSeconds)}
              detail={t("split", {
                read: duration(summary.today.readSeconds),
                listened: duration(summary.today.listenSeconds),
              })}
            />
            <Tile
              label={t("thisWeek")}
              value={duration(summary.week.totalSeconds)}
              detail={t("split", {
                read: duration(summary.week.readSeconds),
                listened: duration(summary.week.listenSeconds),
              })}
            />
            <Tile
              label={t("currentStreak")}
              value={t("days", { count: summary.streak.current })}
              detail={
                summary.streak.todayCounts
                  ? t("todayCounts")
                  : t("todayNotYet", { minutes: summary.streak.minimumMinutes })
              }
            />
            <Tile
              label={t("longestStreak")}
              value={t("days", { count: summary.streak.longest })}
              detail={t("allTime", {
                total: duration(summary.allTime.totalSeconds),
              })}
            />
          </div>

          <Card>
            <CardHeader>
              <CardTitle>{t("lastYear")}</CardTitle>
            </CardHeader>
            <CardContent>
              <Calendar summary={summary} />
            </CardContent>
          </Card>

          <div className="grid gap-4 md:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>{t("books")}</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="flex flex-col gap-3 text-sm">
                  {summary.books.slice(0, MAX_BOOKS).map((book) => (
                    <li key={book.bookUuid} className="flex flex-col gap-1">
                      <div className="flex justify-between gap-4">
                        <V3Link
                          href={`/books/${book.bookUuid}`}
                          className="truncate hover:underline"
                        >
                          {book.title ?? book.bookUuid}
                        </V3Link>
                        <span className="text-muted-foreground shrink-0 tabular-nums">
                          {duration(book.totalSeconds)}
                        </span>
                      </div>
                      <SplitBar
                        read={book.readSeconds}
                        listen={book.listenSeconds}
                      />
                      <span className="text-muted-foreground text-xs tabular-nums">
                        {t("bookDetail", {
                          read: duration(book.readSeconds),
                          listened: duration(book.listenSeconds),
                          count: book.sessions,
                          average: duration(book.averageSessionSeconds),
                          devices: book.devices.join(", "),
                        })}
                      </span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>{t("devices")}</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="flex flex-col gap-3 text-sm">
                  {summary.devices.map((device) => (
                    <li key={device.deviceName} className="flex flex-col gap-1">
                      <div className="flex justify-between gap-4">
                        <span className="truncate">{device.deviceName}</span>
                        <span className="text-muted-foreground shrink-0 tabular-nums">
                          {duration(device.totalSeconds)}
                        </span>
                      </div>
                      <SplitBar
                        read={device.readSeconds}
                        listen={device.listenSeconds}
                      />
                    </li>
                  ))}
                </ul>
                <p className="text-muted-foreground mt-4 flex gap-4 text-xs">
                  <span className="flex items-center gap-1">
                    <span className="bg-primary size-2 rounded-full" />
                    {t("reading")}
                  </span>
                  <span className="flex items-center gap-1">
                    <span className="bg-primary/40 size-2 rounded-full" />
                    {t("listening")}
                  </span>
                </p>
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </section>
  )
}
