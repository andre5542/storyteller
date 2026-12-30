"use client"

import { useTranslation } from "@storyteller/intl"

import { getReadingProgress } from "@v3/_/components/books/ProgressDisplayBar"

import { type BookWithRelations } from "@/database/books"
import { useGetTimeLeftQuery } from "@/store/api"

function formatMinutes(minutes: number) {
  if (minutes < 60) return `${minutes} min`
  const rest = minutes % 60
  return `${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ""}`
}

/**
 * Fork addition: the rest of the book at the reader's own pace. Nothing while
 * there is too little reading to tell, before the start and at the end.
 */
export function TimeLeft({
  book,
  className,
}: {
  book: BookWithRelations
  className?: string
}) {
  const t = useTranslation("BookDetailsPage")
  const progress = getReadingProgress(book)
  const started = progress !== null && progress > 0 && progress < 1
  const { data } = useGetTimeLeftQuery(
    { bookUuid: book.uuid, progression: progress ?? 0 },
    { skip: !started },
  )
  if (!started || !data || (data.read === null && data.listen === null)) {
    return null
  }
  return (
    <p className={className} data-time-left>
      {data.read !== null && (
        <span>{t("leftToRead", { time: formatMinutes(data.read) })}</span>
      )}
      {data.listen !== null && (
        <span>{t("leftToListen", { time: formatMinutes(data.listen) })}</span>
      )}
    </p>
  )
}
