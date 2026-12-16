import { z } from "zod"

import { uuidv4 } from "@/schemas/uuid.ts"
import {
  DeviceObjectSchema,
  UriReferenceSchema,
} from "@/schemas/v3/progress.ts"
import { type UUID } from "@/uuid.ts"

// Fork addition: the annotation sync API (highlights, notes, bookmarks).
// See docs/annotation-sync.md for the protocol.

/** Bumped when the annotation API changes in a way devices must notice */
export const ANNOTATION_API_VERSION = 1

export const ANNOTATION_KINDS = ["highlight", "note", "bookmark"] as const
export type AnnotationKind = (typeof ANNOTATION_KINDS)[number]

export const ANNOTATION_FORMATS = ["ebook", "readaloud"] as const
export type AnnotationFormat = (typeof ANNOTATION_FORMATS)[number]

export const ANCHOR_STATUSES = [
  "pending",
  "exact",
  "relocated",
  "unanchored",
] as const
export type AnchorStatus = (typeof ANCHOR_STATUSES)[number]

export const MAX_QUOTE_LENGTH = 8000
export const MAX_NOTE_LENGTH = 20000
export const MAX_CONTEXT_LENGTH = 200
export const MAX_BATCH_SIZE = 200

const AnnotationIdSchema = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    "Must be a UUID",
  )
  .transform((value) => value.toLowerCase() as UUID)

const ReferenceListSchema = z.array(UriReferenceSchema).max(8)

export const AnnotationReferencesSchema = z.object({
  start: ReferenceListSchema.nonempty(),
  end: ReferenceListSchema.optional(),
})

/**
 * Where an annotation starts, the way Readium-based readers (the app) find
 * a place: the chapter's path and the fraction of its text before the point.
 */
export const ReadiumPositionSchema = z.object({
  href: z.string().min(1).max(1000),
  progression: z.number().min(0).max(1).nullish(),
  cssSelector: z.string().max(1000).nullish(),
})

export type ReadiumPosition = {
  href: string
  progression: number | null
  cssSelector: string | null
}

const OptionalText = (max: number) =>
  z
    .string()
    .max(max)
    .nullish()
    .transform((value) => (value === "" ? null : (value ?? null)))

/**
 * What a device sends for one annotation. A device keeps the uuid it made
 * for the annotation forever, and sends the whole annotation each time it
 * changes. Sending `deleted` removes it everywhere; once deleted, an
 * annotation stays deleted even if an older edit arrives later.
 */
export const AnnotationInputSchema = z
  .object({
    uuid: AnnotationIdSchema,
    book: uuidv4,
    kind: z.enum(ANNOTATION_KINDS),
    format: z.enum(ANNOTATION_FORMATS).default("ebook"),
    created: z.iso.datetime({ offset: true }),
    modified: z.iso.datetime({ offset: true }),
    deleted: z.iso.datetime({ offset: true }).nullish(),
    device: DeviceObjectSchema,
    progression: z.number().min(0).max(1).nullish(),
    chapter: OptionalText(500),
    quote: OptionalText(MAX_QUOTE_LENGTH),
    prefix: OptionalText(MAX_CONTEXT_LENGTH),
    suffix: OptionalText(MAX_CONTEXT_LENGTH),
    note: OptionalText(MAX_NOTE_LENGTH),
    color: OptionalText(40),
    style: OptionalText(40),
    references: AnnotationReferencesSchema.nullish(),
    readium: ReadiumPositionSchema.nullish(),
  })
  .superRefine((value, ctx) => {
    if (value.deleted) return
    if (value.kind === "highlight" && !value.quote) {
      ctx.addIssue({
        code: "custom",
        path: ["quote"],
        message: "A highlight needs the highlighted text.",
      })
    }
    if (value.kind === "note" && !value.note && !value.quote) {
      ctx.addIssue({
        code: "custom",
        path: ["note"],
        message: "A note needs note text or highlighted text.",
      })
    }
    if (
      !value.references &&
      !value.readium &&
      !value.quote &&
      value.progression == null
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["references"],
        message:
          "An annotation needs references, highlighted text or a progression so it can be placed.",
      })
    }
  })

export type AnnotationInput = z.infer<typeof AnnotationInputSchema>

export const AnnotationBatchSchema = z.object({
  annotations: z.array(z.unknown()).max(MAX_BATCH_SIZE),
})

export type AnnotationLocation = {
  start: string[]
  end: string[]
}

/** What the server sends back for one annotation. */
export type AnnotationDocument = {
  uuid: string
  book: string
  kind: AnnotationKind
  format: AnnotationFormat
  created: string
  modified: string
  deleted: string | null
  device: { id: string; name: string }
  progression: number | null
  chapter: string | null
  quote: string | null
  prefix: string | null
  suffix: string | null
  note: string | null
  color: string | null
  style: string | null
  anchor: AnchorStatus
  locations: Partial<Record<AnnotationFormat, AnnotationLocation>>
  /** Where it starts in each copy, for Readium-based readers */
  readium: Partial<Record<AnnotationFormat, ReadiumPosition>>
  revision: number
}

export type AnnotationUpsertStatus =
  | "created"
  | "updated"
  | "unchanged"
  | "deleted"
  | "rejected"

export type AnnotationUpsertResult = {
  uuid: string | null
  status: AnnotationUpsertStatus
  error?: string
  annotation?: AnnotationDocument
}
