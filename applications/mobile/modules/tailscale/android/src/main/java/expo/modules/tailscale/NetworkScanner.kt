package expo.modules.tailscale

import android.content.Context
import android.net.ConnectivityManager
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
    )

    // Never treated as a hotspot: cellular, VPN, loopback, Wi-Fi Direct,
    // 464xlat and other virtual interfaces.
    private val nonTetherPrefixes = listOf(
        "lo", "rmnet", "ccmni", "tun", "ppp", "dummy", "v4-", "clat",
        "ip6tnl", "sit", "ifb", "p2p", "aware", "nan", "tailscale",
    )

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

        val interfaces = JSONArray()
        val hotspot = mutableListOf<String>()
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
            for (ia in ni.interfaceAddresses.orEmpty()) {
                val addr = ia?.address ?: continue
                val host = addr.hostAddress?.substringBefore('%') ?: continue
                addrs.put("$host/${ia.networkPrefixLength}")
                if (addr is Inet4Address && addr.isSiteLocalAddress) {
                    privateV4.add(host)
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

            val isTether = up && !loopback && name !in upstream &&
                nonTetherPrefixes.none { name.startsWith(it) }
            if (isTether) hotspot.addAll(privateV4)
        }

        return Snapshot(interfaces.toString(), defaultInterface, hotspot.distinct())
    }
}
