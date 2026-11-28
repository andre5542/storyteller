package tsrelay

import (
	"encoding/json"
	"net"
	"sort"
	"sync"
	"time"
)

// Some phones don't show apps the hotspot interface at all, so with sharing
// on the relay listens on 0.0.0.0 instead of on the hotspot address. It
// refuses only connections that arrive at an address of one of the phone's
// own networks (Wi-Fi it joined, mobile data, VPN), so a device on a café's
// Wi-Fi the phone has joined can't use the relay. Everything else, which is
// this phone and devices on its hotspot, gets through.

var (
	hotspotMu sync.Mutex
	// Addresses of the phone's own (upstream) networks, from Kotlin
	upstreamAddrs = map[string]bool{}
	// Hotspot addresses e-readers have connected to
	hotspotSeen = map[string]bool{}
	// When a refusal was last logged, per local address, to keep the log short
	refusedLogged = map[string]time.Time{}
)

// SetUpstreamAddresses gives the addresses of the networks the phone itself
// uses (JSON array of IP strings). Connections to these are never accepted
// by a hotspot forward. Call it whenever the networks change.
func SetUpstreamAddresses(addressesJSON string) error {
	var list []string
	if err := json.Unmarshal([]byte(addressesJSON), &list); err != nil {
		return err
	}
	set := make(map[string]bool, len(list))
	for _, a := range list {
		if ip := net.ParseIP(a); ip != nil {
			set[ip.String()] = true
		}
	}
	hotspotMu.Lock()
	upstreamAddrs = set
	hotspotMu.Unlock()
	return nil
}

func allowHotspotConn(c net.Conn) bool {
	la, ok1 := c.LocalAddr().(*net.TCPAddr)
	ra, ok2 := c.RemoteAddr().(*net.TCPAddr)
	if !ok1 || !ok2 {
		return false
	}
	if la.IP.IsLoopback() {
		return true
	}
	local := la.IP.String() // IPv4-mapped addresses print as IPv4

	hotspotMu.Lock()
	refused := upstreamAddrs[local]
	isNew := false
	if !refused && !hotspotSeen[local] {
		hotspotSeen[local] = true
		isNew = true
	}
	logRefusal := false
	if refused && time.Since(refusedLogged[local]) > time.Minute {
		refusedLogged[local] = time.Now()
		logRefusal = true
	}
	hotspotMu.Unlock()

	if refused {
		if logRefusal {
			userLogf("relay: refused %s -> %s: that's one of the phone's own networks, not the hotspot", ra.IP, local)
		}
		return false
	}
	if isNew {
		userLogf("relay: e-reader connected at %s (from %s)", local, ra.IP)
		publish()
	}
	return true
}

// hotspotSeenList returns the hotspot addresses clients have connected to.
func hotspotSeenList() []string {
	hotspotMu.Lock()
	defer hotspotMu.Unlock()
	out := make([]string, 0, len(hotspotSeen))
	for a := range hotspotSeen {
		out = append(out, a)
	}
	sort.Strings(out)
	return out
}
