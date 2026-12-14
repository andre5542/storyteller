"use client"

import { useState } from "react"

import { UploadDialog } from "@v3/_/components/files/UploadDialog"
import { type UppyFileType } from "@v3/_/components/files/useTusUpload"
import { Input } from "@v3/_/components/ui/input"
import { Label } from "@v3/_/components/ui/label"
import { useCommon } from "@v3/_/hooks/use-translation"

import { type AudiobookKind } from "@/database/audiobookVersions"
import { type BookWithRelations } from "@/database/books"
import { audioOnlyAccept, audioOnlyFileTypes } from "@/uploadFileTypes"

function endpointForBook(bookUuid: string) {
  const path = `/api/v2/books/${bookUuid}/audiobooks/upload`
  if (typeof window === "undefined") return path
  return new URL(path, window.location.origin).toString()
}

/**
 * Fork addition: upload audio files as a new audio version of a book, for
 * example a text to speech render next to a narrated recording. The main
 * audiobook and the read-aloud stay as they are.
 */
export function AddAudioVersionDialog({
  book,
  open,
  onOpenChange,
}: {
  book: BookWithRelations
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const c = useCommon()
  const [label, setLabel] = useState("")
  const [kind, setKind] = useState<AudiobookKind | "">("")

  function buildMeta(file: UppyFileType, batch: UppyFileType[]) {
    file.meta["label"] = label.trim()
    file.meta["kind"] = kind
    file.meta["totalAudioFiles"] = String(batch.length)
  }

  return (
    <UploadDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Add audio version"
      description={`Adds another recording of "${book.title}". The main audiobook and the read-aloud stay as they are.`}
      endpoint={endpointForBook(book.uuid)}
      restrictions={{
        maxNumberOfFiles: null,
        allowedFileTypes: audioOnlyFileTypes,
      }}
      accept={audioOnlyAccept}
      multiple
      hint="Audio files of one recording, for example an .m4b or a set of .mp3 tracks"
      buildMeta={buildMeta}
      showMetadataMode={false}
      onComplete={() => {
        setLabel("")
        setKind("")
      }}
      labels={{
        metadataBehavior: "",
        metadataMerge: "",
        metadataSkip: "",
        metadataOverwrite: "",
        failedFiles: (count) =>
          `${count} file${count === 1 ? "" : "s"} didn't upload. Try again to add the version.`,
        cancel: c.plain("actions.cancel"),
        upload: c.plain("actions.upload"),
        done: c.plain("actions.done"),
      }}
    >
      <div className="flex flex-col gap-1">
        <Label htmlFor="audio-version-label">Name (optional)</Label>
        <Input
          id="audio-version-label"
          placeholder="For example Kokoro or the narrator's name"
          maxLength={200}
          value={label}
          onChange={(event) => {
            setLabel(event.target.value)
          }}
        />
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="audio-version-kind">Kind</Label>
        <select
          id="audio-version-kind"
          className="border-input h-8 rounded-md border bg-transparent px-2 text-sm"
          value={kind}
          onChange={(event) => {
            setKind(event.target.value as AudiobookKind | "")
          }}
        >
          <option value="">Not set</option>
          <option value="narrated">Narrated</option>
          <option value="tts">Text to speech</option>
        </select>
      </div>
    </UploadDialog>
  )
}
