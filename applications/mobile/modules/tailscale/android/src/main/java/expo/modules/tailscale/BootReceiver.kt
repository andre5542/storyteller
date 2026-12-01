package expo.modules.tailscale

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * Restarts the relay if it was on, after a reboot or after an app update
 * (an update stops the app, and Android doesn't restart its services).
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED &&
            intent.action != Intent.ACTION_MY_PACKAGE_REPLACED
        ) {
            return
        }
        if (!TailscaleRelay.loadConfig(context).enabled) return
        try {
            TailscaleRelayService.start(context)
        } catch (e: Exception) {
            Log.w("TailscaleRelay", "Couldn't restart the relay (${intent.action})", e)
        }
    }
}
