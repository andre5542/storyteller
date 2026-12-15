import { Redirect, useLocalSearchParams } from "expo-router"
import { useEffect, useState } from "react"
import { View } from "react-native"

import { signInWithDeviceCode } from "@/auth/deviceCodeLogin"
import { Text } from "@/components/ui/text"
import { useAppDispatch } from "@/store/appState"
import { localApi } from "@/store/localApi"

// Only in builds made for the emulator tests (EXPO_PUBLIC_E2E=1, see
// e2e/annotation-sync): signs in from a link that carries a device code the
// test has already approved, because an emulator can't scan the QR code.
// Every other build sends the link straight to the home screen.
const enabled = process.env["EXPO_PUBLIC_E2E"] === "1"

export default function E2ELoginPage() {
  if (!enabled) return <Redirect href="/" />
  return <E2ELogin />
}

function E2ELogin() {
  const dispatch = useAppDispatch()
  const { server, device_code: deviceCode } = useLocalSearchParams<{
    server?: string
    device_code?: string
  }>()
  const [message, setMessage] = useState("E2E signing in")

  useEffect(() => {
    if (!server || !deviceCode) {
      setMessage("E2E sign-in failed: missing server or device_code")
      return
    }
    signInWithDeviceCode(server, deviceCode)
      .then((session) => {
        dispatch(localApi.util.invalidateTags(["Servers"]))
        setMessage(`E2E signed in as ${session.username}`)
      })
      .catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error)
        setMessage(`E2E sign-in failed: ${reason}`)
      })
  }, [dispatch, server, deviceCode])

  return (
    <View className="flex-1 items-center justify-center p-8">
      <Text>{message}</Text>
    </View>
  )
}
