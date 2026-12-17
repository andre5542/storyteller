import { type ResolvedCtcDevice } from "@storyteller/ghost-story/constants"

export type ServerCapabilities = {
  ctcDevices: {
    available: ResolvedCtcDevice[]
    default: ResolvedCtcDevice
  }
  /**
   * Fork addition: present when the server syncs highlights, notes and
   * bookmarks through /api/v3/annotations (docs/annotation-sync.md).
   */
  annotations?: {
    version: number
  }
  /**
   * Fork addition: present when the server takes reading and listening
   * sessions through /api/v3/stats (docs/reading-stats-sync.md).
   */
  stats?: {
    version: number
  }
}
