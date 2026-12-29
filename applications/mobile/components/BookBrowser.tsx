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
import { useAudiobookKinds } from "@/hooks/useAudiobookKinds"
import { useLibraryLoading } from "@/hooks/useLibraryLoading"
import { useLibraryPref } from "@/hooks/useLibraryPrefs"
import { useListAllServerBooks } from "@/hooks/useListAllServerBooks"
import {
  BOOK_AUDIO_KIND_LABELS,
  BOOK_FILTER_LABELS,
  BOOK_FORMAT_LABELS,
  BOOK_SORT_LABELS,
  type BookAudioKindFilter,
  type BookFilter,
  type BookFormatFilter,
  type BookLanguageFilter,
  type BookSort,
  bookIndexLetters,
  filterBooks,
  languageLabel,
  letterOffsets,
  libraryLanguages,
  sortBooks,
} from "@/lib/library"
import { usesSystemHeader } from "@/lib/nativeChrome"
import { cn } from "@/lib/utils"

import { BookRow, useBookRowHeight } from "./BookRow"
import { BookThumbnail, THUMBNAIL_HEIGHT_RATIO } from "./BookThumbnail"
import { LETTER_RAIL_WIDTH, LetterRail } from "./LetterRail"
import { LibraryLoading } from "./LibraryLoading"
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
const FORMATS = Object.keys(BOOK_FORMAT_LABELS) as Exclude<
  BookFormatFilter,
  "all"
>[]
const AUDIO_KINDS = Object.keys(BOOK_AUDIO_KIND_LABELS) as Exclude<
  BookAudioKindFilter,
  "all"
>[]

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
  /**
   * Remembers the chosen sort per kind of screen; without one the sort resets
   * each time the screen opens
   */
  sortKey?: string
  /** Show the reading status, "On device" and format filter chips */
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
  sortKey,
  showFilters = false,
  header,
  refreshable = true,
  emptyText = "No books here.",
}: Props) {
  const dimensions = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const listRef = useRef<LegendListRef>(null)
  const rowHeight = useBookRowHeight()

  const { isLoading, refetch } = useListAllServerBooks()
  const isLibraryLoading = useLibraryLoading()

  const [view, setView] = useLibraryPref("view", VIEWS, "grid")
  const [savedSort, setSavedSort] = useLibraryPref(
    `sort.${sortKey ?? ""}`,
    sorts,
    sorts[0] ?? "default",
  )
  const [localSort, setLocalSort] = useState<BookSort>(sorts[0] ?? "default")
  const sort = sortKey ? savedSort : localSort
  const setSort = sortKey ? setSavedSort : setLocalSort
  const [filter, setFilter] = useState<BookFilter>("all")
  const [downloadedOnly, setDownloadedOnly] = useState(false)
  const [format, setFormat] = useState<BookFormatFilter>("all")
  const [audioKind, setAudioKind] = useState<BookAudioKindFilter>("all")
  const audioKinds = useAudiobookKinds(audioKind !== "all")
  const [language, setLanguage] = useState<BookLanguageFilter>("all")
  const languages = useMemo(() => libraryLanguages(books), [books])

  const shown = useMemo(
    () =>
      sortBooks(
        filterBooks(
          books,
          filter,
          downloadedOnly,
          format,
          audioKind,
          audioKinds,
          language,
        ),
        sort,
      ),
    [
      books,
      filter,
      downloadedOnly,
      format,
      audioKind,
      audioKinds,
      language,
      sort,
    ],
  )

  const offsets = useMemo(() => {
    const letters = bookIndexLetters(shown, sort)
    return letters && shown.length >= RAIL_MIN_BOOKS
      ? letterOffsets(letters)
      : []
  }, [shown, sort])
  const showRail = offsets.length > 1

  // The rail narrows the covers rather than dropping a column, so the grid
  // (and the list, keyed on its columns) stays put as the rail comes and goes
  const grid = calculateBookGridLayout(
    dimensions.width - insets.left - insets.right,
  )
  const thumbnailWidth = showRail
    ? Math.floor(grid.thumbnailWidth - LETTER_RAIL_WIDTH / grid.numColumns)
    : grid.thumbnailWidth
  const columns = view === "list" ? 1 : grid.numColumns

  // A new order or filter starts from the top rather than mid-list
  useEffect(() => {
    void listRef.current?.scrollToOffset({ offset: 0, animated: false })
  }, [sort, filter, downloadedOnly, format, language])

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
          {isLibraryLoading
            ? null
            : shown.length === books.length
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
          {FORMATS.map((option) => (
            <Chip
              key={option}
              label={BOOK_FORMAT_LABELS[option]}
              selected={format === option}
              onPress={() => {
                // Tapping the selected format clears it, like "On device"
                setFormat(format === option ? "all" : option)
              }}
            />
          ))}
          {AUDIO_KINDS.map((option) => (
            <Chip
              key={option}
              label={BOOK_AUDIO_KIND_LABELS[option]}
              selected={audioKind === option}
              onPress={() => {
                setAudioKind(audioKind === option ? "all" : option)
              }}
            />
          ))}
          {languages.map((option) => (
            <Chip
              key={`language-${option}`}
              label={languageLabel(option)}
              selected={language === option}
              onPress={() => {
                setLanguage(language === option ? "all" : option)
              }}
            />
          ))}
        </ScrollView>
      )}
    </View>
  )

  const itemHeight =
    view === "list"
      ? rowHeight
      : // Cover, author and two title lines, plus the cell's vertical margins
        Math.round(thumbnailWidth * THUMBNAIL_HEIGHT_RATIO) + 60

  return (
    <>
      {!usesSystemHeader && header}
      {!usesSystemHeader && toolbar}

      <KeyboardGestureArea style={{ flex: 1 }} enableSwipeToDismiss>
        <View className="flex-1">
          <BookLegendList
            // Fixed sizes are cached per row, so a new height needs a new list
            key={`${view}-${columns}-${rowHeight}`}
            ref={listRef}
            className="flex-1"
            contentContainerClassName="px-safe-or-3"
            // px-safe-or-3's right padding, plus room for the rail
            contentContainerStyle={
              showRail
                ? {
                    paddingRight:
                      Math.max(insets.right, 12) + LETTER_RAIL_WIDTH,
                  }
                : undefined
            }
            data={shown as BookWithRelations[]}
            // Rendered rows only update for new data or extraData
            extraData={thumbnailWidth}
            ListHeaderComponent={
              usesSystemHeader ? (
                <>
                  {header}
                  {toolbar}
                </>
              ) : undefined
            }
            ListEmptyComponent={
              isLibraryLoading ? (
                <LibraryLoading />
              ) : (
                <Text className="text-muted-foreground px-safe-or-3 py-8 text-center">
                  {books.length ? "No books match these filters." : emptyText}
                </Text>
              )
            }
            numColumns={columns}
            keyExtractor={(book) => book.uuid}
            estimatedItemSize={itemHeight}
            {...(view === "list" ? { getFixedItemSize: () => rowHeight } : {})}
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
                  refreshing={isLoading && !isLibraryLoading}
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
