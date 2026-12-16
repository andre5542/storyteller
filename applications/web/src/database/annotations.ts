// Fork addition: storage for synced highlights, notes and bookmarks.
// Nothing here touches position or progression sync.

import { type Kysely, type Selectable, type Transaction, sql } from "kysely"

import { db } from "@/database/connection.ts"
import { type DB } from "@/database/schema.ts"
import {
  type AnchorStatus,
  type AnnotationDocument,
  type AnnotationFormat,
  type AnnotationInput,
  type AnnotationKind,
  type AnnotationLocation,
  type AnnotationUpsertResult,
  type ReadiumPosition,
} from "@/schemas/v3/annotations.ts"
import { type UUID } from "@/uuid.ts"

export type AnnotationRow = Selectable<DB["annotation"]>
export type AnnotationAnchorRow = Selectable<DB["annotationAnchor"]>

type Executor = Kysely<DB>

/** Anchors of this kind hold a Readium position as JSON, not a reference */
export const READIUM_KIND = "readium"

export function readiumPositionValue(position: {
  href: string
  progression?: number | null
  cssSelector?: string | null
}): string {
  return JSON.stringify({
    href: position.href,
    progression: position.progression ?? null,
    cssSelector: position.cssSelector ?? null,
  })
}

export function parseReadiumPosition(value: string): ReadiumPosition | null {
  try {
    const parsed: unknown = JSON.parse(value)
    if (typeof parsed !== "object" || parsed === null) return null
    const { href, progression, cssSelector } = parsed as Record<string, unknown>
    if (typeof href !== "string" || !href) return null
    return {
      href,
      progression: typeof progression === "number" ? progression : null,
      cssSelector: typeof cssSelector === "string" ? cssSelector : null,
    }
  } catch {
    return null
  }
}

/** Which kind of reference a URI fragment is, as stored in `kind`. */
export function referenceKind(reference: string): string {
  const hash = reference.indexOf("#")
  if (hash === -1) return "href"
  const fragment = reference.slice(hash + 1)
  if (fragment.startsWith("char=")) return "char"
  if (fragment.startsWith("crengine(") || fragment.startsWith("/body"))
    return "crengine"
  if (fragment.startsWith("epubcfi(")) return "epubcfi"
  if (fragment.startsWith("t=")) return "media"
  if (fragment.startsWith(":~:")) return "text"
  return "anchor"
}

function toTime(value: Date | string) {
  return value instanceof Date ? value.getTime() : new Date(value).getTime()
}

function toIso(value: Date | string | null) {
  if (value === null) return null
  return value instanceof Date ? value.toISOString() : value
}

export function toAnnotationDocument(
  row: AnnotationRow,
  anchors: AnnotationAnchorRow[],
): AnnotationDocument {
  const locations: Partial<Record<AnnotationFormat, AnnotationLocation>> = {}
  const readium: Partial<Record<AnnotationFormat, ReadiumPosition>> = {}
  for (const anchor of anchors) {
    if (anchor.kind === READIUM_KIND) {
      const position = parseReadiumPosition(anchor.value)
      if (position && anchor.edge === "start") readium[anchor.format] = position
      continue
    }
    const location = (locations[anchor.format] ??= { start: [], end: [] })
    location[anchor.edge].push(anchor.value)
  }

  return {
    uuid: row.uuid,
    book: row.bookUuid,
    kind: row.kind,
    format: row.originFormat,
    created: toIso(row.created) ?? "",
    modified: toIso(row.modified) ?? "",
    deleted: toIso(row.deleted),
    device: { id: row.deviceId, name: row.deviceName },
    progression: row.progression,
    chapter: row.chapter,
    quote: row.quote,
    prefix: row.prefix,
    suffix: row.suffix,
    note: row.note,
    color: row.color,
    style: row.style,
    anchor: row.anchorStatus,
    locations,
    readium,
    revision: row.revision,
  }
}

async function nextRevision(tr: Transaction<DB>) {
  const { revision } = await tr
    .selectFrom("annotation")
    .select((eb) =>
      eb.fn.coalesce(eb.fn.max("revision"), eb.lit(0)).as("revision"),
    )
    .executeTakeFirstOrThrow()
  return revision + 1
}

/**
 * The database's JSON results plugin turns anchor values that look like JSON
 * (Readium positions) into objects. Anchors are always handled as text.
 */
function anchorAsText(row: AnnotationAnchorRow): AnnotationAnchorRow {
  const value: unknown = row.value
  return typeof value === "string"
    ? row
    : { ...row, value: JSON.stringify(value) }
}

async function getAnchors(executor: Executor, annotationUuids: UUID[]) {
  const byAnnotation = new Map<UUID, AnnotationAnchorRow[]>()
  if (!annotationUuids.length) return byAnnotation

  // SQLite limits bound parameters, so look anchors up in chunks
  for (let i = 0; i < annotationUuids.length; i += 500) {
    const rows = await executor
      .selectFrom("annotationAnchor")
      .selectAll()
      .where("annotationUuid", "in", annotationUuids.slice(i, i + 500))
      .orderBy("annotationUuid")
      .orderBy("format")
      .orderBy("edge")
      .orderBy("kind")
      .execute()
    for (const row of rows) {
      const list = byAnnotation.get(row.annotationUuid) ?? []
      list.push(anchorAsText(row))
      byAnnotation.set(row.annotationUuid, list)
    }
  }
  return byAnnotation
}

async function withAnchors(
  executor: Executor,
  rows: AnnotationRow[],
): Promise<AnnotationDocument[]> {
  const anchors = await getAnchors(
    executor,
    rows.map((row) => row.uuid),
  )
  return rows.map((row) =>
    toAnnotationDocument(row, anchors.get(row.uuid) ?? []),
  )
}

/** Book uuids from `bookUuids` that this user can see. */
export async function getVisibleBookUuids(
  userId: UUID,
  bookUuids: UUID[],
): Promise<Set<UUID>> {
  if (!bookUuids.length) return new Set()
  const rows = await db
    .selectFrom("bookAccess")
    .select("bookUuid")
    .where("userId", "=", userId)
    .where("bookUuid", "in", bookUuids)
    .execute()
  return new Set(rows.map((row) => row.bookUuid))
}

function sameReferences(
  anchors: AnnotationAnchorRow[],
  input: AnnotationInput,
): boolean {
  const deviceAnchors = anchors
    .filter((anchor) => anchor.source === "device")
    .map((anchor) => `${anchor.format}|${anchor.edge}|${anchor.value}`)
    .sort()
  const incoming = [
    ...(input.references?.start ?? []).map(
      (value) => `${input.format}|start|${value}`,
    ),
    ...(input.references?.end ?? []).map(
      (value) => `${input.format}|end|${value}`,
    ),
    ...(input.readium
      ? [`${input.format}|start|${readiumPositionValue(input.readium)}`]
      : []),
  ].sort()
  return (
    deviceAnchors.length === incoming.length &&
    deviceAnchors.every((value, i) => value === incoming[i])
  )
}

async function replaceDeviceAnchors(
  tr: Transaction<DB>,
  uuid: UUID,
  input: AnnotationInput,
) {
  await tr
    .deleteFrom("annotationAnchor")
    .where("annotationUuid", "=", uuid)
    .execute()

  const rows: {
    annotationUuid: UUID
    format: AnnotationFormat
    edge: "start" | "end"
    kind: string
    value: string
    source: "device"
  }[] = []
  const seen = new Set<string>()
  for (const edge of ["start", "end"] as const) {
    for (const value of input.references?.[edge] ?? []) {
      const kind = referenceKind(value)
      // One reference of each kind per edge; the first one wins
      if (seen.has(`${edge}|${kind}`)) continue
      seen.add(`${edge}|${kind}`)
      rows.push({
        annotationUuid: uuid,
        format: input.format,
        edge,
        kind,
        value,
        source: "device",
      })
    }
  }
  if (input.readium) {
    rows.push({
      annotationUuid: uuid,
      format: input.format,
      edge: "start",
      kind: READIUM_KIND,
      value: readiumPositionValue(input.readium),
      source: "device",
    })
  }
  if (rows.length) {
    await tr.insertInto("annotationAnchor").values(rows).execute()
  }
}

function contentFields(input: AnnotationInput) {
  return {
    kind: input.kind,
    originFormat: input.format,
    quote: input.quote ?? null,
    prefix: input.prefix ?? null,
    suffix: input.suffix ?? null,
    note: input.note ?? null,
    chapter: input.chapter ?? null,
    progression: input.progression ?? null,
    color: input.color ?? null,
    style: input.style ?? null,
    deviceId: input.device.id,
    deviceName: input.device.name,
    modified: new Date(input.modified),
  }
}

const TOMBSTONE = {
  quote: null,
  prefix: null,
  suffix: null,
  note: null,
  chapter: null,
  color: null,
  style: null,
} as const

/**
 * Saves annotations a device sent. Each one is created, updated, ignored or
 * deleted on its own:
 * - a new uuid is created (even as a deletion, so other devices hear of it)
 * - once deleted, an annotation stays deleted: a deletion beats any edit,
 *   however new
 * - otherwise the copy with the later `modified` time wins; a tie keeps
 *   what the server has
 */
export async function upsertAnnotations(
  userId: UUID,
  inputs: AnnotationInput[],
): Promise<AnnotationUpsertResult[]> {
  const visibleBooks = await getVisibleBookUuids(userId, [
    ...new Set(inputs.map((input) => input.book)),
  ])

  return await db.transaction().execute(async (tr) => {
    const results: AnnotationUpsertResult[] = []
    let revision = await nextRevision(tr)

    for (const input of inputs) {
      if (!visibleBooks.has(input.book)) {
        results.push({
          uuid: input.uuid,
          status: "rejected",
          error: `Could not find book with id ${input.book}`,
        })
        continue
      }

      const existing = await tr
        .selectFrom("annotation")
        .selectAll()
        .where("uuid", "=", input.uuid)
        .executeTakeFirst()

      if (existing && existing.userId !== userId) {
        results.push({
          uuid: input.uuid,
          status: "rejected",
          error: "This annotation id is already in use",
        })
        continue
      }

      if (existing && existing.bookUuid !== input.book) {
        results.push({
          uuid: input.uuid,
          status: "rejected",
          error: "An annotation can't move to another book",
        })
        continue
      }

      if (!existing) {
        await tr
          .insertInto("annotation")
          .values({
            uuid: input.uuid,
            userId,
            bookUuid: input.book,
            created: new Date(input.created),
            ...contentFields(input),
            ...(input.deleted ? TOMBSTONE : {}),
            deleted: input.deleted ? new Date(input.deleted) : null,
            revision: revision++,
            anchorStatus: input.deleted ? "unanchored" : "pending",
          })
          .execute()
        if (!input.deleted) {
          await replaceDeviceAnchors(tr, input.uuid, input)
        }
        results.push({
          uuid: input.uuid,
          status: input.deleted ? "deleted" : "created",
        })
        continue
      }

      if (existing.deleted) {
        results.push({ uuid: input.uuid, status: "deleted" })
        continue
      }

      if (input.deleted) {
        await tr
          .updateTable("annotation")
          .set({
            ...TOMBSTONE,
            deleted: new Date(input.deleted),
            modified: new Date(input.modified),
            deviceId: input.device.id,
            deviceName: input.device.name,
            revision: revision++,
            anchorStatus: "unanchored",
          })
          .where("uuid", "=", input.uuid)
          .execute()
        await tr
          .deleteFrom("annotationAnchor")
          .where("annotationUuid", "=", input.uuid)
          .execute()
        results.push({ uuid: input.uuid, status: "deleted" })
        continue
      }

      if (toTime(input.modified) <= toTime(existing.modified)) {
        results.push({ uuid: input.uuid, status: "unchanged" })
        continue
      }

      const anchors = (
        await tr
          .selectFrom("annotationAnchor")
          .selectAll()
          .where("annotationUuid", "=", input.uuid)
          .execute()
      ).map(anchorAsText)

      const placementChanged =
        existing.quote !== (input.quote ?? null) ||
        existing.originFormat !== input.format ||
        !sameReferences(anchors, input)

      await tr
        .updateTable("annotation")
        .set({
          ...contentFields(input),
          revision: revision++,
          ...(placementChanged ? { anchorStatus: "pending" as const } : {}),
        })
        .where("uuid", "=", input.uuid)
        .execute()

      if (placementChanged) {
        await replaceDeviceAnchors(tr, input.uuid, input)
      }

      results.push({ uuid: input.uuid, status: "updated" })
    }

    const savedUuids = results
      .filter((result) => result.status !== "rejected" && result.uuid)
      .map((result) => result.uuid as UUID)
    const savedRows = savedUuids.length
      ? await tr
          .selectFrom("annotation")
          .selectAll()
          .where("uuid", "in", savedUuids)
          .execute()
      : []
    const documents = new Map(
      (await withAnchors(tr, savedRows)).map((doc) => [doc.uuid, doc]),
    )

    return results.map((result) => {
      const annotation = result.uuid ? documents.get(result.uuid) : undefined
      return annotation ? { ...result, annotation } : result
    })
  })
}

/**
 * Everything that changed for this user after `since`, oldest change first,
 * including deletions. `more` is true when there are further changes after
 * the last one returned.
 */
export async function getAnnotationChanges(
  userId: UUID,
  options: { since: number; limit: number; bookUuid?: UUID | null },
): Promise<{
  annotations: AnnotationDocument[]
  cursor: number
  more: boolean
}> {
  let query = db
    .selectFrom("annotation")
    .selectAll()
    .where("userId", "=", userId)
    .where("revision", ">", options.since)
  if (options.bookUuid) {
    query = query.where("bookUuid", "=", options.bookUuid)
  }
  const rows = await query
    .orderBy("revision")
    .limit(options.limit + 1)
    .execute()

  const more = rows.length > options.limit
  const page = rows.slice(0, options.limit)
  const cursor = page.length
    ? (page[page.length - 1]?.revision ?? options.since)
    : options.since

  return { annotations: await withAnchors(db, page), cursor, more }
}

export type AnnotationSort = "created" | "modified" | "book"

export type AnnotationListItem = AnnotationDocument & {
  bookTitle: string
}

export async function listAnnotations(
  userId: UUID,
  options: {
    bookUuid?: UUID | null
    kinds?: AnnotationKind[] | null
    search?: string | null
    deviceName?: string | null
    sort?: AnnotationSort
    limit: number
    offset: number
  },
): Promise<{ annotations: AnnotationListItem[]; total: number }> {
  let query = db
    .selectFrom("annotation")
    .innerJoin("book", "book.uuid", "annotation.bookUuid")
    .where("annotation.userId", "=", userId)
    .where("annotation.deleted", "is", null)
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom("bookAccess")
          .select(sql.lit(1).as("one"))
          .whereRef("bookAccess.bookUuid", "=", "annotation.bookUuid")
          .where("bookAccess.userId", "=", userId),
      ),
    )

  if (options.bookUuid) {
    query = query.where("annotation.bookUuid", "=", options.bookUuid)
  }
  if (options.kinds?.length) {
    query = query.where("annotation.kind", "in", options.kinds)
  }
  if (options.deviceName) {
    query = query.where("annotation.deviceName", "=", options.deviceName)
  }
  if (options.search) {
    const pattern = `%${options.search.replaceAll(/[\\%_]/g, (char) => `\\${char}`)}%`
    query = query.where((eb) =>
      eb.or([
        sql<boolean>`${sql.ref("annotation.quote")} LIKE ${pattern} ESCAPE '\\'`,
        sql<boolean>`${sql.ref("annotation.note")} LIKE ${pattern} ESCAPE '\\'`,
        sql<boolean>`${sql.ref("annotation.chapter")} LIKE ${pattern} ESCAPE '\\'`,
        sql<boolean>`${sql.ref("book.title")} LIKE ${pattern} ESCAPE '\\'`,
      ]),
    )
  }

  const { total } = await query
    .select((eb) => eb.fn.countAll<number>().as("total"))
    .executeTakeFirstOrThrow()

  let ordered = query.selectAll("annotation").select("book.title as bookTitle")
  switch (options.sort ?? "created") {
    case "book":
      ordered = ordered
        .orderBy("book.title")
        .orderBy("annotation.bookUuid")
        .orderBy(sql`coalesce(${sql.ref("annotation.progression")}, 2)`)
        .orderBy("annotation.created")
      break
    case "modified":
      ordered = ordered.orderBy("annotation.modified", "desc")
      break
    default:
      ordered = ordered.orderBy("annotation.created", "desc")
  }

  const rows = await ordered
    .orderBy("annotation.uuid")
    .limit(options.limit)
    .offset(options.offset)
    .execute()

  const titles = new Map<string, string>(
    rows.map((row) => [row.uuid, row.bookTitle]),
  )
  const documents = await withAnchors(
    db,
    rows.map(({ bookTitle: _, ...row }) => row),
  )

  return {
    annotations: documents.map((doc) => ({
      ...doc,
      bookTitle: titles.get(doc.uuid) ?? "",
    })),
    total,
  }
}

/** Removes an annotation everywhere (used by the web page). */
export async function deleteAnnotation(
  userId: UUID,
  uuid: UUID,
  deviceName = "Web",
): Promise<boolean> {
  return await db.transaction().execute(async (tr) => {
    const existing = await tr
      .selectFrom("annotation")
      .select(["uuid", "deleted"])
      .where("uuid", "=", uuid)
      .where("userId", "=", userId)
      .executeTakeFirst()
    if (!existing) return false
    if (existing.deleted) return true

    const now = new Date()
    await tr
      .updateTable("annotation")
      .set({
        ...TOMBSTONE,
        deleted: now,
        modified: now,
        deviceName,
        revision: await nextRevision(tr),
        anchorStatus: "unanchored",
      })
      .where("uuid", "=", uuid)
      .execute()
    await tr
      .deleteFrom("annotationAnchor")
      .where("annotationUuid", "=", uuid)
      .execute()
    return true
  })
}

/** Annotations whose place in the book hasn't been checked yet. */
export async function getPendingAnnotations(limit = 200) {
  const rows = await db
    .selectFrom("annotation")
    .selectAll()
    .where("anchorStatus", "=", "pending")
    .where("deleted", "is", null)
    .orderBy("bookUuid")
    .orderBy("revision")
    .limit(limit)
    .execute()
  const anchors = await getAnchors(
    db,
    rows.map((row) => row.uuid),
  )
  return rows.map((row) => ({ row, anchors: anchors.get(row.uuid) ?? [] }))
}

export type ResolvedAnchor = {
  format: AnnotationFormat
  edge: "start" | "end"
  kind: string
  value: string
}

/**
 * Stores where the server found an annotation. The server's references
 * replace the device's for the same format, edge and kind; the device's
 * other references are kept. Gives the annotation a new revision so other
 * devices pick up the new locations, unless it changed in the meantime.
 */
export async function saveResolvedAnchors(
  uuid: UUID,
  expectedRevision: number,
  result: {
    status: Exclude<AnchorStatus, "pending">
    anchors: ResolvedAnchor[]
    prefix?: string | null
    suffix?: string | null
    progression?: number | null
    chapter?: string | null
  },
): Promise<boolean> {
  return await db.transaction().execute(async (tr) => {
    const current = await tr
      .selectFrom("annotation")
      .select(["revision", "prefix", "suffix", "progression", "chapter"])
      .where("uuid", "=", uuid)
      .executeTakeFirst()
    // Changed (or deleted) since we started looking; it'll be looked at again
    if (!current || current.revision !== expectedRevision) return false

    if (result.anchors.length) {
      const keys = new Set(
        result.anchors.map((a) => `${a.format}|${a.edge}|${a.kind}`),
      )
      const existing = await tr
        .selectFrom("annotationAnchor")
        .selectAll()
        .where("annotationUuid", "=", uuid)
        .execute()
      for (const anchor of existing) {
        if (
          anchor.source === "server" ||
          keys.has(`${anchor.format}|${anchor.edge}|${anchor.kind}`)
        ) {
          await tr
            .deleteFrom("annotationAnchor")
            .where("annotationUuid", "=", uuid)
            .where("format", "=", anchor.format)
            .where("edge", "=", anchor.edge)
            .where("kind", "=", anchor.kind)
            .execute()
        }
      }
      await tr
        .insertInto("annotationAnchor")
        .values(
          result.anchors.map((anchor) => ({
            annotationUuid: uuid,
            ...anchor,
            source: "server" as const,
          })),
        )
        .onConflict((oc) => oc.doNothing())
        .execute()
    }

    await tr
      .updateTable("annotation")
      .set({
        anchorStatus: result.status,
        // Only fill these in; never overwrite what a device sent
        prefix: current.prefix ?? result.prefix ?? null,
        suffix: current.suffix ?? result.suffix ?? null,
        progression: current.progression ?? result.progression ?? null,
        chapter: current.chapter ?? result.chapter ?? null,
        revision: await nextRevision(tr),
      })
      .where("uuid", "=", uuid)
      .execute()
    return true
  })
}

/** Every annotation of a user, for export. */
export async function getAnnotationsForExport(
  userId: UUID,
  bookUuid?: UUID | null,
) {
  const { annotations } = await listAnnotations(userId, {
    bookUuid: bookUuid ?? null,
    sort: "book",
    limit: 100_000,
    offset: 0,
  })
  return annotations
}

/** The books this user has live annotations in, for the web page's filter. */
export async function getAnnotatedBooks(userId: UUID) {
  const rows = await db
    .selectFrom("annotation")
    .innerJoin("book", "book.uuid", "annotation.bookUuid")
    .innerJoin("bookAccess", (join) =>
      join
        .onRef("bookAccess.bookUuid", "=", "annotation.bookUuid")
        .on("bookAccess.userId", "=", userId),
    )
    .select(["book.uuid as uuid", "book.title as title"])
    .select((eb) => eb.fn.countAll<number>().as("count"))
    .where("annotation.userId", "=", userId)
    .where("annotation.deleted", "is", null)
    .groupBy(["book.uuid", "book.title"])
    .orderBy("book.title")
    .execute()
  return rows
}
