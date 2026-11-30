package expo.modules.tailscale

import android.content.Context
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.wifi.WifiInfo
import android.net.wifi.WifiManager
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import tsrelay.Tsrelay
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.util.concurrent.ConcurrentHashMap

/**
 * Reads the device's network interfaces for Tailscale, the addresses of the
 * phone's own networks (which the relay never serves), and the address of
 * the phone's hotspot if it can be found.
 */
object NetworkScanner {
    data class Snapshot(
        /** All interfaces, in the JSON format tsrelay.SetInterfaces expects */
        val interfacesJson: String,
        /** Interface of the default (upstream) network, or "" */
        val defaultInterface: String,
        /** Addresses of the networks the phone itself uses */
        val upstreamAddresses: List<String>,
        /** IPv4 addresses with prefix ("a.b.c.d/24") of the Wi-Fi or Ethernet
         * networks among those: the "LAN" the relay can be shared with */
        val lanAddresses: List<String>,
        /** Network.getNetworkHandle() of that Wi-Fi network, or 0 */
        val lanNetworkHandle: Long,
        /** That Wi-Fi network's name, or null (Ethernet, or Android hides it) */
        val lanWifiName: String?,
        /** IPv4 addresses of the hotspot (or USB/Bluetooth tethering) */
        val hotspotAddresses: List<String>,
        /** For the relay log */
        val description: String,
    )

    // Android's tethering broadcast. Its constants are hidden from the SDK,
    // but the broadcast is sticky and readable by apps.
    private const val ACTION_TETHER_STATE_CHANGED = "android.net.conn.TETHER_STATE_CHANGED"
    private const val EXTRA_ACTIVE_TETHER = "tetherArray"

    // Never treated as a hotspot by the name-based check: cellular, VPN,
    // loopback, Wi-Fi Direct, 464xlat and other virtual interfaces.
    private val nonTetherPrefixes = listOf(
        "lo", "rmnet", "ccmni", "tun", "ppp", "dummy", "v4-", "clat",
        "ip6tnl", "sit", "ifb", "p2p", "aware", "nan", "tailscale",
    )

    /**
     * Hotspot networks reported through a NET_CAPABILITY_LOCAL_NETWORK
     * request (Android 15+), kept up to date by the relay service.
     */
    val localNetworks = ConcurrentHashMap<Network, LinkProperties>()

    /**
     * Wi-Fi network names, from the relay service's Wi-Fi callback. Android
     * only shows them to an app with location access while Location is on.
     */
    val wifiNames = ConcurrentHashMap<Network, String>()

    /** The network name in Wi-Fi capabilities, or null where it's hidden */
    fun wifiName(caps: NetworkCapabilities?): String? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return null
        val info = caps?.transportInfo as? WifiInfo ?: return null
        return normalizeSsid(info.ssid)
    }

    /** Android quotes UTF-8 names; a name it can't decode stays in hex. */
    fun normalizeSsid(raw: String?): String? {
        val ssid = raw?.trim() ?: return null
        if (ssid.isEmpty() || ssid == "<unknown ssid>") return null
        return if (ssid.length >= 2 && ssid.startsWith('"') && ssid.endsWith('"')) {
            ssid.substring(1, ssid.length - 1).ifEmpty { null }
        } else {
            ssid
        }
    }

    /** Before Android 12, the connected network's name came from WifiManager. */
    @Suppress("DEPRECATION")
    private fun legacyWifiName(context: Context): String? {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) return null
        return try {
            val wifi = context.applicationContext.getSystemService(WifiManager::class.java)
            normalizeSsid(wifi?.connectionInfo?.ssid)
        } catch (e: Exception) {
            null
        }
    }

    private fun tetheredInterfaces(context: Context): Set<String>? = try {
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

    private fun isLocalNetwork(caps: NetworkCapabilities?): Boolean =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM &&
            caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_LOCAL_NETWORK) == true

    private fun privateV4(lp: LinkProperties): List<String> =
        lp.linkAddresses.mapNotNull { la ->
            val addr = la.address
            if (addr is Inet4Address && addr.isSiteLocalAddress) addr.hostAddress else null
        }

    /**
     * Asks the kernel which local address it would use to reach a host in
     * each 192.168.x.0/24. Connecting a UDP socket sends nothing. A hotspot
     * subnet answers with the phone's address on it.
     */
    private fun probeHotspot(upstream: Set<String>): List<String> {
        val found = mutableListOf<String>()
        for (x in 0..255) {
            try {
                DatagramSocket().use { socket ->
                    socket.connect(
                        InetAddress.getByAddress(byteArrayOf(192.toByte(), 168.toByte(), x.toByte(), 2)),
                        9,
                    )
                    val local = socket.localAddress
                    if (local is Inet4Address) {
                        val b = local.address
                        val sameSubnet = (b[0].toInt() and 0xff) == 192 &&
                            (b[1].toInt() and 0xff) == 168 &&
                            (b[2].toInt() and 0xff) == x
                        val host = local.hostAddress
                        if (sameSubnet && host != null && host !in upstream) found.add(host)
                    }
                }
            } catch (e: Exception) {
                // No route to this subnet
            }
        }
        return found.distinct()
    }

    /** @param probe also try the route probe if nothing else finds the hotspot */
    fun scan(context: Context, probe: Boolean): Snapshot {
        val cm = context.getSystemService(ConnectivityManager::class.java)
        val defaultInterface = cm?.activeNetwork
            ?.let { cm.getLinkProperties(it)?.interfaceName }
            ?: ""

        val description = StringBuilder()
        val hotspot = linkedMapOf<String, String>() // address -> how it was found

        // The phone's own networks: Wi-Fi it joined, cellular, VPNs. Android
        // 15+ may also list the hotspot here, marked as a local network.
        val upstreamNames = mutableSetOf<String>()
        val upstreamAddrs = mutableSetOf<String>()
        val lanAddrs = mutableListOf<String>()
        var lanHandle = 0L
        var lanWifiName: String? = null
        @Suppress("DEPRECATION")
        val networks = cm?.allNetworks.orEmpty().toList() + localNetworks.keys
        for (network in networks.distinct()) {
            val lp = cm?.getLinkProperties(network) ?: localNetworks[network] ?: continue
            val name = lp.interfaceName ?: "?"
            val caps = cm?.getNetworkCapabilities(network)
            if (isLocalNetwork(caps) || localNetworks.containsKey(network)) {
                privateV4(lp).forEach { hotspot.putIfAbsent(it, "local network") }
                description.append("  network $name ${privateV4(lp).joinToString(",")} [local, hotspot]\n")
                continue
            }
            upstreamNames.add(name)
            val addrs = lp.linkAddresses.mapNotNull { it.address?.hostAddress?.substringBefore('%') }
            upstreamAddrs.addAll(addrs)
            val isLan = caps != null && !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) &&
                (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
                    caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))
            if (isLan) {
                if (lanHandle == 0L) {
                    lanHandle = network.networkHandle
                    if (caps?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true) {
                        lanWifiName = wifiNames[network] ?: wifiName(caps) ?: legacyWifiName(context)
                    }
                }
                lp.linkAddresses.forEach { la ->
                    val addr = la.address
                    if (addr is Inet4Address) lanAddrs.add("${addr.hostAddress}/${la.prefixLength}")
                }
            }
            val wifiTag = when {
                !isLan -> ""
                network.networkHandle == lanHandle && lanWifiName != null -> " [Wi-Fi \"$lanWifiName\"]"
                else -> " [Wi-Fi]"
            }
            val tag = wifiTag + if (name == defaultInterface) " [default]" else ""
            description.append("  network $name ${addrs.filter { !it.contains(':') }.joinToString(",").ifEmpty { "(no IPv4)" }}$tag\n")
        }

        // Interfaces, for Tailscale, and the older ways to find the hotspot
        val tethered = tetheredInterfaces(context)
        val interfaces = JSONArray()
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
            val v4 = mutableListOf<String>()
            for (ia in ni.interfaceAddresses.orEmpty()) {
                val addr = ia?.address ?: continue
                val host = addr.hostAddress?.substringBefore('%') ?: continue
                addrs.put("$host/${ia.networkPrefixLength}")
                if (addr is Inet4Address && addr.isSiteLocalAddress) v4.add(host)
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
            if (!up || loopback || name in upstreamNames) continue
            val how = when {
                tethered?.contains(name) == true -> "tethering list"
                nonTetherPrefixes.none { name.startsWith(it) } -> "interface $name"
                else -> null
            }
            if (how != null) v4.filter { it !in upstreamAddrs }.forEach { hotspot.putIfAbsent(it, how) }
        }
        description.append(
            "  interfaces: " + all.filter { runCatching { !it.isLoopback }.getOrDefault(true) }
                .joinToString(", ") { it.name } + "\n"
        )
        description.append(
            when {
                tethered == null -> "  tethering list: unavailable\n"
                tethered.isEmpty() -> "  tethering list: empty\n"
                else -> "  tethering list: ${tethered.joinToString(", ")}\n"
            }
        )

        // The kernel's own list (the SIOCGIFCONF ioctl), in case Android
        // leaves the hotspot out of the list NetworkInterface reads but
        // not out of this one.
        try {
            val list = JSONArray(Tsrelay.listIPv4Interfaces())
            val entries = mutableListOf<String>()
            for (i in 0 until list.length()) {
                val entry = list.optJSONObject(i) ?: continue
                val name = entry.optString("name")
                val addr = entry.optString("addr")
                entries.add("$name $addr/${entry.optInt("prefix", -1)}")
                if (name.isEmpty() || name in upstreamNames || addr in upstreamAddrs) continue
                if (nonTetherPrefixes.any { name.startsWith(it) }) continue
                // A numeric address, so this doesn't look anything up
                val ip = runCatching { InetAddress.getByName(addr) }.getOrNull()
                if (ip is Inet4Address && ip.isSiteLocalAddress) {
                    hotspot.putIfAbsent(addr, "kernel list, $name")
                }
            }
            description.append("  kernel list: ${entries.joinToString(", ").ifEmpty { "nothing" }}\n")
        } catch (e: Throwable) {
            description.append("  kernel list: failed (${e.message})\n")
        }

        if (probe && hotspot.isEmpty()) {
            val probed = probeHotspot(upstreamAddrs)
            probed.forEach { hotspot.putIfAbsent(it, "route probe") }
            description.append("  route probe: ${probed.joinToString(", ").ifEmpty { "nothing" }}\n")
        }

        val result = if (hotspot.isEmpty()) {
            "No hotspot address found"
        } else {
            "Hotspot: " + hotspot.entries.joinToString(", ") { "${it.key} (${it.value})" }
        }
        return Snapshot(
            interfaces.toString(),
            defaultInterface,
            upstreamAddrs.toList(),
            lanAddrs.distinct(),
            lanHandle,
            lanWifiName,
            hotspot.keys.toList(),
            "Network scan:\n" + description.toString() + result,
        )
    }
}
