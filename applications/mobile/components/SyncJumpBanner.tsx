import { Undo2Icon, X } from "lucide-react-native"
import { useEffect, useState } from "react"
import { View } from "react-native"

import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { Text } from "@/components/ui/text"
import { cn } from "@/lib/utils"
import {
  clearReturnPosition,
  returnToPreviousPosition,
  seekReturnDismissed,
  seekReturnPressed,
} from "@/store/actions"
import { useAppDispatch, useAppSelector } from "@/store/appState"
import {
  formatPercent,
  totalProgressionOf,
} from "@/store/positionHistoryFormat"
import { SEEK_RETURN_MS } from "@/store/seekReturn"
import {
  formatTime,
  getCurrentTrackIndex,
  getCurrentlyPlayingFormat,
  getPlaybackRate,
  getReturnToPosition,
  getSeekReturn,
  getTracks,
} from "@/store/selectors/bookshelfSelectors"
import { type UUID } from "@/uuid"

/**
 * How long the banner stays on screen. The way back stays in the
 * Contents sheet ("Back to previous position") after the banner hides.
 */
export const SYNC_JUMP_BANNER_MS = 60_000

/** No seek for this long means the finger has left the slider. */
const SEEK_SETTLED_MS = 700

/**
 * "Take me back": shown after a server position moved this book, so the
 * person can undo the jump in one tap. Otherwise the way back from a slider
 * or chapter button, if there is one.
 */
export function SyncJumpBanner({
  bookUuid,
  className,
}: {
  bookUuid: UUID
  className?: string
}) {
  const dispatch = useAppDispatch()
  const returnPosition = useAppSelector((state) =>
    getReturnToPosition(state, bookUuid),
  )
  const format = useAppSelector(getCurrentlyPlayingFormat)
  const jumpAt =
    returnPosition?.source === "sync" ? (returnPosition.at ?? 0) : null
  const [hiddenFor, setHiddenFor] = useState<number | null>(null)

  // Counted from when the banner shows, so a jump made while the book was
  // closed is still offered when it opens
  useEffect(() => {
    if (jumpAt === null) return
    const id = setTimeout(() => {
      setHiddenFor(jumpAt)
    }, SYNC_JUMP_BANNER_MS)
    return () => {
      clearTimeout(id)
    }
  }, [jumpAt])

  if (!returnPosition || jumpAt === null || hiddenFor === jumpAt) {
    return <SeekReturnBanner bookUuid={bookUuid} className={className} />
  }

  const back = formatPercent(totalProgressionOf(returnPosition.locator))

  return (
    <BackBanner
      className={className}
      message="Moved to the server position."
      label={`Take me back (${back})`}
      accessibilityLabel={`Take me back to ${back}`}
      dismissLabel="Dismiss take me back"
      onBack={() => {
        if (!format) return
        dispatch(
          returnToPreviousPosition({ bookUuid, format, timestamp: Date.now() }),
        )
      }}
      onDismiss={() => {
        dispatch(clearReturnPosition({ bookUuid }))
      }}
    />
  )
}

/**
 * "Back to 3:12:40": shown for a minute after the slider or a chapter button
 * moved the audio far, in case that was an accident.
 */
export function SeekReturnBanner({
  bookUuid,
  className,
}: {
  bookUuid: UUID
  className?: string | undefined
}) {
  const dispatch = useAppDispatch()
  const seekReturn = useAppSelector((state) => getSeekReturn(state, bookUuid))
  const rate = useAppSelector(getPlaybackRate)
  const tracks = useAppSelector(getTracks)
  const currentTrackIndex = useAppSelector(getCurrentTrackIndex)
  const at = seekReturn?.at ?? null
  const startedAt = seekReturn?.startedAt ?? null
  const [shownFor, setShownFor] = useState<number | null>(null)

  // Not during the drag: the banner takes room, and would move the screen
  // under the finger
  useEffect(() => {
    if (at === null) return
    const age = Date.now() - at
    if (age >= SEEK_RETURN_MS) return
    const show = setTimeout(() => {
      setShownFor(startedAt)
    }, SEEK_SETTLED_MS - age)
    const hide = setTimeout(() => {
      setShownFor(null)
    }, SEEK_RETURN_MS - age)
    return () => {
      clearTimeout(show)
      clearTimeout(hide)
    }
  }, [at, startedAt])

  if (!seekReturn || shownFor !== startedAt) return null

  const { from } = seekReturn
  const time = formatTime(from.position, rate)
  // The time counts from the start of its track, as on the player
  const otherTrack =
    from.trackIndex === currentTrackIndex ? null : tracks[from.trackIndex]

  return (
    <BackBanner
      className={className}
      message={otherTrack ? `From ${otherTrack.title}` : "Jumped by accident?"}
      label={`Back to ${time}`}
      accessibilityLabel={
        otherTrack
          ? `Back to ${time} in ${otherTrack.title}`
          : `Back to ${time}`
      }
      dismissLabel="Dismiss the way back"
      onBack={() => {
        dispatch(seekReturnPressed())
      }}
      onDismiss={() => {
        dispatch(seekReturnDismissed())
      }}
    />
  )
}

function BackBanner({
  accessibilityLabel,
  className,
  dismissLabel,
  label,
  message,
  onBack,
  onDismiss,
}: {
  accessibilityLabel: string
  className?: string | undefined
  dismissLabel: string
  label: string
  message: string
  onBack: () => void
  onDismiss: () => void
}) {
  return (
    <View
      className={cn(
        "border-border bg-background flex-row items-center gap-1 rounded-lg border px-2 py-1 shadow-sm",
        className,
      )}
    >
      <Text className="flex-1 text-sm" numberOfLines={2}>
        {message}
      </Text>
      <Button
        accessibilityLabel={accessibilityLabel}
        className="h-9 px-2"
        variant="ghost"
        onPress={onBack}
      >
        <Icon
          as={Undo2Icon}
          size={16}
          className="text-blue-700 dark:text-blue-300"
        />
        <Text className="text-sm font-bold text-blue-700 dark:text-blue-300">
          {label}
        </Text>
      </Button>
      <Button
        accessibilityLabel={dismissLabel}
        className="h-9 w-9"
        hitSlop={12}
        size="icon"
        variant="ghost"
        onPress={onDismiss}
      >
        <Icon as={X} size={16} className="text-blue-700 dark:text-blue-300" />
      </Button>
    </View>
  )
}
