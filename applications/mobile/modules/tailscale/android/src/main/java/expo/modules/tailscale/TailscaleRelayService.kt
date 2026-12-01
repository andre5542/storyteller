package expo.modules.tailscale

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.Manifest
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import tsrelay.Tsrelay
import java.io.File
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * Keeps the Tailscale relay running while the app is in the background, so
 * e-readers on the hotspot can sync with the phone in a pocket.
 */
class TailscaleRelayService : Service() {
    companion object {
        private const val TAG = "TailscaleRelay"
        const val ACTION_REFRESH = "expo.modules.tailscale.REFRESH"
        const val ACTION_STOP = "expo.modules.tailscale.STOP"
        private const val CHANNEL_ID = "tailscale_relay"
        private const val NOTIFICATION_ID = 7341

        // Turning the hotspot on or off doesn't change any network Android
        // reports, so check the interfaces regularly as well.
        private const val REFRESH_INTERVAL_MS = 10_000L

        fun start(context: Context) {
            ContextCompat.startForegroundService(
                context,
                Intent(context, TailscaleRelayService::class.java),
            )
        }

        /** Re-reads the config and network, e.g. after a settings change. */
        fun refresh(context: Context) {
            ContextCompat.startForegroundService(
                context,
                Intent(context, TailscaleRelayService::class.java).setAction(ACTION_REFRESH),
            )
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, TailscaleRelayService::class.java))
        }
    }

    private val handler = Handler(Looper.getMainLooper())

    // Go calls run here, one at a time and off the main thread.
    private val executor: ExecutorService = Executors.newSingleThreadExecutor()
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private var localNetworkCallback: ConnectivityManager.NetworkCallback? = null
    private var wifiCallback: ConnectivityManager.NetworkCallback? = null

    // Hotspot on/off doesn't change any network, but Android broadcasts it
    private val tetherReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = refreshAsync()
    }
    private var tetherReceiverRegistered = false

    // Only touched on the executor thread
    private var lastScanSummary: String? = null
    private var lastLanDecision: String? = null
    private var multicastLock: WifiManager.MulticastLock? = null
    private var lastNotificationText: String? = null

    private val statusListener: (String) -> Unit = { status ->
        handler.post { updateNotification(status) }
    }

    private val periodicRefresh = object : Runnable {
        override fun run() {
            refreshAsync()
            handler.postDelayed(this, REFRESH_INTERVAL_MS)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createChannel()
        startInForeground("Connecting to Tailscale…")
        TailscaleRelay.addStatusListener(statusListener)
        registerNetworkCallback()
        executor.execute { startNode() }
        handler.postDelayed(periodicRefresh, REFRESH_INTERVAL_MS)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Every startForegroundService() call must be answered with
        // startForeground(), even when the service is already running.
        startInForeground(lastNotificationText ?: "Connecting to Tailscale…")

        if (intent?.action == ACTION_STOP) {
            val config = TailscaleRelay.loadConfig(this)
            TailscaleRelay.saveConfig(this, config.copy(enabled = false))
            stopSelf()
            return START_NOT_STICKY
        }
        if (!TailscaleRelay.loadConfig(this).enabled) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (intent?.action == ACTION_REFRESH) {
            // Location access may have just been granted: Android only shows
            // the Wi-Fi network's name to callbacks registered with it.
            registerWifiCallback()
        }
        refreshAsync()
        return START_STICKY
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        unregisterNetworkCallback()
        TailscaleRelay.removeStatusListener(statusListener)
        executor.execute {
            setMulticastLock(false)
            runCatching { Tsrelay.stop() }
            // After any queued refresh, so the screen doesn't show sharing
            // on a network while the relay is off
            TailscaleRelay.hotspotAddresses = emptyList()
            TailscaleRelay.lanAddresses = emptyList()
            TailscaleRelay.wifiName = null
            TailscaleRelay.lanShared = false
            TailscaleRelay.reportStopped()
        }
        executor.shutdown()
        super.onDestroy()
    }

    private fun startNode() {
        try {
            val major = Build.VERSION.RELEASE.takeWhile { it.isDigit() }.toIntOrNull() ?: 0
            Tsrelay.setAndroidVersion(major.toLong())
            // Interfaces first: Tailscale reads them as it starts.
            pushNetworkState()
            val config = TailscaleRelay.loadConfig(this)
            Tsrelay.start(
                File(filesDir, "tsrelay").absolutePath,
                File(cacheDir, "tsrelay").absolutePath,
                TailscaleRelay.HOSTNAME,
                config.authKey,
                TailscaleRelay.goListener,
            )
            applyForwards()
        } catch (e: Throwable) {
            Log.e(TAG, "Starting the Tailscale relay failed", e)
            TailscaleRelay.reportError(e.message ?: e.toString())
        }
    }

    private fun refreshAsync() {
        if (executor.isShutdown) return
        try {
            executor.execute {
                try {
                    pushNetworkState()
                    applyForwards()
                } catch (e: Throwable) {
                    Log.w(TAG, "Refreshing the relay failed", e)
                }
            }
        } catch (e: java.util.concurrent.RejectedExecutionException) {
            // Shutting down
        }
    }

    private fun pushNetworkState() {
        val config = TailscaleRelay.loadConfig(this)
        val snapshot = NetworkScanner.scan(this, probe = config.shareOnHotspot)
        TailscaleRelay.hotspotAddresses = snapshot.hotspotAddresses
        TailscaleRelay.lanAddresses = snapshot.lanAddresses
        TailscaleRelay.wifiName = snapshot.lanWifiName
        // Before the forwards change: they tell the relay which network a
        // connection came from.
        Tsrelay.setUpstreamAddresses(JSONArray(snapshot.upstreamAddresses).toString())
        Tsrelay.setLanAddresses(JSONArray(snapshot.lanAddresses).toString())
        // Direct mDNS replies to Wi-Fi devices go out through this network,
        // even when mobile data is the phone's default
        Tsrelay.setLanNetworkHandle(snapshot.lanNetworkHandle)
        Tsrelay.setInterfaces(snapshot.interfacesJson, snapshot.defaultInterface)

        // Log what the scan found whenever it changes, so a hotspot that
        // isn't picked up can be diagnosed from the relay log.
        if (snapshot.description != lastScanSummary) {
            lastScanSummary = snapshot.description
            Tsrelay.note(snapshot.description)
        }
    }

    private fun applyForwards() {
        val config = TailscaleRelay.loadConfig(this)
        val shareOnLan = lanAllowed(config)
        Tsrelay.setAccess(config.shareLocal, shareOnLan, config.shareOnHotspot)
        val sharedOutside = shareOnLan || config.shareOnHotspot
        val specs = JSONArray()
        if (config.target.isNotEmpty()) {
            val target = if (config.target.contains(':') && !config.target.startsWith("[")) {
                "[${config.target}]"
            } else {
                config.target
            }
            // Shared beyond this phone, listen on every interface, because
            // some phones don't show apps the hotspot's address. The Go side
            // then only accepts connections from the shared networks.
            for (port in config.ports) {
                val spec = JSONObject().put("target", "$target:$port")
                when {
                    sharedOutside -> spec.put("listen", "0.0.0.0:$port").put("filter", "access")
                    config.shareLocal -> spec.put("listen", "127.0.0.1:$port")
                    else -> continue
                }
                specs.put(spec)
            }
        }
        Tsrelay.setForwards(specs.toString())

        // Answer storyteller.local on the shared networks, so devices there
        // don't need the phone's address, which changes
        val answerOn = mutableListOf<String>()
        if (config.shareOnHotspot) answerOn += TailscaleRelay.hotspotAddresses
        if (shareOnLan) answerOn += TailscaleRelay.lanAddresses
        Tsrelay.setAnswerAddresses(JSONArray(answerOn).toString())
        val name = if (sharedOutside && config.target.isNotEmpty()) TailscaleRelay.HOTSPOT_NAME else ""
        try {
            Tsrelay.setMdnsName(name)
        } catch (e: Exception) {
            // Logged by the Go side; retried on the next refresh
        }
        // Wi-Fi drops multicast (mDNS queries) unless an app asks for it
        setMulticastLock(shareOnLan && name.isNotEmpty())
    }

    /**
     * Whether the relay is shared on the Wi-Fi network the phone is on now:
     * only on the networks the user allowed, unless they chose any network.
     * When Android hides the network's name, it isn't shared.
     */
    private fun lanAllowed(config: RelayConfig): Boolean {
        val wifi = TailscaleRelay.wifiName
        val onLan = TailscaleRelay.lanAddresses.isNotEmpty()
        val allowed = onLan && config.allowsLan(wifi)
        TailscaleRelay.lanShared = allowed
        val decision = when {
            !config.shareOnLan || !onLan -> null
            config.lanAnyNetwork -> "Wi-Fi: shared on any network${wifi?.let { " (now \"$it\")" } ?: ""}"
            allowed -> "Wi-Fi: shared on \"$wifi\", one of the allowed networks"
            wifi == null -> "Wi-Fi: not shared, because Android hides this network's name " +
                "(Storyteller+ needs location access, and Location must be on)"
            else -> "Wi-Fi: not shared on \"$wifi\", which isn't one of the allowed networks"
        }
        if (decision != null && decision != lastLanDecision) Tsrelay.note(decision)
        lastLanDecision = decision
        return allowed
    }

    private fun setMulticastLock(wanted: Boolean) {
        try {
            if (wanted && multicastLock == null) {
                val wifi = applicationContext.getSystemService(WifiManager::class.java) ?: return
                multicastLock = wifi.createMulticastLock("storyteller-relay-mdns").apply {
                    setReferenceCounted(false)
                    acquire()
                }
            } else if (!wanted) {
                multicastLock?.let { if (it.isHeld) it.release() }
                multicastLock = null
            }
        } catch (e: Exception) {
            Log.w(TAG, "Couldn't change the Wi-Fi multicast lock", e)
        }
    }

    private fun registerNetworkCallback() {
        val cm = getSystemService(ConnectivityManager::class.java) ?: return
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) = refreshAsync()
            override fun onLost(network: Network) = refreshAsync()
            override fun onLinkPropertiesChanged(network: Network, lp: android.net.LinkProperties) =
                refreshAsync()
        }
        try {
            cm.registerNetworkCallback(
                NetworkRequest.Builder()
                    .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                    .build(),
                callback,
            )
            networkCallback = callback
        } catch (e: Exception) {
            Log.w(TAG, "Couldn't watch network changes", e)
        }

        // Android 15+ can report the hotspot as a local network, but only to
        // a request that asks for one.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            val local = object : ConnectivityManager.NetworkCallback() {
                override fun onLinkPropertiesChanged(network: Network, lp: LinkProperties) {
                    NetworkScanner.localNetworks[network] = lp
                    refreshAsync()
                }

                override fun onLost(network: Network) {
                    NetworkScanner.localNetworks.remove(network)
                    refreshAsync()
                }
            }
            try {
                cm.registerNetworkCallback(
                    NetworkRequest.Builder()
                        .addCapability(NetworkCapabilities.NET_CAPABILITY_LOCAL_NETWORK)
                        .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                        .build(),
                    local,
                )
                localNetworkCallback = local
            } catch (e: Exception) {
                Log.w(TAG, "Couldn't watch local networks", e)
            }
        }

        registerWifiCallback()

        try {
            val filter = IntentFilter("android.net.conn.TETHER_STATE_CHANGED")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                registerReceiver(tetherReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
            } else {
                registerReceiver(tetherReceiver, filter)
            }
            tetherReceiverRegistered = true
        } catch (e: Exception) {
            Log.w(TAG, "Couldn't watch hotspot changes", e)
        }
    }

    /**
     * Follows the names of the Wi-Fi networks the phone joins. From Android
     * 12, a callback only gets them when registered with
     * FLAG_INCLUDE_LOCATION_INFO, and only while the app has location access.
     * Registering again makes Android send the current name right away.
     */
    private fun registerWifiCallback() {
        val cm = getSystemService(ConnectivityManager::class.java) ?: return
        wifiCallback?.let { runCatching { cm.unregisterNetworkCallback(it) } }
        wifiCallback = null
        val callback = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            object : ConnectivityManager.NetworkCallback(
                ConnectivityManager.NetworkCallback.FLAG_INCLUDE_LOCATION_INFO,
            ) {
                override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) =
                    noteWifiName(network, caps)

                override fun onLost(network: Network) = forgetWifiName(network)
            }
        } else {
            object : ConnectivityManager.NetworkCallback() {
                override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) =
                    noteWifiName(network, caps)

                override fun onLost(network: Network) = forgetWifiName(network)
            }
        }
        try {
            cm.registerNetworkCallback(
                NetworkRequest.Builder()
                    .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                    .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                    .build(),
                callback,
            )
            wifiCallback = callback
        } catch (e: Exception) {
            Log.w(TAG, "Couldn't watch Wi-Fi networks", e)
        }
    }

    private fun noteWifiName(network: Network, caps: NetworkCapabilities) {
        val name = NetworkScanner.wifiName(caps)
        val previous = if (name != null) {
            NetworkScanner.wifiNames.put(network, name)
        } else {
            NetworkScanner.wifiNames.remove(network)
        }
        if (previous != name) refreshAsync()
    }

    private fun forgetWifiName(network: Network) {
        if (NetworkScanner.wifiNames.remove(network) != null) refreshAsync()
    }

    private fun unregisterNetworkCallback() {
        if (tetherReceiverRegistered) {
            tetherReceiverRegistered = false
            runCatching { unregisterReceiver(tetherReceiver) }
        }
        val cm = getSystemService(ConnectivityManager::class.java)
        for (callback in listOfNotNull(networkCallback, localNetworkCallback, wifiCallback)) {
            runCatching { cm?.unregisterNetworkCallback(callback) }
        }
        networkCallback = null
        localNetworkCallback = null
        wifiCallback = null
        NetworkScanner.localNetworks.clear()
        NetworkScanner.wifiNames.clear()
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = getSystemService(NotificationManager::class.java) ?: return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Tailscale relay",
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = "Shown while the Tailscale relay is running"
            setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
    }

    private fun buildNotification(text: String): Notification {
        val openApp = packageManager.getLaunchIntentForPackage(packageName)?.let {
            PendingIntent.getActivity(
                this, 0, it,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        }
        val stop = PendingIntent.getService(
            this, 1,
            Intent(this, TailscaleRelayService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_tailscale_relay)
            .setContentTitle("Tailscale relay")
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setContentIntent(openApp)
            .addAction(0, "Turn off", stop)
            .build()
    }

    /**
     * The relay needs the Wi-Fi network's name to share only on allowed
     * networks. Running as a location service lets it read the name while in
     * the background with "While using the app" location access.
     */
    private fun wantsLocationType(): Boolean =
        TailscaleRelay.loadConfig(this).needsWifiName &&
            checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

    private fun startInForeground(text: String) {
        val notification = buildNotification(text)
        val withLocation = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && wantsLocationType()
        try {
            startForegroundTyped(notification, withLocation)
        } catch (e: Exception) {
            if (withLocation) {
                // Android refuses a location service started from the
                // background (e.g. after a reboot) without "Allow all the
                // time" location access: run without it until the app opens.
                Log.w(TAG, "Couldn't run the relay as a location service", e)
                try {
                    startForegroundTyped(notification, false)
                    return
                } catch (e2: Exception) {
                    Log.e(TAG, "Couldn't start the relay in the foreground", e2)
                }
            } else {
                Log.e(TAG, "Couldn't start the relay in the foreground", e)
            }
            stopSelf()
        }
    }

    private fun startForegroundTyped(notification: Notification, withLocation: Boolean) {
        var types = 0
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
        }
        if (withLocation && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
        }
        if (types != 0 && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, types)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun updateNotification(statusJson: String) {
        val text = describe(statusJson)
        if (text == lastNotificationText) return
        lastNotificationText = text
        getSystemService(NotificationManager::class.java)
            ?.notify(NOTIFICATION_ID, buildNotification(text))
    }

    private fun describe(statusJson: String): String {
        val status = runCatching { JSONObject(statusJson) }.getOrNull()
            ?: return "Tailscale relay"
        val config = TailscaleRelay.loadConfig(this)
        return when (status.optString("state")) {
            "Running" -> buildString {
                append("Connected")
                if (config.target.isEmpty()) {
                    append(". Set the server's Tailscale address in Storyteller+.")
                } else if (config.shareOnHotspot || TailscaleRelay.lanShared) {
                    val shareOnLan = TailscaleRelay.lanShared
                    val port = config.ports.firstOrNull() ?: 8001
                    val places = listOfNotNull(
                        "Wi-Fi".takeIf { shareOnLan },
                        "hotspot".takeIf { config.shareOnHotspot },
                    )
                    append(" · shared on ${places.joinToString(" and ")}")
                    val name = status.optString("mdnsName").takeIf { it.isNotEmpty() }
                    val seen = status.optJSONArray("hotspotSeen")
                    val address = (if (config.shareOnHotspot) TailscaleRelay.hotspotAddresses.firstOrNull() else null)
                        ?: (if (config.shareOnHotspot) seen?.optString(0)?.takeIf { it.isNotEmpty() } else null)
                        ?: (if (shareOnLan) TailscaleRelay.lanAddresses.firstOrNull()?.substringBefore('/') else null)
                    val hosts = listOfNotNull(name?.let { "$it.local" }, address)
                    if (hosts.isNotEmpty()) {
                        append(": ")
                        append(hosts.joinToString(" or ") { "http://$it:$port" })
                    }
                }
            }
            "NeedsLogin" -> "Log in to Tailscale in Storyteller+ settings"
            "NeedsMachineAuth" -> "Waiting for approval in the Tailscale admin console"
            "Error" -> "Error: ${status.optString("error")}"
            "Stopped" -> "Stopped"
            else -> "Connecting to Tailscale…"
        }
    }
}
