package expo.modules.keepalive

import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.core.content.ContextCompat

/**
 * Keeps the app's process in the foreground while downloads run.
 *
 * Downloads happen inside the app (expo-file-system). Once the user switches
 * to another app, Android cuts the network of background apps that have no
 * foreground service, and the download fails with "Software caused connection
 * abort". A foreground service with a notification prevents that.
 *
 * All state is touched on the main thread only.
 */
object TransferKeepAlive {
    private const val TAG = "TransferKeepAlive"

    // Downloads run one after another; the next one starts right after the
    // previous finishes, possibly with the app in the background, where
    // starting a new foreground service isn't allowed. So keep the service a
    // little longer instead of stopping it between downloads.
    private const val STOP_DELAY_MS = 5_000L

    private val handler = Handler(Looper.getMainLooper())
    private val active = LinkedHashMap<String, String>()

    /** Set by the service while it runs */
    internal var service: TransferKeepAliveService? = null

    internal fun labels(): List<String> = active.values.toList()

    private val stopIfIdle = Runnable {
        if (active.isEmpty()) service?.stopSelf()
    }

    fun begin(context: Context, key: String, label: String) {
        val appContext = context.applicationContext
        handler.post {
            active[key] = label
            handler.removeCallbacks(stopIfIdle)
            val running = service
            if (running != null) {
                running.update()
            } else {
                try {
                    ContextCompat.startForegroundService(
                        appContext,
                        Intent(appContext, TransferKeepAliveService::class.java),
                    )
                } catch (e: Exception) {
                    // E.g. started from the background on Android 12+. The
                    // download still runs, it just isn't protected.
                    Log.w(TAG, "Couldn't start the download service", e)
                }
            }
        }
    }

    fun end(key: String) {
        handler.post {
            active.remove(key)
            service?.update()
            if (active.isEmpty()) {
                handler.removeCallbacks(stopIfIdle)
                handler.postDelayed(stopIfIdle, STOP_DELAY_MS)
            }
        }
    }

    /** Called by the service when it starts with nothing left to do. */
    internal fun scheduleStopIfIdle() {
        handler.removeCallbacks(stopIfIdle)
        handler.postDelayed(stopIfIdle, STOP_DELAY_MS)
    }
}
