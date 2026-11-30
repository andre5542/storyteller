import { Stack as RouterStack } from "expo-router"
import { type ReactNode } from "react"
import { View } from "react-native"

import { usesSystemHeader } from "@/lib/nativeChrome"
import { cn } from "@/lib/utils"

import { BackButton } from "./BackButton"
import { MiniPlayerWidget } from "./MiniPlayerWidget"
import { ScreenBackButton } from "./ScreenBackButton"
import { Stack } from "./ui/Stack"
import { Text } from "./ui/text"

/** The title bar, back action and mini player around a list of books */
export function BookScreen({
  title,
  children,
}: {
  title: string
  children: ReactNode
}) {
  return (
    <>
      {usesSystemHeader && (
        <>
          {/* Header options rather than views, so that iOS is free to host the
              bar — and the back action in particular — in the iPhone Duo rail. */}
          <RouterStack.Header style={{ shadowColor: "transparent" }} />
          <RouterStack.Title style={{ fontFamily: "YoungSerif" }}>
            {title}
          </RouterStack.Title>
          <ScreenBackButton />
        </>
      )}
      <Stack
        className={cn("flex-1 items-stretch", !usesSystemHeader && "pt-safe")}
      >
        {!usesSystemHeader && (
          <View className="px-safe-or-2 w-full flex-row items-center justify-start gap-2 self-start">
            <BackButton />

            <Text
              className="font-youngserif my-2 shrink"
              variant="h3"
              numberOfLines={1}
            >
              {title}
            </Text>
          </View>
        )}

        {children}

        <MiniPlayerWidget />
      </Stack>
    </>
  )
}
