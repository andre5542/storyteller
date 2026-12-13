import { useMemo } from "react"

import { Stack } from "@/components/ui/Stack"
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
import { useAppSelector } from "@/store/appState"
import {
  useGetBookPreferencesQuery,
  useUpdateBookPreferenceMutation,
} from "@/store/localApi"
import { serverApi } from "@/store/serverApi"
import type { UUID } from "@/uuid"

type Props = {
  bookUuid: UUID
  serverUuid: UUID | null
  audiobookDownloaded: boolean
}

/**
 * Lets the reader choose which of the server's audio versions (for example
 * a narrated recording or a text to speech one) the app downloads. Shown
 * only when the server lists more than one; otherwise the app downloads the
 * main audiobook exactly as before.
 */
export function AudioVersionPicker({
  bookUuid,
  serverUuid,
  audiobookDownloaded,
}: Props) {
  const serverBook = useAppSelector((state) =>
    serverUuid
      ? serverApi.endpoints.listBooks
          .select({ serverUuid })(state)
          .data?.find((book) => book.uuid === bookUuid)
      : undefined,
  )
  const audiobooks = useMemo(() => serverAudiobooks(serverBook), [serverBook])

  const { data: preferences } = useGetBookPreferencesQuery({ uuid: bookUuid })
  const [updateBookPreference] = useUpdateBookPreferenceMutation()

  const chosen = chosenAudiobookVersion(
    audiobooks,
    preferences?.audiobookVersion,
  )
  if (audiobooks.length < 2 || !chosen) return null

  return (
    <Stack className="mb-4 gap-1 self-stretch">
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
          The version you pick applies to the next download. To switch the one
          on this phone, remove the audiobook and download it again.
        </Text>
      )}
    </Stack>
  )
}
