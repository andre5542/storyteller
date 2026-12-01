import * as Linking from "expo-linking"
import { useRouter } from "expo-router"
import * as WebBrowser from "expo-web-browser"
import { jwtDecode } from "jwt-decode"

import { type Token } from "@/apiModels"
import { saveServerSession } from "@/auth/saveServerSession"
import { routeServerUrl } from "@/lib/serverRoute"
import { logger } from "@/logger"
import { useAppDispatch } from "@/store/appState"
import { localApi } from "@/store/localApi"
import { type UUID } from "@/uuid"

import { Button } from "./ui/button"
import { Text } from "./ui/text"

interface Props {
  serverUrl: string
  serverUuid?: UUID
}

export function LoginButton({ serverUrl, serverUuid }: Props) {
  const router = useRouter()
  const dispatch = useAppDispatch()
  return (
    <Button
      accessibilityLabel="Log in to server"
      size="flex"
      onPress={async () => {
        const redirectUrl = Linking.createURL("settings")
        // Through the Tailscale relay when it's connected; the server is
        // still saved under its usual address
        const reachableUrl = routeServerUrl(serverUrl)
        const tokenUrl = new URL("/api/v2/token/app", reachableUrl)
        const result = await WebBrowser.openAuthSessionAsync(
          tokenUrl.toString(),
          redirectUrl,
        )

        if (result.type !== "success") {
          const errorMessage = `Failed to log in: Auth session result - ${result.type}`
          logger.error(errorMessage)
          alert(errorMessage)
          return
        }

        const token = Linking.parse(result.url).queryParams?.["token"] as
          | string
          | undefined

        if (!token) {
          const errorMessage = `Failed to log in: Server did not return an auth token`
          logger.error(errorMessage)
          alert(errorMessage)
          return
        }

        const decoded = jwtDecode(token)
        const username = decoded.sub
        if (!username) {
          const errorMessage = `Failed to log in: Auth token is missing username`
          logger.error(errorMessage)
          alert(errorMessage)
          return
        }

        const response = await fetch(tokenUrl, {
          method: "POST",
          body: JSON.stringify({ token }),
        })

        if (!response.ok) {
          const errorMessage = `Failed to log in: ${response.status} - ${await response.text()}`
          logger.error(errorMessage)
          alert(errorMessage)
          return
        }

        const sessionToken = (await response.json()) as Token

        await saveServerSession({
          serverUrl,
          sessionToken,
          username,
          ...(serverUuid ? { serverUuid } : {}),
        })

        dispatch(localApi.util.invalidateTags(["Servers"]))

        router.replace("settings")
      }}
    >
      <Text>Login</Text>
    </Button>
  )
}
