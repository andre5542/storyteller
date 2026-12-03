import { Undo2Icon, X } from "lucide-react-native"
import { useEffect, useState } from "react"
import { View } from "react-native"

import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { Text } from "@/components/ui/text"
import { cn } from "@/lib/utils"
import { clearReturnPosition, returnToPreviousPosition } from "@/store/actions"
import { useAppDispatch, useAppSelector } from "@/store/appState"
import {
  formatPercent,
  totalProgressionOf,
} from "@/store/positionHistoryFormat"
import { getReturnToPosition } from "@/store/selectors/bookshelfSelectors"
import { type UUID } from "@/uuid"

/**
 * How long the banner stays on screen. The way back stays in the
 * Contents sheet ("Back to previous position") after the banner hides.
 */
export const SYNC_JUMP_BANNER_MS = 60_000

/**
 * "Take me back": shown after a server position moved this book, so the
 * person can undo the jump in one tap.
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

  if (!returnPosition || jumpAt === null || hiddenFor === jumpAt) return null

  const back = formatPercent(totalProgressionOf(returnPosition.locator))

  return (
    <View
      className={cn(
        "border-border bg-background flex-row items-center gap-1 rounded-lg border px-2 py-1 shadow-sm",
        className,
      )}
    >
      <Text className="flex-1 text-sm">Moved to the server position.</Text>
      <Button
        accessibilityLabel={`Take me back to ${back}`}
        className="h-9 px-2"
        variant="ghost"
        onPress={() => {
          dispatch(
            returnToPreviousPosition({ bookUuid, timestamp: Date.now() }),
          )
        }}
      >
        <Icon
          as={Undo2Icon}
          size={16}
          className="text-blue-700 dark:text-blue-300"
        />
        <Text className="text-sm font-bold text-blue-700 dark:text-blue-300">
          Take me back ({back})
        </Text>
      </Button>
      <Button
        accessibilityLabel="Dismiss take me back"
        className="h-9 w-9"
        hitSlop={12}
        size="icon"
        variant="ghost"
        onPress={() => {
          dispatch(clearReturnPosition({ bookUuid }))
        }}
      >
        <Icon as={X} size={16} className="text-blue-700 dark:text-blue-300" />
      </Button>
    </View>
  )
}
