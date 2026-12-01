package tsrelay

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"net"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// A tiny mDNS responder, so devices on the hotspot or the Wi-Fi network can
// use a fixed name (storyteller.local) instead of the phone's address there,
// which changes (Android picks the hotspot's at random). It answers only A
// queries for that one name, and only to devices on the networks it's given.

var (
	mdnsMu   sync.Mutex
	mdnsName string      // lowercase, without ".local"; "" when off
	mdnsNets []net.IPNet // the phone's address and subnet on each shared network
	mdnsConn *net.UDPConn
	mdnsErr  string                   // last listen error, logged once
	mdnsLog  = map[string]time.Time{} // rate limits repeated log lines
	// A socket tied to the Wi-Fi network, for direct replies to devices
	// there: an unbound socket follows the phone's default network, which
	// may be mobile data even while Wi-Fi is connected
	lanReply       *net.UDPConn
	lanReplyHandle int64
	// Multicast sends set the outgoing interface, then write: one at a time
	mdnsSendMu sync.Mutex
)

var mdnsGroup = [4]byte{224, 0, 0, 251}

const mdnsPort = 5353

// SetMdnsName starts answering <name>.local on the networks given to
// SetAnswerAddresses, or stops when name is "". Safe to call repeatedly; it
// retries listening if that failed before.
func SetMdnsName(name string) error {
	name = strings.ToLower(strings.TrimSuffix(strings.TrimSpace(name), ".local"))
	mdnsMu.Lock()
	defer mdnsMu.Unlock()

	if name == "" {
		mdnsName = ""
		if mdnsConn != nil {
			mdnsConn.Close()
			mdnsConn = nil
			userLogf("mdns: stopped")
		}
		return nil
	}
	changed := name != mdnsName
	mdnsName = name
	if mdnsConn == nil {
		c, err := listenMDNS()
		if err != nil {
			if err.Error() != mdnsErr {
				mdnsErr = err.Error()
				userLogf("mdns: can't listen on port %d: %v", mdnsPort, err)
			}
			return err
		}
		mdnsConn, mdnsErr, changed = c, "", true
		go serveMDNS(c)
		go probeMDNS(c)
	}
	joinMDNSLocked()
	if changed {
		userLogf("mdns: answering %s.local on the networks you share", name)
	}
	return nil
}

// SetAnswerAddresses gives the phone's IPv4 addresses on the networks to
// answer on, as a JSON array of "a.b.c.d" or "a.b.c.d/prefix" (default /24).
// The responder joins the mDNS group on them and answers devices in those
// subnets with the matching address.
func SetAnswerAddresses(addressesJSON string) error {
	var list []string
	if err := json.Unmarshal([]byte(addressesJSON), &list); err != nil {
		return err
	}
	var nets []net.IPNet
	for _, a := range list {
		if n, ok := parseAnswerAddress(a); ok {
			nets = append(nets, n)
		}
	}
	mdnsMu.Lock()
	changed := !sameNets(nets, mdnsNets)
	mdnsNets = nets
	joinMDNSLocked()
	pruned := pruneDeferralsLocked(answerNetsLocked())
	mdnsMu.Unlock()
	if changed {
		// Ask right away whether another device answers the name there
		wakeMDNSProbe()
	}
	if pruned {
		publish()
	}
	return nil
}

func sameNets(a, b []net.IPNet) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i].String() != b[i].String() || !a[i].IP.Equal(b[i].IP) {
			return false
		}
	}
	return true
}

func parseAnswerAddress(a string) (net.IPNet, bool) {
	prefix := 24
	if i := strings.IndexByte(a, '/'); i >= 0 {
		p, err := strconv.Atoi(a[i+1:])
		if err != nil || p < 8 || p > 32 {
			return net.IPNet{}, false
		}
		prefix, a = p, a[:i]
	}
	ip := net.ParseIP(a).To4()
	if ip == nil {
		return net.IPNet{}, false
	}
	return net.IPNet{IP: ip, Mask: net.CIDRMask(prefix, 32)}, true
}

// SetLanNetworkHandle gives the Android network handle of the Wi-Fi network
// the phone joined (Network.getNetworkHandle()), or 0 if there's none.
// Direct mDNS replies to devices on that network go out through it.
func SetLanNetworkHandle(handle int64) {
	mdnsMu.Lock()
	if handle == lanReplyHandle {
		mdnsMu.Unlock()
		return
	}
	openLanReplyLocked(handle)
	// Another Wi-Fi network, possibly with the same address as the last one:
	// another device heard there may not be on this one, so ask again.
	cleared := clearLanDeferralsLocked()
	mdnsMu.Unlock()
	wakeMDNSProbe()
	if cleared {
		publish()
	}
}

// openLanReplyLocked replaces the socket for direct replies on the Wi-Fi
// network with one tied to the network with this handle.
func openLanReplyLocked(handle int64) {
	if lanReply != nil {
		lanReply.Close()
		lanReply = nil
	}
	lanReplyHandle = handle
	if handle == 0 {
		return
	}
	c, err := net.ListenUDP("udp4", nil)
	if err != nil {
		userLogf("mdns: can't open a socket for the Wi-Fi network: %v", err)
		return
	}
	rc, err := c.SyscallConn()
	var berr error
	if err == nil {
		err = rc.Control(func(fd uintptr) { berr = bindSocketToNetwork(fd, handle) })
	}
	if err == nil {
		err = berr
	}
	if err != nil {
		c.Close()
		userLogf("mdns: can't tie replies to the Wi-Fi network: %v", err)
		return
	}
	lanReply = c
}

// replyConn returns the socket to send a direct reply from, for a device
// answered with the given address.
func replyConn(main *net.UDPConn, answer net.IP) *net.UDPConn {
	if !isLanAddress(answer) {
		return main
	}
	mdnsMu.Lock()
	defer mdnsMu.Unlock()
	if lanReply != nil {
		return lanReply
	}
	return main
}

// activeMdnsName returns the name being answered, or "" when off.
func activeMdnsName() string {
	mdnsMu.Lock()
	defer mdnsMu.Unlock()
	if mdnsConn == nil {
		return ""
	}
	return mdnsName
}

// answerNetsLocked returns the networks to answer on: the ones from the
// app's network scan, plus hotspot addresses e-readers have connected to
// (for phones whose scan finds no hotspot), while the hotspot is shared.
func answerNetsLocked() []net.IPNet {
	out := append([]net.IPNet(nil), mdnsNets...)
	if !hotspotShared() {
		return out
	}
	for _, s := range hotspotSeenList() {
		if n, ok := parseAnswerAddress(s); ok && n.IP.IsPrivate() {
			out = append(out, n)
		}
	}
	return out
}

func listenMDNS() (*net.UDPConn, error) {
	lc := net.ListenConfig{Control: func(_, _ string, rc syscall.RawConn) error {
		var serr error
		err := rc.Control(func(fd uintptr) {
			// Android's own mDNS service may also use port 5353
			serr = syscall.SetsockoptInt(int(fd), syscall.SOL_SOCKET, syscall.SO_REUSEADDR, 1)
			if serr == nil {
				serr = syscall.SetsockoptInt(int(fd), syscall.IPPROTO_IP, syscall.IP_MULTICAST_TTL, 255)
			}
		})
		if err != nil {
			return err
		}
		return serr
	}}
	// Bound to the group address, so only multicast queries arrive here and
	// unicast mDNS traffic for Android's own service is left alone.
	pc, err := lc.ListenPacket(context.Background(), "udp4", "224.0.0.251:5353")
	if err != nil {
		return nil, err
	}
	return pc.(*net.UDPConn), nil
}

// joinMDNSLocked joins the mDNS group on each hotspot address. Joining
// again is harmless (EADDRINUSE), and it rejoins after the hotspot restarts.
func joinMDNSLocked() {
	if mdnsConn == nil {
		return
	}
	rc, err := mdnsConn.SyscallConn()
	if err != nil {
		return
	}
	for _, n := range answerNetsLocked() {
		ip := n.IP
		mreq := &syscall.IPMreq{Multiaddr: mdnsGroup}
		copy(mreq.Interface[:], ip)
		var jerr error
		rc.Control(func(fd uintptr) {
			jerr = syscall.SetsockoptIPMreq(int(fd), syscall.IPPROTO_IP, syscall.IP_ADD_MEMBERSHIP, mreq)
		})
		if jerr != nil && !errors.Is(jerr, syscall.EADDRINUSE) && mdnsLogDue("join "+ip.String(), 10*time.Minute) {
			userLogf("mdns: can't join the mDNS group on %s: %v", ip, jerr)
		}
	}
}

// mdnsLogDue reports whether a log line with this key wasn't written within
// the interval. Called with mdnsMu held.
func mdnsLogDue(key string, interval time.Duration) bool {
	if time.Since(mdnsLog[key]) < interval {
		return false
	}
	mdnsLog[key] = time.Now()
	return true
}

func serveMDNS(c *net.UDPConn) {
	buf := make([]byte, 9000)
	for {
		n, src, err := c.ReadFromUDP(buf)
		if err != nil {
			if errors.Is(err, net.ErrClosed) {
				return
			}
			time.Sleep(100 * time.Millisecond)
			continue
		}
		handleMDNS(c, buf[:n], src)
	}
}

func handleMDNS(c *net.UDPConn, msg []byte, src *net.UDPAddr) {
	mdnsMu.Lock()
	name := mdnsName
	nets := answerNetsLocked()
	mdnsMu.Unlock()
	if name == "" {
		return
	}
	if isMDNSResponse(msg) {
		noteMDNSResponse(msg, src, name+".local", nets)
		return
	}
	q, ok := parseMDNSQuery(msg, name+".local")
	if !ok {
		return
	}

	// Only answer devices on a shared network, with the address on their
	// subnet
	from := src.IP.To4()
	if from == nil || isOwnAddress(from, nets) {
		return // our own probe, looped back
	}
	var answer net.IP
	for _, n := range nets {
		if from != nil && n.Contains(from) {
			answer = n.IP
			break
		}
	}
	if answer == nil {
		return
	}
	// A probe (RFC 6762 section 8.1: the proposed records in the authority
	// section) is another device claiming the name, e.g. the server after a
	// reboot. Answering would make it rename itself, so leave the name to it.
	if binary.BigEndian.Uint16(msg[8:10]) > 0 {
		noteMDNSProbe(answer, from, name+".local")
		return
	}
	if other := deferredTo(answer); other != nil {
		mdnsMu.Lock()
		due := mdnsLogDue("deferred "+src.IP.String(), 10*time.Minute)
		mdnsMu.Unlock()
		if due {
			userLogf("mdns: left %s to answer %s: %s.local is %s there", other, src.IP, name, other)
		}
		return
	}

	var err error
	switch {
	case src.Port != mdnsPort:
		// A "legacy" query from a simple resolver (like lwIP on ESP32
		// e-readers): reply directly, echoing the ID and question.
		_, err = replyConn(c, answer).WriteToUDP(buildMDNSAnswer(q, name+".local", answer, true), src)
	case q.unicast:
		_, err = replyConn(c, answer).WriteToUDP(buildMDNSAnswer(q, name+".local", answer, false), src)
	default:
		err = sendMDNSMulticast(c, buildMDNSAnswer(q, name+".local", answer, false), answer)
	}

	mdnsMu.Lock()
	due := mdnsLogDue("answer "+src.IP.String()+" "+answer.String(), 10*time.Minute)
	mdnsMu.Unlock()
	if !due {
		return
	}
	if err != nil {
		userLogf("mdns: couldn't answer %s: %v", src.IP, err)
	} else {
		userLogf("mdns: told %s that %s.local is %s", src.IP, name, answer)
	}
}

// sendMDNSMulticast sends a response to the mDNS group out of the hotspot
// interface that has the given address.
func sendMDNSMulticast(c *net.UDPConn, msg []byte, via net.IP) error {
	mdnsSendMu.Lock()
	defer mdnsSendMu.Unlock()
	rc, err := c.SyscallConn()
	if err != nil {
		return err
	}
	var addr [4]byte
	copy(addr[:], via)
	var serr error
	if err := rc.Control(func(fd uintptr) {
		serr = syscall.SetsockoptInet4Addr(int(fd), syscall.IPPROTO_IP, syscall.IP_MULTICAST_IF, addr)
	}); err != nil {
		return err
	}
	if serr != nil {
		return serr
	}
	_, err = c.WriteToUDP(msg, &net.UDPAddr{IP: net.IP(mdnsGroup[:]), Port: mdnsPort})
	return err
}

type mdnsQuery struct {
	id      uint16
	qtype   uint16
	qclass  uint16 // without the unicast-response bit
	unicast bool   // the querier asked for a unicast response (QU)
}

var errBadDNS = errors.New("malformed DNS message")

// parseMDNSQuery reports whether msg is a query asking for host's IPv4
// address (type A or ANY).
func parseMDNSQuery(msg []byte, host string) (mdnsQuery, bool) {
	if len(msg) < 12 {
		return mdnsQuery{}, false
	}
	flags := binary.BigEndian.Uint16(msg[2:4])
	if flags&0x8000 != 0 || flags&0x7800 != 0 { // a response, or not QUERY
		return mdnsQuery{}, false
	}
	count := int(binary.BigEndian.Uint16(msg[4:6]))
	off := 12
	for i := 0; i < count; i++ {
		qname, next, err := readDNSName(msg, off)
		if err != nil || next+4 > len(msg) {
			return mdnsQuery{}, false
		}
		qtype := binary.BigEndian.Uint16(msg[next:])
		qclass := binary.BigEndian.Uint16(msg[next+2:])
		off = next + 4
		class := qclass & 0x7fff
		if strings.EqualFold(strings.TrimSuffix(qname, "."), host) &&
			(qtype == 1 || qtype == 255) && (class == 1 || class == 255) {
			return mdnsQuery{
				id:      binary.BigEndian.Uint16(msg[0:2]),
				qtype:   qtype,
				qclass:  class,
				unicast: qclass&0x8000 != 0,
			}, true
		}
	}
	return mdnsQuery{}, false
}

// readDNSName reads a possibly compressed name starting at off, and returns
// it and the offset just past it.
func readDNSName(msg []byte, off int) (string, int, error) {
	var labels []string
	next := -1
	for jumps := 0; ; {
		if off >= len(msg) {
			return "", 0, errBadDNS
		}
		l := int(msg[off])
		switch {
		case l == 0:
			if next < 0 {
				next = off + 1
			}
			return strings.Join(labels, "."), next, nil
		case l&0xc0 == 0xc0:
			if off+1 >= len(msg) || jumps > 20 {
				return "", 0, errBadDNS
			}
			if next < 0 {
				next = off + 2
			}
			off = int(binary.BigEndian.Uint16(msg[off:]) & 0x3fff)
			jumps++
		case l&0xc0 != 0:
			return "", 0, errBadDNS
		default:
			if off+1+l > len(msg) {
				return "", 0, errBadDNS
			}
			labels = append(labels, string(msg[off+1:off+1+l]))
			off += 1 + l
		}
	}
}

func encodeDNSName(name string) []byte {
	var b []byte
	for _, label := range strings.Split(strings.TrimSuffix(name, "."), ".") {
		b = append(b, byte(len(label)))
		b = append(b, label...)
	}
	return append(b, 0)
}

// buildMDNSAnswer builds a response with one A record. A legacy (unicast,
// non-5353) response echoes the query's ID and question and uses a short
// TTL, as RFC 6762 section 6.7 asks.
func buildMDNSAnswer(q mdnsQuery, host string, ip net.IP, legacy bool) []byte {
	name := encodeDNSName(host)
	b := make([]byte, 12, 12+2*len(name)+24)
	if legacy {
		binary.BigEndian.PutUint16(b[0:], q.id)
		binary.BigEndian.PutUint16(b[4:], 1) // one question
	}
	binary.BigEndian.PutUint16(b[2:], 0x8400) // response, authoritative
	binary.BigEndian.PutUint16(b[6:], 1)      // one answer
	if legacy {
		b = append(b, name...)
		b = binary.BigEndian.AppendUint16(b, q.qtype)
		b = binary.BigEndian.AppendUint16(b, q.qclass)
	}
	b = append(b, name...)
	b = binary.BigEndian.AppendUint16(b, 1)   // A
	class, ttl := uint16(0x8001), uint32(120) // IN, cache-flush
	if legacy {
		class, ttl = 1, 10
	}
	b = binary.BigEndian.AppendUint16(b, class)
	b = binary.BigEndian.AppendUint32(b, ttl)
	b = binary.BigEndian.AppendUint16(b, 4)
	return append(b, ip.To4()...)
}
