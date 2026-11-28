package expo.modules.tailscale

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/** Restarts the relay after a reboot if it was on. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        if (!TailscaleRelay.loadConfig(context).enabled) return
        try {
            TailscaleRelayService.start(context)
        } catch (e: Exception) {
            Log.w("TailscaleRelay", "Couldn't start the relay after boot", e)
        }
    }
}
