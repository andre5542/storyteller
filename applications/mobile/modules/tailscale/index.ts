import {
  type EventSubscription,
  requireOptionalNativeModule,
} from "expo-modules-core"
import { Platform } from "react-native"

/** Backend state from Tailscale, plus "Stopped" and "Error" from the relay */
export type RelayState =
  | "Stopped"
  | "Starting"
  | "NoState"
  | "NeedsLogin"
  | "NeedsMachineAuth"
  | "Running"
  | "Error"
  | (string & {})

export type RelayForward = {
  /** Local address, e.g. 127.0.0.1:8001, or 0.0.0.0:8001 with sharing on */
  listen: string
  /** Tailnet address, e.g. 100.101.102.103:8001 */
  target: string
  /** "access": accepts only the networks shared in the relay settings */
  filter?: string
  listening: boolean
  /** Why listening failed */
  error?: string
  /** Last error connecting to the target, cleared on success */
  dialError?: string
  active: number
  total: number
}

export type RelayStatus = {
  state: RelayState
  /** Open this to log in, while state is NeedsLogin */
  authURL?: string
  /** This device's MagicDNS name */
  name?: string
  ips?: string[]
  error?: string
  forwards: RelayForward[]
  /** Hotspot addresses e-readers have connected to */
  hotspotSeen?: string[]
  /** Answered over mDNS on the shared networks, without ".local" */
  mdnsName?: string
}

export type RelayConfig = {
  enabled: boolean
  /** Tailscale IP or MagicDNS name of the server */
  target: string
  ports: number[]
  /** This phone's apps, at 127.0.0.1 */
  shareLocal: boolean
  /** Devices on the Wi-Fi network the phone joined */
  shareOnLan: boolean
  /** Devices on the phone's hotspot */
  shareOnHotspot: boolean
  /** Optional, only used for the first login */
  authKey: string
}

type NativeTailscale = {
  getStatus(): string
  getConfig(): string
  setConfig(configJson: string): Promise<void>
  login(): Promise<void>
  logout(): Promise<void>
  getLog(): string
  getHotspotAddresses(): string[]
  getLanAddresses(): string[]
  addListener(
    eventName: "onStatusChanged",
    listener: (event: { status: string }) => void,
  ): EventSubscription
}

const native =
  Platform.OS === "android"
    ? requireOptionalNativeModule<NativeTailscale>("Tailscale")
    : null

const STOPPED: RelayStatus = { state: "Stopped", forwards: [] }

function parseStatus(json: string): RelayStatus {
  try {
    return { ...STOPPED, ...(JSON.parse(json) as Partial<RelayStatus>) }
  } catch {
    return { ...STOPPED, state: "Error", error: "Unreadable status" }
  }
}

export const DEFAULT_RELAY_CONFIG: RelayConfig = {
  enabled: false,
  target: "",
  ports: [8001, 5758],
  shareLocal: true,
  shareOnLan: false,
  shareOnHotspot: false,
  authKey: "",
}

/** The Tailscale relay (Android only). null where it isn't available. */
export const TailscaleRelay = native && {
  getStatus(): RelayStatus {
    return parseStatus(native.getStatus())
  },
  getConfig(): RelayConfig {
    try {
      return {
        ...DEFAULT_RELAY_CONFIG,
        ...(JSON.parse(native.getConfig()) as Partial<RelayConfig>),
      }
    } catch {
      return DEFAULT_RELAY_CONFIG
    }
  },
  setConfig(config: RelayConfig): Promise<void> {
    return native.setConfig(JSON.stringify(config))
  },
  login(): Promise<void> {
    return native.login()
  },
  logout(): Promise<void> {
    return native.logout()
  },
  getLog(): string {
    return native.getLog()
  },
  /** Hotspot addresses from the relay service's last network scan */
  getHotspotAddresses(): string[] {
    return native.getHotspotAddresses()
  },
  /** The phone's addresses on the Wi-Fi network it joined */
  getLanAddresses(): string[] {
    return native.getLanAddresses()
  },
  addStatusListener(listener: (status: RelayStatus) => void) {
    return native.addListener("onStatusChanged", ({ status }) => {
      listener(parseStatus(status))
    })
  },
}
