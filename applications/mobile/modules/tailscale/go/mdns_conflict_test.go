package tsrelay

import (
	"encoding/binary"
	"net"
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
