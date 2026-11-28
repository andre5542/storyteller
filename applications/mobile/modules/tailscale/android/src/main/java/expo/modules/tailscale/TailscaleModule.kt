package expo.modules.tailscale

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
    }
}
