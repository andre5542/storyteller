import { RefreshCw } from "lucide-react-native"
import { useEffect, useState } from "react"
import { ActivityIndicator, View } from "react-native"

import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { Text } from "@/components/ui/text"
import { cn } from "@/lib/utils"
import { useAppDispatch, useAppSelector } from "@/store/appState"
import { syncBookNow } from "@/store/listeners/positionSyncListener"
import { describeSyncStatus } from "@/store/syncStatusFormat"
import { type UUID } from "@/uuid"

/** Re-renders every 30 seconds so "2 min ago" stays true. */
function useNow(intervalMs = 30_000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => {
      setNow(Date.now())
    }, intervalMs)
    return () => {
      clearInterval(id)
    }
  }, [intervalMs])
  return now
}

/**
 * One line on how this book's position stands with the server, with a
 * "Sync now" button that pushes and checks right away.
 */
export function SyncStatusLine({
  bookUuid,
  linked,
  className,
}: {
  bookUuid: UUID
  linked: boolean
  className?: string
}) {
  const dispatch = useAppDispatch()
  const status = useAppSelector((state) => state.syncStatus.books[bookUuid])
  const now = useNow()
  const [syncing, setSyncing] = useState(false)

  const problem =
    status?.state === "offline" ||
    status?.state === "failed" ||
    status?.state === "waiting"

  return (
    <View className={cn("flex-row items-center gap-2", className)}>
      <Text
        accessibilityLiveRegion="polite"
        className={cn("flex-1 text-sm", {
          "text-muted-foreground": !problem,
          "text-amber-700 dark:text-amber-300": problem,
        })}
      >
        {syncing
          ? "Syncing…"
          : describeSyncStatus(status, {
              linked,
              now: Math.max(now, status?.checkedAt ?? 0),
            })}
      </Text>
      {linked && (
        <Button
          accessibilityLabel="Sync now"
          variant="outline"
          size="sm"
          disabled={syncing}
          onPress={() => {
            setSyncing(true)
            void syncBookNow(dispatch, bookUuid).finally(() => {
              setSyncing(false)
            })
          }}
        >
          {syncing ? (
            <ActivityIndicator size="small" />
          ) : (
            <Icon as={RefreshCw} size={14} />
          )}
          <Text>Sync now</Text>
        </Button>
      )}
    </View>
  )
}
