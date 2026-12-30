import { skipToken } from "@reduxjs/toolkit/query"

import { Text } from "@/components/ui/text"
import { useGetTimeLeftQuery } from "@/store/serverApi"
import { type UUID } from "@/uuid"

function formatMinutes(minutes: number) {
  if (minutes < 60) return `${minutes} min`
  const rest = minutes % 60
  return `${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ""}`
}

/**
 * Fork addition: how long the rest of the book takes at the reader's own
 * pace, from their time on every device. Shows nothing offline, on a server
 * that doesn't know, or while there is too little reading to tell.
 */
export function TimeLeftLine({
  bookUuid,
  serverUuid,
  progression,
  className,
}: {
  bookUuid: UUID
  serverUuid: UUID | null
  progression: number | undefined
  className?: string
}) {
  const started =
    progression !== undefined && progression > 0 && progression < 1
  const { data } = useGetTimeLeftQuery(
    serverUuid && started
      ? {
          serverUuid,
          bookUuid,
          // To a tenth of a percent, so a page turn isn't a new question
          progression: Math.round(progression * 1000) / 1000,
        }
      : skipToken,
    { refetchOnMountOrArgChange: true },
  )
  const parts = [
    typeof data?.read === "number"
      ? `About ${formatMinutes(data.read)} left to read`
      : null,
    typeof data?.listen === "number"
      ? `${typeof data.read === "number" ? "about" : "About"} ${formatMinutes(data.listen)} left to listen`
      : null,
  ].filter((part) => part !== null)
  if (!started || parts.length === 0) return null
  return <Text className={className}>{parts.join(", ")}, at your pace</Text>
}
