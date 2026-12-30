import { differenceInMilliseconds, isPast } from "date-fns"

import { readerPlayer } from "@/services/AudioPlayerService"
import { playerPositionUpdated } from "@/store/actions"
import { selectIsPlaying } from "@/store/slices/audioPlayerSlice"
import {
  readingSessionSlice,
  selectSleepTimer,
} from "@/store/slices/readingSessionSlice"

import { startAppListening } from "./listenerMiddleware"

/**
 * Moving to the next track also stops and starts the player. A timer that runs
 * out in that short gap still has to pause the audio.
 */
const TRACK_CHANGE_MARGIN_MS = 10_000

startAppListening({
  actionCreator: playerPositionUpdated,
  effect: (_, listenerApi) => {
    const sleepTimer = selectSleepTimer(listenerApi.getState())
    if (sleepTimer === null) return

    if (isPast(sleepTimer)) {
      readerPlayer().pause()
      listenerApi.dispatch(readingSessionSlice.actions.sleepTimerExpired())
    }
  },
})

// A timer that ran out while the audio was paused has nothing left to stop.
startAppListening({
  predicate: (_, state, previousState) =>
    selectIsPlaying(state) && !selectIsPlaying(previousState),
  effect: (_, listenerApi) => {
    const sleepTimer = selectSleepTimer(listenerApi.getState())
    if (sleepTimer === null) return

    if (
      differenceInMilliseconds(new Date(), sleepTimer) > TRACK_CHANGE_MARGIN_MS
    ) {
      listenerApi.dispatch(readingSessionSlice.actions.sleepTimerExpired())
    }
  },
})
