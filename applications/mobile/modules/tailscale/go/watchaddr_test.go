package tsrelay

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"
)

const (
	testHome   = "http://192.168.1.20:8001"
	testLookup = "192.168.1.50"
)

func TestWatchAddressOrder(t *testing.T) {
	hot, lan := []string{"192.168.43.1"}, []string{"192.168.1.7"}
	found := "http://" + testLookup + ":8001"
	for _, c := range []struct {
		name string
		c    watchChoice
		up   string // the one address that answers
		want string
	}{
		{"hotspot first", watchChoice{home: testHome, hotspot: hot, lan: lan, onLan: true}, testHome, "http://192.168.43.1:8001"},
		{"then the server", watchChoice{home: testHome, lan: lan, onLan: true}, testHome, testHome},
		{"then the server by name", watchChoice{home: testHome, lan: lan, onLan: true}, found, found},
		{"by name when the watch knows no address", watchChoice{onLan: true}, found, found},
		{"then this phone on the Wi-Fi", watchChoice{home: testHome, lan: lan, onLan: true}, "", "http://192.168.1.7:8001"},
		{"nothing shared, no server", watchChoice{home: testHome, onLan: true}, "", ""},
		{"not on Wi-Fi: the server isn't tried", watchChoice{home: testHome}, testHome, ""},
	} {
		c.c.port = 8001
		c.c.answers = func(_ context.Context, base string) bool { return base == c.up }
		c.c.lookup = func(context.Context) []netip.Addr { return []netip.Addr{netip.MustParseAddr(testLookup)} }
		if got, _ := c.c.choose(context.Background()); got != c.want {
			t.Errorf("%s: got %q, want %q", c.name, got, c.want)
		}
	}
}

func TestWatchHomeIsAPrivateAddress(t *testing.T) {
	for raw, want := range map[string]string{
		testHome:                       testHome,
		testHome + "/api/watch":        testHome,
		"http://192.168.1.20":          "http://192.168.1.20",
		"https://192.168.1.20":         "",
		"http://8.8.8.8:8001":          "",
		"http://127.0.0.1:8001":        "",
		"http://100.64.0.1:8001":       "",
		"http://example.com":           "",
		"http://a@192.168.1.20:8001":   "",
		"http://[fd00::1]:8001":        "",
		"":                             "",
		"file:///data/192.168.1.20:80": "",
	} {
		if got := homeBase(raw); got != want {
			t.Errorf("homeBase(%q) = %q, want %q", raw, got, want)
		}
	}
}

// The addresses come from what the user shares, and stop with it.
func TestWatchAddressFollowsSharing(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	f := &forward{listen: "0.0.0.0:8001", filter: "access", ln: ln}
	fwds["test"] = f
	mdnsNets = []net.IPNet{
		{IP: net.IPv4(192, 168, 43, 1), Mask: net.CIDRMask(24, 32)},
		{IP: net.IPv4(10, 0, 0, 7), Mask: net.CIDRMask(24, 32)},
	}
	lanAddrs = map[string]bool{"10.0.0.7": true}
	upstreamAddrs = map[string]bool{"10.0.0.7": true}
	t.Cleanup(func() {
		ln.Close()
		delete(fwds, "test")
		mdnsNets, lanAddrs, upstreamAddrs = nil, map[string]bool{}, map[string]bool{}
		access = accessSettings{local: true}
	})

	ask := func(change func(*http.Request)) (int, string) {
		r := httptest.NewRequest("GET", "http://127.0.0.1:8011"+watchPath+"?port=8001", nil)
		if change != nil {
			change(r)
		}
		w := httptest.NewRecorder()
		serveWatchAddress(w, r)
		var answer struct{ URL string }
		json.Unmarshal(w.Body.Bytes(), &answer)
		return w.Code, answer.URL
	}
	access = accessSettings{local: true, hotspot: true, lan: true}
	if code, got := ask(nil); code != 200 || got != "http://192.168.43.1:8001" {
		t.Errorf("hotspot: %d %q", code, got)
	}
	access.hotspot = false
	if h, l := sharedAddresses(8001); len(h) != 0 || len(l) != 1 || l[0] != "10.0.0.7" {
		t.Errorf("Wi-Fi only: %v %v", h, l)
	}
	access.lan = false
	if h, l := sharedAddresses(8001); len(h)+len(l) != 0 {
		t.Errorf("sharing off: %v %v", h, l)
	}
	access.hotspot = true
	if h, _ := sharedAddresses(5758); len(h) != 0 {
		t.Errorf("a port that isn't forwarded: %v", h)
	}
	f.filter = ""
	if h, _ := sharedAddresses(8001); len(h) != 0 {
		t.Errorf("a port only for this phone: %v", h)
	}

	if code, _ := ask(func(r *http.Request) { r.Header.Set("Origin", "https://example.com") }); code != 403 {
		t.Errorf("a web page got %d", code)
	}
	if code, _ := ask(func(r *http.Request) { r.Host = "evil.example.com:8011" }); code != 403 {
		t.Errorf("another host name got %d", code)
	}
}

func TestWatchAPIAnswers(t *testing.T) {
	body := "ok"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/watch/health" {
			http.NotFound(w, r)
			return
		}
		w.Write([]byte(body))
	}))
	defer srv.Close()
	if !watchAPIAnswers(context.Background(), srv.URL) {
		t.Error("Storyteller wasn't recognized")
	}
	body = "<html>a router's page"
	if watchAPIAnswers(context.Background(), srv.URL) {
		t.Error("another web server passed for Storyteller")
	}
	if watchAPIAnswers(context.Background(), srv.URL+"/x") {
		t.Error("a missing page passed for Storyteller")
	}
}

func TestWatchListenerOpensAndCloses(t *testing.T) {
	get := func() int {
		res, err := http.Get("http://" + watchListen + watchPath + "?port=8001")
		if err != nil {
			return 0
		}
		res.Body.Close()
		return res.StatusCode
	}
	updateWatchListener(true)
	if got := get(); got != 200 {
		t.Errorf("open: %d", got)
	}
	updateWatchListener(false)
	if got := get(); got != 0 {
		t.Errorf("closed: %d", got)
	}
}
