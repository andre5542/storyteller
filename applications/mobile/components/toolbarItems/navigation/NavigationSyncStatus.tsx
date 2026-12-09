import { router } from "expo-router"
import { HistoryIcon } from "lucide-react-native"
import { View } from "react-native"

import { SyncStatusLine } from "@/components/SyncStatusLine"
import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { Text } from "@/components/ui/text"
import { useGetBookQuery } from "@/store/localApi"
import { type UUID } from "@/uuid"

/**
 * The book's sync status, a Sync now button, and its sync history (to roll
 * back a sync), in the Contents sheet.
 */
export function NavigationSyncStatus({ bookUuid }: { bookUuid: UUID }) {
  const { data: book } = useGetBookQuery({ uuid: bookUuid })
  if (!book) return null

  return (
    <View className="border-border flex-row items-center gap-2 border-b px-3 py-1">
      <SyncStatusLine
        bookUuid={bookUuid}
        linked={!!book.serverUuid}
        className="flex-1"
      />
      <Button
        accessibilityLabel="Sync history"
        variant="outline"
        size="sm"
        onPress={() => {
          // Leave the sheet first so the history opens on top of the reader
          router.dismiss()
          router.push({
            pathname: "/sync-history",
            params: { book: bookUuid, from: "reader" },
          })
        }}
      >
        <Icon as={HistoryIcon} size={14} />
        <Text>History</Text>
      </Button>
    </View>
  )
}
