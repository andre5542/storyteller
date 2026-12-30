import * as DocumentPicker from "expo-document-picker"
import { Link, useRouter } from "expo-router"
import { StatusBar } from "expo-status-bar"
import { EllipsisVertical } from "lucide-react-native"
import { useEffect, useMemo, useRef } from "react"
import {
  Image,
  Pressable,
  RefreshControl,
  ScrollView,
  type ScrollViewInstance,
  TouchableOpacity,
  View,
} from "react-native"

import { LibraryLoading } from "@/components/LibraryLoading"
import { MiniPlayerWidget } from "@/components/MiniPlayerWidget"
import { ServerConnectionIndicator } from "@/components/ServerConnectionIndicator"
import { Shelf } from "@/components/Shelf"
import { Group } from "@/components/ui/Group"
import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { Input } from "@/components/ui/input"
import { Menu } from "@/components/ui/menu"
import { Text } from "@/components/ui/text"
import { type BookWithRelations } from "@/database/books"
import { type Collection } from "@/database/collections"
import { useCatalogServer } from "@/hooks/useCatalogServer"
import { useIsFocused } from "@/hooks/useIsFocused"
import { useLibraryLoading } from "@/hooks/useLibraryLoading"
import { preloadLibraryPrefs } from "@/hooks/useLibraryPrefs"
import { useListAllServerBooks } from "@/hooks/useListAllServerBooks"
import { groupBooks } from "@/lib/library"
import { bookImported } from "@/store/actions"
import { useAppDispatch } from "@/store/appState"
import {
  useListBooksQuery as useListLocalBooksQuery,
  useListCollectionsQuery,
} from "@/store/localApi"

import {
  filterCurrentlyReading,
  filterNextUp,
  filterRecentlyAdded,
  filterStartReading,
} from "./shelf/[type]"

const EMPTY_BOOKS: BookWithRelations[] = []
const EMPTY_COLLECTIONS: Collection[] = []

const BROWSE_LINKS = [
  { tab: "books", label: "All books" },
  { tab: "collection", label: "Collections" },
  { tab: "series", label: "Series" },
  { tab: "author", label: "Authors" },
  { tab: "narrator", label: "Narrators" },
] as const

async function pickBookFile() {
  const result = await DocumentPicker.getDocumentAsync({
    type: ["application/epub+zip", "application/epub"],
    copyToCacheDirectory: true,
  })

  if (result.canceled || !result.assets[0]) return null

  return result.assets[0].uri
}

export default function Home() {
  const router = useRouter()
  const catalogServer = useCatalogServer()
  const dispatch = useAppDispatch()

  const { isLoading, refetch } = useListAllServerBooks()
  const { data: liveBooks = EMPTY_BOOKS } = useListLocalBooksQuery()
  const { data: collections = EMPTY_COLLECTIONS } = useListCollectionsQuery()

  const isLibraryLoading = useLibraryLoading()

  // Both stay as they were while another screen is on top, so the books and
  // the loading state always match
  const staleRef = useRef({ books: liveBooks, isLibraryLoading })

  const isFocused = useIsFocused()
  const books = isFocused ? liveBooks : staleRef.current.books
  const showLoading = isFocused
    ? isLibraryLoading
    : staleRef.current.isLibraryLoading

  useEffect(() => {
    if (isFocused) {
      staleRef.current = { books: liveBooks, isLibraryLoading }
    }
  }, [isFocused, liveBooks, isLibraryLoading])

  const onDevice = useMemo(() => {
    return books
      .filter(
        (book) =>
          book.audiobook?.downloadStatus === "DOWNLOADED" ||
          book.ebook?.downloadStatus === "DOWNLOADED" ||
          book.readaloud?.downloadStatus === "DOWNLOADED",
      )
      .sort(
        (a, b) =>
          new Date(b.createdAt).valueOf() - new Date(a.createdAt).valueOf(),
      )
  }, [books])

  const currentlyReading = useMemo(() => {
    return filterCurrentlyReading(books)
  }, [books])

  const nextUp = useMemo(() => filterNextUp(books), [books])

  const startReading = useMemo(() => filterStartReading(books), [books])

  const recentlyAdded = useMemo(() => filterRecentlyAdded(books), [books])

  // One pass over the library instead of one pass per collection
  const booksByCollection = useMemo(() => {
    const byUuid = new Map<string, BookWithRelations[]>()
    for (const group of groupBooks(recentlyAdded, "collection")) {
      byUuid.set(group.uuid, group.books)
    }
    return byUuid
  }, [recentlyAdded])

  const scrollViewRef = useRef<ScrollViewInstance>(null)

  // Read the saved grid/list and sort choices before a list screen opens
  useEffect(() => {
    void preloadLibraryPrefs()
  }, [])

  return (
    <View className="pt-safe flex-1 items-center gap-2 bg-transparent">
      <StatusBar verticalBarBehaviorIOS="disabled" />
      <Group className="pr-safe-or-2 pl-safe-or-4 items-center gap-2">
        <TouchableOpacity
          accessibilityLabel="Scroll to top"
          accessibilityRole="button"
          onPress={() => {
            scrollViewRef.current?.scrollTo({ y: 0, animated: true })
          }}
        >
          <Image
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            source={require("../../assets/Storyteller_Logo.png")}
            className="h-12 w-12"
          />
        </TouchableOpacity>
        <Link href="/search" asChild>
          <Pressable className="grow" accessibilityLabel="Search books">
            <Input
              className="min-h-8 text-sm opacity-100"
              editable={false}
              focusable={false}
              pointerEvents="none"
              placeholder="Search"
            />
          </Pressable>
        </Link>
        <ServerConnectionIndicator />
        <Menu
          actions={[
            {
              id: "import-book",
              title: "Import book",
              onPress: async () => {
                const uri = await pickBookFile()
                if (uri) dispatch(bookImported({ url: uri, from: "home" }))
              },
            },
            ...(catalogServer
              ? [
                  {
                    id: "browse-catalog",
                    title: `Browse ${catalogServer.catalog.title}`,
                    onPress: () =>
                      router.push({
                        pathname: "/catalog",
                        params: {
                          serverUuid: catalogServer.serverUuid,
                          catalogId: catalogServer.catalog.id,
                          title: catalogServer.catalog.title,
                        },
                      }),
                  },
                ]
              : []),
            {
              id: "library",
              title: "Library",
              onPress: () => router.push("/library"),
            },
            {
              id: "highlights",
              title: "Highlights",
              onPress: () => router.push("/highlights"),
            },
            {
              id: "stats",
              title: "Reading stats",
              onPress: () => router.push("/stats"),
            },
            {
              id: "settings",
              title: "Settings",
              onPress: () => router.push("/settings"),
            },
          ]}
        >
          <Button
            variant="ghost"
            size="icon"
            accessibilityLabel="Open home menu"
          >
            <Icon as={EllipsisVertical} size={24} className="text-primary" />
          </Button>
        </Menu>
      </Group>
      <ScrollView
        className="pl-safe-or-6 pr-safe w-full"
        contentContainerClassName="gap-4"
        ref={scrollViewRef}
        refreshControl={
          <RefreshControl
            refreshing={isLoading && !showLoading}
            onRefresh={() => {
              refetch()
            }}
          />
        }
      >
        {books.length > 0 && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerClassName="gap-2 pr-6"
          >
            {BROWSE_LINKS.map(({ tab, label }) => (
              <Link
                key={tab}
                asChild
                href={{ pathname: "/library", params: { tab } }}
              >
                <Pressable
                  accessibilityRole="link"
                  className="border-border active:bg-secondary rounded-full border px-3 py-1"
                >
                  <Text className="text-sm">{label}</Text>
                </Pressable>
              </Link>
            ))}
          </ScrollView>
        )}
        <Shelf
          label="On this device"
          books={onDevice}
          href={{ pathname: "/shelf/[type]", params: { type: "on-device" } }}
        />
        <Shelf
          label="Currently reading"
          books={currentlyReading}
          href={{
            pathname: "/shelf/[type]",
            params: { type: "currently-reading" },
          }}
        />
        <Shelf
          label="Next up"
          books={nextUp}
          href={{ pathname: "/shelf/[type]", params: { type: "next-up" } }}
        />
        <Shelf
          label="Start reading"
          books={startReading}
          href={{
            pathname: "/shelf/[type]",
            params: { type: "start-reading" },
          }}
        />
        <Shelf
          label="Recently added"
          books={recentlyAdded}
          href={{
            pathname: "/shelf/[type]",
            params: { type: "recently-added" },
          }}
        />
        {collections.map((collection) => (
          <Shelf
            key={collection.uuid}
            label={collection.name}
            books={booksByCollection.get(collection.uuid) ?? EMPTY_BOOKS}
            href={{
              pathname: "/collection/[uuid]",
              params: {
                uuid: collection.uuid,
              },
            }}
          />
        ))}
        {showLoading && <LibraryLoading />}
        {books.length === 0 && !showLoading && (
          <View className="bg-border mr-5 gap-4 rounded p-4">
            <Text>You don’t have any books available, yet!</Text>
            <Text>
              You can{" "}
              <Link href="/server">
                <Text className="text-link">
                  connect to a Storyteller instance
                </Text>
              </Link>{" "}
              to download some.
            </Text>
          </View>
        )}
        {/* Spacer for the miniplayer */}
        <View className="h-40 w-full" />
      </ScrollView>
      <MiniPlayerWidget />
    </View>
  )
}
