package tsrelay

import (
	"encoding/json"
	"net"
	"sort"
	"strings"
	"sync"
	"time"
)

// When the relay is shared beyond this phone, it listens on 0.0.0.0 (some
// phones don't show apps the hotspot's address at all) and decides per
// connection by the local address it arrived at:
//
//   - 127.0.0.1: this phone
//   - an address of the Wi-Fi (or Ethernet) network the phone joined: that
//     network
//   - an address of another network the phone uses (mobile data, VPN): never
//   - any other address: the phone's hotspot (or USB/Bluetooth tethering)
//
// Each of the first two and the last is allowed only if the user turned it on.

type accessSettings struct{ local, lan, hotspot bool }

var (
	hotspotMu sync.Mutex
	access    = accessSettings{local: true}
	// Addresses of all of the phone's own networks, from Kotlin
	upstreamAddrs = map[string]bool{}
	// The Wi-Fi/Ethernet subset of upstreamAddrs
	lanAddrs = map[string]bool{}
	// Hotspot addresses e-readers have connected to
	hotspotSeen = map[string]bool{}
	// When a refusal was last logged, per local address, to keep the log short
	refusedLogged = map[string]time.Time{}
	// Clients already logged as connected
	clientsLogged = map[string]bool{}
)

// SetAccess sets who may use forwards with the "access" filter: this phone,
// devices on the Wi-Fi network the phone joined, and devices on its hotspot.
func SetAccess(local, lan, hotspot bool) {
	hotspotMu.Lock()
	access = accessSettings{local: local, lan: lan, hotspot: hotspot}
	hotspotMu.Unlock()
}

func hotspotShared() bool {
	hotspotMu.Lock()
	defer hotspotMu.Unlock()
	return access.hotspot
}

// SetLanAddresses gives the addresses of the Wi-Fi or Ethernet networks the
// phone joined (JSON array of IPs, optionally with "/prefix"). They must also
// be in SetUpstreamAddresses.
func SetLanAddresses(addressesJSON string) error {
	set, err := parseAddressSet(addressesJSON)
	if err != nil {
		return err
	}
	hotspotMu.Lock()
	lanAddrs = set
	hotspotMu.Unlock()
	return nil
}

// isLanAddress reports whether ip is one of the phone's Wi-Fi addresses.
func isLanAddress(ip net.IP) bool {
	hotspotMu.Lock()
	defer hotspotMu.Unlock()
	return lanAddrs[ip.String()]
}

func parseAddressSet(addressesJSON string) (map[string]bool, error) {
	var list []string
	if err := json.Unmarshal([]byte(addressesJSON), &list); err != nil {
		return nil, err
	}
	set := make(map[string]bool, len(list))
	for _, a := range list {
		if i := strings.IndexByte(a, '/'); i >= 0 {
			a = a[:i]
		}
		if ip := net.ParseIP(a); ip != nil {
			set[ip.String()] = true
		}
	}
	return set, nil
}

// SetUpstreamAddresses gives the addresses of the networks the phone itself
// uses (JSON array of IP strings). Connections to these are never accepted
// by a hotspot forward. Call it whenever the networks change.
func SetUpstreamAddresses(addressesJSON string) error {
	set, err := parseAddressSet(addressesJSON)
	if err != nil {
		return err
	}
	hotspotMu.Lock()
	upstreamAddrs = set
	hotspotMu.Unlock()
	return nil
}

// allowConn reports whether a connection to a forward with the "access"
// filter is allowed, by where it came from.
func allowConn(c net.Conn) bool {
	la, ok1 := c.LocalAddr().(*net.TCPAddr)
	ra, ok2 := c.RemoteAddr().(*net.TCPAddr)
	if !ok1 || !ok2 {
		return false
	}
	local := la.IP.String() // IPv4-mapped addresses print as IPv4
	remote := ra.IP.String()

	hotspotMu.Lock()
	var where, refusal string
	switch {
	case la.IP.IsLoopback():
		where = "this phone"
		if !access.local {
			refusal = "sharing with this phone is off"
		}
	case lanAddrs[local]:
		where = "the Wi-Fi network"
		if !access.lan {
			refusal = "sharing with the Wi-Fi network is off"
		}
	case upstreamAddrs[local]:
		where, refusal = "mobile data or a VPN", "those are never shared"
	default:
		where = "the hotspot"
		if !access.hotspot {
			refusal = "sharing with the hotspot is off"
		}
	}
	newHotspot := refusal == "" && where == "the hotspot" && !hotspotSeen[local]
	if newHotspot {
		hotspotSeen[local] = true
	}
	newClient := refusal == "" && where != "this phone" && !clientsLogged[remote]
	if newClient {
		clientsLogged[remote] = true
	}
	logRefusal := refusal != "" && time.Since(refusedLogged[local]) > time.Minute
	if logRefusal {
		refusedLogged[local] = time.Now()
	}
	hotspotMu.Unlock()

	if refusal != "" {
		if logRefusal {
			userLogf("relay: refused %s at %s (%s): %s", remote, local, where, refusal)
		}
		return false
	}
	if newClient {
		userLogf("relay: %s connected through %s at %s", remote, where, local)
	}
	if newHotspot {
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
