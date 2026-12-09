import { useLocalSearchParams, useRouter } from "expo-router"
import { ChevronDownIcon, ChevronLeftIcon } from "lucide-react-native"
import { Alert, View } from "react-native"
import { FlatList } from "react-native-gesture-handler"

import { SyncStatusLine } from "@/components/SyncStatusLine"
import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { Text } from "@/components/ui/text"
import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"
import { useAppDispatch } from "@/store/appState"
import { positionRestored } from "@/store/actions"
import {
  fetchSyncStatus,
  pushSyncStatus,
} from "@/store/listeners/positionSyncListener"
import {
  useGetBookQuery,
  useGetBooksWithPositionHistoryQuery,
  useGetPositionHistoryQuery,
} from "@/store/localApi"
import {
  bigBackwardJump,
  describeCause,
  formatPercent,
  totalProgressionOf,
} from "@/store/positionHistoryFormat"
import { type UUID } from "@/uuid"

function formatTime(millis: number) {
  const date = new Date(millis)
  return Number.isNaN(date.getTime()) ? String(millis) : date.toLocaleString()
}

function describeLocation(locator: ReadiumLocator) {
  const fragment = locator.locations?.fragments?.[0]
  const progression = locator.locations?.progression
  return [
    locator.title || locator.href,
    fragment ? `#${fragment}` : null,
    typeof progression === "number"
      ? `${(progression * 100).toFixed(0)}% of chapter`
      : null,
  ]
    .filter(Boolean)
    .join(" ")
}

function BookList({ onSelect }: { onSelect: (uuid: UUID) => void }) {
  const { data: books } = useGetBooksWithPositionHistoryQuery()

  if (books && books.length === 0) {
    return (
      <Text className="text-muted-foreground px-4 pt-4">
        No position changes recorded yet.
      </Text>
    )
  }

  return (
    <FlatList
      className="grow px-4"
      data={books ?? []}
      keyExtractor={(book) => book.uuid}
      renderItem={({ item: book }) => (
        <Button
          variant="ghost"
          size="flex"
          className="items-start py-3"
          accessibilityLabel={`Sync history of ${book.title}`}
          onPress={() => {
            onSelect(book.uuid)
          }}
        >
          <View className="flex-1">
            <Text className="font-semibold">{book.title}</Text>
            <Text className="text-muted-foreground text-sm">
              {book.entryCount} changes, last{" "}
              {formatTime(Number(book.lastRecordedAt))}
            </Text>
          </View>
        </Button>
      )}
    />
  )
}

function BookHistory({ bookUuid }: { bookUuid: UUID }) {
  const dispatch = useAppDispatch()
  const { data: entries } = useGetPositionHistoryQuery({ bookUuid })
  const { data: book } = useGetBookQuery({ uuid: bookUuid })

  return (
    <FlatList
      className="grow px-4"
      data={entries ?? []}
      keyExtractor={(entry) => String(entry.id)}
      ListHeaderComponent={
        <View>
          {book && (
            <SyncStatusLine
              bookUuid={bookUuid}
              linked={!!book.serverUuid}
              className="pb-3"
            />
          )}
          <View className="flex-row gap-2 pb-3">
            <Button
              variant="outline"
              className="flex-1"
              accessibilityLabel="Fetch sync status"
              onPress={() => {
                void fetchSyncStatus(dispatch, bookUuid)
              }}
            >
              <Text>Fetch sync status</Text>
            </Button>
            <Button
              variant="outline"
              className="flex-1"
              accessibilityLabel="Push sync status"
              onPress={() => {
                void pushSyncStatus(dispatch, bookUuid)
              }}
            >
              <Text>Push sync status</Text>
            </Button>
          </View>
          <Text className="text-muted-foreground pb-2 text-sm">
            Newest first. Red entries moved back more than 2% of the book.
            Restoring saves that position as the newest, and it syncs like any
            other change.
          </Text>
        </View>
      }
      renderItem={({ item: entry, index }) => {
        // Entries are newest first, so the change came from the next one
        const previous = entries?.[index + 1]
        const jump = bigBackwardJump(previous?.locator, entry.locator)
        const latest = index === 0

        return (
          <View
            className={`border-border border-b py-3 ${jump !== null ? "bg-red-500/15" : ""}`}
          >
            <View className="flex-row items-center justify-between gap-2">
              <View className="flex-1">
                <Text className="font-semibold">
                  {formatPercent(totalProgressionOf(entry.locator))} ·{" "}
                  {describeCause(entry.cause)}
                  {jump !== null ? ` · back ${formatPercent(jump)}` : ""}
                </Text>
                <Text className="text-sm">
                  {describeLocation(entry.locator)}
                </Text>
                <Text className="text-muted-foreground text-xs">
                  Saved {formatTime(entry.recordedAt)}
                  {Math.abs(entry.timestamp - entry.recordedAt) > 1000
                    ? `, position time ${formatTime(entry.timestamp)}`
                    : ""}
                </Text>
              </View>
              {!latest && (
                <Button
                  variant="outline"
                  size="sm"
                  accessibilityLabel="Restore this position"
                  onPress={() => {
                    Alert.alert(
                      "Restore this position?",
                      `Go back to ${formatPercent(totalProgressionOf(entry.locator))}, saved ${formatTime(entry.recordedAt)}. It becomes the newest position and syncs to the server.`,
                      [
                        { text: "Cancel", style: "cancel" },
                        {
                          text: "Restore",
                          onPress: () => {
                            dispatch(
                              positionRestored({
                                bookUuid,
                                locator: entry.locator,
                                timestamp: Date.now(),
                              }),
                            )
                          },
                        },
                      ],
                    )
                  }}
                >
                  <Text>Restore</Text>
                </Button>
              )}
            </View>
          </View>
        )
      }}
    />
  )
}

export default function SyncHistoryModal() {
  const router = useRouter()
  const { book, from } = useLocalSearchParams<{
    book?: string
    from?: string
  }>()
  const bookUuid = book as UUID | undefined
  // Opened from a book's page or reader: Back returns there, not to the
  // list of all books
  const openedForBook = !!bookUuid && !!from

  return (
    <View className="android:pt-safe h-full">
      <View className="w-full flex-row items-center gap-2 px-4 pt-3">
        <Button
          accessibilityLabel={
            openedForBook ? "Back" : bookUuid ? "Back to all books" : "Close"
          }
          variant="ghost"
          size="icon"
          onPress={() => {
            if (bookUuid && !openedForBook) {
              router.setParams({ book: undefined })
            } else {
              router.back()
            }
          }}
        >
          <Icon as={bookUuid ? ChevronLeftIcon : ChevronDownIcon} size={24} />
        </Button>
        <Text variant="h3">Sync history</Text>
      </View>
      {bookUuid ? (
        <BookHistory bookUuid={bookUuid} />
      ) : (
        <BookList
          onSelect={(uuid) => {
            router.setParams({ book: uuid })
          }}
        />
      )}
    </View>
  )
}
