import { ActivityIndicator, View } from "react-native"

import { useColorTheme } from "@/hooks/useColorTheme"

import { Text } from "./ui/text"

/** Stands in for the books while `useLibraryLoading` is true */
export function LibraryLoading() {
  const { foreground } = useColorTheme()

  return (
    <View className="items-center gap-3 py-12">
      <ActivityIndicator color={foreground} />
      <Text className="text-muted-foreground">Loading your books…</Text>
    </View>
  )
}
