import * as DocumentPicker from "expo-document-picker"
import { useState } from "react"

import { Stack } from "@/components/ui/Stack"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Text } from "@/components/ui/text"
import { useSelectedVoice } from "@/hooks/useSelectedVoice"
import { audiobookVersionLabel } from "@/lib/audiobookVersions"
import { logger } from "@/logger"
import { audioVersionUploadRequested } from "@/store/actions"
import { useAppDispatch, useAppSelector } from "@/store/appState"
import { useSwitchAudioVoiceMutation } from "@/store/localApi"
import {
  serverApi,
  useAlignBookMutation,
  useMakeAudiobookVersionMainMutation,
} from "@/store/serverApi"
import { bookshelfSlice } from "@/store/slices/bookshelfSlice"
import { transferFeedbackSlice } from "@/store/slices/transferFeedbackSlice"
import { isVoiceDownloadBusy } from "@/store/voiceDownloads"
import type { UUID } from "@/uuid"

type Props = {
  bookUuid: UUID
  serverUuid: UUID | null
}

type Kind = "narrated" | "tts"

const KIND_OPTIONS: { value: Kind | "none"; label: string }[] = [
  { value: "none", label: "Kind not set" },
  { value: "narrated", label: "Narrated" },
  { value: "tts", label: "Text to speech" },
]

/**
 * Lets the reader pick which of the server's audio versions (for example a
 * narrated recording or a text to speech one) this phone plays, and add
 * another version from audio files on the phone. Each version keeps its own
 * audiobook and read-aloud downloads: Download and Remove act on the picked
 * version, and picking another one puts its downloads back without
 * downloading again. Shown only for servers that list audio versions; with
 * other servers the app downloads the main audiobook exactly as before.
 */
export function AudioVersionPicker({ bookUuid, serverUuid }: Props) {
  const dispatch = useAppDispatch()
  const { audiobooks, selected: chosen } = useSelectedVoice(
    bookUuid,
    serverUuid,
  )
  const isUploading = useAppSelector(
    (state) => state.transferFeedback.uploadProgress !== null,
  )
  const isPlayingThisBook = useAppSelector(
    (state) => state.bookshelf.currentlyPlayingBookUuid === bookUuid,
  )
  const [switchAudioVoice, { isLoading: isSwitching }] =
    useSwitchAudioVoiceMutation()

  const [makeMain, { isLoading: isMakingMain }] =
    useMakeAudiobookVersionMainMutation()
  const [alignBook] = useAlignBookMutation()
  const [isConfirmingMain, setIsConfirmingMain] = useState(false)
  const [isAdding, setIsAdding] = useState(false)
  const [label, setLabel] = useState("")
  const [kind, setKind] = useState<Kind | "none">("none")

  // No list: an older server, or a book without an audiobook on the server
  if (!chosen) return null

  const main = audiobooks.find((entry) => entry.primary)
  const target = chosen
  const chosenIsMain = chosen.primary
  const chosenName = audiobookVersionLabel(chosen, audiobooks.indexOf(chosen))

  async function pickVoice(uuid: string) {
    const entry = audiobooks.find((a) => a.uuid === uuid)
    if (!entry || entry.uuid === chosen?.uuid) return
    const { actions } = transferFeedbackSlice
    if (await isVoiceDownloadBusy(bookUuid)) {
      dispatch(
        actions.bookTransferFailed(
          "Wait for this book's download to finish, or cancel it, before picking another audio version.",
        ),
      )
      return
    }
    // The player holds the files of the version in use, which are about to
    // move, so it stops first
    if (isPlayingThisBook) {
      dispatch(bookshelfSlice.actions.miniPlayerWidgetSwiped())
    }
    try {
      await switchAudioVoice({ bookUuid, target: entry, audiobooks }).unwrap()
    } catch (error) {
      logger.error(`Couldn't switch the audio version of ${bookUuid}`)
      logger.error(error)
      dispatch(
        actions.bookTransferFailed(
          "Couldn't switch the audio version on this phone.",
        ),
      )
    }
  }

  async function confirmMakeMain(align: boolean) {
    if (!serverUuid || chosenIsMain) return
    setIsConfirmingMain(false)
    const { actions } = transferFeedbackSlice
    try {
      // Note which version each download on this phone holds while the
      // server still lists them as they are; the swap changes their uuids
      await switchAudioVoice({ bookUuid, target, audiobooks }).unwrap()
      const result = await makeMain({
        serverUuid,
        bookUuid,
        audiobookUuid: target.uuid,
      }).unwrap()
      // The chosen version is the main one now, which needs no saved choice;
      // its downloads stay in use and the others stay kept
      const newMain = result.audiobooks?.find((entry) => entry.primary)
      if (newMain && result.audiobooks) {
        await switchAudioVoice({
          bookUuid,
          target: newMain,
          audiobooks: result.audiobooks,
        }).unwrap()
      }
      let alignNote = ""
      if (align) {
        try {
          await alignBook({ serverUuid, bookUuid }).unwrap()
          alignNote = " The server is aligning its read-aloud now."
        } catch {
          alignNote =
            " The server didn't start aligning its read-aloud; you can start it from the web page."
        }
      }
      dispatch(
        actions.bookTransferNoticed(
          `${chosenName} is the main audiobook now.${alignNote}`,
        ),
      )
    } catch (error) {
      const status = (error as { status?: unknown }).status
      const message = (error as { data?: { message?: string } }).data?.message
      dispatch(
        actions.bookTransferFailed(
          status === 404 && !message
            ? "Couldn't change the main audiobook: the server doesn't support it yet. Updating the server fixes this."
            : `Couldn't change the main audiobook${message ? `: ${message}` : "."}`,
        ),
      )
    }
    dispatch(
      serverApi.endpoints.getBook.initiate(
        { serverUuid, bookUuid },
        { subscribe: false, forceRefetch: true },
      ),
    )
  }

  async function pickAndUpload() {
    const result = await DocumentPicker.getDocumentAsync({
      type: "audio/*",
      multiple: true,
      copyToCacheDirectory: true,
    })
    if (result.canceled || result.assets.length === 0) return
    setIsAdding(false)
    dispatch(
      audioVersionUploadRequested({
        bookUuid,
        files: result.assets.map((asset) => ({
          uri: asset.uri,
          name: asset.name,
        })),
        label: label.trim() || null,
        kind: kind === "none" ? null : kind,
      }),
    )
    setLabel("")
    setKind("none")
  }

  const kindLabel =
    KIND_OPTIONS.find((option) => option.value === kind)?.label ?? ""

  return (
    <Stack className="mb-4 gap-1 self-stretch">
      {audiobooks.length > 1 && (
        <>
          <Text className="text-sm font-semibold">Audio version</Text>
          <Select
            value={{
              value: chosen.uuid,
              label: audiobookVersionLabel(chosen, audiobooks.indexOf(chosen)),
            }}
            onValueChange={(option) => {
              if (!option || isSwitching) return
              void pickVoice(option.value)
            }}
          >
            <SelectTrigger
              accessibilityLabel="Audio version"
              disabled={isSwitching}
            >
              <SelectValue placeholder="" />
            </SelectTrigger>
            {audiobooks.map((entry, index) => (
              <SelectItem
                key={entry.uuid}
                label={audiobookVersionLabel(entry, index)}
                value={entry.uuid}
              />
            ))}
          </Select>
          <Text className="text-muted-foreground text-xs">
            {isSwitching
              ? "Switching the downloads on this phone…"
              : "Download and Remove act on the version picked here, and each version keeps its own downloads on this phone. Your place carries over when you switch."}
          </Text>
          {!chosenIsMain && (
            <Button
              variant="outline"
              className="self-start"
              accessibilityLabel={`Make ${chosenName} the main audiobook`}
              disabled={isMakingMain}
              onPress={() => {
                setIsConfirmingMain(true)
              }}
            >
              <Text>{isMakingMain ? "Changing…" : "Make main"}</Text>
            </Button>
          )}
        </>
      )}
      <Button
        variant="outline"
        className="border-primary dark:border-primary self-start"
        accessibilityLabel="Add audio version"
        disabled={isUploading}
        onPress={() => {
          setIsAdding(true)
        }}
      >
        <Text className="text-primary">
          {isUploading ? "Uploading…" : "Add audio version"}
        </Text>
      </Button>

      <AlertDialog open={isConfirmingMain} onOpenChange={setIsConfirmingMain}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Make {chosenName} the main audiobook?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {`Older apps, OPDS and the read-aloud use the main audiobook. ${
                main ? audiobookVersionLabel(main, 0) : "The current one"
              } stays on the server as an audio version. ${
                chosen.aligned
                  ? "Its read-aloud comes back with it."
                  : "It has no read-aloud yet, so the book has none until the server aligns it. Aligning takes about as long as the book's first alignment."
              }`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              <Text>Cancel</Text>
            </AlertDialogCancel>
            {!chosen.aligned && (
              <AlertDialogAction
                onPress={() => {
                  void confirmMakeMain(true)
                }}
              >
                <Text>Make main and align</Text>
              </AlertDialogAction>
            )}
            <AlertDialogAction
              onPress={() => {
                void confirmMakeMain(false)
              }}
            >
              <Text>Make main</Text>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={isAdding} onOpenChange={setIsAdding}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Add audio version</AlertDialogTitle>
            <AlertDialogDescription>
              Upload another recording of this book from this phone, for example
              a text to speech version. The main audiobook stays as it is.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Stack className="gap-2">
            <Input
              accessibilityLabel="Name of the audio version"
              placeholder="Name (optional)"
              maxLength={200}
              value={label}
              onChangeText={setLabel}
            />
            <Select
              value={{ value: kind, label: kindLabel }}
              onValueChange={(option) => {
                setKind((option?.value ?? "none") as Kind | "none")
              }}
            >
              <SelectTrigger accessibilityLabel={`Kind, ${kindLabel}`}>
                <SelectValue placeholder="" />
              </SelectTrigger>
              {KIND_OPTIONS.map((option) => (
                <SelectItem
                  key={option.value}
                  label={option.label}
                  value={option.value}
                />
              ))}
            </Select>
          </Stack>
          <AlertDialogFooter>
            <AlertDialogCancel>
              <Text>Cancel</Text>
            </AlertDialogCancel>
            <Button
              accessibilityLabel="Choose audio files"
              onPress={() => {
                void pickAndUpload()
              }}
            >
              <Text>Choose audio files</Text>
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Stack>
  )
}
