import { AppState, Platform } from "react-native"

import { logger } from "@/logger"
import { Storyteller } from "@/modules/readium"
import { attachToAndroidAutoSession } from "@/store/androidAutoSession"
import {
  backgroundPlaybackTick,
  playerClipChanged,
  playerSpeedChangedExternally,
} from "@/store/actions"
import { type AppStore } from "@/store/appState"
import { bookshelfSlice } from "@/store/slices/bookshelfSlice"
import { type UUID } from "@/uuid"

const BACKGROUND_SYNC_INTERVAL_MS = 60_000

function listenWhenActive(...args: Parameters<typeof Storyteller.addListener>) {
  AppState.addEventListener("change", (appState) => {
    if (appState === "active") {
      Storyteller.addListener(...args)
    } else {
      Storyteller.removeListener(...args)
    }
  })

  if (AppState.currentState === "active") {
    Storyteller.addListener(...args)
  }
}

export function addStorytellerEventListeners(store: AppStore) {
  let lastPositionDispatch = 0
  listenWhenActive("positionChanged", ({ position }) => {
    const now = Date.now()
    if (now - lastPositionDispatch < 500) return

    lastPositionDispatch = now
    store.dispatch(bookshelfSlice.actions.audioPositionChanged({ position }))
  })

  listenWhenActive("trackChanged", ({ track, position, index }) => {
    store.dispatch(
      bookshelfSlice.actions.audioTrackChanged({ track, position, index }),
    )
  })

  // Android Auto can start another book (or the other format of this one)
  // while the app is still attached to the previous one. The listeners
  // here would then ignore its tracks, so nothing saved or synced its
  // progress and restoring a position didn't move playback. Only the car's
  // queue items carry a format, so attach to that book when one shows up.
  // Not tied to the app being active: this mostly happens in the background.
  let attaching: string | null = null
  Storyteller.addListener("trackChanged", ({ track }) => {
    const format = track.format
    if (format !== "audiobook" && format !== "readaloud") return

    const state = store.getState()
    if (
      state.bookshelf.currentlyPlayingBookUuid === track.bookUuid &&
      state.bookshelf.currentlyPlayingFormat === format
    ) {
      return
    }
    const key = `${track.bookUuid}:${format}`
    if (attaching === key) return

    attaching = key
    logger.info(
      `Android Auto is playing ${track.bookUuid} (${format}) while the app had ${state.bookshelf.currentlyPlayingBookUuid ?? "nothing"} loaded, attaching to it`,
    )
    attachToAndroidAutoSession(store, {
      bookUuid: track.bookUuid as UUID,
      format,
    })
      .catch((e: unknown) => {
        logger.error(`Attaching to the Android Auto book failed: ${String(e)}`)
      })
      .finally(() => {
        attaching = null
      })
  })

  // The listeners above detach in the background, and React Native pauses JS
  // timers there, so nothing would save progress until playback pauses. The
  // native player keeps sending position events while it plays, so use them
  // as a clock to save and sync about once a minute.
  let lastBackgroundTick = Date.now()
  Storyteller.addListener("positionChanged", () => {
    if (AppState.currentState === "active") {
      lastBackgroundTick = Date.now()
      return
    }

    const now = Date.now()
    if (now - lastBackgroundTick < BACKGROUND_SYNC_INTERVAL_MS) return

    lastBackgroundTick = now
    store.dispatch(backgroundPlaybackTick())
  })

  // Not tied to the app being active: the speed button is mostly used from
  // Android Auto, while the app is in the background.
  if (Platform.OS === "android") {
    Storyteller.addListener("playbackSpeedChangedExternally", ({ speed }) => {
      store.dispatch(playerSpeedChangedExternally({ speed }))
    })
  }

  Storyteller.addListener("isPlayingChanged", ({ isPlaying }) => {
    store.dispatch(bookshelfSlice.actions.isPlayingChanged({ isPlaying }))
  })

  listenWhenActive("clipChanged", (clip) => {
    store.dispatch(playerClipChanged({ clip }))
  })

  AppState.addEventListener("change", (appState) => {
    if (appState === "active") {
      Storyteller.getIsPlaying().then((isPlaying) => {
        store.dispatch(bookshelfSlice.actions.isPlayingChanged({ isPlaying }))

        // If the audio is currently playing, then do a one-time catch up so that
        // we can display the correct highlight in the reader.
        //
        // If not, then we will have caught up when the player paused/stopped
        if (isPlaying) {
          Storyteller.getCurrentClip().then((clip) => {
            if (!clip) return
            store.dispatch(playerClipChanged({ clip }))
          })
        }
      })

      Promise.all([
        Storyteller.getPosition(),
        Storyteller.getCurrentTrack(),
        Storyteller.getCurrentTrackIndex(),
      ]).then(([position, track, index]) => {
        if (!track) return
        store.dispatch(
          bookshelfSlice.actions.audioTrackChanged({ track, position, index }),
        )
      })
    }
  })
}
