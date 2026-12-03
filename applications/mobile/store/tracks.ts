import { documentDirectory, getContentUriAsync } from "expo-file-system/legacy"
import { Image } from "expo-image"
import { Platform } from "react-native"

import { type BookWithRelations } from "@/database/books"
import { getServer } from "@/database/servers"
import {
  type ReadiumLink,
  type StorytellerTrack,
} from "@/modules/readium/src/Readium.types"
import { getLocalBookFileUrl } from "@/store/persistence/files"
import { getCoverUrl } from "@/store/serverApi"

export async function generateTracks(
  book: BookWithRelations,
  format: "audiobook" | "readaloud",
): Promise<StorytellerTrack[]> {
  const server = book.serverUuid && (await getServer(book.serverUuid))
  const serverCoverUrl = server && getCoverUrl(server.baseUrl, book, "audio")

  let coverUri = book.audiobookCoverUrl
    ? new URL(book.audiobookCoverUrl, documentDirectory!).toString()
    : serverCoverUrl
      ? await Image.getCachePathAsync(serverCoverUrl)
      : null

  // Convert to content:// URI on Android for Android Auto compatibility
  if (coverUri && Platform.OS === "android") {
    try {
      coverUri = await getContentUriAsync(
        new URL(coverUri, "file://").toString(),
      )
    } catch {
      // pass
    }
  } else if (coverUri) {
    coverUri = new URL(coverUri, "file://").toString()
  }

  const manifest =
    format === "audiobook"
      ? book.audiobook?.manifest
      : book.readaloud?.audioManifest

  const audioLinks = manifest?.readingOrder ?? []
  const chapterTitles = chapterTitlesByHref(manifest?.toc)

  return audioLinks.map((audioLink, index) => {
    const uri = getLocalBookFileUrl(book.uuid, format, audioLink.href)

    return {
      bookUuid: book.uuid,
      // Android Auto and the lock screen show this per queue entry, so name it
      // after the chapter that starts in this file rather than the book.
      title:
        chapterTitles.get(stripFragment(audioLink.href)) ??
        audioLink.title ??
        `Chapter ${index + 1}`,
      bookTitle: book.title,
      uri,
      duration: audioLink.duration!,
      author: book.authors.length
        ? book.authors.map((author) => author.name).join(", ")
        : null,
      narrator: book.narrators.length
        ? book.narrators.map((narrator) => narrator.name).join(", ")
        : null,
      coverUri,
      relativeUri: audioLink.href,
      mimeType: audioLink.type.replace(/; codecs=.*/, ""),
    }
  })
}

function stripFragment(href: string) {
  const hash = href.indexOf("#")
  return hash === -1 ? href : href.slice(0, hash)
}

/**
 * Maps each audio file href to the title of the first table of contents
 * entry that points into it (depth-first, in reading order).
 */
function chapterTitlesByHref(toc: ReadiumLink[] | undefined) {
  const titles = new Map<string, string>()
  const visit = (links: ReadiumLink[]) => {
    for (const link of links) {
      const href = stripFragment(link.href)
      const title = link.title?.trim()
      if (title && !titles.has(href)) titles.set(href, title)
      if (link.children) visit(link.children)
    }
  }
  if (toc) visit(toc)
  return titles
}
