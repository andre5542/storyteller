"use client"

import { useState } from "react"
import { toast } from "sonner"

import { Button } from "@storyteller/web-ui/button"
import { Checkbox } from "@storyteller/web-ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@storyteller/web-ui/dialog"

import { type AudiobookListEntry } from "@/database/audiobookVersions"
import { type BookWithRelations } from "@/database/books"
import { usePermission } from "@/hooks/usePermission"
import {
  useMakeAudiobookVersionMainMutation,
  useProcessBookMutation,
} from "@/store/api"

type Props = {
  book: BookWithRelations
  target: { entry: AudiobookListEntry; name: string } | null
  mainName: string
  onOpenChange: (open: boolean) => void
}

/**
 * Fork addition: confirms making an audio version the main audiobook, and
 * offers to align the read-aloud to it when it has never been aligned.
 */
export function MakeMainAudioVersionDialog({
  book,
  target,
  mainName,
  onOpenChange,
}: Props) {
  const canProcess = usePermission("bookProcess")
  const [makeMain, { isLoading }] = useMakeAudiobookVersionMainMutation()
  const [processBook] = useProcessBookMutation()
  const [align, setAlign] = useState(true)

  const mainAligned = book.readaloud?.status === "ALIGNED"
  const canAlign =
    !!target && !target.entry.aligned && !!book.ebook && canProcess

  async function confirm() {
    if (!target) return
    try {
      const result = await makeMain({
        bookUuid: book.uuid,
        audiobookUuid: target.entry.uuid,
      }).unwrap()
      if (canAlign && align) {
        await processBook({ uuid: book.uuid, restart: "full" }).unwrap()
        toast.success(`${target.name} is the main audiobook`, {
          description: "The read-aloud is being aligned to it.",
        })
      } else {
        toast.success(`${target.name} is the main audiobook`, {
          ...(result.readaloud === "restored" && {
            description: "Its read-aloud is back too.",
          }),
        })
      }
      onOpenChange(false)
    } catch (error) {
      toast.error("Couldn't change the main audiobook", {
        description: (error as { data?: { message?: string } }).data?.message,
      })
    }
  }

  return (
    <Dialog open={target !== null} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Make {target?.name ?? "this version"} the main audiobook?
          </DialogTitle>
          <DialogDescription>
            Apps that don&apos;t know about versions, OPDS and the read-aloud
            use the main audiobook. {mainName} stays here as an audio version.
          </DialogDescription>
        </DialogHeader>

        <div className="text-muted-foreground flex flex-col gap-3 text-sm">
          {target?.entry.aligned ? (
            <p>
              Its read-aloud comes back with it
              {mainAligned
                ? `, and the current read-aloud is kept with ${mainName}.`
                : "."}
            </p>
          ) : (
            <p>
              It has no read-aloud yet.
              {mainAligned &&
                ` The current read-aloud is kept with ${mainName} and comes back if you make it the main audiobook again.`}
            </p>
          )}
          {canAlign && (
            <label className="text-foreground flex items-start gap-2">
              <Checkbox
                checked={align}
                onCheckedChange={(checked) => {
                  setAlign(checked)
                }}
                className="mt-0.5"
              />
              <span>
                Align the read-aloud to it now. This takes about as long as the
                book&apos;s first alignment.
              </span>
            </label>
          )}
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => {
              onOpenChange(false)
            }}
            disabled={isLoading}
          >
            Cancel
          </Button>
          <Button
            onClick={() => {
              void confirm()
            }}
            disabled={isLoading}
          >
            {isLoading ? "..." : "Make main"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
