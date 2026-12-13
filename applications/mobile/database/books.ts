import { documentDirectory } from "expo-file-system/legacy"
import { Image } from "expo-image"
import { type Insertable, type Transaction, type Updateable, sql } from "kysely"
import { jsonArrayFrom, jsonObjectFrom } from "kysely/helpers/sqlite"

import { getCoverUrl } from "@/store/serverApi"
import { type UUID, randomUUID } from "@/uuid"

import { type NewCreator } from "./creators"
import { db } from "./db"
import { type NewPosition } from "./positions"
import { type DB } from "./schema"
import { type NewSeries } from "./series"
import { type Server } from "./servers"
import { type NewTag } from "./tags"

export type NewBook = Insertable<DB["book"]>
export type NewBookToStatus = Insertable<DB["bookToStatus"]>
export type NewEbook = Omit<
  Insertable<DB["ebook"]>,
  "manifest" | "positions"
> & { positions?: string; manifest?: string }
export type NewAudiobook = Omit<Insertable<DB["audiobook"]>, "manifest"> & {
  manifest?: string
}
export type NewReadaloud = Omit<
  Insertable<DB["readaloud"]>,
  "audioManifest" | "epubManifest" | "positions"
> & { audioManifest?: string; epubManifest?: string; positions?: string }

export type NewBookToCreator = Insertable<DB["bookToCreator"]>
export type NewBookToSeries = Insertable<DB["bookToSeries"]>
export type NewBookToCollection = Insertable<DB["bookToCollection"]>
export type NewBookToTag = Insertable<DB["bookToTag"]>

export type BookWithRelations = Awaited<ReturnType<typeof getBooks>>[number]
export type EbookUpdate = Updateable<DB["ebook"]>
export type AudiobookUpdate = Updateable<DB["audiobook"]>
export type ReadaloudUpdate = Updateable<DB["readaloud"]>

export type BookUpdate = Updateable<DB["book"]>

async function findOrCreateLocalCreator(creator: NewCreator) {
  const existing = await db
    .selectFrom("creator")
    .select("uuid")
    .where("name", "=", creator.name)
    .where("serverUuid", "is", null)
    .orderBy("createdAt")
    .executeTakeFirst()
  if (existing) return existing.uuid

  await db
    .insertInto("creator")
    .values({ uuid: creator.uuid, name: creator.name, fileAs: creator.fileAs })
    .execute()
  return creator.uuid
}

async function findOrCreateLocalSeries(series: NewSeries) {
  const existing = await db
    .selectFrom("series")
    .select("uuid")
    .where("name", "=", series.name)
    .where("serverUuid", "is", null)
    .orderBy("createdAt")
    .executeTakeFirst()
  if (existing) return existing.uuid

  await db
    .insertInto("series")
    .values({ uuid: series.uuid, name: series.name })
    .execute()
  return series.uuid
}

async function findOrCreateLocalTag(tag: NewTag) {
  const existing = await db
    .selectFrom("tag")
    .select("uuid")
    .where("name", "=", tag.name)
    .where("serverUuid", "is", null)
    .orderBy("createdAt")
    .executeTakeFirst()
  if (existing) return existing.uuid

  await db
    .insertInto("tag")
    .values({ uuid: tag.uuid, name: tag.name })
    .execute()
  return tag.uuid
}

export async function createBook(
  book: NewBook,
  relations?: {
    status?: UUID
    readaloud?: Omit<NewReadaloud, "bookUuid">
    ebook?: Omit<NewEbook, "bookUuid">
    creators?: (NewCreator &
      Omit<NewBookToCreator, "bookUuid" | "creatorUuid">)[]
    series?: (NewSeries & Omit<NewBookToSeries, "bookUuid" | "seriesUuid">)[]
    tags?: NewTag[]
    position?: Omit<NewPosition, "bookUuid">
  },
) {
  await db.insertInto("book").values(book).execute()

  if (relations?.status) {
    await db
      .insertInto("bookToStatus")
      .values({
        uuid: randomUUID(),
        bookUuid: book.uuid,
        statusUuid: relations.status,
      })
      .execute()
  }

  if (relations?.readaloud) {
    await db
      .insertInto("readaloud")
      .values({
        ...(relations.readaloud as unknown as Insertable<DB["readaloud"]>),
        bookUuid: book.uuid,
      })
      .execute()
  }

  if (relations?.ebook) {
    await db
      .insertInto("ebook")
      .values({
        ...(relations.ebook as unknown as Insertable<DB["ebook"]>),
        bookUuid: book.uuid,
      })
      .execute()
  }

  // Each import used to add its own creator, series and tag rows, then link
  // the book to every row with a matching name, including other imports'
  // rows and other servers'. A book then listed its author once per earlier
  // import. Reuse one phone-only row per name and link it once.
  if (relations?.creators?.length) {
    const links = new Map<string, NewBookToCreator>()
    for (const creator of relations.creators) {
      const creatorUuid = await findOrCreateLocalCreator(creator)
      const role = creator.role ?? "aut"
      const key = `${creatorUuid}\u0000${role}`
      if (links.has(key)) continue
      links.set(key, {
        uuid: randomUUID(),
        bookUuid: book.uuid,
        creatorUuid,
        role,
      })
    }

    await db
      .insertInto("bookToCreator")
      .values([...links.values()])
      .onConflict((oc) => oc.doNothing())
      .execute()
  }

  if (relations?.series?.length) {
    const links = new Map<UUID, NewBookToSeries>()
    for (const series of relations.series) {
      const seriesUuid = await findOrCreateLocalSeries(series)
      if (links.has(seriesUuid)) continue
      links.set(seriesUuid, {
        uuid: randomUUID(),
        bookUuid: book.uuid,
        seriesUuid,
        featured: links.size === 0 ? "true" : "false",
        position: series.position ?? null,
      })
    }

    await db
      .insertInto("bookToSeries")
      .values([...links.values()])
      .onConflict((oc) => oc.doNothing())
      .execute()
  }

  if (relations?.tags?.length) {
    const tagUuids = new Set<UUID>()
    for (const tag of relations.tags) {
      tagUuids.add(await findOrCreateLocalTag(tag))
    }

    await db
      .insertInto("bookToTag")
      .values(
        [...tagUuids].map((tagUuid) => ({
          uuid: randomUUID(),
          bookUuid: book.uuid,
          tagUuid,
        })),
      )
      .onConflict((oc) => oc.doNothing())
      .execute()
  }

  if (relations?.position) {
    await db
      .insertInto("position")
      .values({
        ...(relations.position as unknown as Insertable<DB["position"]>),
        bookUuid: book.uuid,
      })
      .execute()
  }

  return await getBook(book.uuid)
}

export function bookQuery(options?: { withManifests?: boolean }) {
  return db
    .selectFrom("book")
    .select([
      "book.alignedAt",
      "book.alignedByStorytellerVersion",
      "book.alignedWith",
      "book.createdAt",
      "book.description",
      "book.id",
      "book.language",
      "book.publicationDate",
      "book.rating",
      "book.subtitle",
      "book.suffix",
      "book.title",
      "book.serverUuid",
      "book.ebookCoverUrl",
      "book.audiobookCoverUrl",
      "book.textCoverSha256",
      "book.audioCoverSha256",
      "book.serverUpdatedAt",
      "book.uuid",
    ])
    .select((eb) => [
      jsonArrayFrom(
        eb
          .selectFrom("creator")
          .distinct()
          .innerJoin(
            "bookToCreator",
            "bookToCreator.creatorUuid",
            "creator.uuid",
          )
          .select([
            "creator.uuid",
            "creator.name",
            "creator.fileAs",
            "creator.createdAt",
          ])
          .whereRef("bookToCreator.bookUuid", "=", "book.uuid")
          .where("bookToCreator.role", "=", "aut"),
      ).as("authors"),
      jsonArrayFrom(
        eb
          .selectFrom("creator")
          .distinct()
          .innerJoin(
            "bookToCreator",
            "bookToCreator.creatorUuid",
            "creator.uuid",
          )
          .select([
            "creator.uuid",
            "creator.name",
            "creator.fileAs",
            "creator.createdAt",
          ])
          .whereRef("bookToCreator.bookUuid", "=", "book.uuid")
          .where("bookToCreator.role", "=", "nrt"),
      ).as("narrators"),
      jsonArrayFrom(
        eb
          .selectFrom("creator")
          .distinct()
          .innerJoin(
            "bookToCreator",
            "bookToCreator.creatorUuid",
            "creator.uuid",
          )
          .select([
            "creator.uuid",
            "creator.name",
            "creator.fileAs",
            "bookToCreator.role",
            "creator.createdAt",
          ])
          .whereRef("bookToCreator.bookUuid", "=", "book.uuid")
          .where("bookToCreator.role", "!=", "nrt")
          .where("bookToCreator.role", "!=", "aut"),
      ).as("creators"),
      jsonArrayFrom(
        eb
          .selectFrom("series")
          .distinct()
          .innerJoin("bookToSeries", "bookToSeries.seriesUuid", "series.uuid")
          .select([
            "series.uuid",
            "series.name",
            "bookToSeries.featured",
            "bookToSeries.position",
            "series.createdAt",
          ])
          .whereRef("bookToSeries.bookUuid", "=", "book.uuid"),
      ).as("series"),
      jsonArrayFrom(
        eb
          .selectFrom("tag")
          .distinct()
          .innerJoin("bookToTag", "bookToTag.tagUuid", "tag.uuid")
          .select(["tag.uuid", "tag.name", "tag.createdAt"])
          .whereRef("bookToTag.bookUuid", "=", "book.uuid"),
      ).as("tags"),
      jsonArrayFrom(
        eb
          .selectFrom("collection")
          .distinct()
          .innerJoin(
            "bookToCollection",
            "bookToCollection.collectionUuid",
            "collection.uuid",
          )
          .select([
            "collection.uuid",
            "collection.name",
            "collection.description",
            "collection.public",
            "collection.createdAt",
          ])
          .whereRef("bookToCollection.bookUuid", "=", "book.uuid"),
      ).as("collections"),
      jsonObjectFrom(
        eb
          .selectFrom("status")
          .select(["status.uuid", "status.name", "status.createdAt"])
          .innerJoin("bookToStatus", "bookToStatus.statusUuid", "status.uuid")
          .select(["bookToStatus.dirty"])
          .whereRef("bookToStatus.bookUuid", "=", "book.uuid"),
      ).as("status"),
      jsonObjectFrom(
        eb
          .selectFrom("position")
          .select([
            "position.uuid",
            "position.locator",
            "position.timestamp",
            "position.createdAt",
          ])
          .whereRef("book.uuid", "=", "position.bookUuid"),
      ).as("position"),
      jsonObjectFrom(
        eb
          .selectFrom("ebook")
          .select([
            "ebook.uuid",
            "ebook.downloadStatus",
            "ebook.downloadProgress",
            sql.lit<"ebook">("ebook").as("format"),
            "ebook.createdAt",
          ])
          .$if(!!options?.withManifests, (eb) => eb.select(["ebook.manifest"]))
          .whereRef("ebook.bookUuid", "=", "book.uuid"),
      ).as("ebook"),
      jsonObjectFrom(
        eb
          .selectFrom("audiobook")
          .select([
            "audiobook.uuid",

            "audiobook.downloadStatus",
            "audiobook.downloadProgress",
            sql.lit<"audiobook">("audiobook").as("format"),
            "audiobook.createdAt",
          ])
          .$if(!!options?.withManifests, (eb) =>
            eb.select(["audiobook.manifest"]),
          )
          .whereRef("audiobook.bookUuid", "=", "book.uuid"),
      ).as("audiobook"),
      jsonObjectFrom(
        eb
          .selectFrom("readaloud")
          .select([
            "readaloud.uuid",
            "readaloud.downloadStatus",
            "readaloud.downloadProgress",
            "readaloud.status",
            sql.lit<"readaloud">("readaloud").as("format"),
            "readaloud.createdAt",
          ])
          .$if(!!options?.withManifests, (eb) =>
            eb.select(["readaloud.epubManifest", "readaloud.audioManifest"]),
          )
          .whereRef("readaloud.bookUuid", "=", "book.uuid"),
      ).as("readaloud"),
    ])
}

export async function getBooks() {
  return await bookQuery().execute()
}

/** Uuids of the local books that came from this server. */
export async function getServerBookUuids(serverUuid: UUID): Promise<UUID[]> {
  const rows = await db
    .selectFrom("book")
    .select("uuid")
    .where("serverUuid", "=", serverUuid)
    .execute()
  return rows.map((row) => row.uuid)
}

export async function getBooksWithAnnotations() {
  return await bookQuery()
    .select((eb) => [
      jsonArrayFrom(
        eb
          .selectFrom("bookmark")
          .select(["bookmark.uuid", "bookmark.locator"])
          .whereRef("bookmark.bookUuid", "=", "book.uuid"),
      ).as("bookmarks"),
      jsonArrayFrom(
        eb
          .selectFrom("highlight")
          .select(["highlight.uuid", "highlight.locator", "highlight.color"])
          .whereRef("highlight.bookUuid", "=", "book.uuid"),
      ).as("highlights"),
    ])
    .execute()
}

export async function getBook(uuid: UUID) {
  return (
    (await bookQuery({ withManifests: true })
      .where("book.uuid", "=", uuid)
      .executeTakeFirst()) ?? null
  )
}

export async function getOverlayClipsForBook(bookUuid: UUID) {
  const result = await db
    .selectFrom("readaloud")
    .select("clips")
    .where("bookUuid", "=", bookUuid)
    .executeTakeFirst()

  return result?.clips ?? null
}

export async function getPositionsForBook(
  bookUuid: UUID,
  format: "ebook" | "readaloud",
) {
  const result = await db
    .selectFrom(format)
    .select("positions")
    .where("bookUuid", "=", bookUuid)
    .executeTakeFirst()

  return result?.positions ?? null
}

export async function updateBookStatus(uuid: UUID, statusUuid: UUID) {
  await db
    .updateTable("bookToStatus")
    .set({ statusUuid, dirty: "true" })
    .where("bookUuid", "=", uuid)
    .execute()
}

export async function deleteBook(uuid: UUID) {
  await db.deleteFrom("book").where("uuid", "=", uuid).execute()
}

export async function deleteBooks(uuids: UUID[]) {
  if (!uuids.length) return
  await db.deleteFrom("book").where("uuid", "in", uuids).execute()
}

export async function getBookCoverShas(uuids: UUID[]) {
  const shaRows = await db
    .selectFrom("book")
    .select(["uuid", "textCoverSha256", "audioCoverSha256", "serverUpdatedAt"])
    .where("uuid", "in", uuids)
    .execute()

  return Object.fromEntries(shaRows.map((row) => [row.uuid, row]))
}

export async function detachBooksFromServer(
  server: Omit<Server, "lastListBooksResponse">,
  uuids: UUID[],
) {
  if (!uuids.length) return
  const shasByUuid = await getBookCoverShas(uuids)

  const urls = await Promise.all(
    uuids.map(async (uuid) => {
      const shas = shasByUuid[uuid]
      if (!shas) return

      const ebookCoverUrl = getCoverUrl(server.baseUrl, shas, "text")
      const audiobookCoverUrl = getCoverUrl(server.baseUrl, shas, "audio")

      return {
        ebook:
          (await Image.getCachePathAsync(ebookCoverUrl))?.replace(
            documentDirectory!,
            "",
          ) ?? null,
        audiobook:
          (await Image.getCachePathAsync(audiobookCoverUrl))?.replace(
            documentDirectory!,
            "",
          ) ?? null,
      }
    }),
  )

  await db
    .updateTable("book")
    .from(
      uuids
        .slice(1)
        .reduce(
          (qb, uuid, index) =>
            qb.union(
              db.selectNoFrom([
                sql<string>`${uuid}`.as("uuid"),
                sql<string>`${urls[index + 1]?.ebook}`.as("ebookUrl"),
                sql<string>`${urls[index + 1]?.audiobook}`.as("audiobookUrl"),
              ]),
            ),
          db.selectNoFrom([
            sql<string>`${uuids[0]}`.as("uuid"),
            sql<string>`${urls[0]?.ebook}`.as("ebookUrl"),
            sql<string>`${urls[0]?.audiobook}`.as("audiobookUrl"),
          ]),
        )
        .as("dataTable"),
    )
    .set((eb) => ({
      serverUuid: null,
      ebookCoverUrl: eb.ref("dataTable.ebookUrl"),
      audiobookCoverUrl: eb.ref("dataTable.audiobookUrl"),
    }))
    .whereRef("book.uuid", "=", "dataTable.uuid")
    .execute()
}

export async function deleteBooksFromServer(
  serverUuid: UUID,
  tr?: Transaction<DB>,
) {
  const callback = async (tr: Transaction<DB>) => {
    const downloaded = await tr
      .selectFrom("book")
      .select("book.uuid")
      .where("book.serverUuid", "=", serverUuid)
      .leftJoin("audiobook", "book.uuid", "audiobook.bookUuid")
      .leftJoin("ebook", "book.uuid", "ebook.bookUuid")
      .leftJoin("readaloud", "book.uuid", "readaloud.bookUuid")
      .where((eb) =>
        eb.or([
          eb("audiobook.downloadStatus", "=", "DOWNLOADED"),
          eb("ebook.downloadStatus", "=", "DOWNLOADED"),
          eb("readaloud.downloadStatus", "=", "DOWNLOADED"),
        ]),
      )
      .execute()

    const downloadedUuids = downloaded.map(({ uuid }) => uuid)

    // Only this server's books. Without the serverUuid filter, removing a
    // server deleted every other server's books too, and with nothing
    // downloaded from it (an empty NOT IN list matches every row) it deleted
    // the whole library, downloads included.
    let deleteQuery = tr.deleteFrom("book").where("serverUuid", "=", serverUuid)
    if (downloadedUuids.length > 0) {
      deleteQuery = deleteQuery.where("uuid", "not in", downloadedUuids)
    }
    await deleteQuery.execute()

    if (downloadedUuids.length > 0) {
      await tr
        .updateTable("book")
        .set({ serverUuid: null })
        .where("uuid", "in", downloadedUuids)
        .execute()
    }

    return downloadedUuids
  }

  if (tr) {
    return await callback(tr)
  }

  return await db.transaction().execute(callback)
}

export async function addBookToDownloadQueue(
  bookUuid: UUID,
  format: "ebook" | "audiobook" | "readaloud",
) {
  await db.transaction().execute(async (tr) => {
    const downloading = await tr
      .selectFrom("audiobook")
      .select("uuid")
      .where((eb) =>
        eb.or([
          eb("audiobook.downloadStatus", "=", "DOWNLOADING"),
          eb("audiobook.downloadStatus", "=", "PAUSED"),
        ]),
      )
      .union(
        tr
          .selectFrom("ebook")
          .select("uuid")
          .where((eb) =>
            eb.or([
              eb("ebook.downloadStatus", "=", "DOWNLOADING"),
              eb("ebook.downloadStatus", "=", "PAUSED"),
            ]),
          ),
      )
      .union(
        tr
          .selectFrom("readaloud")
          .select("uuid")
          .where((eb) =>
            eb.or([
              eb("readaloud.downloadStatus", "=", "DOWNLOADING"),
              eb("readaloud.downloadStatus", "=", "PAUSED"),
            ]),
          ),
      )
      .executeTakeFirst()

    const lastInQueue = await tr
      .selectFrom("audiobook")
      .select(["uuid", "downloadQueuePosition"])
      .union(tr.selectFrom("ebook").select(["uuid", "downloadQueuePosition"]))
      .union(
        tr.selectFrom("readaloud").select(["uuid", "downloadQueuePosition"]),
      )
      .orderBy("downloadQueuePosition", "desc")
      .limit(1)
      .executeTakeFirst()

    if (downloading) {
      await tr
        .updateTable(format)
        .set({
          downloadStatus: "QUEUED",
          downloadQueuePosition: (lastInQueue?.downloadQueuePosition ?? 0) + 1,
        })
        .where("bookUuid", "=", bookUuid)
        .execute()
    } else {
      await tr
        .updateTable(format)
        .set({
          downloadStatus: "DOWNLOADING",
          downloadQueuePosition: (lastInQueue?.downloadQueuePosition ?? 0) + 1,
        })
        .where("bookUuid", "=", bookUuid)
        .execute()
    }
  })
}

export async function removeBookDownloads(
  bookUuid: UUID,
  format?: "ebook" | "readaloud" | "audiobook",
) {
  await db.transaction().execute(async (tr) => {
    if (!format || format === "audiobook") {
      await tr
        .updateTable("audiobook")
        .set({ downloadStatus: "NONE", downloadProgress: 0, manifest: null })
        .where("bookUuid", "=", bookUuid)
        .execute()
    }
    if (!format || format === "ebook") {
      await tr
        .updateTable("ebook")
        .set({
          downloadStatus: "NONE",
          downloadProgress: 0,
          manifest: null,
          positions: null,
        })
        .where("bookUuid", "=", bookUuid)
        .execute()
    }
    if (!format || format === "readaloud") {
      await tr
        .updateTable("readaloud")
        .set({
          downloadStatus: "NONE",
          downloadProgress: 0,
          audioManifest: null,
          epubManifest: null,
          positions: null,
          clips: null,
        })
        .where("bookUuid", "=", bookUuid)
        .execute()
    }
  })
}

export async function updateBook(uuid: UUID, update: BookUpdate) {
  await db.transaction().execute(async (tr) => {
    await tr.updateTable("book").set(update).where("uuid", "=", uuid).execute()
  })
}
