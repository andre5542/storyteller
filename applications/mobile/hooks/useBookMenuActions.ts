import { useRouter } from "expo-router"

import { type MenuAction } from "@/components/ui/menu"
import { type BookWithRelations } from "@/database/books"
import { useAvailableFormats } from "@/hooks/useAvailableFormats"
import { useDownloadedFormats } from "@/hooks/useDownloadedFormats"
import {
  useDeleteBookMutation,
  useDownloadBookMutation,
  useListStatusesQuery,
  useUpdateStatusMutation,
} from "@/store/localApi"

/** The long-press menu shared by book covers and book list rows */
export function useBookMenuActions(book: BookWithRelations): MenuAction[] {
  const router = useRouter()

  const downloadedFormats = useDownloadedFormats(book)
  const availableFormats = useAvailableFormats(book)

  const audioOnly =
    !downloadedFormats.includes("ebook") &&
    !downloadedFormats.includes("readaloud")

  const [downloadBook] = useDownloadBookMutation()
  const [deleteBook] = useDeleteBookMutation()

  const { data: statuses } = useListStatusesQuery()

  const [updateStatus] = useUpdateStatusMutation()

  const statusActions: MenuAction[] =
    statuses
      ?.filter((status) => status.uuid !== book.status?.uuid)
      .map((status) => ({
        id: `status-${status.uuid}`,
        title: `Move to "${status.name}"`,
        onPress: () => {
          updateStatus({
            bookUuid: book.uuid,
            statusUuid: status.uuid,
          })
        },
      })) ?? []

  return [
    {
      id: "book-details",
      title: "Book details",
      onPress: () => {
        router.push({
          pathname: "/book/[uuid]",
          params: { uuid: book.uuid },
        })
      },
    },
    ...(downloadedFormats.length
      ? [
          {
            id: "open-book",
            title: audioOnly ? "Play audiobook" : "Open book",
            onPress: () => {
              router.push({
                pathname: audioOnly ? "/listen/[uuid]" : "/read/[uuid]",
                params: {
                  uuid: book.uuid,
                  format: audioOnly
                    ? "audiobook"
                    : downloadedFormats.includes("readaloud")
                      ? "readaloud"
                      : "ebook",
                },
              })
            },
          },
        ]
      : []),
    ...(statusActions.length
      ? [
          {
            id: "reading-status",
            title: "Reading status",
            subactions: statusActions,
          },
        ]
      : []),
    ...(availableFormats.length
      ? [
          {
            id: "downloads",
            title: "Downloads",
            subactions: availableFormats.map((format) => {
              const isDownloaded = downloadedFormats.includes(format)
              const unavailable =
                format !== "readaloud" &&
                downloadedFormats.includes("readaloud")

              return {
                id: `download-${format}`,
                title: isDownloaded
                  ? `Remove ${format}`
                  : `${format[0]?.toUpperCase()}${format.slice(1)}`,
                ...(isDownloaded
                  ? { attributes: { destructive: true } }
                  : unavailable
                    ? { attributes: { disabled: true } }
                    : {}),
                onPress: () => {
                  if (unavailable) return

                  if (isDownloaded) {
                    deleteBook({
                      bookUuid: book.uuid,
                      format,
                      deleteRecord: book.serverUuid === null,
                    })
                    return
                  }
                  downloadBook({
                    bookUuid: book.uuid,
                    format,
                  })
                },
              }
            }),
          },
        ]
      : []),
  ]
}
