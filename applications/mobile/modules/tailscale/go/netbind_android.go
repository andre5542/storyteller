//go:build android && cgo

package tsrelay

/*
#cgo LDFLAGS: -landroid
#include <errno.h>
#include <android/multinetwork.h>

static int storyteller_bind_network(long long handle, int fd) {
	if (android_setsocknetwork((net_handle_t)handle, fd) != 0) {
		return errno ? errno : EINVAL;
	}
	return 0;
}
*/
import "C"

import "syscall"

// bindSocketToNetwork makes a socket use one Android network (by the handle
// from Network.getNetworkHandle()), whichever network is the default.
func bindSocketToNetwork(fd uintptr, handle int64) error {
	if rc := C.storyteller_bind_network(C.longlong(handle), C.int(fd)); rc != 0 {
		return syscall.Errno(rc)
	}
	return nil
}
