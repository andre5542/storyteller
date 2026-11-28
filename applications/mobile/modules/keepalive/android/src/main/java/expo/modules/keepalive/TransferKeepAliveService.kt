package expo.modules.keepalive

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationCompat

/** Foreground service that runs while downloads are active. */
class TransferKeepAliveService : Service() {
    companion object {
        private const val TAG = "TransferKeepAlive"
        private const val CHANNEL_ID = "book_downloads"
        private const val NOTIFICATION_ID = 7342
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createChannel()
        TransferKeepAlive.service = this
        startInForeground()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Every startForegroundService() call must be answered with
        // startForeground().
        startInForeground()
        if (TransferKeepAlive.labels().isEmpty()) TransferKeepAlive.scheduleStopIfIdle()
        return START_NOT_STICKY
    }

    // Android 15+ limits dataSync services to 6 hours a day, and calls this
    // when the time is up. Stopping is required, or the app is stopped.
    override fun onTimeout(startId: Int, fgsType: Int) {
        Log.w(TAG, "Download service reached Android's time limit")
        stopSelf()
    }

    override fun onDestroy() {
        if (TransferKeepAlive.service === this) TransferKeepAlive.service = null
        super.onDestroy()
    }

    internal fun update() {
        getSystemService(NotificationManager::class.java)
            ?.notify(NOTIFICATION_ID, buildNotification())
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Book downloads",
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = "Shown while books download, so downloads continue in the background"
            setShowBadge(false)
        }
        getSystemService(NotificationManager::class.java)?.createNotificationChannel(channel)
    }

    private fun buildNotification(): Notification {
        val labels = TransferKeepAlive.labels()
        val text = when (labels.size) {
            0 -> "Finishing up…"
            1 -> labels[0]
            else -> "${labels.size} downloads"
        }
        val openApp = packageManager.getLaunchIntentForPackage(packageName)?.let {
            PendingIntent.getActivity(
                this, 0, it,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        }
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_transfer_download)
            .setContentTitle("Downloading")
            .setContentText(text)
            .setProgress(0, 0, true)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setContentIntent(openApp)
            .build()
    }

    private fun startInForeground() {
        val notification = buildNotification()
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    NOTIFICATION_ID, notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
                )
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        } catch (e: Exception) {
            Log.w(TAG, "Couldn't start the download service in the foreground", e)
            stopSelf()
        }
    }
}
