package tsrelay

import (
	"encoding/json"
	"net"
	"sync"

	"github.com/wlynxg/anet"
	"tailscale.com/net/netmon"
)

// Android 11+ denies apps the netlink socket Go uses to list network
// interfaces, so tsnet can't start on its own ("netlinkrib: permission
// denied"). Tailscale's Android app works around it by registering an
// interface getter; this does the same. Sources, best first:
//
//  1. the list Kotlin reads with java.net.NetworkInterface (SetInterfaces),
//  2. github.com/wlynxg/anet, which uses ioctl instead of netlink,
//  3. a single synthetic interface with the address of the default route.
//
// Every Interface gets a non-nil AltAddrs, so netmon never falls back to
// net.Interface.Addrs, which also uses netlink.

type ifaceJSON struct {
	Name     string   `json:"name"`
	Index    int      `json:"index"`
	MTU      int      `json:"mtu"`
	Up       bool     `json:"up"`
	Loopback bool     `json:"loopback"`
	Addrs    []string `json:"addrs"` // CIDR, e.g. "192.168.1.5/24"
}

var (
	ifaceMu  sync.Mutex
	injected []netmon.Interface
)

func init() {
	netmon.RegisterInterfaceGetter(getInterfaces)
}

// SetAndroidVersion tells anet which Android release it runs on
// (android.os.Build.VERSION.RELEASE major number); 0 detects it.
func SetAndroidVersion(version int) {
	if version < 0 {
		version = 0
	}
	anet.SetAndroidVersion(uint(version))
}

// SetInterfaces gives Tailscale the device's network interfaces as JSON
// (see ifaceJSON), and the name of the default network's interface ("" if
// there is none). Call it whenever the network changes.
func SetInterfaces(interfacesJSON, defaultInterface string) error {
	var list []ifaceJSON
	if err := json.Unmarshal([]byte(interfacesJSON), &list); err != nil {
		return err
	}

	out := make([]netmon.Interface, 0, len(list))
	for _, it := range list {
		var flags net.Flags
		if it.Up {
			flags |= net.FlagUp | net.FlagRunning
		}
		if it.Loopback {
			flags |= net.FlagLoopback
		}
		ni := netmon.Interface{
			Interface: &net.Interface{
				Index: it.Index,
				MTU:   it.MTU,
				Name:  it.Name,
				Flags: flags,
			},
			AltAddrs: []net.Addr{},
		}
		for _, a := range it.Addrs {
			ip, ipnet, err := net.ParseCIDR(a)
			if err != nil {
				continue
			}
			ni.AltAddrs = append(ni.AltAddrs, &net.IPNet{IP: ip, Mask: ipnet.Mask})
		}
		out = append(out, ni)
	}

	ifaceMu.Lock()
	injected = out
	ifaceMu.Unlock()
	setDefaultRouteInterface(defaultInterface)
	return nil
}

func getInterfaces() ([]netmon.Interface, error) {
	ifaceMu.Lock()
	list := injected
	ifaceMu.Unlock()
	if len(list) > 0 {
		return list, nil
	}
	if list, err := anetInterfaces(); err == nil && len(list) > 0 {
		return list, nil
	}
	return syntheticInterfaces()
}

func anetInterfaces() ([]netmon.Interface, error) {
	ifs, err := anet.Interfaces()
	if err != nil {
		return nil, err
	}
	out := make([]netmon.Interface, 0, len(ifs))
	for i := range ifs {
		addrs, err := anet.InterfaceAddrsByInterface(&ifs[i])
		if err != nil || addrs == nil {
			addrs = []net.Addr{}
		}
		out = append(out, netmon.Interface{Interface: &ifs[i], AltAddrs: addrs})
	}
	return out, nil
}

// syntheticInterfaces reports one interface with the address the kernel
// would use for the default route. Connecting a UDP socket sends nothing.
func syntheticInterfaces() ([]netmon.Interface, error) {
	addrs := []net.Addr{}
	if c, err := net.Dial("udp4", "1.1.1.1:53"); err == nil {
		if ua, ok := c.LocalAddr().(*net.UDPAddr); ok {
			addrs = append(addrs, &net.IPNet{IP: ua.IP, Mask: net.CIDRMask(32, 32)})
		}
		c.Close()
	}
	return []netmon.Interface{{
		Interface: &net.Interface{
			Index: 1,
			MTU:   1500,
			Name:  "android0",
			Flags: net.FlagUp | net.FlagRunning,
		},
		AltAddrs: addrs,
	}}, nil
}
