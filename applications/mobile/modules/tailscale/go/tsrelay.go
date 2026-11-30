// Package tsrelay runs a Tailscale node (tsnet) inside the Storyteller+
// Android app and forwards local TCP ports to a host on the tailnet.
//
// The app reaches its server through 127.0.0.1, and e-readers connected to
// the phone's hotspot through the hotspot address, without the phone's
// Tailscale VPN (Android doesn't share a VPN with hotspot clients).
//
// It is bound to Kotlin with gomobile (Java package "tsrelay", class
// Tsrelay); see TailscaleRelay.kt and TailscaleRelayService.kt.
package tsrelay

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/envknob"
	"tailscale.com/ipn"
	"tailscale.com/tsnet"
)

// StatusListener receives the relay status as JSON whenever it changes.
// Implemented in Kotlin.
type StatusListener interface {
	OnStatus(statusJSON string)
}

type node struct {
	srv    *tsnet.Server
	ctx    context.Context
	cancel context.CancelFunc
}

var (
	mu        sync.Mutex
	cur       *node
	listener  StatusListener
	state     = "Stopped"
	authURL   string
	selfName  string
	selfIPs   []string
	lastError string
)

type statusJSON struct {
	State    string          `json:"state"`
	AuthURL  string          `json:"authURL,omitempty"`
	Name     string          `json:"name,omitempty"`
	IPs      []string        `json:"ips,omitempty"`
	Error    string          `json:"error,omitempty"`
	Forwards []forwardStatus `json:"forwards"`
	// Hotspot addresses e-readers have connected to
	HotspotSeen []string `json:"hotspotSeen"`
	// Name answered over mDNS on the shared networks, without ".local"
	MdnsName string `json:"mdnsName,omitempty"`
	// Other devices that answer that name on a shared network, so the relay
	// leaves it to them there (usually the server itself, on the home Wi-Fi)
	MdnsDeferred []string `json:"mdnsDeferred,omitempty"`
}

// Start starts the Tailscale node in the background. dataDir holds its
// state (keys, login) and must persist; cacheDir is for temporary files.
// authKey is optional and only used for the first login. Calling Start
// while running only replaces the listener.
func Start(dataDir, cacheDir, hostname, authKey string, l StatusListener) error {
	mu.Lock()
	listener = l
	if cur != nil {
		mu.Unlock()
		publish()
		return nil
	}

	dir := filepath.Join(dataDir, "tailscale")
	if err := prepareEnv(dataDir, cacheDir, dir); err != nil {
		mu.Unlock()
		return err
	}

	srv := &tsnet.Server{
		Dir:      dir,
		Hostname: hostname,
		AuthKey:  authKey,
		Logf:     backendLogf,
		UserLogf: userLogf,
	}
	ctx, cancel := context.WithCancel(context.Background())
	n := &node{srv: srv, ctx: ctx, cancel: cancel}
	cur = n
	state, authURL, selfName, selfIPs, lastError = "Starting", "", "", nil, ""
	mu.Unlock()

	userLogf("starting Tailscale node %q", hostname)
	publish()
	go n.run()
	return nil
}

// prepareEnv gives Tailscale the environment it expects but Android apps
// don't have: without a writable HOME and TMPDIR its log policy panics.
// It also turns off uploading logs to Tailscale.
func prepareEnv(dataDir, cacheDir, stateDir string) error {
	for _, d := range []string{dataDir, cacheDir, stateDir, filepath.Join(dataDir, ".config")} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			return fmt.Errorf("creating %s: %w", d, err)
		}
	}
	os.Setenv("HOME", dataDir)
	os.Setenv("TMPDIR", cacheDir)
	os.Setenv("XDG_CACHE_HOME", cacheDir)
	os.Setenv("XDG_CONFIG_HOME", filepath.Join(dataDir, ".config"))
	envknob.SetNoLogsNoSupport()
	return nil
}

func (n *node) run() {
	if err := n.srv.Start(); err != nil {
		n.fail(fmt.Errorf("starting Tailscale: %w", err))
		return
	}
	lc, err := n.srv.LocalClient()
	if err != nil {
		n.fail(fmt.Errorf("connecting to Tailscale: %w", err))
		return
	}
	for n.ctx.Err() == nil {
		n.watch(lc)
		select {
		case <-n.ctx.Done():
			return
		case <-time.After(2 * time.Second):
		}
	}
}

// watch follows the node's state until the watch fails or the node stops.
func (n *node) watch(lc *local.Client) {
	w, err := lc.WatchIPNBus(n.ctx, ipn.NotifyInitialState)
	if err != nil {
		if n.ctx.Err() == nil {
			userLogf("watching Tailscale state: %v", err)
		}
		return
	}
	defer w.Close()

	n.refresh(lc)
	for {
		note, err := w.Next()
		if err != nil {
			return
		}
		mu.Lock()
		if cur == n {
			if note.ErrMessage != nil {
				lastError = *note.ErrMessage
			}
			if note.BrowseToURL != nil {
				authURL = *note.BrowseToURL
			}
		}
		mu.Unlock()
		n.refresh(lc)
	}
}

func (n *node) refresh(lc *local.Client) {
	ctx, cancel := context.WithTimeout(n.ctx, 5*time.Second)
	defer cancel()
	st, err := lc.StatusWithoutPeers(ctx)
	if err != nil {
		return
	}

	mu.Lock()
	if cur != n {
		mu.Unlock()
		return
	}
	changed := state != st.BackendState
	state = st.BackendState
	if st.AuthURL != "" {
		authURL = st.AuthURL
	} else if state == ipn.Running.String() {
		authURL = ""
	}
	selfName, selfIPs = "", nil
	if st.Self != nil {
		selfName = strings.TrimSuffix(st.Self.DNSName, ".")
		for _, ip := range st.Self.TailscaleIPs {
			selfIPs = append(selfIPs, ip.String())
		}
	}
	if state == ipn.Running.String() {
		lastError = ""
	}
	mu.Unlock()

	if changed {
		userLogf("Tailscale state: %s", st.BackendState)
	}
	publish()
}

func (n *node) fail(err error) {
	userLogf("%v", err)
	mu.Lock()
	if cur == n {
		state = "Error"
		lastError = err.Error()
	}
	mu.Unlock()
	publish()
}

func current() *node {
	mu.Lock()
	defer mu.Unlock()
	return cur
}

func localClient() (*node, *local.Client, error) {
	n := current()
	if n == nil {
		return nil, nil, errors.New("the Tailscale relay is not running")
	}
	lc, err := n.srv.LocalClient()
	if err != nil {
		return nil, nil, err
	}
	return n, lc, nil
}

// Login asks Tailscale for a new login link. It arrives in the status
// (authURL) shortly after; open it in a browser to approve this device.
func Login() error {
	n, lc, err := localClient()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(n.ctx, 30*time.Second)
	defer cancel()
	return lc.StartLoginInteractive(ctx)
}

// Logout logs this device out of the tailnet and forgets its keys.
func Logout() error {
	n, lc, err := localClient()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(n.ctx, 30*time.Second)
	defer cancel()
	return lc.Logout(ctx)
}

// Stop closes all forwards and shuts the node down. Its login is kept.
func Stop() {
	mu.Lock()
	n := cur
	cur = nil
	state, authURL, selfName, selfIPs, lastError = "Stopped", "", "", nil, ""
	mu.Unlock()

	closeAllForwards()
	SetMdnsName("")
	SetLanNetworkHandle(0)
	if n != nil {
		userLogf("stopping Tailscale node")
		n.cancel()
		n.srv.Close()
	}
	publish()
}

// GetStatus returns the current status as JSON.
func GetStatus() string {
	mu.Lock()
	st := statusJSON{
		State:   state,
		AuthURL: authURL,
		Name:    selfName,
		IPs:     append([]string(nil), selfIPs...),
		Error:   lastError,
	}
	mu.Unlock()
	st.Forwards = forwardStatuses()
	st.HotspotSeen = hotspotSeenList()
	st.MdnsName = activeMdnsName()
	st.MdnsDeferred = mdnsDeferredList()

	b, err := json.Marshal(st)
	if err != nil {
		return `{"state":"Error","error":"encoding status","forwards":[]}`
	}
	return string(b)
}

func publish() {
	mu.Lock()
	l := listener
	mu.Unlock()
	if l != nil {
		l.OnStatus(GetStatus())
	}
}
