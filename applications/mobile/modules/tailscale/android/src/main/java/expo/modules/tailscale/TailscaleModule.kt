package expo.modules.tailscale

import android.util.Log
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject
import tsrelay.Tsrelay

/**
 * JS API for the Tailscale relay. Status and config are passed as JSON
 * strings; see modules/tailscale/index.ts for their shape.
 */
class TailscaleModule : Module() {
    private val statusListener: (String) -> Unit = { status ->
        sendEvent("onStatusChanged", mapOf("status" to status))
    }

    override fun definition() = ModuleDefinition {
        Name("Tailscale")

        Events("onStatusChanged")

        OnCreate {
            TailscaleRelay.addStatusListener(statusListener)
        }

        OnDestroy {
            TailscaleRelay.removeStatusListener(statusListener)
        }

        // Android 14+ refuses the location service type when the relay starts
        // in the background (after a reboot or an app update), which hides the
        // Wi-Fi name. With the app in front, the refresh restarts it with that
        // type and re-reads the name, also after Location or location access
        // was turned on in system settings.
        OnActivityEntersForeground {
            try {
                val context = appContext.applicationContext
                val config = TailscaleRelay.loadConfig(context)
                if (config.enabled && config.needsWifiName) {
                    TailscaleRelayService.refresh(context)
                }
            } catch (e: Exception) {
                Log.w("TailscaleRelay", "Couldn't refresh the relay", e)
            }
        }

        Function("getStatus") {
            TailscaleRelay.status
        }

        Function("getConfig") {
            TailscaleRelay.loadConfig(appContext.applicationContext).toJson().toString()
        }

        AsyncFunction("setConfig") { configJson: String ->
            val context = appContext.applicationContext
            val previous = TailscaleRelay.loadConfig(context)
            val config = RelayConfig.fromJson(JSONObject(configJson))
            TailscaleRelay.saveConfig(context, config)
            when {
                // Only the app reads useInApp; the relay needs no restart for it
                config.useInApp != previous.useInApp &&
                    config == previous.copy(useInApp = config.useInApp) -> Unit
                !config.enabled -> TailscaleRelayService.stop(context)
                previous.enabled -> TailscaleRelayService.refresh(context)
                else -> TailscaleRelayService.start(context)
            }
        }

        AsyncFunction("login") {
            Tsrelay.login()
        }

        AsyncFunction("logout") {
            Tsrelay.logout()
        }

        Function("getLog") {
            Tsrelay.getLog()
        }

        Function("getHotspotAddresses") {
            TailscaleRelay.hotspotAddresses
        }

        Function("getLanAddresses") {
            TailscaleRelay.lanAddresses.map { it.substringBefore('/') }
        }

        Function("getWifiName") {
            TailscaleRelay.wifiName
        }

        Function("isLanShared") {
            TailscaleRelay.lanShared
        }

        // After a permission change: re-reads the Wi-Fi network's name
        AsyncFunction("refresh") {
            val context = appContext.applicationContext
            if (TailscaleRelay.loadConfig(context).enabled) {
                TailscaleRelayService.refresh(context)
            }
        }
    }
}
