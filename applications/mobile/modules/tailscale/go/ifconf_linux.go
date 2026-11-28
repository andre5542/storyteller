//go:build linux

package tsrelay

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"math/bits"
	"net"
	"runtime"
	"syscall"
	"unsafe"
)

// Some phones leave the hotspot out of what apps see through getifaddrs and
// Java's NetworkInterface (a netlink address dump). The SIOCGIFCONF ioctl is
// older, allowed for apps, and lists every interface with an IPv4 address
// straight from the kernel, so it may still show the hotspot.

const ifreqSize = 40 // struct ifreq on 64-bit Linux: name[16] + 24-byte union

type ifaddr4 struct {
	Name   string `json:"name"`
	Addr   string `json:"addr"`
	Prefix int    `json:"prefix"`
}

// ListIPv4Interfaces returns a JSON array of {"name","addr","prefix"} for
// every interface with an IPv4 address, read with ioctls instead of netlink.
// prefix is -1 if the netmask couldn't be read.
func ListIPv4Interfaces() (string, error) {
	if unsafe.Sizeof(uintptr(0)) != 8 {
		return "", errors.New("only supported on 64-bit")
	}
	fd, err := syscall.Socket(syscall.AF_INET, syscall.SOCK_DGRAM|syscall.SOCK_CLOEXEC, 0)
	if err != nil {
		return "", err
	}
	defer syscall.Close(fd)

	buf := make([]byte, 128*ifreqSize)
	// struct ifconf: int ifc_len, then (after padding) the buffer pointer
	ifc := struct {
		Len int32
		_   int32
		Buf *byte
	}{Len: int32(len(buf)), Buf: &buf[0]}
	_, _, errno := syscall.Syscall(syscall.SYS_IOCTL, uintptr(fd), syscall.SIOCGIFCONF, uintptr(unsafe.Pointer(&ifc)))
	runtime.KeepAlive(buf)
	if errno != 0 {
		return "", errno
	}

	out := []ifaddr4{}
	n := int(ifc.Len) / ifreqSize
	for i := 0; i < n; i++ {
		entry := buf[i*ifreqSize : (i+1)*ifreqSize]
		name := cString(entry[:16])
		// struct sockaddr_in: family (host order), port, address
		if binary.LittleEndian.Uint16(entry[16:18]) != syscall.AF_INET {
			continue
		}
		addr := net.IPv4(entry[20], entry[21], entry[22], entry[23])
		out = append(out, ifaddr4{Name: name, Addr: addr.String(), Prefix: netmaskPrefix(fd, entry[:16])})
	}
	b, err := json.Marshal(out)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

// netmaskPrefix reads an interface's IPv4 netmask with SIOCGIFNETMASK.
func netmaskPrefix(fd int, name []byte) int {
	req := make([]byte, ifreqSize)
	copy(req, name)
	_, _, errno := syscall.Syscall(syscall.SYS_IOCTL, uintptr(fd), syscall.SIOCGIFNETMASK, uintptr(unsafe.Pointer(&req[0])))
	runtime.KeepAlive(req)
	if errno != 0 {
		return -1
	}
	return bits.OnesCount32(binary.BigEndian.Uint32(req[20:24]))
}

func cString(b []byte) string {
	for i, c := range b {
		if c == 0 {
			return string(b[:i])
		}
	}
	return string(b)
}
