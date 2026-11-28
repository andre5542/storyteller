package expo.modules.tailscale

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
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

    // Hotspot on/off doesn't change any network, but Android broadcasts it
    private val tetherReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = refreshAsync()
    }
    private var tetherReceiverRegistered = false

    @Volatile
    private var hotspotAddresses: List<String> = emptyList()

    // Only touched on the executor thread
    private var lastScanSummary: String? = null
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
        refreshAsync()
        return START_STICKY
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        unregisterNetworkCallback()
        TailscaleRelay.removeStatusListener(statusListener)
        executor.execute {
            runCatching { Tsrelay.stop() }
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
        val snapshot = NetworkScanner.scan(this)
        hotspotAddresses = snapshot.hotspotAddresses
        Tsrelay.setInterfaces(snapshot.interfacesJson, snapshot.defaultInterface)

        // Log what the scan found whenever it changes, so a hotspot that
        // isn't picked up can be diagnosed from the relay log.
        val summary = snapshot.description + "\n" + if (snapshot.hotspotAddresses.isEmpty()) {
            "No hotspot found"
        } else {
            "Hotspot: ${snapshot.hotspotAddresses.joinToString(", ")}"
        }
        if (summary != lastScanSummary) {
            lastScanSummary = summary
            Tsrelay.note(summary)
        }
    }

    private fun applyForwards() {
        val config = TailscaleRelay.loadConfig(this)
        val specs = JSONArray()
        if (config.target.isNotEmpty()) {
            val target = if (config.target.contains(':') && !config.target.startsWith("[")) {
                "[${config.target}]"
            } else {
                config.target
            }
            val hosts = mutableListOf("127.0.0.1")
            if (config.shareOnHotspot) hosts += hotspotAddresses
            for (host in hosts) {
                for (port in config.ports) {
                    specs.put(
                        JSONObject()
                            .put("listen", "$host:$port")
                            .put("target", "$target:$port")
                    )
                }
            }
        }
        Tsrelay.setForwards(specs.toString())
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

    private fun unregisterNetworkCallback() {
        if (tetherReceiverRegistered) {
            tetherReceiverRegistered = false
            runCatching { unregisterReceiver(tetherReceiver) }
        }
        val callback = networkCallback ?: return
        networkCallback = null
        runCatching {
            getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(callback)
        }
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

    private fun startInForeground(text: String) {
        val notification = buildNotification(text)
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startForeground(
                    NOTIFICATION_ID, notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE,
                )
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        } catch (e: Exception) {
            Log.e(TAG, "Couldn't start the relay in the foreground", e)
            stopSelf()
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
                } else if (config.shareOnHotspot) {
                    val hotspot = hotspotAddresses.firstOrNull()
                    if (hotspot != null) append(" · e-readers: $hotspot") else append(" · hotspot off")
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
