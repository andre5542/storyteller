"use client"

import { useEffect } from "react"

import { useTranslation } from "@storyteller/intl"
import { Button } from "@storyteller/web-ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@storyteller/web-ui/dialog"

import { newerServerPositionAnswered, readerReturnedTo } from "@/store/actions"
import { useAppDispatch, useAppSelector } from "@/store/appState"
import {
  selectCurrentBook,
  selectCurrentLocator,
  selectNewerServerPosition,
} from "@/store/slices/readingSessionSlice"

const CHECK_INTERVAL_MS = 15_000

function formatPercent(progression: number | undefined) {
  return `${((progression ?? 0) * 100).toFixed(1)}%`
}

/**
 * Asks which place to keep when another device moved on in the open book,
 * and looks for that whenever this tab is picked up again.
 */
export function NewerPositionDialog() {
  const t = useTranslation("Reader")
  const dispatch = useAppDispatch()
  const book = useAppSelector(selectCurrentBook)
  const locator = useAppSelector(selectCurrentLocator)
  const newer = useAppSelector(selectNewerServerPosition)
  const bookUuid = book?.uuid

  useEffect(() => {
    if (!bookUuid) return
    let lastCheck = Date.now()
    const check = () => {
      if (document.visibilityState !== "visible") return
      // Focus also moves whenever the page itself is clicked
      if (Date.now() - lastCheck < CHECK_INTERVAL_MS) return
      lastCheck = Date.now()
      dispatch(readerReturnedTo())
    }
    document.addEventListener("visibilitychange", check)
    window.addEventListener("focus", check)
    return () => {
      document.removeEventListener("visibilitychange", check)
      window.removeEventListener("focus", check)
    }
  }, [bookUuid, dispatch])

  if (!book || !newer) return null

  const there = formatPercent(newer.locator.locations?.totalProgression)
  const here = formatPercent(locator?.locations.totalProgression)
  const savedAt = new Date(newer.timestamp).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  })

  return (
    <Dialog open>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{t("newerPosition.title")}</DialogTitle>
          <DialogDescription>
            {t("newerPosition.description", {
              title: book.title,
              there,
              here,
              savedAt,
            })}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => {
              dispatch(newerServerPositionAnswered({ goThere: false }))
            }}
          >
            {t("newerPosition.stay", { here })}
          </Button>
          <Button
            onClick={() => {
              dispatch(newerServerPositionAnswered({ goThere: true }))
            }}
          >
            {t("newerPosition.go", { there })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
