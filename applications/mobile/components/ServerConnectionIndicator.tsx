import { formatDistanceToNowStrict } from "date-fns"
import { useRouter } from "expo-router"
import {
  Cloud,
  CloudAlert,
  CloudCheck,
  CloudOff,
  type LucideIcon,
} from "lucide-react-native"
import { View } from "react-native"

import { Button } from "@/components/ui/button"
import { Group } from "@/components/ui/Group"
import { Icon } from "@/components/ui/icon"
import { Text } from "@/components/ui/text"
import { useServerUrl } from "@/lib/serverRoute"
import { type RootState, useAppSelector } from "@/store/appState"
import { useGetServerQuery, useListServersQuery } from "@/store/localApi"
import {
  type ServerConnection,
  type ServerConnectionStatus,
} from "@/store/slices/serverConnectionSlice"
import { type UUID } from "@/uuid"

type DisplayStatus = ServerConnectionStatus | "checking"

const ICONS: Record<DisplayStatus, LucideIcon> = {
  checking: Cloud,
  connected: CloudCheck,
  unreachable: CloudOff,
  signedOut: CloudAlert,
  serverError: CloudAlert,
}

const LABELS: Record<DisplayStatus, string> = {
  checking: "Checking connection",
  connected: "Connected",
  unreachable: "Can't reach server",
  signedOut: "Signed out, log in again",
  serverError: "Server error",
}

// Worst first: the header shows the most important problem across servers
const SEVERITY: DisplayStatus[] = [
  "unreachable",
  "signedOut",
  "serverError",
  "checking",
  "connected",
]

function colorClass(status: DisplayStatus) {
  return status === "connected" || status === "checking"
    ? "text-muted-foreground"
    : "text-destructive"
}

function selectConnection(state: RootState, serverUuid: UUID) {
  return state.serverConnection[serverUuid]
}

/**
 * Cloud icon for the library header showing whether the app can reach its
 * server(s). Tapping it opens Settings, which shows details per server.
 */
export function ServerConnectionIndicator() {
  const router = useRouter()
  const { data: servers } = useListServersQuery()
  const loggedInUuids = (servers ?? [])
    .filter((server) => !!server.username)
    .map((server) => server.uuid)

  // Select a primitive so the header only re-renders when the status changes,
  // not on every sync request.
  const status = useAppSelector((state): DisplayStatus | null => {
    if (loggedInUuids.length === 0) return null
    const statuses = loggedInUuids.map(
      (uuid): DisplayStatus =>
        selectConnection(state, uuid)?.status ?? "checking",
    )
    return SEVERITY.find((s) => statuses.includes(s)) ?? "checking"
  })

  if (!status) return null

  const label =
    loggedInUuids.length > 1 && status === "connected"
      ? "Connected to all servers"
      : LABELS[status]

  return (
    <Button
      variant="ghost"
      size="icon"
      accessibilityLabel={`Server status: ${label}. Open settings`}
      onPress={() => router.push("/settings")}
    >
      <Icon as={ICONS[status]} size={22} className={colorClass(status)} />
    </Button>
  )
}

function describe(connection: ServerConnection | undefined) {
  if (!connection) return { status: "checking" as const, detail: null }

  const { status, lastConnectedAt, error } = connection
  if (status === "connected") {
    return {
      status,
      detail: `checked ${formatDistanceToNowStrict(connection.checkedAt, { addSuffix: true })}`,
    }
  }

  const lastSeen = lastConnectedAt
    ? `last connected ${formatDistanceToNowStrict(lastConnectedAt, { addSuffix: true })}`
    : "not connected since the app started"
  return { status, detail: error ? `${error}; ${lastSeen}` : lastSeen }
}

/** One-line connection status for a server, for the Settings screen. */
export function ServerConnectionStatusLine({
  serverUuid,
}: {
  serverUuid: UUID
}) {
  const connection = useAppSelector((state) =>
    selectConnection(state, serverUuid),
  )
  const { status, detail } = describe(connection)

  const { data: server } = useGetServerQuery({ uuid: serverUuid })
  const serverUrl = useServerUrl(server?.baseUrl)
  const viaRelay = !!server && serverUrl !== server.baseUrl

  return (
    <Group
      className="items-center gap-2"
      accessibilityLabel={`Connection: ${LABELS[status]}${detail ? `, ${detail}` : ""}${viaRelay ? ", through the Tailscale relay" : ""}`}
    >
      <Icon as={ICONS[status]} size={16} className={colorClass(status)} />
      <View className="shrink">
        <Text className={`text-sm ${colorClass(status)}`}>
          {LABELS[status]}
          {detail ? ` · ${detail}` : ""}
        </Text>
        {viaRelay && (
          <Text className="text-muted-foreground text-sm">
            Through the Tailscale relay
          </Text>
        )}
      </View>
    </Group>
  )
}
