package expo.modules.tailscale

import android.content.Context
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.net.Inet4Address
import java.net.NetworkInterface

/**
 * Reads the device's network interfaces for Tailscale, and finds the
 * addresses of the phone's hotspot (or USB/Bluetooth tethering).
 */
object NetworkScanner {
    data class Snapshot(
        /** All interfaces, in the JSON format tsrelay.SetInterfaces expects */
        val interfacesJson: String,
        /** Interface of the default (upstream) network, or "" */
        val defaultInterface: String,
        /** IPv4 addresses of tethering interfaces, e.g. 192.168.84.1 */
        val hotspotAddresses: List<String>,
        /** One line per interface, for the relay log */
        val description: String,
    )

    // Android's tethering broadcast. Its constants are hidden from the SDK,
    // but the broadcast is sticky and readable by apps; hotspot and proxy
    // apps use it to learn which interfaces are being shared.
    private const val ACTION_TETHER_STATE_CHANGED = "android.net.conn.TETHER_STATE_CHANGED"
    private const val EXTRA_ACTIVE_TETHER = "tetherArray"

    // Never treated as a hotspot by the fallback check: cellular, VPN,
    // loopback, Wi-Fi Direct, 464xlat and other virtual interfaces.
    private val nonTetherPrefixes = listOf(
        "lo", "rmnet", "ccmni", "tun", "ppp", "dummy", "v4-", "clat",
        "ip6tnl", "sit", "ifb", "p2p", "aware", "nan", "tailscale",
    )

    /** Names of the interfaces Android reports as tethered right now. */
    private fun tetheredInterfaces(context: Context): Set<String>? {
        return try {
            val filter = IntentFilter(ACTION_TETHER_STATE_CHANGED)
            val sticky = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                context.registerReceiver(null, filter, Context.RECEIVER_NOT_EXPORTED)
            } else {
                context.registerReceiver(null, filter)
            }
            sticky?.getStringArrayListExtra(EXTRA_ACTIVE_TETHER)?.toSet()
        } catch (e: Exception) {
            null
        }
    }

    fun scan(context: Context): Snapshot {
        val cm = context.getSystemService(ConnectivityManager::class.java)
        val defaultInterface = cm?.activeNetwork
            ?.let { cm.getLinkProperties(it)?.interfaceName }
            ?: ""

        // Every network Android knows is upstream: Wi-Fi the phone joined,
        // cellular, VPNs. Tethering interfaces are downstream and aren't
        // networks, which is what tells the hotspot apart from, say, a café's
        // Wi-Fi that the phone is connected to.
        val upstream = mutableSetOf<String>()
        @Suppress("DEPRECATION")
        cm?.allNetworks?.forEach { network ->
            cm.getLinkProperties(network)?.interfaceName?.let(upstream::add)
        }
        val tethered = tetheredInterfaces(context)

        val interfaces = JSONArray()
        val hotspot = mutableListOf<String>()
        val description = StringBuilder()
        val all = try {
            NetworkInterface.getNetworkInterfaces()?.toList().orEmpty()
        } catch (e: Exception) {
            emptyList()
        }

        for (ni in all) {
            val name = ni.name ?: continue
            val up = runCatching { ni.isUp }.getOrDefault(false)
            val loopback = runCatching { ni.isLoopback }.getOrDefault(false)
            val addrs = JSONArray()
            val privateV4 = mutableListOf<String>()
            val allV4 = mutableListOf<String>()
            for (ia in ni.interfaceAddresses.orEmpty()) {
                val addr = ia?.address ?: continue
                val host = addr.hostAddress?.substringBefore('%') ?: continue
                addrs.put("$host/${ia.networkPrefixLength}")
                if (addr is Inet4Address) {
                    allV4.add(host)
                    if (addr.isSiteLocalAddress) privateV4.add(host)
                }
            }
            interfaces.put(
                JSONObject()
                    .put("name", name)
                    .put("index", ni.index)
                    .put("mtu", runCatching { ni.mtu }.getOrDefault(1500))
                    .put("up", up)
                    .put("loopback", loopback)
                    .put("addrs", addrs)
            )

            // Android's own list is authoritative; the name-based check is a
            // fallback for devices where the broadcast isn't available.
            val isTether = when {
                !up || loopback || name in upstream -> false
                tethered != null && name in tethered -> true
                else -> nonTetherPrefixes.none { name.startsWith(it) } && privateV4.isNotEmpty()
            }
            if (isTether) hotspot.addAll(if (tethered?.contains(name) == true) allV4 else privateV4)

            if (!loopback) {
                val tags = buildList {
                    if (!up) add("down")
                    if (name in upstream) add("network")
                    if (name == defaultInterface) add("default")
                    if (tethered?.contains(name) == true) add("tethered")
                    if (isTether) add("hotspot")
                }
                description.append("  $name ${allV4.joinToString(",").ifEmpty { "(no IPv4)" }}")
                if (tags.isNotEmpty()) description.append(" [${tags.joinToString(", ")}]")
                description.append('\n')
            }
        }

        val header = when {
            tethered == null -> "Interfaces (Android's tethering list unavailable):"
            tethered.isEmpty() -> "Interfaces (Android reports no tethering):"
            else -> "Interfaces (Android reports tethering on ${tethered.joinToString(", ")}):"
        }
        return Snapshot(
            interfaces.toString(),
            defaultInterface,
            hotspot.distinct(),
            header + "\n" + description.toString().trimEnd(),
        )
    }
}
