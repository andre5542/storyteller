package expo.modules.tailscale

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import tsrelay.StatusListener
import java.util.concurrent.CopyOnWriteArraySet

const val STOPPED_STATUS = """{"state":"Stopped","forwards":[]}"""

/**
 * Relay settings. They are kept natively, not in the JS database, so the
 * service can start without JS, e.g. after a reboot.
 */
data class RelayConfig(
    val enabled: Boolean = false,
    /** Tailscale IP or MagicDNS name of the server, without a port */
    val target: String = "",
    /** Ports forwarded to the same port on the target */
    val ports: List<Int> = DEFAULT_PORTS,
    /** Accept connections from this phone (Storyteller+ uses 127.0.0.1) */
    val shareLocal: Boolean = true,
    /**
     * Storyteller+ itself switches servers on the forwarded ports to
     * 127.0.0.1 while the relay is connected. Read by the app, not the relay.
     */
    val useInApp: Boolean = false,
    /** Accept devices on the Wi-Fi or Ethernet network the phone joined */
    val shareOnLan: Boolean = false,
    /** With shareOnLan: on every Wi-Fi network, not only [lanNetworks] */
    val lanAnyNetwork: Boolean = false,
    /** With shareOnLan: the Wi-Fi networks (names) the relay is shared on */
    val lanNetworks: List<String> = emptyList(),
    /** Accept devices on the phone's hotspot */
    val shareOnHotspot: Boolean = false,
    /** Optional Tailscale auth key, used only for the first login */
    val authKey: String = "",
) {
    /**
     * Whether the relay may be shared on the Wi-Fi network with this name.
     * An unknown name (or Ethernet) only counts with [lanAnyNetwork].
     */
    fun allowsLan(wifiName: String?): Boolean =
        shareOnLan && (lanAnyNetwork || (wifiName != null && wifiName in lanNetworks))

    /** Sharing that needs the Wi-Fi network's name, which needs location access */
    val needsWifiName: Boolean get() = shareOnLan && !lanAnyNetwork

    fun toJson(): JSONObject = JSONObject()
        .put("enabled", enabled)
        .put("target", target)
        .put("ports", JSONArray(ports))
        .put("shareLocal", shareLocal)
        .put("useInApp", useInApp)
        .put("shareOnLan", shareOnLan)
        .put("lanAnyNetwork", lanAnyNetwork)
        .put("lanNetworks", JSONArray(lanNetworks))
        .put("shareOnHotspot", shareOnHotspot)
        .put("authKey", authKey)

    companion object {
        val DEFAULT_PORTS = listOf(8001, 5758)

        fun fromJson(json: JSONObject): RelayConfig {
            val ports = json.optJSONArray("ports")?.let { array ->
                (0 until array.length())
                    .map { array.optInt(it) }
                    .filter { it in 1..65535 }
                    .distinct()
            } ?: DEFAULT_PORTS
            val shareOnLan = json.optBoolean("shareOnLan", false)
            return RelayConfig(
                enabled = json.optBoolean("enabled", false),
                target = json.optString("target", "").trim(),
                ports = ports,
                shareLocal = json.optBoolean("shareLocal", true),
                useInApp = json.optBoolean("useInApp", false),
                shareOnLan = shareOnLan,
                // Configs saved before the allowlist existed shared on any
                // Wi-Fi network: keep doing so after an update
                lanAnyNetwork = json.optBoolean(
                    "lanAnyNetwork",
                    shareOnLan && !json.has("lanNetworks"),
                ),
                // Not trimmed: a Wi-Fi name may have spaces at either end, and
                // NetworkScanner reports it as it is
                lanNetworks = json.optJSONArray("lanNetworks")?.let { array ->
                    (0 until array.length())
                        .map { array.optString(it) }
                        .filter { it.isNotEmpty() }
                        .distinct()
                } ?: emptyList(),
                shareOnHotspot = json.optBoolean("shareOnHotspot", false),
                authKey = json.optString("authKey", "").trim(),
            )
        }
    }
}

/** Config storage and the status hub shared by the module and the service. */
object TailscaleRelay {
    /** The device name in the tailnet (Tailscale adds a suffix if taken) */
    const val HOSTNAME = "storyteller-relay"

    /** Devices on shared networks can reach the relay at this name + ".local" */
    const val HOTSPOT_NAME = "storyteller"

    private const val PREFS = "tailscale_relay"
    private const val KEY_CONFIG = "config"

    fun loadConfig(context: Context): RelayConfig {
        val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getString(KEY_CONFIG, null) ?: return RelayConfig()
        return try {
            RelayConfig.fromJson(JSONObject(raw))
        } catch (e: Exception) {
            RelayConfig()
        }
    }

    fun saveConfig(context: Context, config: RelayConfig) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_CONFIG, config.toJson().toString())
            .apply()
    }

    /** Hotspot addresses found by the relay service's last network scan */
    @Volatile
    var hotspotAddresses: List<String> = emptyList()

    /** The phone's Wi-Fi/Ethernet addresses ("a.b.c.d/24") from that scan */
    @Volatile
    var lanAddresses: List<String> = emptyList()

    /**
     * Name of the Wi-Fi network the phone joined, or null when it isn't on
     * Wi-Fi or Android hides the name (no location access, or Location off)
     */
    @Volatile
    var wifiName: String? = null

    /** Whether the relay is shared on that network right now */
    @Volatile
    var lanShared: Boolean = false

    /** Latest status JSON from the Go side (see GetStatus in tsrelay.go) */
    @Volatile
    var status: String = STOPPED_STATUS
        private set

    private val listeners = CopyOnWriteArraySet<(String) -> Unit>()

    fun addStatusListener(listener: (String) -> Unit) {
        listeners.add(listener)
    }

    fun removeStatusListener(listener: (String) -> Unit) {
        listeners.remove(listener)
    }

    private fun emit(statusJson: String) {
        status = statusJson
        for (listener in listeners) {
            runCatching { listener(statusJson) }
        }
    }

    /** Reports a failure that happened before Go could report it itself. */
    fun reportError(message: String?) {
        emit(
            JSONObject()
                .put("state", "Error")
                .put("error", message ?: "Unknown error")
                .put("forwards", JSONArray())
                .toString()
        )
    }

    fun reportStopped() {
        emit(STOPPED_STATUS)
    }

    val goListener: StatusListener = object : StatusListener {
        override fun onStatus(statusJSON: String) {
            emit(statusJSON)
        }
    }
}
