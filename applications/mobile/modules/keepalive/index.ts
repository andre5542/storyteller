import { requireOptionalNativeModule } from "expo-modules-core"
import { Platform } from "react-native"

import { logger } from "@/logger"

type NativeTransferKeepAlive = {
  begin(key: string, label: string): void
  end(key: string): void
}

const native =
  Platform.OS === "android"
    ? requireOptionalNativeModule<NativeTransferKeepAlive>("TransferKeepAlive")
    : null

/**
 * Keeps downloads running when the app goes to the background (Android): a
 * foreground service with a notification runs while any transfer is active.
 * Every beginTransfer needs a matching endTransfer with the same key.
 */
export function beginTransfer(key: string, label: string) {
  try {
    native?.begin(key, label)
  } catch (error) {
    logger.warn(
      `Couldn't keep ${key} alive in the background: ${String(error)}`,
    )
  }
}

export function endTransfer(key: string) {
  try {
    native?.end(key)
  } catch (error) {
    logger.warn(`Couldn't end ${key}: ${String(error)}`)
  }
}
