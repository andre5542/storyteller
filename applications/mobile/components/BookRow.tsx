import { Link } from "expo-router"
import { BookOpen, Headphones } from "lucide-react-native"
import { memo } from "react"
import { Pressable, View, useWindowDimensions } from "react-native"

import { type BookWithRelations } from "@/database/books"
import { isNoStatus } from "@/database/statuses"
import { useBookMenuActions } from "@/hooks/useBookMenuActions"
import { featuredSeries, isDownloaded } from "@/lib/library"

import { AudiobookCover } from "./AudiobookCover"
import { DownloadingIndicator } from "./DownloadingIndicator"
import { EbookCover } from "./EbookCover"
import { Icon } from "./ui/icon"
import { ReadaloudIcon } from "./ui/icon-readaloud"
import { Menu } from "./ui/menu"
import { Text } from "./ui/text"

const BASE_ROW_HEIGHT = 92

/**
 * Every row has this height, so the list can jump to any letter exactly. It
 * grows with the system font size so that two-line titles still fit.
 */
export function useBookRowHeight() {
  const { fontScale } = useWindowDimensions()
  return Math.ceil(BASE_ROW_HEIGHT * Math.max(1, fontScale))
}

const COVER_WIDTH = 52
const COVER_HEIGHT = 76

function seriesLabel(book: BookWithRelations) {
  const series = featuredSeries(book)
  if (!series) return null
  return series.position == null
    ? series.name
    : `${series.name} #${series.position}`
}

function BookRowComponent({ book }: { book: BookWithRelations }) {
  const menuActions = useBookMenuActions(book)
  const height = useBookRowHeight()

  const downloading = [book.readaloud, book.ebook, book.audiobook].find(
    (format) => format?.downloadStatus === "DOWNLOADING",
  )
  const readaloud =
    book.readaloud?.status === "ALIGNED" ||
    book.readaloud?.downloadStatus === "DOWNLOADED"
  const series = seriesLabel(book)
  const byline = [book.authors.map((a) => a.name).join(", "), series]
    .filter(Boolean)
    .join(" · ")
  const details = [
    !isNoStatus(book.status) && book.status?.name,
    isDownloaded(book) && "On device",
  ]
    .filter(Boolean)
    .join(" · ")

  return (
    <Menu actions={menuActions} shouldOpenOnLongPress>
      {/* asChild + Pressable instead of Link alone for Boox device compat */}
      <Link asChild href={`/book/${book.uuid}`}>
        <Pressable
          accessibilityLabel={`Open details for ${book.title}`}
          accessibilityRole="link"
          className="active:bg-secondary flex-row items-center gap-3 rounded-lg px-2"
          style={{ height }}
        >
          <View
            className="bg-secondary items-center justify-center overflow-hidden rounded"
            style={{ width: COVER_WIDTH, height: COVER_HEIGHT }}
          >
            {book.ebook || book.readaloud ? (
              <EbookCover book={book} />
            ) : (
              <View style={{ width: COVER_WIDTH, height: COVER_WIDTH }}>
                <AudiobookCover book={book} />
              </View>
            )}
          </View>

          <View className="flex-1 gap-0.5">
            <Text className="leading-tight font-semibold" numberOfLines={2}>
              {book.title}
            </Text>
            {!!byline && (
              <Text className="text-muted-foreground text-sm" numberOfLines={1}>
                {byline}
              </Text>
            )}
            <View className="flex-row items-center gap-2">
              {readaloud && (
                <Icon as={ReadaloudIcon} size={14} className="text-primary" />
              )}
              {!readaloud && book.ebook && (
                <Icon
                  as={BookOpen}
                  size={14}
                  className="text-muted-foreground"
                />
              )}
              {book.audiobook && (
                <Icon
                  as={Headphones}
                  size={14}
                  className="text-muted-foreground"
                />
              )}
              {!!details && (
                <Text
                  className="text-muted-foreground text-xs"
                  numberOfLines={1}
                >
                  {details}
                </Text>
              )}
            </View>
          </View>

          {downloading && (
            <DownloadingIndicator
              progress={downloading.downloadProgress}
              size={24}
              style={{}}
            />
          )}
        </Pressable>
      </Link>
    </Menu>
  )
}

export const BookRow = memo(BookRowComponent)
