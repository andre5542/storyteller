//go:build !(android && cgo)

package tsrelay

import "errors"

func bindSocketToNetwork(fd uintptr, handle int64) error {
	return errors.New("binding sockets to a network is only supported on Android")
}
