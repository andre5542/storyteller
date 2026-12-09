import { Pause, Play } from "lucide-react-native"
import { ActivityIndicator } from "react-native"

import { useColorTheme } from "@/hooks/useColorTheme"
import { Storyteller } from "@/modules/readium"
import { logger } from "@/logger"
import { useAppDispatch, useAppSelector } from "@/store/appState"
import {
  getCurrentlyPlayingBookUuid,
  getCurrentlyPlayingFormat,
  getIsAudioLoading,
  getIsPlaying,
} from "@/store/selectors/bookshelfSelectors"
import { bookshelfSlice } from "@/store/slices/bookshelfSlice"

import { Button, type ButtonProps } from "./ui/button"
import { Icon } from "./ui/icon"

type Props = {
  size?: number | undefined
  automaticRewind?: boolean
  buttonSize?: ButtonProps["size"]
}

export function PlayPause({
  size = 24,
  automaticRewind = true,
  buttonSize = "icon",
}: Props) {
  const isPlaying = useAppSelector(getIsPlaying)
  const isLoading = useAppSelector(getIsAudioLoading)
  const bookUuid = useAppSelector(getCurrentlyPlayingBookUuid)
  const format = useAppSelector(getCurrentlyPlayingFormat)
  const dispatch = useAppDispatch()
  const { foreground } = useColorTheme()

  if (isLoading) {
    return (
      <ActivityIndicator
        accessibilityLabel="Loading audio"
        accessibilityRole="progressbar"
        size={size}
      />
    )
  }

  return isPlaying ? (
    <Button
      accessibilityLabel="Pause"
      variant="ghost"
      size={buttonSize}
      onPress={() => {
        Storyteller.pause()
      }}
    >
      <Icon as={Pause} fill={foreground} size={size} />
    </Button>
  ) : (
    <Button
      accessibilityLabel="Play"
      variant="ghost"
      size={buttonSize}
      onPress={async () => {
        const played = await Storyteller.play(automaticRewind)
        if (played !== false || !bookUuid || !format) return

        // The playback session went away underneath the app (e.g. Android
        // Auto disconnected and the service stopped), so there was nothing
        // to play. Load the book again from its saved position and play.
        logger.info(
          `Play pressed with no playback session, reloading ${bookUuid}`,
        )
        dispatch(
          bookshelfSlice.actions.bookOpened({
            bookUuid,
            format,
            reloadAndPlay: true,
          }),
        )
      }}
    >
      <Icon
        as={Play}
        fill={foreground}
        className="bg-transparent"
        size={size}
      />
    </Button>
  )
}
