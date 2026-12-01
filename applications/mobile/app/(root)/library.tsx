import { useLocalSearchParams } from "expo-router"
import { useDeferredValue, useMemo, useState } from "react"
import { ScrollView, View } from "react-native"

import { BookBrowser, Chip, LIBRARY_SORTS } from "@/components/BookBrowser"
import { BookScreen } from "@/components/BookScreen"
import { GroupBrowser } from "@/components/GroupBrowser"
import { Input } from "@/components/ui/input"
import { type BookWithRelations } from "@/database/books"
import { buildSearchIndex, searchBooks } from "@/lib/bookSearch"
import {
  type GroupKind,
  groupBooks,
  matchesName,
  sortBooks,
  sortBySeriesPosition,
} from "@/lib/library"
import { useListBooksQuery } from "@/store/localApi"

const EMPTY_BOOKS: BookWithRelations[] = []

const TABS = [
  { tab: "books", label: "Books", search: "Search books" },
  { tab: "collection", label: "Collections", search: "Find a collection" },
  { tab: "series", label: "Series", search: "Find a series" },
  { tab: "author", label: "Authors", search: "Find an author" },
  { tab: "narrator", label: "Narrators", search: "Find a narrator" },
  { tab: "tag", label: "Tags", search: "Find a tag" },
] as const satisfies readonly {
  tab: "books" | GroupKind
  label: string
  search: string
}[]

type Tab = (typeof TABS)[number]["tab"]

const EMPTY_TEXT: Record<GroupKind, string> = {
  collection:
    "No collections yet. Collections made on the server show up here.",
  series: "No series yet.",
  author: "No authors yet.",
  narrator: "No narrators yet.",
  tag: "No tags yet.",
}

function isTab(value: unknown): value is Tab {
  return TABS.some(({ tab }) => tab === value)
}

export default function LibraryScreen() {
  const params = useLocalSearchParams<{ tab?: string }>()
  const [tab, setTab] = useState<Tab>(isTab(params.tab) ? params.tab : "books")
  const [query, setQuery] = useState("")
  const deferredQuery = useDeferredValue(query.trim())

  const { data: books = EMPTY_BOOKS } = useListBooksQuery()

  const searching = tab === "books" && !!deferredQuery
  const index = useMemo(
    () => (searching ? buildSearchIndex(books) : null),
    [books, searching],
  )
  const matchingBooks = useMemo(
    () => (index ? searchBooks(index, deferredQuery) : books),
    [index, books, deferredQuery],
  )

  // Newest first, so each group's preview covers are its latest books. Only
  // depends on whether a group tab is open, so switching groups keeps it.
  const groupTab = tab !== "books"
  const newestFirst = useMemo(
    () => (groupTab ? sortBooks(books, "added") : EMPTY_BOOKS),
    [books, groupTab],
  )
  const groups = useMemo(() => {
    if (tab === "books") return []
    const grouped = groupBooks(newestFirst, tab)
    if (tab !== "series") return grouped
    return grouped.map((group) => ({
      ...group,
      books: sortBySeriesPosition(group.books, group.uuid),
    }))
  }, [newestFirst, tab])
  const matchingGroups = useMemo(
    () =>
      deferredQuery
        ? groups.filter((group) => matchesName(group.name, deferredQuery))
        : groups,
    [groups, deferredQuery],
  )

  const current = TABS.find((t) => t.tab === tab) ?? TABS[0]

  const header = (
    <View className="gap-2 pb-2">
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="always"
        contentContainerClassName="px-safe-or-3 gap-2"
      >
        {TABS.map((option) => (
          <Chip
            key={option.tab}
            label={option.label}
            selected={option.tab === tab}
            onPress={() => {
              if (option.tab === tab) return
              setTab(option.tab)
              setQuery("")
            }}
          />
        ))}
      </ScrollView>
      <Input
        className="mx-safe-or-4 w-auto"
        accessibilityLabel={current.search}
        maxFontSizeMultiplier={2}
        value={query}
        onChangeText={setQuery}
        placeholder={current.search}
        returnKeyType="search"
        clearButtonMode="while-editing"
      />
    </View>
  )

  return (
    <BookScreen title="Library">
      {tab === "books" ? (
        <BookBrowser
          books={matchingBooks}
          sorts={LIBRARY_SORTS}
          sortKey="library"
          showFilters
          header={header}
          emptyText={
            deferredQuery
              ? "No matching books."
              : "No books yet. Connect to a server in Settings to see yours."
          }
        />
      ) : (
        <GroupBrowser
          groups={matchingGroups}
          kind={tab}
          header={header}
          emptyText={
            deferredQuery ? "Nothing matches that name." : EMPTY_TEXT[tab]
          }
        />
      )}
    </BookScreen>
  )
}
