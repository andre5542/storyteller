//go:build android

package tsrelay

import "tailscale.com/net/netmon"

// setDefaultRouteInterface tells netmon which interface the default network
// uses, as Tailscale's own Android app does from Java.
func setDefaultRouteInterface(name string) {
	netmon.UpdateLastKnownDefaultRouteInterface(name)
}
