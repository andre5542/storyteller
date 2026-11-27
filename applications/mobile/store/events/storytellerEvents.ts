import { AppState, Platform } from "react-native"

import { Storyteller } from "@/modules/readium"
import {
  backgroundPlaybackTick,
  playerClipChanged,
  playerSpeedChangedExternally,
} from "@/store/actions"
import { type AppStore } from "@/store/appState"
import { bookshelfSlice } from "@/store/slices/bookshelfSlice"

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
