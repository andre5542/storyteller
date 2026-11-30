import { LegendList, type LegendListRef } from "@legendapp/list/react-native"
import { ArrowUpDown, LayoutGrid, List } from "lucide-react-native"
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react"
import {
  Pressable,
  RefreshControl,
  ScrollView,
  View,
  useWindowDimensions,
} from "react-native"
import {
  KeyboardAwareScrollView,
  KeyboardGestureArea,
} from "react-native-keyboard-controller"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { withUniwind } from "uniwind"

import { type BookWithRelations } from "@/database/books"
import { useLibraryPref } from "@/hooks/useLibraryPrefs"
import { useListAllServerBooks } from "@/hooks/useListAllServerBooks"
import {
  BOOK_FILTER_LABELS,
  BOOK_SORT_LABELS,
  type BookFilter,
  type BookSort,
  bookIndexLetters,
  filterBooks,
  letterOffsets,
  sortBooks,
} from "@/lib/library"
import { usesSystemHeader } from "@/lib/nativeChrome"
import { cn } from "@/lib/utils"

import { BOOK_ROW_HEIGHT, BookRow } from "./BookRow"
import { BookThumbnail } from "./BookThumbnail"
import { LETTER_RAIL_WIDTH, LetterRail } from "./LetterRail"
import { calculateBookGridLayout } from "./bookGridLayout"
import { Button } from "./ui/button"
import { Icon } from "./ui/icon"
import { Menu, type MenuAction } from "./ui/menu"
import { Text } from "./ui/text"

const BookLegendList = withUniwind(LegendList<BookWithRelations>)

export const LIBRARY_SORTS: readonly BookSort[] = [
  "title",
  "author",
  "added",
  "recent",
]

const VIEWS = ["grid", "list"] as const
const FILTERS = Object.keys(BOOK_FILTER_LABELS) as BookFilter[]

/** Below this many books an index rail is more clutter than help */
const RAIL_MIN_BOOKS = 30

interface Props {
  books: readonly BookWithRelations[]
  /**
   * Sort orders to offer; the first is the default. "default" keeps the order
   * the books were passed in. Leave empty to offer no sorting.
   */
  sorts?: readonly BookSort[]
  /** Menu label for the "default" sort */
  defaultSortLabel?: string
  /** Remembers the chosen sort per kind of screen */
  sortKey?: string
  /** Show the reading status and "On device" filter chips */
  showFilters?: boolean
  header?: ReactNode
  refreshable?: boolean
  emptyText?: string
}

function formatCount(count: number) {
  return `${count.toLocaleString()} ${count === 1 ? "book" : "books"}`
}

export function Chip({
  label,
  selected,
  onPress,
}: {
  label: string
  selected: boolean
  onPress: () => void
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      className={cn(
        "rounded-full border px-3 py-1",
        selected ? "bg-primary border-primary" : "border-border",
      )}
    >
      <Text
        className={cn(
          "text-sm",
          selected ? "text-primary-foreground" : "text-foreground",
        )}
      >
        {label}
      </Text>
    </Pressable>
  )
}

/**
 * A scrollable grid or list of books with sort, filter and a letter index.
 * Only the rows on screen are rendered, so it stays smooth with thousands of
 * books.
 */
export function BookBrowser({
  books,
  sorts = [],
  defaultSortLabel = "Default",
  sortKey = "default",
  showFilters = false,
  header,
  refreshable = true,
  emptyText = "No books here.",
}: Props) {
  const dimensions = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const listRef = useRef<LegendListRef>(null)

  const { isLoading, refetch } = useListAllServerBooks()

  const [view, setView] = useLibraryPref("view", VIEWS, "grid")
  const [sort, setSort] = useLibraryPref(
    `sort.${sortKey}`,
    sorts,
    sorts[0] ?? "default",
  )
  const [filter, setFilter] = useState<BookFilter>("all")
  const [downloadedOnly, setDownloadedOnly] = useState(false)

  const shown = useMemo(
    () => sortBooks(filterBooks(books, filter, downloadedOnly), sort),
    [books, filter, downloadedOnly, sort],
  )

  const offsets = useMemo(() => {
    const letters = bookIndexLetters(shown, sort)
    return letters && shown.length >= RAIL_MIN_BOOKS
      ? letterOffsets(letters)
      : []
  }, [shown, sort])
  const showRail = offsets.length > 1

  const { numColumns, thumbnailWidth } = calculateBookGridLayout(
    dimensions.width -
      insets.left -
      insets.right -
      (showRail ? LETTER_RAIL_WIDTH : 0),
  )
  const columns = view === "list" ? 1 : numColumns

  // A new order or filter starts from the top rather than mid-list
  useEffect(() => {
    void listRef.current?.scrollToOffset({ offset: 0, animated: false })
  }, [sort, filter, downloadedOnly])

  const sortActions: MenuAction[] = sorts.map((option) => ({
    id: `sort-${option}`,
    title: option === "default" ? defaultSortLabel : BOOK_SORT_LABELS[option],
    state: option === sort ? "on" : "off",
    onPress: () => {
      setSort(option)
    },
  }))

  const toolbar = (
    <View className="gap-2 pb-2">
      <View className="px-safe-or-3 flex-row items-center gap-1">
        <Text className="text-muted-foreground mr-auto text-sm">
          {shown.length === books.length
            ? formatCount(books.length)
            : `${shown.length.toLocaleString()} of ${formatCount(books.length)}`}
        </Text>
        {sorts.length > 1 && (
          <Menu actions={sortActions} title="Sort by">
            <Button
              variant="ghost"
              size="sm"
              className="flex-row items-center"
              accessibilityLabel="Sort books"
            >
              <Icon as={ArrowUpDown} size={16} className="text-primary" />
              <Text className="text-primary text-sm">
                {sort === "default" ? defaultSortLabel : BOOK_SORT_LABELS[sort]}
              </Text>
            </Button>
          </Menu>
        )}
        <Button
          variant="ghost"
          size="icon"
          accessibilityLabel={view === "grid" ? "Show as list" : "Show covers"}
          onPress={() => {
            setView(view === "grid" ? "list" : "grid")
          }}
        >
          <Icon
            as={view === "grid" ? List : LayoutGrid}
            size={20}
            className="text-primary"
          />
        </Button>
      </View>
      {showFilters && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="always"
          contentContainerClassName="px-safe-or-3 gap-2"
        >
          {FILTERS.map((option) => (
            <Chip
              key={option}
              label={BOOK_FILTER_LABELS[option]}
              selected={filter === option}
              onPress={() => {
                setFilter(option)
              }}
            />
          ))}
          <Chip
            label="On device"
            selected={downloadedOnly}
            onPress={() => {
              setDownloadedOnly(!downloadedOnly)
            }}
          />
        </ScrollView>
      )}
    </View>
  )

  const itemHeight =
    view === "list"
      ? BOOK_ROW_HEIGHT
      : // Cover, author and two title lines, plus the cell's vertical margins
        Math.round(thumbnailWidth * (176 / 116)) + 60

  return (
    <>
      {!usesSystemHeader && header}
      {!usesSystemHeader && toolbar}

      <KeyboardGestureArea style={{ flex: 1 }} enableSwipeToDismiss>
        <View className="flex-1">
          <BookLegendList
            key={`${view}-${columns}`}
            ref={listRef}
            className="flex-1"
            contentContainerClassName="px-safe-or-3"
            contentContainerStyle={
              showRail ? { paddingRight: LETTER_RAIL_WIDTH } : undefined
            }
            data={shown as BookWithRelations[]}
            ListHeaderComponent={
              usesSystemHeader ? (
                <>
                  {header}
                  {toolbar}
                </>
              ) : undefined
            }
            ListEmptyComponent={
              <Text className="text-muted-foreground px-safe-or-3 py-8 text-center">
                {emptyText}
              </Text>
            }
            numColumns={columns}
            keyExtractor={(book) => book.uuid}
            estimatedItemSize={itemHeight}
            {...(view === "list"
              ? { getFixedItemSize: () => BOOK_ROW_HEIGHT }
              : {})}
            recycleItems
            drawDistance={dimensions.height}
            keyboardDismissMode="interactive"
            keyboardShouldPersistTaps="always"
            renderScrollComponent={(props) => (
              <KeyboardAwareScrollView
                {...props}
                contentInsetAdjustmentBehavior={
                  usesSystemHeader ? "automatic" : "never"
                }
              />
            )}
            refreshControl={
              refreshable ? (
                <RefreshControl
                  refreshing={isLoading}
                  onRefresh={() => {
                    refetch()
                  }}
                />
              ) : undefined
            }
            renderItem={({ item: book }) =>
              view === "list" ? (
                <BookRow book={book} />
              ) : (
                <View className="mx-1.5 my-2" style={{ width: thumbnailWidth }}>
                  <BookThumbnail book={book} width={thumbnailWidth} />
                </View>
              )
            }
            ListFooterComponent={<View className="h-40 w-full" />}
          />
          {showRail && (
            <LetterRail
              letters={offsets.map(({ letter }) => letter)}
              onSelect={(letter) => {
                const target = offsets.find((o) => o.letter === letter)
                if (!target) return
                void listRef.current?.scrollToIndex({
                  index: target.index,
                  animated: false,
                })
              }}
            />
          )}
        </View>
      </KeyboardGestureArea>
    </>
  )
}
