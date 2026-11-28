package expo.modules.keepalive

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class TransferKeepAliveModule : Module() {
    override fun definition() = ModuleDefinition {
        Name("TransferKeepAlive")

        Function("begin") { key: String, label: String ->
            TransferKeepAlive.begin(appContext.applicationContext, key, label)
        }

        Function("end") { key: String ->
            TransferKeepAlive.end(key)
        }
    }
}
