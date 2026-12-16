// Fork addition: turns a user's highlights, notes and bookmarks into files
// they can keep elsewhere (Markdown for reading, CSV for spreadsheets).

import { type AnnotationDocument } from "@/schemas/v3/annotations.ts"

export type ExportableAnnotation = Pick<
  AnnotationDocument,
  | "uuid"
  | "book"
  | "kind"
  | "chapter"
  | "quote"
  | "note"
  | "color"
  | "created"
  | "progression"
  | "device"
> & { bookTitle: string }

function day(iso: string) {
  return iso.slice(0, 10)
}

function quoteBlock(text: string) {
  return text
    .trim()
    .split(/\r?\n/)
    .map((line) => (line.trim() ? `> ${line.trim()}` : ">"))
    .join("\n")
}

function sortForReading(annotations: ExportableAnnotation[]) {
  return annotations.toSorted(
    (a, b) =>
      a.bookTitle.localeCompare(b.bookTitle) ||
      a.book.localeCompare(b.book) ||
      (a.progression ?? 2) - (b.progression ?? 2) ||
      a.created.localeCompare(b.created),
  )
}

export function annotationsToMarkdown(
  annotations: ExportableAnnotation[],
): string {
  const lines: string[] = []
  let book: string | null = null
  let chapter: string | null | undefined = undefined

  for (const annotation of sortForReading(annotations)) {
    if (annotation.book !== book) {
      lines.push(`# ${annotation.bookTitle}`, "")
      book = annotation.book
      chapter = undefined
    }
    if (annotation.chapter !== chapter && annotation.chapter) {
      lines.push(`## ${annotation.chapter}`, "")
    }
    chapter = annotation.chapter

    if (annotation.quote) {
      lines.push(quoteBlock(annotation.quote), "")
    } else if (annotation.kind === "bookmark") {
      const where =
        annotation.progression == null
          ? ""
          : ` at ${Math.round(annotation.progression * 100)}%`
      lines.push(`Bookmark${where}`, "")
    }
    if (annotation.note?.trim()) {
      lines.push(annotation.note.trim(), "")
    }
    lines.push(`*${day(annotation.created)} · ${annotation.device.name}*`, "")
  }

  return lines.join("\n").trimEnd() + "\n"
}

function csvCell(value: string | number | null) {
  if (value === null) return ""
  const text = String(value)
  // Cells starting with these are run as formulas by spreadsheets
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}

export function annotationsToCsv(annotations: ExportableAnnotation[]): string {
  const header = [
    "book",
    "chapter",
    "kind",
    "quote",
    "note",
    "color",
    "progression",
    "created",
    "device",
    "id",
  ]
  const rows = sortForReading(annotations).map((annotation) => [
    annotation.bookTitle,
    annotation.chapter,
    annotation.kind,
    annotation.quote,
    annotation.note,
    annotation.color,
    annotation.progression == null
      ? null
      : Math.round(annotation.progression * 10000) / 10000,
    annotation.created,
    annotation.device.name,
    annotation.uuid,
  ])
  return [header, ...rows]
    .map((row) => row.map((cell) => csvCell(cell)).join(","))
    .join("\r\n")
    .concat("\r\n")
}
