import * as DocumentPicker from "expo-document-picker"
import { useMemo, useState } from "react"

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
import {
  audiobookVersionLabel,
  chosenAudiobookVersion,
  serverAudiobooks,
} from "@/lib/audiobookVersions"
import { audioVersionUploadRequested } from "@/store/actions"
import { useAppDispatch, useAppSelector } from "@/store/appState"
import {
  useGetBookPreferencesQuery,
  useUpdateBookPreferenceMutation,
} from "@/store/localApi"
import {
  serverApi,
  useAlignBookMutation,
  useGetBookQuery,
  useMakeAudiobookVersionMainMutation,
} from "@/store/serverApi"
import { transferFeedbackSlice } from "@/store/slices/transferFeedbackSlice"
import type { UUID } from "@/uuid"

type Props = {
  bookUuid: UUID
  serverUuid: UUID | null
  audiobookDownloaded: boolean
  readaloudDownloaded: boolean
}

type Kind = "narrated" | "tts"

const KIND_OPTIONS: { value: Kind | "none"; label: string }[] = [
  { value: "none", label: "Kind not set" },
  { value: "narrated", label: "Narrated" },
  { value: "tts", label: "Text to speech" },
]

/**
 * Lets the reader choose which of the server's audio versions (for example
 * a narrated recording or a text to speech one) the app downloads, and add
 * another version from audio files on the phone. Shown only for servers
 * that list audio versions; with other servers the app downloads the main
 * audiobook exactly as before.
 */
export function AudioVersionPicker({
  bookUuid,
  serverUuid,
  audiobookDownloaded,
  readaloudDownloaded,
}: Props) {
  const dispatch = useAppDispatch()
  // Read the book fresh each time its page opens, so versions added on the
  // server since the library was loaded show up without a manual refresh
  const { data: freshBook } = useGetBookQuery(
    { serverUuid: serverUuid ?? ("" as UUID), bookUuid },
    { skip: !serverUuid, refetchOnMountOrArgChange: true },
  )
  const listedBook = useAppSelector((state) =>
    serverUuid
      ? serverApi.endpoints.listBooks
          .select({ serverUuid })(state)
          .data?.find((book) => book.uuid === bookUuid)
      : undefined,
  )
  const serverBook = freshBook ?? listedBook
  const audiobooks = useMemo(() => serverAudiobooks(serverBook), [serverBook])
  const isUploading = useAppSelector(
    (state) => state.transferFeedback.uploadProgress !== null,
  )

  const { data: preferences } = useGetBookPreferencesQuery({ uuid: bookUuid })
  const [updateBookPreference] = useUpdateBookPreferenceMutation()

  const [makeMain, { isLoading: isMakingMain }] =
    useMakeAudiobookVersionMainMutation()
  const [alignBook] = useAlignBookMutation()
  const [isConfirmingMain, setIsConfirmingMain] = useState(false)
  const [isAdding, setIsAdding] = useState(false)
  const [label, setLabel] = useState("")
  const [kind, setKind] = useState<Kind | "none">("none")

  const chosen = chosenAudiobookVersion(
    audiobooks,
    preferences?.audiobookVersion,
  )
  // No list: an older server, or a book without an audiobook on the server
  if (!chosen) return null

  const main = audiobooks.find((entry) => entry.primary)
  const target = chosen
  const chosenIsMain = chosen.primary
  const chosenName = audiobookVersionLabel(chosen, audiobooks.indexOf(chosen))

  async function confirmMakeMain(align: boolean) {
    if (!serverUuid || chosenIsMain) return
    setIsConfirmingMain(false)
    const { actions } = transferFeedbackSlice
    try {
      const result = await makeMain({
        serverUuid,
        bookUuid,
        audiobookUuid: target.uuid,
      }).unwrap()
      // The chosen version is the main one now, which needs no saved choice
      updateBookPreference({ bookUuid, name: "audiobookVersion", value: null })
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
      const readaloudNote =
        readaloudDownloaded && result.readaloud !== "none"
          ? " The read-aloud on this phone is the old one until you remove it and download it again."
          : ""
      dispatch(
        actions.bookTransferNoticed(
          `${chosenName} is the main audiobook now.${alignNote}${readaloudNote}`,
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
              if (!option) return
              const entry = audiobooks.find((a) => a.uuid === option.value)
              updateBookPreference({
                bookUuid,
                name: "audiobookVersion",
                // The main audiobook is the default, so it needs no saved choice
                value: !entry || entry.primary ? null : entry.uuid,
              })
            }}
          >
            <SelectTrigger accessibilityLabel="Audio version">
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
          {audiobookDownloaded && (
            <Text className="text-muted-foreground text-xs">
              The version you pick applies to the next download. To switch the
              one on this phone, remove the audiobook and download it again.
            </Text>
          )}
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
