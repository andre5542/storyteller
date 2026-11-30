import { useEffect, useState } from "react"
import {
  Alert,
  Linking,
  PermissionsAndroid,
  Platform,
  View,
} from "react-native"
import { KeyboardAwareScrollView } from "react-native-keyboard-controller"

import { ScreenBackButton } from "@/components/ScreenBackButton"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Text } from "@/components/ui/text"
import { usesSystemHeader } from "@/lib/nativeChrome"
import { cn } from "@/lib/utils"
import {
  DEFAULT_RELAY_CONFIG,
  type RelayConfig,
  type RelayStatus,
  TailscaleRelay,
} from "@/modules/tailscale"

const PORT_LABELS: Record<number, string> = {
  8001: "Storyteller",
  5758: "KOSync",
}

/** Accepts "100.1.2.3", "nas", "http://nas:8001/" or "[fd7a::1]:8001". */
function normalizeTarget(input: string): string {
  let target = input.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
  target = target.split("/")[0] ?? ""
  if (target.startsWith("[")) {
    const end = target.indexOf("]")
    return end > 0 ? target.slice(1, end) : target.slice(1)
  }
  // One colon is host:port; more is a bare IPv6 address
  if ((target.match(/:/g) ?? []).length === 1) {
    target = target.split(":")[0] ?? ""
  }
  return target
}

function parsePorts(input: string): number[] | null {
  const ports = input
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(Number)
  if (ports.length === 0) return null
  if (ports.some((port) => !Number.isInteger(port) || port < 1 || port > 65535))
    return null
  return [...new Set(ports)]
}

function describeState(status: RelayStatus): string {
  switch (status.state) {
    case "Stopped":
      return "Off"
    case "NeedsLogin":
      return "Not logged in to Tailscale"
    case "NeedsMachineAuth":
      return "Waiting for approval in the Tailscale admin console"
    case "Running":
      return `Connected as ${status.name ?? "storyteller-relay"}${status.ips?.[0] ? ` (${status.ips[0]})` : ""}`
    case "Error":
      return `Error: ${status.error ?? "unknown"}`
    default:
      return "Connecting to Tailscale…"
  }
}

const SHARING = [
  {
    key: "shareLocal",
    title: "This phone",
    description: "Storyteller+ itself, at 127.0.0.1.",
  },
  {
    key: "shareOnLan",
    title: "Wi-Fi network",
    description:
      "Devices on the same Wi-Fi as this phone, like an e-reader at a friend's place. Only on the networks you allow.",
  },
  {
    key: "shareOnHotspot",
    title: "Hotspot",
    description: "Devices connected to this phone's hotspot.",
  },
] as const

function urlFor(host: string, port: number) {
  return `http://${host}:${port}`
}

const FINE_LOCATION = PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION
const BACKGROUND_LOCATION =
  PermissionsAndroid.PERMISSIONS.ACCESS_BACKGROUND_LOCATION
// "Allow all the time" exists from Android 10
const HAS_BACKGROUND_LOCATION =
  Platform.OS === "android" && Number(Platform.Version) >= 29

async function hasPermission(
  permission: Parameters<typeof PermissionsAndroid.check>[0],
) {
  try {
    return await PermissionsAndroid.check(permission)
  } catch {
    return false
  }
}

type WifiNetworksProps = {
  config: RelayConfig
  save: (config: RelayConfig) => Promise<void>
  /** The phone is on Wi-Fi (or Ethernet) */
  onLan: boolean
  wifiName: string | null
  lanShared: boolean
  canSeeName: boolean
  canSeeNameInBackground: boolean
  onPermissionChange: () => void
}

/** Which Wi-Fi networks the relay is shared on, under the Wi-Fi switch. */
function WifiNetworks({
  config,
  save,
  onLan,
  wifiName,
  lanShared,
  canSeeName,
  canSeeNameInBackground,
  onPermissionChange,
}: WifiNetworksProps) {
  async function allowLocation() {
    const result = await PermissionsAndroid.request(FINE_LOCATION, {
      title: "See the Wi-Fi network's name",
      message:
        "Android only tells apps which Wi-Fi network the phone is on if they have location access. The relay uses the name to share only on the networks you allow, and never reads where you are. Choose Precise.",
      buttonPositive: "Continue",
    })
    if (result === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) {
      await Linking.openSettings()
    }
    onPermissionChange()
  }

  async function allowAllTheTime() {
    const result = await PermissionsAndroid.request(BACKGROUND_LOCATION, {
      title: "Keep the allowlist working after a restart",
      message:
        "With location allowed all the time, the relay can see the Wi-Fi network's name after the phone restarts, before you open Storyteller+.",
      buttonPositive: "Continue",
    })
    if (result === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) {
      await Linking.openSettings()
    }
    onPermissionChange()
  }

  const allowed = config.lanNetworks
  const current = wifiName && (
    <Text className="text-sm font-semibold">&ldquo;{wifiName}&rdquo;</Text>
  )

  return (
    <View className="border-border mt-2 w-full border-l-2 pl-4">
      {!onLan ? (
        <Text className="text-muted-foreground text-sm">
          Not on Wi-Fi right now.
        </Text>
      ) : wifiName ? (
        <>
          <Text className="text-sm">
            {lanShared ? "Shared on " : "Not shared on "}
            {current}
            {lanShared ? " now." : "."}
          </Text>
          {!lanShared && !config.lanAnyNetwork && (
            <Button
              className="mt-2"
              variant="outline"
              onPress={() =>
                void save({ ...config, lanNetworks: [...allowed, wifiName] })
              }
            >
              <Text>Share on &ldquo;{wifiName}&rdquo;</Text>
            </Button>
          )}
        </>
      ) : config.lanAnyNetwork ? (
        <Text className="text-sm">Shared on this Wi-Fi now.</Text>
      ) : canSeeName ? (
        <>
          <Text className="text-muted-foreground text-sm">
            Android hides this Wi-Fi&rsquo;s name, so the relay isn&rsquo;t
            shared on it. Turn on Location in the phone&rsquo;s quick settings,
            and check that Storyteller+ has Precise location.
          </Text>
          <Button
            className="mt-2"
            variant="outline"
            onPress={() => void Linking.openSettings()}
          >
            <Text>Open app settings</Text>
          </Button>
        </>
      ) : (
        <>
          <Text className="text-muted-foreground text-sm">
            Android only tells apps which Wi-Fi network the phone is on if they
            have location access. The relay uses the name to share only on the
            networks you allow, and never reads where you are.
          </Text>
          <Button
            className="mt-2"
            variant="outline"
            onPress={() => void allowLocation()}
          >
            <Text>Allow location access</Text>
          </Button>
        </>
      )}

      {!config.lanAnyNetwork && (
        <>
          <Text className="mt-4 text-sm">Allowed networks</Text>
          {allowed.length === 0 ? (
            <Text className="text-muted-foreground mt-1 text-sm">
              None yet. Join a Wi-Fi network, then share on it above.
            </Text>
          ) : (
            allowed.map((name) => (
              <View
                key={name}
                className="mt-1 w-full flex-row items-center justify-between gap-4"
              >
                <Text className="shrink text-sm">{name}</Text>
                <Button
                  variant="ghost"
                  size="sm"
                  accessibilityLabel={`Stop sharing on ${name}`}
                  onPress={() =>
                    void save({
                      ...config,
                      lanNetworks: allowed.filter((n) => n !== name),
                    })
                  }
                >
                  <Text>Remove</Text>
                </Button>
              </View>
            ))
          )}
          {HAS_BACKGROUND_LOCATION &&
            canSeeName &&
            !canSeeNameInBackground &&
            allowed.length > 0 && (
              <>
                <Text className="text-muted-foreground mt-3 text-sm">
                  After the phone restarts, the relay sees the network&rsquo;s
                  name only once you open Storyteller+, unless location is
                  allowed all the time.
                </Text>
                <Button
                  className="mt-2"
                  variant="ghost"
                  onPress={() => void allowAllTheTime()}
                >
                  <Text>Allow all the time</Text>
                </Button>
              </>
            )}
        </>
      )}

      <View className="mt-4 w-full flex-row items-center justify-between gap-4">
        <Text className="shrink">Any Wi-Fi network</Text>
        <Switch
          accessibilityLabel="Share on any Wi-Fi network"
          checked={config.lanAnyNetwork}
          onCheckedChange={(value) =>
            void save({ ...config, lanAnyNetwork: value })
          }
        />
      </View>
      <Text className="text-muted-foreground mt-1 text-sm">
        Shares on every Wi-Fi this phone joins. Anyone on that Wi-Fi can reach
        your server&rsquo;s login page, so leave this off if you use public
        Wi-Fi.
      </Text>
    </View>
  )
}

export default function TailscaleRelayScreen() {
  const relay = TailscaleRelay
  const [config, setConfig] = useState<RelayConfig>(
    () => relay?.getConfig() ?? DEFAULT_RELAY_CONFIG,
  )
  const [status, setStatus] = useState<RelayStatus>(
    () => relay?.getStatus() ?? { state: "Stopped", forwards: [] },
  )
  const [hotspot, setHotspot] = useState<string[]>([])
  const [lan, setLan] = useState<string[]>([])
  const [wifiName, setWifiName] = useState<string | null>(null)
  const [lanShared, setLanShared] = useState(false)
  const [canSeeName, setCanSeeName] = useState(false)
  const [canSeeNameInBackground, setCanSeeNameInBackground] = useState(false)
  const [targetText, setTargetText] = useState(config.target)
  const [portsText, setPortsText] = useState(config.ports.join(", "))
  const [authKeyText, setAuthKeyText] = useState(config.authKey)
  const [waitingForLogin, setWaitingForLogin] = useState(false)
  const [log, setLog] = useState<string | null>(null)

  useEffect(() => {
    if (!relay) return
    const subscription = relay.addStatusListener(setStatus)
    const refresh = () => {
      setStatus(relay.getStatus())
      setHotspot(relay.getHotspotAddresses())
      setLan(relay.getLanAddresses())
      setWifiName(relay.getWifiName())
      setLanShared(relay.isLanShared())
      void hasPermission(FINE_LOCATION).then(setCanSeeName)
      if (HAS_BACKGROUND_LOCATION) {
        void hasPermission(BACKGROUND_LOCATION).then(setCanSeeNameInBackground)
      }
    }
    refresh()
    const interval = setInterval(refresh, 3_000)
    return () => {
      subscription.remove()
      clearInterval(interval)
    }
  }, [relay])

  // After "Log in", open the login page as soon as Tailscale provides it
  useEffect(() => {
    if (!waitingForLogin || !status.authURL) return
    setWaitingForLogin(false)
    void Linking.openURL(status.authURL)
  }, [waitingForLogin, status.authURL])

  if (!relay) {
    return (
      <View className="px-safe-or-8 pt-safe flex-1">
        <ScreenBackButton fallback="/settings" />
        <Text className="mt-4">
          The Tailscale relay is only available in the Android app.
        </Text>
      </View>
    )
  }

  async function save(next: RelayConfig) {
    setConfig(next)
    try {
      await relay?.setConfig(next)
    } catch (error) {
      Alert.alert(
        "Couldn't apply the relay settings",
        error instanceof Error ? error.message : String(error),
      )
    }
  }

  async function setEnabled(enabled: boolean) {
    if (
      enabled &&
      Platform.OS === "android" &&
      Number(Platform.Version) >= 33
    ) {
      // The relay shows a notification while it runs
      await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
      )
    }
    await save({ ...config, enabled })
  }

  async function saveServer() {
    const ports = parsePorts(portsText)
    if (!ports) {
      Alert.alert(
        "Check the ports",
        "Enter port numbers separated by commas, e.g. 8001, 5758.",
      )
      return
    }
    const target = normalizeTarget(targetText)
    setTargetText(target)
    setPortsText(ports.join(", "))
    await save({ ...config, target, ports })
  }

  async function logIn() {
    if (status.authURL) {
      await Linking.openURL(status.authURL)
      return
    }
    setWaitingForLogin(true)
    try {
      await relay?.login()
    } catch (error) {
      setWaitingForLogin(false)
      Alert.alert(
        "Couldn't start logging in",
        error instanceof Error ? error.message : String(error),
      )
    }
  }

  function logOut() {
    Alert.alert(
      "Log out of Tailscale?",
      "This device leaves your tailnet. You'll need to log in again to use the relay.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Log out",
          style: "destructive",
          onPress: () => {
            relay?.logout().catch((error: unknown) => {
              Alert.alert(
                "Couldn't log out",
                error instanceof Error ? error.message : String(error),
              )
            })
          },
        },
      ],
    )
  }

  const canLogIn = config.enabled && status.state === "NeedsLogin"
  const canLogOut =
    config.enabled &&
    (status.state === "Running" || status.state === "NeedsMachineAuth")
  const firstPort = config.ports[0] ?? 8001
  // Wi-Fi sharing also depends on the network the phone is on
  const sharedOnLan = config.shareOnLan && lanShared
  const sharedOutside = sharedOnLan || config.shareOnHotspot
  const sharedWith = [
    config.shareLocal && "this phone",
    sharedOnLan && "Wi-Fi",
    config.shareOnHotspot && "hotspot",
  ].filter(Boolean)

  async function permissionChanged() {
    setCanSeeName(await hasPermission(FINE_LOCATION))
    if (HAS_BACKGROUND_LOCATION) {
      setCanSeeNameInBackground(await hasPermission(BACKGROUND_LOCATION))
    }
    try {
      await relay?.refresh()
    } catch {
      // Picked up by the next network change
    }
  }
  // Found by the network scan, or seen when an e-reader connected
  const hotspotHosts = [...new Set([...hotspot, ...(status.hotspotSeen ?? [])])]
  const unsaved =
    normalizeTarget(targetText) !== config.target ||
    portsText.replace(/\s/g, "") !== config.ports.join(",")

  return (
    <KeyboardAwareScrollView
      contentContainerClassName={cn(
        "items-stretch px-safe-or-6 pb-12",
        !usesSystemHeader && "pt-safe",
      )}
      contentInsetAdjustmentBehavior={usesSystemHeader ? "automatic" : "never"}
    >
      {/* Contributes header options, it does not render a view. */}
      <ScreenBackButton fallback="/settings" />

      <Text variant="p" className="text-sm">
        Runs Tailscale inside Storyteller+ and passes connections through to
        your server, so this app works without the Tailscale VPN, and e-readers
        on your phone&rsquo;s hotspot or Wi-Fi can sync too.
      </Text>

      <View className="mt-4 w-full flex-row items-center justify-between gap-4">
        <Text maxFontSizeMultiplier={1} className="text-lg">
          Tailscale relay
        </Text>
        <Switch
          accessibilityLabel="Tailscale relay enabled"
          checked={config.enabled}
          onCheckedChange={(value) => void setEnabled(value)}
        />
      </View>
      <Text
        className={cn(
          "mt-2 text-sm",
          status.state === "Error"
            ? "text-destructive"
            : "text-muted-foreground",
        )}
      >
        {describeState(status)}
      </Text>
      {status.error && status.state !== "Error" && (
        <Text className="text-destructive mt-1 text-sm">{status.error}</Text>
      )}
      {canLogIn && (
        <Button className="mt-3" onPress={() => void logIn()}>
          <Text>
            {waitingForLogin ? "Opening login…" : "Log in to Tailscale"}
          </Text>
        </Button>
      )}

      <Text variant="h3" className="mt-8">
        Server
      </Text>
      <Text className="mx-2 mt-3">Server&rsquo;s Tailscale address</Text>
      <Input
        className="mt-2"
        accessibilityLabel="Server's Tailscale address"
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        placeholder="100.101.102.103 or nas"
        value={targetText}
        onChangeText={setTargetText}
      />
      <Text className="mx-2 mt-3">Ports</Text>
      <Input
        className="mt-2"
        accessibilityLabel="Ports to forward"
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="numbers-and-punctuation"
        placeholder="8001, 5758"
        value={portsText}
        onChangeText={setPortsText}
      />
      <Text className="text-muted-foreground mx-2 mt-2 text-sm">
        Each port goes to the same port on the server: 8001 for Storyteller,
        5758 for KOSync (BookBridge).
      </Text>
      <Button
        className="mt-3"
        variant={unsaved ? "default" : "outline"}
        onPress={() => void saveServer()}
      >
        <Text>Save</Text>
      </Button>

      <Text variant="h3" className="mt-8">
        Who can use it
      </Text>
      {SHARING.map(({ key, title, description }) => (
        <View key={key} className="mt-3 w-full">
          <View className="w-full flex-row items-center justify-between gap-4">
            <Text maxFontSizeMultiplier={1} className="shrink text-lg">
              {title}
            </Text>
            <Switch
              accessibilityLabel={title}
              checked={config[key]}
              onCheckedChange={(value) =>
                void save({ ...config, [key]: value })
              }
            />
          </View>
          <Text className="text-muted-foreground mt-1 text-sm">
            {description}
          </Text>
          {key === "shareOnLan" && config.shareOnLan && (
            <WifiNetworks
              config={config}
              save={save}
              onLan={lan.length > 0}
              wifiName={wifiName}
              lanShared={lanShared}
              canSeeName={canSeeName}
              canSeeNameInBackground={canSeeNameInBackground}
              onPermissionChange={() => void permissionChanged()}
            />
          )}
        </View>
      ))}
      <Text className="text-muted-foreground mt-3 text-sm">
        Devices can only reach these ports on your server. Mobile data and VPNs
        are never shared.
      </Text>

      <Text variant="h3" className="mt-8">
        Addresses
      </Text>
      {config.shareLocal && (
        <Text className="mt-3 text-sm">
          In Storyteller+:{" "}
          <Text className="font-mono text-sm">
            {urlFor("127.0.0.1", firstPort)}
          </Text>
        </Text>
      )}
      {sharedOutside && status.mdnsName && (
        <View className="mt-2">
          {config.ports.map((port) => (
            <Text key={port} className="text-sm">
              {PORT_LABELS[port]
                ? `${PORT_LABELS[port]} on e-readers: `
                : "E-readers: "}
              <Text className="font-mono text-sm">
                {urlFor(`${status.mdnsName ?? ""}.local`, port)}
              </Text>
            </Text>
          ))}
          <Text className="text-muted-foreground mt-1 text-sm">
            This name works on the Wi-Fi network and the hotspot, whichever you
            share, and stays the same when the phone&rsquo;s address changes.
            Devices that can&rsquo;t look up .local names need an address below.
          </Text>
          {(status.mdnsDeferred ?? []).length > 0 && (
            <Text className="text-muted-foreground mt-1 text-sm">
              {(status.mdnsDeferred ?? []).join(", ")} also answers{" "}
              {status.mdnsName}.local (probably your server), so the phone
              leaves the name to it on that network. Devices there reach the
              server directly.
            </Text>
          )}
        </View>
      )}
      {sharedOnLan &&
        lan.map((host) => (
          <Text key={host} className="mt-2 text-sm">
            On this Wi-Fi:{" "}
            <Text className="font-mono text-sm">{urlFor(host, firstPort)}</Text>
          </Text>
        ))}
      {config.shareOnHotspot &&
        (hotspotHosts.length > 0 ? (
          hotspotHosts.map((host) => (
            <Text key={host} className="mt-2 text-sm">
              On the hotspot:{" "}
              <Text className="font-mono text-sm">
                {urlFor(host, firstPort)}
              </Text>
            </Text>
          ))
        ) : (
          <Text className="text-muted-foreground mt-2 text-sm">
            Android doesn&rsquo;t show this app the hotspot&rsquo;s address, but
            the relay still accepts devices on it. Use the name above, or look
            up the gateway (or router) address in the device&rsquo;s Wi-Fi
            details and use{" "}
            <Text className="font-mono text-sm">
              {"http://<gateway>:" + String(firstPort)}
            </Text>
            . The address shows up here once a device has connected.
          </Text>
        ))}
      {!config.shareOnHotspot && hotspot.length > 0 && (
        <Text className="text-muted-foreground mt-2 text-sm">
          Your hotspot is on ({hotspot.join(", ")}). Turn on sharing with the
          hotspot above so devices on it can use the relay.
        </Text>
      )}

      {config.enabled && status.forwards.length > 0 && (
        <>
          <Text variant="h3" className="mt-8">
            Connections
          </Text>
          {status.forwards.map((forward) => (
            <View key={`${forward.listen} ${forward.target}`} className="mt-2">
              <Text className="font-mono text-sm">
                {forward.filter === "access"
                  ? `${sharedWith.join(" + ")} :${forward.listen.split(":").pop() ?? ""}`
                  : forward.listen}{" "}
                → {forward.target}
              </Text>
              <Text
                className={cn(
                  "text-sm",
                  forward.listening && !forward.dialError
                    ? "text-muted-foreground"
                    : "text-destructive",
                )}
              >
                {forward.listening
                  ? `Open · ${forward.active} active · ${forward.total} total`
                  : `Not listening: ${forward.error ?? "unknown error"}`}
                {forward.dialError
                  ? ` · can't reach server: ${forward.dialError}`
                  : ""}
              </Text>
            </View>
          ))}
        </>
      )}

      <Text variant="h3" className="mt-8">
        Tailscale account
      </Text>
      <Text className="text-muted-foreground mt-2 text-sm">
        This phone joins your tailnet as its own device, storyteller-relay. In
        the Tailscale admin console, turn off key expiry for it so it stays
        logged in. For extra safety, tag it and allow it to reach only these
        ports on your server.
      </Text>
      {canLogOut && (
        <Button className="mt-3" variant="outline" onPress={logOut}>
          <Text>Log out of Tailscale</Text>
        </Button>
      )}
      <Text className="mx-2 mt-4">Auth key (optional)</Text>
      <Input
        className="mt-2"
        accessibilityLabel="Tailscale auth key"
        autoCapitalize="none"
        autoCorrect={false}
        secureTextEntry
        placeholder="tskey-auth-…"
        value={authKeyText}
        onChangeText={setAuthKeyText}
      />
      <Text className="text-muted-foreground mx-2 mt-2 text-sm">
        Instead of logging in with the browser. Only used the first time.
      </Text>
      {authKeyText.trim() !== config.authKey && (
        <Button
          className="mt-3"
          variant="outline"
          onPress={() => void save({ ...config, authKey: authKeyText.trim() })}
        >
          <Text>Save auth key</Text>
        </Button>
      )}

      <Button
        className="mt-8"
        variant="ghost"
        onPress={() => setLog(log === null ? relay.getLog() : null)}
      >
        <Text>{log === null ? "Show relay log" : "Hide relay log"}</Text>
      </Button>
      {log !== null && (
        <>
          <Button variant="ghost" onPress={() => setLog(relay.getLog())}>
            <Text>Refresh log</Text>
          </Button>
          <Text selectable className="font-mono text-xs">
            {log || "Nothing logged yet."}
          </Text>
        </>
      )}
    </KeyboardAwareScrollView>
  )
}
