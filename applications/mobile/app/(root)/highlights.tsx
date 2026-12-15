import { skipToken } from "@reduxjs/toolkit/query"
import { useRouter } from "expo-router"
import { ChevronDownIcon } from "lucide-react-native"
import { useState } from "react"
import { View } from "react-native"
import { FlatList } from "react-native-gesture-handler"

import { highlightUnderlines } from "@/colors"
import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { Input } from "@/components/ui/input"
import { Text } from "@/components/ui/text"
import { useColorTheme } from "@/hooks/useColorTheme"
import { tintFor } from "@/store/annotationSyncFormat"
import { useListServersQuery } from "@/store/localApi"
import {
  type AnnotationListItem,
  useListAnnotationsQuery,
} from "@/store/serverApi"

// Fork addition: every highlight and note from every book, from the server
// (so the ones made on other devices and in books not on this phone too).

const PAGE_SIZE = 50

function formatDate(iso: string) {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleDateString()
}

function HighlightCard({
  item,
  onOpenBook,
}: {
  item: AnnotationListItem
  onOpenBook: () => void
}) {
  const { dark } = useColorTheme()
  const underline =
    highlightUnderlines[dark ? "dark" : "light"][tintFor(item.color)]

  return (
    <View className="border-border gap-1 border-b py-3">
      {item.quote && (
        <View
          className="border-l-4 pl-3"
          style={{ borderLeftColor: underline }}
        >
          <Text>{item.quote}</Text>
        </View>
      )}
      {item.note && <Text className="italic">{item.note}</Text>}
      <Button
        variant="link"
        size="flex"
        className="items-start px-0"
        accessibilityLabel={`Open ${item.bookTitle}`}
        onPress={onOpenBook}
      >
        <Text className="text-sm font-semibold">{item.bookTitle}</Text>
      </Button>
      <Text className="text-muted-foreground text-xs">
        {[item.chapter, item.device.name, formatDate(item.created)]
          .filter(Boolean)
          .join(" · ")}
      </Text>
    </View>
  )
}

export default function HighlightsModal() {
  const router = useRouter()
  const { data: servers } = useListServersQuery()
  const server = servers?.[0]
  const [search, setSearch] = useState("")
  const [query, setQuery] = useState("")
  const [limit, setLimit] = useState(PAGE_SIZE)

  const { data, error, isFetching, refetch } = useListAnnotationsQuery(
    server
      ? {
          serverUuid: server.uuid,
          ...(query && { search: query }),
          limit,
          offset: 0,
        }
      : skipToken,
  )
  const annotations = data?.annotations ?? []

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
        <Text variant="h3">Highlights</Text>
      </View>
      <View className="px-4 pb-2">
        <Input
          placeholder="Search highlights and notes"
          value={search}
          onChangeText={setSearch}
          returnKeyType="search"
          onSubmitEditing={() => {
            setLimit(PAGE_SIZE)
            setQuery(search.trim())
          }}
        />
      </View>
      {!server ? (
        <Text className="text-muted-foreground px-4 pt-4">
          Connect to a Storyteller server to see your highlights from every
          device.
        </Text>
      ) : error ? (
        <View className="gap-2 px-4 pt-4">
          <Text className="text-muted-foreground">
            Couldn&apos;t get highlights from the server. It may be offline, or
            not have highlight sync yet.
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
      ) : (
        <FlatList
          className="grow px-4"
          data={annotations}
          keyExtractor={(item) => item.uuid}
          refreshing={isFetching}
          onRefresh={() => {
            void refetch()
          }}
          ListEmptyComponent={
            isFetching ? undefined : (
              <Text className="text-muted-foreground pt-4">
                {query
                  ? "No highlights match that search."
                  : "No highlights yet. Highlights from every device show up here."}
              </Text>
            )
          }
          ListFooterComponent={
            data && annotations.length < data.total ? (
              <Button
                variant="outline"
                className="my-4"
                accessibilityLabel="Show more highlights"
                onPress={() => {
                  setLimit((current) => current + PAGE_SIZE)
                }}
              >
                <Text>Show more ({data.total - annotations.length} left)</Text>
              </Button>
            ) : undefined
          }
          renderItem={({ item }) => (
            <HighlightCard
              item={item}
              onOpenBook={() => {
                router.push({
                  pathname: "/book/[uuid]",
                  params: { uuid: item.book },
                })
              }}
            />
          )}
        />
      )}
    </View>
  )
}
