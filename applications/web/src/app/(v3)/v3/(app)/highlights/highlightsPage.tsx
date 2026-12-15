"use client"

import { useRouter } from "next/navigation"
import { useState, useSyncExternalStore } from "react"

import { SiteHeader } from "@v3/_/components/site-header"
import { Badge } from "@v3/_/components/ui/badge"
import { Button } from "@v3/_/components/ui/button"
import { ConfirmDialog } from "@v3/_/components/ui/confirm-dialog"
import { Input } from "@v3/_/components/ui/input"
import {
  PageContent,
  PageLayout,
  PageMain,
} from "@v3/_/components/ui/page-layout"
import { V3Link } from "@v3/_/components/v3-link"
import { useVersionBasePath } from "@v3/_/components/version-context"
import { useTranslation } from "@v3/_/hooks/use-translation"

import { cn } from "@/cn"
import { type AnnotationListItem } from "@/database/annotations"
import { type AnnotationKind } from "@/schemas/v3/annotations"

type Filters = {
  book: string | null
  kind: AnnotationKind | null
  search: string | null
  sort: "created" | "modified" | "book"
  page: number
}

function subscribeNever() {
  return () => {}
}

function useIsClient() {
  return useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false,
  )
}

function formatDate(iso: string, isClient: boolean) {
  // The server doesn't know the reader's time zone, so render the UTC day
  // there and local time once hydrated.
  if (!isClient) return iso.slice(0, 10)
  return new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" })
}

// Devices keep their own colour names; these are the common ones.
const COLOR_CLASSES: Record<string, string> = {
  yellow: "border-yellow-400",
  red: "border-red-400",
  orange: "border-orange-400",
  green: "border-green-500",
  olive: "border-lime-600",
  cyan: "border-cyan-400",
  blue: "border-blue-400",
  purple: "border-purple-400",
  magenta: "border-fuchsia-400",
  pink: "border-pink-400",
  gray: "border-gray-400",
  grey: "border-gray-400",
}

function colorClass(color: string | null) {
  if (!color) return "border-border"
  return COLOR_CLASSES[color.toLowerCase()] ?? "border-border"
}

function buildQuery(filters: Filters, changes: Partial<Filters>) {
  const next = { ...filters, page: 1, ...changes }
  const params = new URLSearchParams()
  if (next.book) params.set("book", next.book)
  if (next.kind) params.set("kind", next.kind)
  if (next.search) params.set("search", next.search)
  if (next.sort !== "created") params.set("sort", next.sort)
  if (next.page > 1) params.set("page", String(next.page))
  const query = params.toString()
  return `/highlights${query ? `?${query}` : ""}`
}

function AnnotationCard({
  annotation,
  showBook,
  isClient,
  onDelete,
}: {
  annotation: AnnotationListItem
  showBook: boolean
  isClient: boolean
  onDelete: (annotation: AnnotationListItem) => void
}) {
  const t = useTranslation("HighlightsPage")

  return (
    <li className="border-border flex flex-col gap-2 rounded-lg border p-4">
      {annotation.quote ? (
        <blockquote
          className={cn(
            "border-l-4 pl-3 text-sm whitespace-pre-line",
            colorClass(annotation.color),
          )}
        >
          {annotation.quote}
        </blockquote>
      ) : (
        <p className="text-muted-foreground text-sm">
          {annotation.progression === null
            ? t("bookmark")
            : t("bookmarkAt", {
                percent: Math.round(annotation.progression * 100),
              })}
        </p>
      )}
      {annotation.note && (
        <p className="text-sm whitespace-pre-line">{annotation.note}</p>
      )}
      <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <Badge variant="outline">{t(`kinds.${annotation.kind}`)}</Badge>
        {showBook && (
          <V3Link
            href={`/books/${annotation.book}`}
            className="max-w-64 truncate hover:underline"
          >
            {annotation.bookTitle}
          </V3Link>
        )}
        {annotation.chapter && (
          <span className="max-w-64 truncate">{annotation.chapter}</span>
        )}
        <span>{annotation.device.name}</span>
        <span className="tabular-nums">
          {formatDate(annotation.created, isClient)}
        </span>
        {annotation.anchor === "unanchored" && (
          <span title={t("unanchoredHint")}>{t("unanchored")}</span>
        )}
        <Button
          variant="ghost-destructive"
          size="xs"
          className="ml-auto"
          onClick={() => {
            onDelete(annotation)
          }}
        >
          {t("delete")}
        </Button>
      </div>
    </li>
  )
}

export function HighlightsPage({
  annotations,
  total,
  books,
  pageSize,
  filters,
}: {
  annotations: AnnotationListItem[]
  total: number
  books: { uuid: string; title: string; count: number }[]
  pageSize: number
  filters: Filters
}) {
  const t = useTranslation("HighlightsPage")
  const isClient = useIsClient()
  const router = useRouter()
  const basePath = useVersionBasePath()
  const [search, setSearch] = useState(filters.search ?? "")
  const [pendingDelete, setPendingDelete] = useState<AnnotationListItem | null>(
    null,
  )
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const go = (changes: Partial<Filters>) => {
    router.push(`${basePath}${buildQuery(filters, changes)}`)
  }

  const exportQuery = filters.book ? `&book=${filters.book}` : ""
  const pages = Math.max(1, Math.ceil(total / pageSize))

  return (
    <PageLayout>
      <PageMain>
        <SiteHeader breadcrumbs={[{ label: t("title") }]} />
        <PageContent>
          <div className="flex flex-col gap-4 p-6">
            <p className="text-muted-foreground max-w-prose text-sm">
              {t("explainer")}
            </p>

            <div className="flex flex-wrap items-center gap-3 text-sm">
              <select
                aria-label={t("book")}
                className="border-input bg-background h-8 max-w-72 rounded-md border px-2"
                value={filters.book ?? ""}
                onChange={(event) => {
                  go({ book: event.target.value || null })
                }}
              >
                <option value="">{t("allBooks")}</option>
                {books.map((book) => (
                  <option key={book.uuid} value={book.uuid}>
                    {book.title} ({book.count})
                  </option>
                ))}
              </select>
              <select
                aria-label={t("kind")}
                className="border-input bg-background h-8 rounded-md border px-2"
                value={filters.kind ?? ""}
                onChange={(event) => {
                  go({
                    kind: (event.target.value || null) as AnnotationKind | null,
                  })
                }}
              >
                <option value="">{t("allKinds")}</option>
                <option value="highlight">{t("kindsPlural.highlight")}</option>
                <option value="note">{t("kindsPlural.note")}</option>
                <option value="bookmark">{t("kindsPlural.bookmark")}</option>
              </select>
              <select
                aria-label={t("sort")}
                className="border-input bg-background h-8 rounded-md border px-2"
                value={filters.sort}
                onChange={(event) => {
                  go({ sort: event.target.value as Filters["sort"] })
                }}
              >
                <option value="created">{t("sorts.created")}</option>
                <option value="modified">{t("sorts.modified")}</option>
                <option value="book">{t("sorts.book")}</option>
              </select>
              <form
                onSubmit={(event) => {
                  event.preventDefault()
                  go({ search: search.trim() || null })
                }}
                className="flex items-center gap-2"
              >
                <Input
                  type="search"
                  value={search}
                  placeholder={t("searchPlaceholder")}
                  className="h-8 w-56"
                  onChange={(event) => {
                    setSearch(event.target.value)
                  }}
                />
                <Button type="submit" variant="outline">
                  {t("search")}
                </Button>
              </form>
              <span className="ml-auto flex items-center gap-3">
                <a
                  className="underline"
                  href={`/api/v3/annotations/export?format=markdown${exportQuery}`}
                >
                  {t("exportMarkdown")}
                </a>
                <a
                  className="underline"
                  href={`/api/v3/annotations/export?format=csv${exportQuery}`}
                >
                  {t("exportCsv")}
                </a>
              </span>
            </div>

            {error && <p className="text-destructive text-sm">{error}</p>}

            {annotations.length === 0 ? (
              <p className="text-sm">
                {filters.search || filters.book || filters.kind
                  ? t("noMatches")
                  : t("empty")}
              </p>
            ) : (
              <>
                <p className="text-muted-foreground text-xs">
                  {t("count", { count: total })}
                </p>
                <ul className="flex max-w-3xl flex-col gap-3">
                  {annotations.map((annotation) => (
                    <AnnotationCard
                      key={annotation.uuid}
                      annotation={annotation}
                      showBook={!filters.book}
                      isClient={isClient}
                      onDelete={setPendingDelete}
                    />
                  ))}
                </ul>
              </>
            )}

            {pages > 1 && (
              <div className="flex items-center gap-3 text-sm">
                {filters.page > 1 && (
                  <V3Link
                    href={buildQuery(filters, { page: filters.page - 1 })}
                    className="underline"
                  >
                    {t("previous")}
                  </V3Link>
                )}
                <span className="tabular-nums">
                  {t("pageOf", { page: filters.page, pages })}
                </span>
                {filters.page < pages && (
                  <V3Link
                    href={buildQuery(filters, { page: filters.page + 1 })}
                    className="underline"
                  >
                    {t("next")}
                  </V3Link>
                )}
              </div>
            )}
          </div>
        </PageContent>
      </PageMain>
      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null)
        }}
        title={t("deleteTitle")}
        description={t("deleteDescription")}
        confirmLabel={t("delete")}
        variant="destructive"
        isLoading={deleting}
        onConfirm={async () => {
          if (!pendingDelete) return
          setDeleting(true)
          setError(null)
          try {
            const response = await fetch(
              `/api/v3/annotations/${pendingDelete.uuid}`,
              { method: "DELETE" },
            )
            if (!response.ok) throw new Error(String(response.status))
            setPendingDelete(null)
            router.refresh()
          } catch {
            setError(t("deleteFailed"))
          } finally {
            setDeleting(false)
          }
        }}
      />
    </PageLayout>
  )
}
