import { watchGET, watchPOST } from "@/watch/routes"

export const dynamic = "force-dynamic"

/**
 * @summary API for the WatchShelf Garmin watch app
 * @desc Enter this server's address followed by /api/watch on the watch.
 *       See docs/fork-changes.md.
 */
export const GET = watchGET
export const POST = watchPOST
