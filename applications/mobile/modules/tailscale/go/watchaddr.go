package tsrelay

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

// A Garmin watch reaches this phone at 127.0.0.1 over Bluetooth, but downloads
// books over its own Wi-Fi, where it doesn't look up .local names. So just
// before a sync, the watch app asks here which address to download from.
//
// Only this phone can ask (Garmin Connect does, for the watch). The answer
// never turns sharing on: it is an address that already works, or nothing.

const (
	watchListen   = "127.0.0.1:8011"
	watchPath     = "/watch/download-address"
	watchWait     = 1500 * time.Millisecond
	watchHomeName = "storyteller.local"
)

var (
	watchMu  sync.Mutex
	watchSrv *http.Server
	watchErr string
)

// updateWatchListener listens while this phone may use a forwarded port. Call
// it after the forwards change; it retries listening if that failed before.
func updateWatchListener(forwarding bool) {
	hotspotMu.Lock()
	want := forwarding && access.local
	hotspotMu.Unlock()

	watchMu.Lock()
	defer watchMu.Unlock()
	if !want {
		if watchSrv != nil {
			watchSrv.Close()
			watchSrv = nil
		}
		return
	}
	if watchSrv != nil {
		return
	}
	ln, err := net.Listen("tcp", watchListen)
	if err != nil {
		if err.Error() != watchErr {
			watchErr = err.Error()
			userLogf("watch: can't listen on %s: %v", watchListen, err)
		}
		return
	}
	watchErr = ""
	srv := &http.Server{
		Handler:           http.HandlerFunc(serveWatchAddress),
		ReadHeaderTimeout: 5 * time.Second,
		WriteTimeout:      15 * time.Second,
	}
	watchSrv = srv
	go srv.Serve(ln)
}

// serveWatchAddress answers GET ?port=8001&home=http://192.168.1.20:8001 with
// {"url":"http://192.168.43.1:8001"}, or {} when no address works. "home" is
// the server's home address, if the watch knows it.
func serveWatchAddress(w http.ResponseWriter, r *http.Request) {
	host := r.Host
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	// A web page in a browser on this phone may not ask, not even through a
	// name of its own that points at 127.0.0.1.
	if (host != "127.0.0.1" && host != "localhost") || r.Header.Get("Origin") != "" {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	if r.URL.Path != watchPath || r.Method != http.MethodGet {
		http.NotFound(w, r)
		return
	}
	q := r.URL.Query()
	port, err := strconv.Atoi(q.Get("port"))
	if err != nil || port < 1 || port > 65535 {
		http.Error(w, "bad port", http.StatusBadRequest)
		return
	}
	hotspot, lan := sharedAddresses(port)
	c := watchChoice{
		port: port, home: q.Get("home"), hotspot: hotspot, lan: lan,
		onLan: onLan(), answers: watchAPIAnswers, lookup: lookupHome,
	}
	answer := map[string]string{}
	if found, why := c.choose(r.Context()); found != "" {
		answer["url"] = found
		userLogf("watch: download from %s (%s)", found, why)
	} else {
		userLogf("watch: no address to download from. Share the relay on the hotspot, or join the server's Wi-Fi")
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(answer)
}

type watchChoice struct {
	port         int
	home         string
	hotspot, lan []string // this phone's addresses on the networks it shares
	onLan        bool     // the phone joined a Wi-Fi or Ethernet network
	answers      func(ctx context.Context, base string) bool
	lookup       func(ctx context.Context) []netip.Addr
}

func (c watchChoice) choose(ctx context.Context) (address, why string) {
	at := func(ip string) string {
		return "http://" + net.JoinHostPort(ip, strconv.Itoa(c.port))
	}
	if len(c.hotspot) > 0 {
		return at(c.hotspot[0]), "this phone's hotspot"
	}
	if c.onLan {
		if home := homeBase(c.home); home != "" && c.answers(ctx, home) {
			return home, "the server, on this Wi-Fi"
		}
		for _, ip := range c.lookup(ctx) {
			if base := at(ip.String()); c.answers(ctx, base) {
				return base, "the server, found as " + watchHomeName
			}
		}
	}
	if len(c.lan) > 0 {
		return at(c.lan[0]), "this phone, on this Wi-Fi"
	}
	return "", ""
}

// homeBase returns "http://ip:port" for an address on a private network, and
// "" for anything else, so that a caller can't make the phone fetch other
// addresses.
func homeBase(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "http" || u.User != nil {
		return ""
	}
	ip, err := netip.ParseAddr(u.Hostname())
	if err != nil || !ip.Is4() || !ip.IsPrivate() {
		return ""
	}
	return "http://" + u.Host
}

// sharedAddresses returns this phone's addresses on its hotspot and on the
// Wi-Fi network it joined, each only while the user shares the port there.
func sharedAddresses(port int) (hotspot, lan []string) {
	fwdMu.Lock()
	f := false
	for _, fwd := range fwds {
		_, p, err := net.SplitHostPort(fwd.listen)
		if err == nil && p == strconv.Itoa(port) && fwd.filter == "access" && fwd.ln != nil {
			f = true
		}
	}
	fwdMu.Unlock()
	if !f {
		return nil, nil
	}
	mdnsMu.Lock()
	nets := append([]net.IPNet(nil), mdnsNets...)
	mdnsMu.Unlock()
	hotspotMu.Lock()
	defer hotspotMu.Unlock()
	for _, n := range nets {
		ip := n.IP.String()
		switch {
		case lanAddrs[ip]:
			if access.lan {
				lan = append(lan, ip)
			}
		case !upstreamAddrs[ip] && access.hotspot:
			hotspot = append(hotspot, ip)
		}
	}
	return hotspot, lan
}

func onLan() bool {
	hotspotMu.Lock()
	defer hotspotMu.Unlock()
	return len(lanAddrs) > 0
}

// lookupHome asks the Wi-Fi network for storyteller.local. This phone answers
// that name itself where the relay is shared, so its own addresses don't count.
func lookupHome(ctx context.Context) []netip.Addr {
	ctx, cancel := context.WithTimeout(ctx, watchWait)
	defer cancel()
	found, err := net.DefaultResolver.LookupNetIP(ctx, "ip4", watchHomeName)
	if err != nil {
		return nil
	}
	hotspotMu.Lock()
	defer hotspotMu.Unlock()
	var out []netip.Addr
	for _, ip := range found {
		ip = ip.Unmap()
		if ip.IsPrivate() && !upstreamAddrs[ip.String()] {
			out = append(out, ip)
		}
	}
	return out
}

var watchClient = &http.Client{
	Transport: &http.Transport{DisableKeepAlives: true},
	CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	},
}

// watchAPIAnswers reports whether Storyteller's watch API is at base.
func watchAPIAnswers(ctx context.Context, base string) bool {
	ctx, cancel := context.WithTimeout(ctx, watchWait)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/api/watch/health", nil)
	if err != nil {
		return false
	}
	res, err := watchClient.Do(req)
	if err != nil {
		return false
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(res.Body, 16))
	return res.StatusCode == http.StatusOK && strings.TrimSpace(string(body)) == "ok"
}
