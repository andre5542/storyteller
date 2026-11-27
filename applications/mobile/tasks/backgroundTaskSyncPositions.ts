import * as BackgroundTask from "expo-background-task"
import * as TaskManager from "expo-task-manager"

import { requestPositionSync } from "@/store/listeners/positionSyncListener"
import { store } from "@/store/store"

const BACKGROUND_POSITION_SYNC_TASK = "background-position-sync"

TaskManager.defineTask(BACKGROUND_POSITION_SYNC_TASK, async () => {
  store.getState()

  await requestPositionSync(store.dispatch)

  return BackgroundTask.BackgroundTaskResult.Success
})

export async function registerBackgroundTaskAsync() {
  BackgroundTask.registerTaskAsync(BACKGROUND_POSITION_SYNC_TASK, {
    // 15 minutes is the shortest interval Android allows. Playback itself
    // syncs more often; this covers changes made while nothing is playing.
    minimumInterval: 15,
  })
}
