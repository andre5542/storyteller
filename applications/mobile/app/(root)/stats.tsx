import { skipToken } from "@reduxjs/toolkit/query"
import * as FileSystem from "expo-file-system/legacy"
import { useRouter } from "expo-router"
import * as Sharing from "expo-sharing"
import { ChevronDownIcon, ShareIcon } from "lucide-react-native"
import { useState } from "react"
import { RefreshControl, ScrollView, View } from "react-native"

import { type StatsSummary } from "@storyteller/web/src/stats/sessionStats"

import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { Text } from "@/components/ui/text"
import { useListServersQuery } from "@/store/localApi"
import {
  useGetLlmExportMutation,
  useGetStatsSummaryQuery,
} from "@/store/serverApi"

// Fork addition: reading and listening time from every device (KOReader, the
// X3, this app and the web), as the server adds it up
// (docs/reading-stats-sync.md on the server).

const CHART_DAYS = 14
const MS_PER_DAY = 24 * 60 * 60 * 1000

function phoneTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
  } catch {
    return "UTC"
  }
}

function formatDuration(seconds: number) {
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest ? `${hours} h ${rest} min` : `${hours} h`
}

function formatDays(count: number) {
  return count === 1 ? "1 day" : `${count} days`
}

/** The last CHART_DAYS local dates, oldest first, ending on `today` */
function chartDates(today: string) {
  const end = Date.parse(`${today}T00:00:00Z`)
  return Array.from({ length: CHART_DAYS }, (_, index) =>
    new Date(end - (CHART_DAYS - 1 - index) * MS_PER_DAY)
      .toISOString()
      .slice(0, 10),
  )
}

function Tile({
  label,
  value,
  detail,
}: {
  label: string
  value: string
  detail?: string | undefined
}) {
  return (
    <View
      className="border-border min-w-[45%] grow gap-1 rounded-lg border p-3"
      accessibilityLabel={`${label}: ${value}${detail ? `, ${detail}` : ""}`}
    >
      <Text className="text-muted-foreground text-xs">{label}</Text>
      <Text className="text-xl font-semibold">{value}</Text>
      {detail ? (
        <Text className="text-muted-foreground text-xs">{detail}</Text>
      ) : null}
    </View>
  )
}

/** Reading and listening as two parts of one bar */
function SplitBar({
  readSeconds,
  listenSeconds,
  maxSeconds,
}: {
  readSeconds: number
  listenSeconds: number
  maxSeconds: number
}) {
  if (maxSeconds <= 0) return null
  return (
    <View className="bg-muted h-2 w-full flex-row overflow-hidden rounded-full">
      <View
        className="bg-primary h-full"
        style={{ width: `${(readSeconds / maxSeconds) * 100}%` }}
      />
      <View
        className="bg-primary/40 h-full"
        style={{ width: `${(listenSeconds / maxSeconds) * 100}%` }}
      />
    </View>
  )
}

function DayChart({ summary }: { summary: StatsSummary }) {
  const byDate = new Map(summary.days.map((day) => [day.date, day]))
  const dates = chartDates(summary.today.date)
  const max = Math.max(
    60,
    ...dates.map((date) => byDate.get(date)?.totalSeconds ?? 0),
  )
  return (
    <View className="gap-2">
      <Text variant="h4">Last two weeks</Text>
      <View className="h-24 flex-row items-end gap-1">
        {dates.map((date) => {
          const day = byDate.get(date)
          const read = day?.readSeconds ?? 0
          const listen = day?.listenSeconds ?? 0
          return (
            <View
              key={date}
              className="h-full flex-1 justify-end"
              accessibilityLabel={`${date}: ${formatDuration(read + listen)}${day?.streakDay ? ", streak day" : ""}`}
            >
              <View
                className="bg-primary/40 w-full rounded-t-sm"
                style={{ height: `${(listen / max) * 100}%` }}
              />
              <View
                className={`bg-primary w-full ${listen ? "" : "rounded-t-sm"}`}
                style={{ height: `${(read / max) * 100}%` }}
              />
              <View
                className={`mt-1 h-1 w-full rounded-full ${day?.streakDay ? "bg-primary" : "bg-transparent"}`}
              />
            </View>
          )
        })}
      </View>
      <View className="flex-row gap-4">
        <View className="flex-row items-center gap-1">
          <View className="bg-primary h-2 w-2 rounded-full" />
          <Text className="text-muted-foreground text-xs">Reading</Text>
        </View>
        <View className="flex-row items-center gap-1">
          <View className="bg-primary/40 h-2 w-2 rounded-full" />
          <Text className="text-muted-foreground text-xs">Listening</Text>
        </View>
      </View>
    </View>
  )
}

function Summary({
  summary,
  onOpenBook,
}: {
  summary: StatsSummary
  onOpenBook: (bookUuid: string) => void
}) {
  const { today, week, streak, allTime } = summary
  const maxBook = Math.max(0, ...summary.books.map((b) => b.totalSeconds))
  const maxDevice = Math.max(0, ...summary.devices.map((d) => d.totalSeconds))

  return (
    <View className="gap-6 pb-8">
      <View className="flex-row flex-wrap gap-2">
        <Tile
          label="Today"
          value={formatDuration(today.totalSeconds)}
          detail={`${formatDuration(today.readSeconds)} reading · ${formatDuration(today.listenSeconds)} listening`}
        />
        <Tile
          label="This week"
          value={formatDuration(week.totalSeconds)}
          detail={`${formatDuration(week.readSeconds)} reading · ${formatDuration(week.listenSeconds)} listening`}
        />
        <Tile
          label="Current streak"
          value={formatDays(streak.current)}
          detail={
            streak.todayCounts
              ? "Today counts"
              : `${streak.minimumMinutes} min today keeps it going`
          }
        />
        <Tile label="Longest streak" value={formatDays(streak.longest)} />
      </View>

      <DayChart summary={summary} />

      <View className="gap-3">
        <Text variant="h4">Books</Text>
        {summary.books.map((book) => (
          <View key={book.bookUuid} className="gap-1">
            <Button
              variant="link"
              size="flex"
              className="items-start px-0"
              accessibilityLabel={`Open ${book.title ?? "book"}`}
              onPress={() => {
                onOpenBook(book.bookUuid)
              }}
            >
              <Text className="font-semibold">
                {book.title ?? "Unknown book"}
              </Text>
            </Button>
            <SplitBar
              readSeconds={book.readSeconds}
              listenSeconds={book.listenSeconds}
              maxSeconds={maxBook}
            />
            <Text className="text-muted-foreground text-xs">
              {[
                formatDuration(book.totalSeconds),
                book.sessions === 1 ? "1 session" : `${book.sessions} sessions`,
                book.devices.join(", "),
              ]
                .filter(Boolean)
                .join(" · ")}
            </Text>
          </View>
        ))}
      </View>

      <View className="gap-3">
        <Text variant="h4">Devices</Text>
        {summary.devices.map((device) => (
          <View key={device.deviceName} className="gap-1">
            <Text>{device.deviceName}</Text>
            <SplitBar
              readSeconds={device.readSeconds}
              listenSeconds={device.listenSeconds}
              maxSeconds={maxDevice}
            />
            <Text className="text-muted-foreground text-xs">
              {formatDuration(device.totalSeconds)} ·{" "}
              {device.sessions === 1
                ? "1 session"
                : `${device.sessions} sessions`}
            </Text>
          </View>
        ))}
      </View>

      <Text className="text-muted-foreground text-xs">
        All time: {formatDuration(allTime.totalSeconds)} over{" "}
        {formatDays(allTime.days)}. A day counts toward the streak with at least{" "}
        {streak.minimumMinutes} minutes of reading or listening; change that on
        the web Stats page.
      </Text>
    </View>
  )
}

export default function StatsModal() {
  const router = useRouter()
  const { data: servers } = useListServersQuery()
  const server = servers?.[0]
  const { data, error, isFetching, refetch } = useGetStatsSummaryQuery(
    server ? { serverUuid: server.uuid, timeZone: phoneTimeZone() } : skipToken,
    { refetchOnMountOrArgChange: true },
  )
  const [getLlmExport, { isLoading: isExporting }] = useGetLlmExportMutation()
  const [exportError, setExportError] = useState(false)

  // Shares the server's reading profile file, for example straight to the
  // Claude or Gemini app, to ask for book recommendations
  async function shareForAi() {
    if (!server) return
    setExportError(false)
    try {
      const markdown = await getLlmExport({
        serverUuid: server.uuid,
        timeZone: phoneTimeZone(),
      }).unwrap()
      const uri = `${FileSystem.cacheDirectory}storyteller-reading-profile.md`
      await FileSystem.writeAsStringAsync(uri, markdown, { encoding: "utf8" })
      await Sharing.shareAsync(uri, {
        dialogTitle: "Share your reading profile",
        mimeType: "text/markdown",
        UTI: "net.daringfireball.markdown",
      })
    } catch {
      setExportError(true)
    }
  }

  return (
    <View className="android:pt-safe h-full">
      <View className="w-full flex-row items-center gap-2 px-4 pt-3">
        <Button
          accessibilityLabel="Close"
          variant="ghost"
          size="icon"
          onPress={() => {
            router.back()
          }}
        >
          <Icon as={ChevronDownIcon} size={24} />
        </Button>
        <Text variant="h3">Reading stats</Text>
        {server && data ? (
          <Button
            accessibilityLabel="Share a reading profile for AI book recommendations"
            variant="ghost"
            className="ml-auto"
            disabled={isExporting}
            onPress={() => {
              void shareForAi()
            }}
          >
            <Icon as={ShareIcon} size={16} />
            <Text>{isExporting ? "Preparing…" : "Share for AI"}</Text>
          </Button>
        ) : null}
      </View>
      {exportError ? (
        <Text className="text-muted-foreground px-4 pt-2 text-sm">
          Couldn&apos;t get the reading profile. This server may not have it
          yet, or may be offline.
        </Text>
      ) : null}
      <ScrollView
        className="grow px-4 pt-3"
        refreshControl={
          <RefreshControl
            refreshing={isFetching}
            onRefresh={() => {
              void refetch()
            }}
          />
        }
      >
        {!server ? (
          <Text className="text-muted-foreground pt-4">
            Connect to a Storyteller server to see your reading and listening
            time from every device.
          </Text>
        ) : error ? (
          <View className="gap-2 pt-4">
            <Text className="text-muted-foreground">
              Couldn&apos;t get reading stats from the server. It may be
              offline, or not have reading stats yet.
            </Text>
            <Button
              variant="outline"
              accessibilityLabel="Try again"
              onPress={() => {
                void refetch()
              }}
            >
              <Text>Try again</Text>
            </Button>
          </View>
        ) : data && data.allTime.sessions === 0 ? (
          <Text className="text-muted-foreground pt-4">
            No reading or listening time yet. Time from KOReader, the X3, this
            app and the web shows up here once they sync.
          </Text>
        ) : data ? (
          <Summary
            summary={data}
            onOpenBook={(bookUuid) => {
              router.push({
                pathname: "/book/[uuid]",
                params: { uuid: bookUuid },
              })
            }}
          />
        ) : null}
      </ScrollView>
    </View>
  )
}
