import { Image } from "expo-image"
import { useLocalSearchParams, useRouter } from "expo-router"
import { useState } from "react"
import { ActivityIndicator, FlatList, Pressable, View } from "react-native"

import { type CatalogEntry } from "@storyteller/web/src/catalogs/opdsAtom"

import { BookScreen } from "@/components/BookScreen"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Text } from "@/components/ui/text"
import { useColorTheme } from "@/hooks/useColorTheme"
import { useAppDispatch } from "@/store/appState"
import {
  serverApi,
  useGetCatalogFeedQuery,
  useImportFromCatalogMutation,
} from "@/store/serverApi"
import { type UUID } from "@/uuid"

type Params = {
  serverUuid: UUID
  catalogId: string
  title?: string
  url?: string
}

/** The server's message for a failed request, or a plain fallback. */
function errorMessage(error: unknown, fallback: string) {
  if (error && typeof error === "object" && "data" in error) {
    const data = (error as { data?: unknown }).data
    if (data && typeof data === "object" && "message" in data) {
      const message = (data as { message?: unknown }).message
      if (typeof message === "string" && message) return message
    }
  }
  return fallback
}

function Cover({ uri, large }: { uri: string | null; large?: boolean }) {
  const size = large ? { width: 96, height: 144 } : { width: 44, height: 66 }
  if (!uri) return <View style={size} className="bg-muted rounded-sm" />
  return (
    <Image
      source={{ uri }}
      style={size}
      className="rounded-sm"
      contentFit="cover"
      accessibilityIgnoresInvertColors
    />
  )
}

function Byline({ entry }: { entry: CatalogEntry }) {
  const byline = [entry.authors.join(", "), entry.language?.toUpperCase()]
    .filter(Boolean)
    .join(" · ")
  if (!byline) return null
  return (
    <Text className="text-muted-foreground text-sm" numberOfLines={2}>
      {byline}
    </Text>
  )
}

function BookEntry({
  entry,
  serverUuid,
  catalogId,
}: {
  entry: CatalogEntry
  serverUuid: UUID
  catalogId: string
}) {
  const router = useRouter()
  const dispatch = useAppDispatch()
  const [importBook, { data: book, error, isLoading }] =
    useImportFromCatalogMutation()
  const [expanded, setExpanded] = useState(false)

  // epubUrls is never empty for a book entry
  const epubUrl = entry.epubUrls[0] ?? ""

  return (
    <View className="gap-3 py-3">
      <View className="flex-row gap-3">
        <Cover uri={entry.coverUrl ?? entry.thumbnailUrl} large />
        <View className="shrink grow gap-1">
          <Text className="font-youngserif" variant="large">
            {entry.title}
          </Text>
          <Byline entry={entry} />
        </View>
      </View>

      {entry.summary && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={expanded ? "Show less" : "Show the description"}
          onPress={() => setExpanded((value) => !value)}
        >
          <Text numberOfLines={expanded ? undefined : 6}>{entry.summary}</Text>
        </Pressable>
      )}

      {book ? (
        <Button
          variant="secondary"
          onPress={() => router.push(`/book/${book.uuid}`)}
        >
          <Text>Added. Open book</Text>
        </Button>
      ) : (
        <Button
          disabled={isLoading}
          accessibilityLabel={`Add ${entry.title} to your library`}
          onPress={async () => {
            const result = await importBook({
              serverUuid,
              catalogId,
              url: epubUrl,
            })
            if (!result.error) {
              // Pull the new book into the app's copy of the library
              void dispatch(
                serverApi.endpoints.listBooks.initiate(
                  { serverUuid },
                  { forceRefetch: true },
                ),
              )
            }
          }}
        >
          {isLoading && <ActivityIndicator size="small" />}
          <Text>{isLoading ? "Adding to library…" : "Add to library"}</Text>
        </Button>
      )}

      {!!error && (
        <Text className="text-destructive text-sm">
          {errorMessage(error, "Couldn't add this book. Try again later.")}
        </Text>
      )}
    </View>
  )
}

function NavigationEntry({
  entry,
  onOpen,
}: {
  entry: CatalogEntry
  onOpen: () => void
}) {
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={entry.title}
      className="active:bg-secondary flex-row items-center gap-3 py-2"
      onPress={onOpen}
    >
      {entry.thumbnailUrl && <Cover uri={entry.thumbnailUrl} />}
      <View className="shrink grow gap-0.5">
        <Text numberOfLines={2}>{entry.title}</Text>
        {!!entry.summary && (
          <Text className="text-muted-foreground text-sm" numberOfLines={1}>
            {entry.summary}
          </Text>
        )}
      </View>
    </Pressable>
  )
}

/**
 * One page of a public book catalog, browsed through the Storyteller server.
 * Books are downloaded and imported by the server, not the phone.
 */
export default function CatalogScreen() {
  const router = useRouter()
  const { foreground } = useColorTheme()
  const { serverUuid, catalogId, title, url } = useLocalSearchParams<Params>()
  const [search, setSearch] = useState("")
  const [query, setQuery] = useState("")

  const { data, error, isFetching, refetch } = useGetCatalogFeedQuery({
    serverUuid,
    catalogId,
    ...(query ? { q: query } : url ? { url } : {}),
  })

  const entries = (data?.entries ?? []).filter(
    (entry) => entry.epubUrls.length > 0 || entry.navigationUrl,
  )

  function open(feedUrl: string, feedTitle: string) {
    router.push({
      pathname: "/catalog",
      params: { serverUuid, catalogId, url: feedUrl, title: feedTitle },
    })
  }

  return (
    <BookScreen title={title || data?.title || "Catalog"}>
      <FlatList
        className="px-safe-or-4 w-full"
        data={isFetching ? [] : entries}
        keyExtractor={(entry, index) => `${entry.id}-${index}`}
        ListHeaderComponent={
          url ? undefined : (
            <Input
              className="mb-2"
              accessibilityLabel="Search the catalog"
              maxFontSizeMultiplier={2}
              value={search}
              onChangeText={setSearch}
              onSubmitEditing={() => setQuery(search.trim())}
              placeholder="Search titles and authors"
              returnKeyType="search"
            />
          )
        }
        renderItem={({ item }) =>
          item.epubUrls.length > 0 ? (
            <BookEntry
              entry={item}
              serverUuid={serverUuid}
              catalogId={catalogId}
            />
          ) : (
            <NavigationEntry
              entry={item}
              onOpen={() =>
                // navigationUrl is set for every entry that isn't a book
                open(item.navigationUrl ?? "", item.title)
              }
            />
          )
        }
        ListEmptyComponent={
          isFetching ? (
            <ActivityIndicator color={foreground} className="my-8" />
          ) : error ? (
            <View className="items-center gap-3 py-8">
              <Text className="text-center">
                {errorMessage(error, "Couldn't load the catalog.")}
              </Text>
              <Button variant="outline" onPress={() => refetch()}>
                <Text>Try again</Text>
              </Button>
            </View>
          ) : (
            <Text className="text-muted-foreground py-8 text-center">
              {query ? "No books match that search." : "Nothing here."}
            </Text>
          )
        }
        ListFooterComponent={
          !isFetching && data?.nextUrl ? (
            <Button
              variant="outline"
              className="my-4"
              // nextUrl is checked just above
              onPress={() => open(data.nextUrl ?? "", data.title)}
            >
              <Text>Next page</Text>
            </Button>
          ) : undefined
        }
      />
    </BookScreen>
  )
}
