package tsrelay

import (
	"encoding/binary"
	"net"
	"strings"
	"testing"
	"time"
)

// avahiAnswer builds a response like Avahi's: the name in the answer, then
// a second record whose name points back at it (compression).
func avahiAnswer(host string, ip net.IP, ttl uint32) []byte {
	b := make([]byte, 12)
	binary.BigEndian.PutUint16(b[2:], 0x8400)
	binary.BigEndian.PutUint16(b[6:], 2)
	nameAt := len(b)
	b = append(b, encodeDNSName(host)...)
	b = binary.BigEndian.AppendUint16(b, 1)
	b = binary.BigEndian.AppendUint16(b, 0x8001)
	b = binary.BigEndian.AppendUint32(b, ttl)
	b = binary.BigEndian.AppendUint16(b, 4)
	b = append(b, ip.To4()...)
	// AAAA for the same name, via a pointer
	b = binary.BigEndian.AppendUint16(b, 0xc000|uint16(nameAt))
	b = binary.BigEndian.AppendUint16(b, 28)
	b = binary.BigEndian.AppendUint16(b, 0x8001)
	b = binary.BigEndian.AppendUint32(b, ttl)
	b = binary.BigEndian.AppendUint16(b, 16)
	return append(b, net.ParseIP("fe80::1")...)
}

func resetDeferrals() {
	mdnsMu.Lock()
	mdnsDeferrals = map[string]mdnsDeferral{}
	mdnsMu.Unlock()
}

func TestAddressRecords(t *testing.T) {
	recs := mdnsAddressRecords(avahiAnswer("Storyteller.local", net.IPv4(192, 168, 1, 50), 120), "storyteller.local")
	if len(recs) != 1 || !recs[0].ip.Equal(net.IPv4(192, 168, 1, 50)) || recs[0].ttl != 120 {
		t.Fatalf("records = %+v", recs)
	}
	if got := mdnsAddressRecords(avahiAnswer("other.local", net.IPv4(192, 168, 1, 50), 120), "storyteller.local"); len(got) != 0 {
		t.Fatalf("other name matched: %+v", got)
	}
	if got := mdnsAddressRecords([]byte{0, 0, 0x84, 0, 0, 0, 0, 5, 0, 0, 0, 0, 3}, "storyteller.local"); len(got) != 0 {
		t.Fatalf("truncated message gave %+v", got)
	}
}

func TestProbeIsAQueryForTheName(t *testing.T) {
	probe := buildMDNSProbe("storyteller.local")
	q, ok := parseMDNSQuery(probe, "storyteller.local")
	if !ok || q.qtype != 1 || q.unicast {
		t.Fatalf("probe parsed as %+v, %v", q, ok)
	}
	if isMDNSResponse(probe) {
		t.Fatal("probe looks like a response")
	}
}

func TestDefersToAnotherResponder(t *testing.T) {
	resetDeferrals()
	lan, _ := parseAnswerAddress("192.168.1.23/24")
	hotspot, _ := parseAnswerAddress("10.184.49.99/24")
	nets := []net.IPNet{lan, hotspot}
	server := &net.UDPAddr{IP: net.IPv4(192, 168, 1, 50), Port: 5353}

	// The relay's own answer, looped back, is not a conflict
	noteMDNSResponse(avahiAnswer("storyteller.local", lan.IP, 120), &net.UDPAddr{IP: lan.IP, Port: 5353}, "storyteller.local", nets)
	if deferredTo(lan.IP) != nil {
		t.Fatal("deferred to itself")
	}

	noteMDNSResponse(avahiAnswer("storyteller.local", server.IP, 120), server, "storyteller.local", nets)
	if other := deferredTo(lan.IP); !other.Equal(server.IP) {
		t.Fatalf("deferredTo(LAN) = %v, want %v", other, server.IP)
	}
	if deferredTo(hotspot.IP) != nil {
		t.Fatal("the hotspot should still be answered")
	}
	if list := mdnsDeferredList(); len(list) != 1 || list[0] != "192.168.1.50" {
		t.Fatalf("status list = %v", list)
	}

	// A goodbye (TTL 0) gives the name back at once
	noteMDNSResponse(avahiAnswer("storyteller.local", server.IP, 0), server, "storyteller.local", nets)
	if deferredTo(lan.IP) != nil {
		t.Fatal("still deferred after a goodbye")
	}

	// And so does silence, after the hold time
	noteMDNSResponse(avahiAnswer("storyteller.local", server.IP, 120), server, "storyteller.local", nets)
	mdnsMu.Lock()
	d := mdnsDeferrals[lan.IP.String()]
	d.seen = time.Now().Add(-mdnsDeferHold)
	mdnsDeferrals[lan.IP.String()] = d
	mdnsMu.Unlock()
	if deferredTo(lan.IP) != nil {
		t.Fatal("still deferred after the hold time")
	}
}

func TestIgnoresAnswersFromOutsideSharedNetworks(t *testing.T) {
	resetDeferrals()
	lan, _ := parseAnswerAddress("192.168.1.23/24")
	stranger := &net.UDPAddr{IP: net.IPv4(172, 16, 0, 9), Port: 5353}
	noteMDNSResponse(avahiAnswer("storyteller.local", stranger.IP, 120), stranger, "storyteller.local", []net.IPNet{lan})
	if deferredTo(lan.IP) != nil {
		t.Fatal("deferred because of a device on another network")
	}
}

// probeLike builds a probe like Avahi's: a QM question for the name, type
// ANY, with the proposed A record in the authority section.
func probeLike(host string, ip net.IP) []byte {
	b := make([]byte, 12)
	binary.BigEndian.PutUint16(b[4:], 1) // one question
	binary.BigEndian.PutUint16(b[8:], 1) // one authority record
	b = append(b, encodeDNSName(host)...)
	b = binary.BigEndian.AppendUint16(b, 255)
	b = binary.BigEndian.AppendUint16(b, 1)
	b = binary.BigEndian.AppendUint16(b, 0xc00c)
	b = binary.BigEndian.AppendUint16(b, 1)
	b = binary.BigEndian.AppendUint16(b, 1)
	b = binary.BigEndian.AppendUint32(b, 120)
	b = binary.BigEndian.AppendUint16(b, 4)
	return append(b, ip.To4()...)
}

func TestProbeDefersInsteadOfAnswering(t *testing.T) {
	resetDeferrals()
	lan, _ := parseAnswerAddress("192.168.1.23/24")
	server := &net.UDPAddr{IP: net.IPv4(192, 168, 1, 50), Port: 5353}
	mdnsMu.Lock()
	mdnsName, mdnsNets = "storyteller", []net.IPNet{lan}
	mdnsMu.Unlock()
	defer func() {
		mdnsMu.Lock()
		mdnsName, mdnsNets = "", nil
		mdnsMu.Unlock()
	}()
	c, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	handleMDNS(c, probeLike("storyteller.local", server.IP), server)
	if other := deferredTo(lan.IP); !other.Equal(server.IP) {
		t.Fatalf("deferredTo(LAN) = %v after a probe, want %v", other, server.IP)
	}
}

func TestGoodbyeOnlyForTheDeferredAddress(t *testing.T) {
	resetDeferrals()
	lan, _ := parseAnswerAddress("192.168.1.23/24")
	nets := []net.IPNet{lan}
	server := &net.UDPAddr{IP: net.IPv4(192, 168, 1, 50), Port: 5353}
	// The server moves to .51, then says goodbye for .50
	noteMDNSResponse(avahiAnswer("storyteller.local", net.IPv4(192, 168, 1, 51), 120), server, "storyteller.local", nets)
	noteMDNSResponse(avahiAnswer("storyteller.local", net.IPv4(192, 168, 1, 50), 0), server, "storyteller.local", nets)
	if deferredTo(lan.IP) == nil {
		t.Fatal("a goodbye for another address ended the deferral")
	}
}

func TestIgnoresAddressesOutsideTheNetwork(t *testing.T) {
	resetDeferrals()
	hotspot, _ := parseAnswerAddress("10.184.49.99/24")
	laptop := &net.UDPAddr{IP: net.IPv4(10, 184, 49, 7), Port: 5353}
	noteMDNSResponse(avahiAnswer("storyteller.local", net.IPv4(100, 64, 1, 2), 120), laptop, "storyteller.local", []net.IPNet{hotspot})
	if other := deferredTo(hotspot.IP); other != nil {
		t.Fatalf("deferred to %v, which isn't on the network", other)
	}
}

func TestHoldUsesWallClock(t *testing.T) {
	resetDeferrals()
	lan, _ := parseAnswerAddress("192.168.1.23/24")
	server := &net.UDPAddr{IP: net.IPv4(192, 168, 1, 50), Port: 5353}
	noteMDNSResponse(avahiAnswer("storyteller.local", server.IP, 120), server, "storyteller.local", []net.IPNet{lan})
	mdnsMu.Lock()
	d := mdnsDeferrals[lan.IP.String()]
	mdnsMu.Unlock()
	// The monotonic clock stops while the phone sleeps
	if strings.Contains(d.seen.String(), " m=") {
		t.Fatalf("seen has a monotonic reading: %v", d.seen)
	}
}

func TestNewWifiNetworkClearsItsDeferral(t *testing.T) {
	resetDeferrals()
	lan, _ := parseAnswerAddress("192.168.1.23/24")
	hotspot, _ := parseAnswerAddress("10.184.49.99/24")
	nets := []net.IPNet{lan, hotspot}
	if err := SetLanAddresses(`["192.168.1.23/24"]`); err != nil {
		t.Fatal(err)
	}
	defer SetLanAddresses(`[]`)
	SetLanNetworkHandle(100)
	defer SetLanNetworkHandle(0)
	noteMDNSResponse(avahiAnswer("storyteller.local", net.IPv4(192, 168, 1, 50), 120),
		&net.UDPAddr{IP: net.IPv4(192, 168, 1, 50), Port: 5353}, "storyteller.local", nets)
	noteMDNSResponse(avahiAnswer("storyteller.local", net.IPv4(10, 184, 49, 7), 120),
		&net.UDPAddr{IP: net.IPv4(10, 184, 49, 7), Port: 5353}, "storyteller.local", nets)

	SetLanNetworkHandle(100) // the same network
	if deferredTo(lan.IP) == nil {
		t.Fatal("cleared without a network change")
	}
	// Another Wi-Fi network that gave the phone the same address
	SetLanNetworkHandle(200)
	if other := deferredTo(lan.IP); other != nil {
		t.Fatalf("still deferred to %v on the new Wi-Fi network", other)
	}
	if deferredTo(hotspot.IP) == nil {
		t.Fatal("the hotspot's deferral was cleared too")
	}
}
