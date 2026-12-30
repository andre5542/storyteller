import { LegendList, type LegendListRef } from "@legendapp/list/react-native"
import { type Href, Link } from "expo-router"
import { ChevronRight } from "lucide-react-native"
import { type ReactNode, memo, useMemo, useRef } from "react"
import { Pressable, View, useWindowDimensions } from "react-native"
import {
  KeyboardAwareScrollView,
  KeyboardGestureArea,
} from "react-native-keyboard-controller"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { withUniwind } from "uniwind"

import { useLibraryLoading } from "@/hooks/useLibraryLoading"
import { type BookGroup, type GroupKind, letterOffsets } from "@/lib/library"
import { usesSystemHeader } from "@/lib/nativeChrome"

import { AudiobookCover } from "./AudiobookCover"
import { EbookCover } from "./EbookCover"
import { LETTER_RAIL_WIDTH, LetterRail } from "./LetterRail"
import { LibraryLoading } from "./LibraryLoading"
import { Icon } from "./ui/icon"
import { Text } from "./ui/text"

const GroupLegendList = withUniwind(LegendList<BookGroup>)

const BASE_ROW_HEIGHT = 80

const COVER_WIDTH = 40
const COVER_HEIGHT = 60
const COVER_OVERLAP = 16
const RAIL_MIN_GROUPS = 20

// Grows with the system font size so that two-line names still fit
function useGroupRowHeight() {
  const { fontScale } = useWindowDimensions()
  return Math.ceil(BASE_ROW_HEIGHT * Math.max(1, fontScale))
}

function groupHref(kind: GroupKind, uuid: string): Href {
  switch (kind) {
    case "collection":
      return { pathname: "/collection/[uuid]", params: { uuid } }
    case "series":
      return { pathname: "/series/[uuid]", params: { uuid } }
    case "author":
      return { pathname: "/author/[uuid]", params: { uuid } }
    case "narrator":
      return { pathname: "/narrator/[uuid]", params: { uuid } }
    case "tag":
      return { pathname: "/tag/[uuid]", params: { uuid } }
  }
}

function countLabel(group: BookGroup) {
  const books = `${group.books.length.toLocaleString()} ${group.books.length === 1 ? "book" : "books"}`
  return group.readCount ? `${books} · ${group.readCount} read` : books
}

function GroupRowComponent({
  group,
  kind,
}: {
  group: BookGroup
  kind: GroupKind
}) {
  const covers = group.books.slice(0, 3)
  const height = useGroupRowHeight()

  return (
    <Link asChild href={groupHref(kind, group.uuid)}>
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={`${group.name}, ${countLabel(group)}`}
        className="active:bg-secondary flex-row items-center gap-3 rounded-lg px-2"
        style={{ height }}
      >
        <View
          style={{
            width: COVER_WIDTH + (3 - 1) * (COVER_WIDTH - COVER_OVERLAP),
            height: COVER_HEIGHT,
          }}
        >
          {covers.map((book, index) => (
            <View
              key={book.uuid}
              className="bg-secondary border-background absolute items-center justify-center overflow-hidden rounded border"
              style={{
                left: index * (COVER_WIDTH - COVER_OVERLAP),
                width: COVER_WIDTH,
                height: COVER_HEIGHT,
                zIndex: covers.length - index,
              }}
            >
              {book.ebook || book.readaloud ? (
                <EbookCover book={book} />
              ) : (
                <View style={{ width: COVER_WIDTH, height: COVER_WIDTH }}>
                  <AudiobookCover book={book} />
                </View>
              )}
            </View>
          ))}
        </View>
        <View className="flex-1 gap-0.5">
          <Text className="leading-tight font-semibold" numberOfLines={2}>
            {group.name}
          </Text>
          <Text className="text-muted-foreground text-sm" numberOfLines={1}>
            {countLabel(group)}
          </Text>
        </View>
        <Icon as={ChevronRight} size={18} className="text-muted-foreground" />
      </Pressable>
    </Link>
  )
}

const GroupRow = memo(GroupRowComponent)

interface Props {
  groups: readonly BookGroup[]
  kind: GroupKind
  header?: ReactNode
  emptyText: string
}

/** A list of collections, series, authors, narrators or tags, A to Z */
export function GroupBrowser({ groups, kind, header, emptyText }: Props) {
  const dimensions = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const listRef = useRef<LegendListRef>(null)
  const rowHeight = useGroupRowHeight()
  const isLibraryLoading = useLibraryLoading()

  const offsets = useMemo(
    () =>
      groups.length >= RAIL_MIN_GROUPS
        ? letterOffsets(groups.map((group) => group.letter))
        : [],
    [groups],
  )
  const showRail = offsets.length > 1

  const count = isLibraryLoading ? null : (
    <Text className="text-muted-foreground px-safe-or-3 pb-2 text-sm">
      {groups.length.toLocaleString()}{" "}
      {
        {
          collection: groups.length === 1 ? "collection" : "collections",
          series: "series",
          author: groups.length === 1 ? "author" : "authors",
          narrator: groups.length === 1 ? "narrator" : "narrators",
          tag: groups.length === 1 ? "tag" : "tags",
        }[kind]
      }
    </Text>
  )

  return (
    <>
      {!usesSystemHeader && header}
      {!usesSystemHeader && count}
      <KeyboardGestureArea style={{ flex: 1 }} enableSwipeToDismiss>
        <View className="flex-1">
          <GroupLegendList
            // Fixed sizes are cached per row, so a new height needs a new list
            key={`${kind}-${rowHeight}`}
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
            data={groups as BookGroup[]}
            ListHeaderComponent={
              usesSystemHeader ? (
                <>
                  {header}
                  {count}
                </>
              ) : undefined
            }
            ListEmptyComponent={
              isLibraryLoading ? (
                <LibraryLoading />
              ) : (
                <Text className="text-muted-foreground px-safe-or-3 py-8 text-center">
                  {emptyText}
                </Text>
              )
            }
            keyExtractor={(group) => group.uuid}
            estimatedItemSize={rowHeight}
            getFixedItemSize={() => rowHeight}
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
            renderItem={({ item }) => <GroupRow group={item} kind={kind} />}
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
