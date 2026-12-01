package tsrelay

import (
	"encoding/binary"
	"net"
	"strings"
	"time"
)

// Name conflicts (RFC 6762 sections 8 and 9). A .local name should have one
// owner per network. When another device answers storyteller.local on a
// network, for example the Storyteller server itself on the home Wi-Fi,
// devices there can reach the server directly, so the relay stops answering
// on that network and leaves the name to it.
//
// Answers are never delayed for this. Instead of probing before claiming the
// name, the relay asks for it in the background (when the shared networks
// change, then every minute) and listens to the answers and probes other
// devices send. Until another device has been heard, the relay answers right
// away, as before.

const (
	mdnsProbeInterval = time.Minute
	// The other device answers each probe, so this covers two missed probes
	// before the relay answers on that network again.
	mdnsDeferHold = 150 * time.Second
)

type mdnsDeferral struct {
	other net.IP    // the address the other device gives for the name
	seen  time.Time // wall clock, see wallNow
}

// wallNow is the time without Go's monotonic reading: that clock stops while
// the phone sleeps, which would stretch the hold far past mdnsDeferHold.
func wallNow() time.Time { return time.Now().Round(0) }

// active reports whether the other device was heard within the hold time. A
// clock set back ends the hold rather than prolonging it.
func (d mdnsDeferral) active(now time.Time) bool {
	age := now.Sub(d.seen)
	return age >= 0 && age < mdnsDeferHold
}

var (
	// By the phone's address on the network where another device answers.
	// Guarded by mdnsMu.
	mdnsDeferrals = map[string]mdnsDeferral{}
	// Wakes the probe loop early, e.g. when the shared networks change
	mdnsProbeNow = make(chan struct{}, 1)
)

type mdnsRecord struct {
	ip  net.IP
	ttl uint32
}

func isMDNSResponse(msg []byte) bool {
	return len(msg) >= 12 && binary.BigEndian.Uint16(msg[2:4])&0x8000 != 0
}

// mdnsAddressRecords returns the A records for host in a response's answer,
// authority and additional sections.
func mdnsAddressRecords(msg []byte, host string) []mdnsRecord {
	if len(msg) < 12 {
		return nil
	}
	questions := int(binary.BigEndian.Uint16(msg[4:6]))
	records := int(binary.BigEndian.Uint16(msg[6:8])) +
		int(binary.BigEndian.Uint16(msg[8:10])) +
		int(binary.BigEndian.Uint16(msg[10:12]))
	off := 12
	for i := 0; i < questions; i++ {
		_, next, err := readDNSName(msg, off)
		if err != nil || next+4 > len(msg) {
			return nil
		}
		off = next + 4
	}
	var out []mdnsRecord
	for i := 0; i < records; i++ {
		name, next, err := readDNSName(msg, off)
		if err != nil || next+10 > len(msg) {
			return out
		}
		rtype := binary.BigEndian.Uint16(msg[next:])
		rclass := binary.BigEndian.Uint16(msg[next+2:]) & 0x7fff // without cache-flush
		ttl := binary.BigEndian.Uint32(msg[next+4:])
		length := int(binary.BigEndian.Uint16(msg[next+8:]))
		data := next + 10
		if data+length > len(msg) {
			return out
		}
		if rtype == 1 && rclass == 1 && length == 4 &&
			strings.EqualFold(strings.TrimSuffix(name, "."), host) {
			out = append(out, mdnsRecord{ip: net.IP(append([]byte(nil), msg[data:data+4]...)), ttl: ttl})
		}
		off = data + length
	}
	return out
}

// buildMDNSProbe builds a query for host's address that asks for a
// multicast answer, so every device on the network hears it.
func buildMDNSProbe(host string) []byte {
	b := make([]byte, 12, 64)
	binary.BigEndian.PutUint16(b[4:], 1) // one question
	b = append(b, encodeDNSName(host)...)
	b = binary.BigEndian.AppendUint16(b, 1)    // A
	return binary.BigEndian.AppendUint16(b, 1) // IN, multicast answer (QM)
}

func netContaining(nets []net.IPNet, ip net.IP) *net.IPNet {
	for i := range nets {
		if nets[i].Contains(ip) {
			return &nets[i]
		}
	}
	return nil
}

func isOwnAddress(ip net.IP, nets []net.IPNet) bool {
	for _, n := range nets {
		if n.IP.Equal(ip) {
			return true
		}
	}
	return false
}

// noteMDNSResponse records another device answering host on one of the
// shared networks, or leaving it (a goodbye record with TTL 0).
func noteMDNSResponse(msg []byte, src *net.UDPAddr, host string, nets []net.IPNet) {
	from := src.IP.To4()
	if from == nil || isOwnAddress(from, nets) {
		return // our own answer, looped back
	}
	n := netContaining(nets, from)
	if n == nil {
		return
	}
	key := n.IP.String()
	changed := false
	for _, rec := range mdnsAddressRecords(msg, host) {
		// Devices on this network may not reach an address outside it
		if isOwnAddress(rec.ip, nets) || !n.Contains(rec.ip) {
			continue
		}
		now := wallNow()
		mdnsMu.Lock()
		prev, had := mdnsDeferrals[key]
		active := had && prev.active(now)
		if rec.ttl == 0 {
			if !had || !prev.other.Equal(rec.ip) {
				mdnsMu.Unlock()
				continue // a goodbye for an address the relay isn't deferring to
			}
			delete(mdnsDeferrals, key)
			mdnsMu.Unlock()
			if active {
				changed = true
				userLogf("mdns: %s stopped answering %s; answering for devices near %s again", rec.ip, host, key)
			}
			continue
		}
		mdnsDeferrals[key] = mdnsDeferral{other: rec.ip, seen: now}
		mdnsMu.Unlock()
		if !active || !prev.other.Equal(rec.ip) {
			changed = true
			userLogf("mdns: %s also answers %s on the network of %s, so the relay leaves the name to it there", rec.ip, host, key)
		}
	}
	if changed {
		publish()
	}
}

// noteMDNSProbe records another device (other) claiming host on the network
// where the phone has the address answer.
func noteMDNSProbe(answer, other net.IP, host string) {
	key := answer.String()
	now := wallNow()
	mdnsMu.Lock()
	prev, had := mdnsDeferrals[key]
	mdnsDeferrals[key] = mdnsDeferral{other: other, seen: now}
	mdnsMu.Unlock()
	if !had || !prev.active(now) || !prev.other.Equal(other) {
		userLogf("mdns: %s is claiming %s on the network of %s, so the relay leaves the name to it there", other, host, key)
		publish()
	}
}

// deferredTo returns the other device that answers the name on the network
// where the phone has this address, or nil if the relay should answer.
func deferredTo(answer net.IP) net.IP {
	key := answer.String()
	mdnsMu.Lock()
	d, ok := mdnsDeferrals[key]
	if !ok {
		mdnsMu.Unlock()
		return nil
	}
	if !d.active(wallNow()) {
		delete(mdnsDeferrals, key)
		mdnsMu.Unlock()
		userLogf("mdns: %s no longer answers near %s; the relay answers there again", d.other, key)
		publish()
		return nil
	}
	mdnsMu.Unlock()
	return d.other
}

// expireDeferrals forgets other devices not heard within the hold time, and
// reports whether there were any, so the status can be published.
func expireDeferrals() bool {
	now := wallNow()
	mdnsMu.Lock()
	defer mdnsMu.Unlock()
	expired := false
	for key, d := range mdnsDeferrals {
		if !d.active(now) {
			delete(mdnsDeferrals, key)
			userLogf("mdns: %s no longer answers near %s; the relay answers there again", d.other, key)
			expired = true
		}
	}
	return expired
}

// pruneDeferralsLocked forgets networks that are no longer shared, and
// reports whether that changed the status.
func pruneDeferralsLocked(nets []net.IPNet) bool {
	now := wallNow()
	changed := false
	for key, d := range mdnsDeferrals {
		if !isOwnAddress(net.ParseIP(key), nets) {
			changed = changed || d.active(now)
			delete(mdnsDeferrals, key)
		}
	}
	return changed
}

// clearLanDeferralsLocked forgets what was heard on the Wi-Fi network, and
// reports whether that changed the status.
func clearLanDeferralsLocked() bool {
	now := wallNow()
	changed := false
	for key, d := range mdnsDeferrals {
		if isLanAddress(net.ParseIP(key)) {
			changed = changed || d.active(now)
			delete(mdnsDeferrals, key)
		}
	}
	return changed
}

// mdnsDeferredList returns the other devices the relay currently leaves the
// name to, for the status.
func mdnsDeferredList() []string {
	now := wallNow()
	mdnsMu.Lock()
	defer mdnsMu.Unlock()
	var out []string
	for _, d := range mdnsDeferrals {
		if d.active(now) {
			out = append(out, d.other.String())
		}
	}
	return out
}

func wakeMDNSProbe() {
	select {
	case mdnsProbeNow <- struct{}{}:
	default:
	}
}

// probeMDNS asks for the name on each shared network until c is closed, so
// another device that owns it answers where the relay can hear it.
func probeMDNS(c *net.UDPConn) {
	ticker := time.NewTicker(mdnsProbeInterval)
	defer ticker.Stop()
	// Give the group joins a moment before the first probe
	first := time.NewTimer(2 * time.Second)
	defer first.Stop()
	for {
		select {
		case <-first.C:
		case <-ticker.C:
		case <-mdnsProbeNow:
		}
		mdnsMu.Lock()
		current := mdnsConn == c
		name := mdnsName
		nets := answerNetsLocked()
		mdnsMu.Unlock()
		if !current {
			return
		}
		// Tell the app about expiries, which no query may notice
		if expireDeferrals() {
			publish()
		}
		if name == "" {
			continue
		}
		probe := buildMDNSProbe(name + ".local")
		for _, n := range nets {
			if err := sendMDNSMulticast(c, probe, n.IP); err != nil {
				mdnsMu.Lock()
				due := mdnsLogDue("probe "+n.IP.String(), 10*time.Minute)
				mdnsMu.Unlock()
				if due {
					userLogf("mdns: can't ask who else answers %s.local near %s: %v", name, n.IP, err)
				}
			}
		}
	}
}
