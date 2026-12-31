import { logger } from "@/logging"

import { db } from "./database/connection"

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Deletes the sign-ins that have expired. The server already refuses them, but
 * only removed one when its owner came back with it.
 */
export async function pruneExpiredSessions(now = new Date()) {
  const { numDeletedRows } = await db
    .deleteFrom("session")
    .where("expires", "<", now)
    .executeTakeFirstOrThrow()

  return Number(numDeletedRows)
}

export async function runSessionPruning() {
  try {
    const deleted = await pruneExpiredSessions()
    if (deleted > 0) logger.info(`Deleted ${deleted} expired sign-ins`)
  } catch (err) {
    logger.error({ err }, "Could not delete the expired sign-ins")
  }
}

export function startSessionPruning() {
  void runSessionPruning()
  setInterval(() => void runSessionPruning(), DAY_MS).unref()
}
