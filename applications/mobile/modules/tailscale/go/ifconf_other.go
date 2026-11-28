//go:build !linux

package tsrelay

import "errors"

// ListIPv4Interfaces is only implemented on Linux and Android.
func ListIPv4Interfaces() (string, error) {
	return "", errors.New("not supported on this platform")
}
