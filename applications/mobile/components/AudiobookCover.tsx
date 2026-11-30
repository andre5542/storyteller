import { skipToken } from "@reduxjs/toolkit/query"
import { documentDirectory } from "expo-file-system/legacy"
import { Image, type ImageStyle } from "expo-image"
import { type StyleProp } from "react-native"

import { type BookWithRelations } from "@/database/books"
import { useServerUrl } from "@/lib/serverRoute"
import {
  useGetServerAccessTokenQuery,
  useGetServerQuery,
} from "@/store/localApi"
import { getCoverUrl } from "@/store/serverApi"

interface Props {
  book: BookWithRelations
  style?: StyleProp<ImageStyle>
}

export function AudiobookCover({ book, style }: Props) {
  const { data: server } = useGetServerQuery(
    book?.serverUuid ? { uuid: book.serverUuid } : skipToken,
  )
  const { data: accessToken } = useGetServerAccessTokenQuery(
    book?.serverUuid
      ? {
          serverUuid: book.serverUuid,
        }
      : skipToken,
  )

  // Through the Tailscale relay when it's connected (see lib/serverRoute.ts)
  const serverUrl = useServerUrl(server?.baseUrl)

  const localCoverUrl = book?.audiobookCoverUrl
    ? new URL(book.audiobookCoverUrl, documentDirectory!).toString()
    : null
  const remoteCoverUrl =
    !localCoverUrl && server && serverUrl && book
      ? getCoverUrl(serverUrl, book, "audio")
      : null
  // Cached under the server's usual address, so the cache stays valid
  // whichever way the cover was fetched
  const cacheKey =
    remoteCoverUrl && server && book
      ? getCoverUrl(server.baseUrl, book, "audio")
      : null

  const audiobookCoverUrl = localCoverUrl ?? remoteCoverUrl
  if (!audiobookCoverUrl) return null

  return (
    <Image
      style={[
        {
          flex: 1,
          height: "100%",
          width: "100%",
        },
        style,
      ]}
      alt=""
      aria-hidden
      // Lists recycle cover views; without a key a reused view keeps showing
      // the previous book's cover until the new one has loaded.
      recyclingKey={book.uuid}
      source={{
        uri: audiobookCoverUrl,
        ...(cacheKey ? { cacheKey } : {}),
        headers: { Authorization: `Bearer ${accessToken}` },
      }}
    />
  )
}
