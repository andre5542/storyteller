"use client"

import { useRouter } from "next/navigation"
import { useSyncExternalStore } from "react"

import { SiteHeader } from "@v3/_/components/site-header"
import { Badge } from "@v3/_/components/ui/badge"
import {
  PageContent,
  PageLayout,
  PageMain,
} from "@v3/_/components/ui/page-layout"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@v3/_/components/ui/table"
import { V3Link } from "@v3/_/components/v3-link"
import { useVersionBasePath } from "@v3/_/components/version-context"
import { useTranslation } from "@v3/_/hooks/use-translation"

import { cn } from "@/cn"
import { type PositionUpdateLogEntry } from "@/database/positionUpdateLog"
import { classifyPositionChange } from "@/positionUpdateLogView"

function subscribeNever() {
  return () => {}
}

function percent(value: number | null) {
  if (value === null) return "–"
  return `${(value * 100).toFixed(1)}%`
}

function useIsClient() {
  return useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false,
  )
}

function formatTime(iso: string | null, isClient: boolean) {
  if (!iso) return "–"
  // The server doesn't know the reader's time zone, so render UTC there and
  // local time once hydrated.
  if (!isClient) return iso.replace("T", " ").slice(0, 19)
  return new Date(iso).toLocaleString(undefined, {
    dateStyle: "short",
    timeStyle: "medium",
  })
}

function OutcomeBadge({ entry }: { entry: PositionUpdateLogEntry }) {
  const t = useTranslation("SyncLogPage")
  switch (entry.outcome) {
    case "accepted":
      return <Badge variant="secondary">{t("outcome.accepted")}</Badge>
    case "unchanged":
      return <Badge variant="outline">{t("outcome.unchanged")}</Badge>
    case "rejected":
      return <Badge variant="destructive">{t("outcome.rejected")}</Badge>
    case "error":
      return <Badge variant="destructive">{t("outcome.error")}</Badge>
  }
}

export function SyncLogPage({
  entries,
  books,
  bookUuid,
  paged,
  hasMore,
}: {
  entries: PositionUpdateLogEntry[]
  books: { uuid: string; title: string }[]
  bookUuid: string | null
  paged: boolean
  hasMore: boolean
}) {
  const t = useTranslation("SyncLogPage")
  const isClient = useIsClient()
  const router = useRouter()
  const basePath = useVersionBasePath()

  const bookQuery = bookUuid ? `book=${bookUuid}` : ""
  const last = entries.at(-1)
  const olderHref = last
    ? `/stats/sync-log?${[bookQuery, `before=${encodeURIComponent(last.receivedAt)}`].filter(Boolean).join("&")}`
    : null
  const newestHref = `/stats/sync-log${bookQuery ? `?${bookQuery}` : ""}`

  return (
    <PageLayout>
      <PageMain>
        <SiteHeader
          breadcrumbs={[
            { label: t("statsTitle"), url: "/stats" },
            { label: t("title") },
          ]}
        />
        <PageContent>
          <div className="flex flex-col gap-4 p-6">
            <p className="text-muted-foreground max-w-prose text-sm">
              {t("explainer")}
            </p>

            <div className="flex flex-wrap items-center gap-3 text-sm">
              <label className="flex items-center gap-2">
                <span>{t("book")}</span>
                <select
                  className="border-input bg-background h-8 max-w-72 rounded-md border px-2"
                  value={bookUuid ?? ""}
                  onChange={(event) => {
                    const value = event.target.value
                    router.push(
                      `${basePath}/stats/sync-log${value ? `?book=${value}` : ""}`,
                    )
                  }}
                >
                  <option value="">{t("allBooks")}</option>
                  {books.map((book) => (
                    <option key={book.uuid} value={book.uuid}>
                      {book.title}
                    </option>
                  ))}
                </select>
              </label>
              {paged && (
                <V3Link href={newestHref} className="underline">
                  {t("newest")}
                </V3Link>
              )}
            </div>

            {entries.length === 0 ? (
              <p className="text-sm">{t("empty")}</p>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("columns.received")}</TableHead>
                      {!bookUuid && <TableHead>{t("columns.book")}</TableHead>}
                      <TableHead>{t("columns.device")}</TableHead>
                      <TableHead>{t("columns.change")}</TableHead>
                      <TableHead>{t("columns.result")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {entries.map((entry) => {
                      const change = classifyPositionChange(entry)
                      return (
                        <TableRow
                          key={entry.uuid}
                          className={cn(
                            change === "bigBackward" &&
                              entry.outcome === "accepted" &&
                              "bg-destructive/10",
                          )}
                        >
                          <TableCell
                            className="tabular-nums"
                            title={
                              entry.clientModified
                                ? t("clientTime", {
                                    time: formatTime(
                                      entry.clientModified,
                                      isClient,
                                    ),
                                  })
                                : undefined
                            }
                          >
                            {formatTime(entry.receivedAt, isClient)}
                          </TableCell>
                          {!bookUuid && (
                            <TableCell className="max-w-56 truncate">
                              <V3Link
                                href={`/stats/sync-log?book=${entry.bookUuid}`}
                                className="hover:underline"
                              >
                                {entry.bookTitle}
                              </V3Link>
                            </TableCell>
                          )}
                          <TableCell
                            className="max-w-48 truncate"
                            title={entry.userAgent ?? undefined}
                          >
                            <div className="truncate">
                              {entry.deviceName ?? t("unknownDevice")}
                            </div>
                            <div className="text-muted-foreground text-xs">
                              {entry.api}
                              {entry.format
                                ? ` · ${t(`formats.${entry.format}`)}`
                                : ""}
                            </div>
                          </TableCell>
                          <TableCell
                            title={[
                              entry.fromLocation &&
                                t("fromLocation", {
                                  location: entry.fromLocation,
                                }),
                              entry.toLocation &&
                                t("toLocation", { location: entry.toLocation }),
                            ]
                              .filter(Boolean)
                              .join("\n")}
                          >
                            <div className="tabular-nums">
                              {percent(entry.fromProgression)} →{" "}
                              <span
                                className={cn(
                                  change === "bigBackward" &&
                                    "text-destructive font-semibold",
                                )}
                              >
                                {percent(entry.toProgression)}
                              </span>
                            </div>
                            {entry.fromDeviceName && (
                              <div className="text-muted-foreground text-xs">
                                {t("previouslyFrom", {
                                  device: entry.fromDeviceName,
                                })}
                              </div>
                            )}
                          </TableCell>
                          <TableCell>
                            <OutcomeBadge entry={entry} />
                            {entry.reason && (
                              <div className="text-muted-foreground mt-1 max-w-64 text-xs whitespace-normal">
                                {entry.reason}
                              </div>
                            )}
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              </div>
            )}

            {hasMore && olderHref && (
              <V3Link href={olderHref} className="text-sm underline">
                {t("older")}
              </V3Link>
            )}
          </div>
        </PageContent>
      </PageMain>
    </PageLayout>
  )
}
