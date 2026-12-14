"use client"

import { useState } from "react"
import { toast } from "sonner"

import { Badge } from "@v3/_/components/ui/badge"
import { Button } from "@v3/_/components/ui/button"
import { Input } from "@v3/_/components/ui/input"

import { AddAudioVersionDialog } from "@/app/(v3)/v3/_/components/books/BookDetails/AddAudioVersionDialog"
import { MakeMainAudioVersionDialog } from "@/app/(v3)/v3/_/components/books/BookDetails/MakeMainAudioVersionDialog"
import { ConfirmDialog } from "@/app/(v3)/v3/_/components/ui/confirm-dialog"
import { TooltipButton } from "@/app/(v3)/v3/_/components/ui/tooltip-button"
import {
  type AudiobookKind,
  type AudiobookListEntry,
} from "@/database/audiobookVersions"
import { type BookWithRelations } from "@/database/books"
import { formatTimeHuman } from "@/formatTime"
import { usePermission } from "@/hooks/usePermission"
import * as icon from "@/icons"
import {
  useDeleteAudiobookVersionMutation,
  useUpdateAudiobookVersionMutation,
} from "@/store/api"
import { getDownloadUrl } from "@/store/urls"
import { formatFileSize } from "@/utils/formatFileSize"

const KIND_OPTIONS: { value: AudiobookKind | ""; label: string }[] = [
  { value: "", label: "Kind not set" },
  { value: "narrated", label: "Narrated" },
  { value: "tts", label: "Text to speech" },
]

function versionName(entry: AudiobookListEntry, index: number) {
  return entry.label ?? (entry.primary ? "Main audiobook" : `Version ${index}`)
}

/**
 * Fork addition: the book's audio versions, main audiobook first, and a way
 * to upload another one. The list shows once a book has more than one, for
 * example a text-to-speech audiobook next to a narrated one.
 */
export function AudiobookVersionsList({ book }: { book: BookWithRelations }) {
  const canEdit = usePermission("bookUpdate")
  const canDownload = usePermission("bookDownload")
  const [updateVersion] = useUpdateAudiobookVersionMutation()
  const [deleteVersion, { isLoading: isDeleting }] =
    useDeleteAudiobookVersionMutation()
  const [removeTarget, setRemoveTarget] = useState<{
    entry: AudiobookListEntry
    name: string
  } | null>(null)
  const [isAdding, setIsAdding] = useState(false)
  const [mainTarget, setMainTarget] = useState<{
    entry: AudiobookListEntry
    name: string
  } | null>(null)

  if (!book.audiobook) return null

  const addButton = canEdit && (
    <>
      <Button
        variant="outline"
        size="sm"
        className="self-start"
        onClick={() => {
          setIsAdding(true)
        }}
      >
        Add audio version
      </Button>
      <AddAudioVersionDialog
        book={book}
        open={isAdding}
        onOpenChange={setIsAdding}
      />
    </>
  )

  if (book.audiobooks.length < 2) {
    return addButton ? (
      <div className="flex flex-col gap-2 border-l pl-3 text-xs">
        {addButton}
      </div>
    ) : null
  }

  const main = book.audiobooks.at(0)
  const mainName = main ? versionName(main, 0) : "The main audiobook"

  async function save(
    entry: AudiobookListEntry,
    update: { label?: string | null; kind?: AudiobookKind | null },
  ) {
    try {
      await updateVersion({
        bookUuid: book.uuid,
        audiobookUuid: entry.uuid,
        ...update,
      }).unwrap()
    } catch (error) {
      toast.error("Couldn't save the audio version", {
        description: (error as { data?: { message?: string } }).data?.message,
      })
    }
  }

  return (
    <div className="flex flex-col gap-2 border-l pl-3 text-xs">
      <span className="text-muted-foreground font-sans">Audio versions</span>

      {book.audiobooks.map((entry, index) => {
        const name = versionName(entry, index)
        return (
          <div key={entry.uuid} className="flex flex-col gap-1">
            <div className="flex items-center gap-1">
              {canEdit ? (
                <Input
                  key={`${entry.uuid}-${entry.label ?? ""}`}
                  defaultValue={entry.label ?? ""}
                  placeholder={versionName({ ...entry, label: null }, index)}
                  aria-label={`Label for ${name}`}
                  className="h-6 min-w-0 flex-1 text-xs"
                  maxLength={200}
                  onBlur={(event) => {
                    const label = event.currentTarget.value.trim() || null
                    if (label !== entry.label) void save(entry, { label })
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") event.currentTarget.blur()
                  }}
                />
              ) : (
                <span className="min-w-0 flex-1 truncate">{name}</span>
              )}

              {entry.primary && (
                <Badge variant="outline" className="h-4 px-1 text-xs">
                  Main
                </Badge>
              )}

              {canDownload && (
                <TooltipButton
                  variant="ghost"
                  size="icon-sm"
                  nativeButton={false}
                  tooltip="Download"
                  className="text-muted-foreground font-thin"
                  aria-label={`Download ${name}`}
                  render={
                    <a
                      href={getDownloadUrl(book.uuid, "audiobook", entry.uuid)}
                      download
                    >
                      <icon.Download className="h-3.5 w-3.5 stroke-[1.5]" />
                    </a>
                  }
                />
              )}

              {canEdit && !entry.primary && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-6 px-2 text-xs"
                  aria-label={`Make ${name} the main audiobook`}
                  onClick={() => {
                    setMainTarget({ entry, name })
                  }}
                >
                  Make main
                </Button>
              )}

              {canEdit && !entry.primary && (
                <TooltipButton
                  variant="ghost"
                  size="icon-sm"
                  tooltip="Delete this version"
                  className="text-muted-foreground font-thin"
                  aria-label={`Delete ${name}`}
                  onClick={() => {
                    setRemoveTarget({ entry, name })
                  }}
                >
                  <icon.Trash className="h-3.5 w-3.5 stroke-[1.5]" />
                </TooltipButton>
              )}
            </div>

            <div className="text-muted-foreground flex items-center gap-2">
              {canEdit ? (
                <select
                  value={entry.kind ?? ""}
                  aria-label={`Kind of ${name}`}
                  className="bg-transparent text-xs"
                  onChange={(event) => {
                    const kind = (event.currentTarget.value ||
                      null) as AudiobookKind | null
                    void save(entry, { kind })
                  }}
                >
                  {KIND_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              ) : (
                entry.kind && (
                  <span>
                    {entry.kind === "tts" ? "Text to speech" : "Narrated"}
                  </span>
                )
              )}
              {entry.duration != null && (
                <span>{formatTimeHuman(entry.duration)}</span>
              )}
              {entry.fileSize != null && (
                <span>{formatFileSize(entry.fileSize)}</span>
              )}
              {!entry.primary && entry.aligned && <span>Has read-aloud</span>}
            </div>
          </div>
        )
      })}

      {addButton}

      <span className="text-muted-foreground">
        Apps that don&apos;t know about versions, the read-aloud and OPDS use
        the main audiobook. Each version keeps the read-aloud aligned to it.
      </span>

      <MakeMainAudioVersionDialog
        book={book}
        target={mainTarget}
        mainName={mainName}
        onOpenChange={(next) => {
          if (!next) setMainTarget(null)
        }}
      />

      <ConfirmDialog
        open={removeTarget !== null}
        onOpenChange={(next) => {
          if (!next) setRemoveTarget(null)
        }}
        title={`Delete ${removeTarget?.name ?? "audio version"}`}
        description="This audio version and its files are deleted from the library."
        onConfirm={async () => {
          if (!removeTarget) return
          try {
            await deleteVersion({
              bookUuid: book.uuid,
              audiobookUuid: removeTarget.entry.uuid,
            }).unwrap()
          } catch (error) {
            toast.error("Couldn't delete the audio version", {
              description: (error as { data?: { message?: string } }).data
                ?.message,
            })
          }
        }}
        isLoading={isDeleting}
        confirmLabel="Delete"
        cancelLabel="Cancel"
        variant="destructive"
      />
    </div>
  )
}
