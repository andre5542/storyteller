import AsyncStorage from "@react-native-async-storage/async-storage"
import { useCallback, useSyncExternalStore } from "react"

import { describeError } from "@/describeError"
import { logger } from "@/logger"

/**
 * Small per-device settings for how book lists look (grid or list, sort
 * order). Kept in AsyncStorage rather than the preferences table so adding one
 * needs no database migration. Values are cached in memory after the first
 * read, so screens opened later render with the saved value straight away.
 */

const PREFIX = "library."

const values = new Map<string, string>()
const listeners = new Set<() => void>()
let loading: Promise<void> | null = null

function notify() {
  for (const listener of listeners) listener()
}

export function preloadLibraryPrefs() {
  loading ??= (async () => {
    try {
      const keys = (await AsyncStorage.getAllKeys()).filter((key) =>
        key.startsWith(PREFIX),
      )
      const stored = await AsyncStorage.multiGet(keys)
      for (const [key, value] of stored) {
        // A value set before loading finished wins over the stored one
        if (value !== null && !values.has(key)) values.set(key, value)
      }
    } catch (error) {
      logger.error("Failed to read library view settings")
      logger.error(describeError(error))
    }
    notify()
  })()
  return loading
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  void preloadLibraryPrefs()
  return () => listeners.delete(listener)
}

export function useLibraryPref<T extends string>(
  name: string,
  allowed: readonly T[],
  fallback: T,
): [T, (value: T) => void] {
  const key = PREFIX + name
  const stored = useSyncExternalStore(subscribe, () => values.get(key))
  const value = allowed.includes(stored as T) ? (stored as T) : fallback

  const setValue = useCallback(
    (next: T) => {
      values.set(key, next)
      notify()
      AsyncStorage.setItem(key, next).catch((error: unknown) => {
        logger.error("Failed to save library view setting")
        logger.error(describeError(error))
      })
    },
    [key],
  )

  return [value, setValue]
}
