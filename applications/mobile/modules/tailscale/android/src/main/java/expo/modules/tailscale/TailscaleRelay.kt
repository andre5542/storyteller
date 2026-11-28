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
    /** Accept devices on the Wi-Fi or Ethernet network the phone joined */
    val shareOnLan: Boolean = false,
    /** Accept devices on the phone's hotspot */
    val shareOnHotspot: Boolean = false,
    /** Optional Tailscale auth key, used only for the first login */
    val authKey: String = "",
) {
    fun toJson(): JSONObject = JSONObject()
        .put("enabled", enabled)
        .put("target", target)
        .put("ports", JSONArray(ports))
        .put("shareLocal", shareLocal)
        .put("shareOnLan", shareOnLan)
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
            return RelayConfig(
                enabled = json.optBoolean("enabled", false),
                target = json.optString("target", "").trim(),
                ports = ports,
                shareLocal = json.optBoolean("shareLocal", true),
                shareOnLan = json.optBoolean("shareOnLan", false),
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
