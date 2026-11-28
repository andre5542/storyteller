package tsrelay

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"sort"
	"sync"
	"sync/atomic"
	"time"
)

// A forward accepts TCP connections on a local address and connects each one
// to a fixed host:port on the tailnet. It never dials anything else, so a
// device on the hotspot can only reach the ports the user chose.
type forward struct {
	listen string
	target string

	ln        net.Listener // nil if listening failed
	listenErr string

	active atomic.Int32
	total  atomic.Int64

	dialMu  sync.Mutex
	dialErr string
}

type forwardStatus struct {
	Listen    string `json:"listen"`
	Target    string `json:"target"`
	Listening bool   `json:"listening"`
	Error     string `json:"error,omitempty"`
	DialError string `json:"dialError,omitempty"`
	Active    int    `json:"active"`
	Total     int64  `json:"total"`
}

var (
	fwdMu sync.Mutex
	fwds  = map[string]*forward{}
)

// SetForwards replaces the forwarded ports. specsJSON is a JSON array like
// [{"listen":"127.0.0.1:8001","target":"100.64.0.1:8001"}]. Forwards that are
// still wanted keep running; ones that failed to listen are retried, so the
// caller can call this again whenever the network changes.
func SetForwards(specsJSON string) error {
	var specs []struct {
		Listen string `json:"listen"`
		Target string `json:"target"`
	}
	if err := json.Unmarshal([]byte(specsJSON), &specs); err != nil {
		return err
	}

	changed := false
	fwdMu.Lock()
	want := map[string]bool{}
	for _, s := range specs {
		if s.Listen == "" || s.Target == "" {
			continue
		}
		key := s.Listen + " " + s.Target
		want[key] = true
		f := fwds[key]
		if f == nil {
			f = &forward{listen: s.Listen, target: s.Target}
			fwds[key] = f
			changed = true
		}
		if f.ln == nil {
			f.open()
			changed = true
		}
	}
	for key, f := range fwds {
		if !want[key] {
			f.close()
			delete(fwds, key)
			changed = true
		}
	}
	fwdMu.Unlock()

	if changed {
		publish()
	}
	return nil
}

func closeAllForwards() {
	fwdMu.Lock()
	for key, f := range fwds {
		f.close()
		delete(fwds, key)
	}
	fwdMu.Unlock()
}

func forwardStatuses() []forwardStatus {
	fwdMu.Lock()
	out := make([]forwardStatus, 0, len(fwds))
	for _, f := range fwds {
		f.dialMu.Lock()
		dialErr := f.dialErr
		f.dialMu.Unlock()
		out = append(out, forwardStatus{
			Listen:    f.listen,
			Target:    f.target,
			Listening: f.ln != nil,
			Error:     f.listenErr,
			DialError: dialErr,
			Active:    int(f.active.Load()),
			Total:     f.total.Load(),
		})
	}
	fwdMu.Unlock()
	sort.Slice(out, func(i, j int) bool { return out[i].Listen < out[j].Listen })
	return out
}

// open must be called with fwdMu held.
func (f *forward) open() {
	ln, err := net.Listen("tcp", f.listen)
	if err != nil {
		if f.listenErr != err.Error() {
			userLogf("relay: can't listen on %s: %v", f.listen, err)
		}
		f.listenErr = err.Error()
		return
	}
	f.ln, f.listenErr = ln, ""
	userLogf("relay: %s -> %s", f.listen, f.target)
	go f.serve(ln)
}

// close must be called with fwdMu held.
func (f *forward) close() {
	if f.ln != nil {
		f.ln.Close()
		f.ln = nil
	}
}

func (f *forward) serve(ln net.Listener) {
	for {
		c, err := ln.Accept()
		if err != nil {
			if errors.Is(err, net.ErrClosed) {
				return
			}
			// Like net/http: back off on temporary errors (e.g. too many
			// open files) instead of spinning or giving up.
			time.Sleep(200 * time.Millisecond)
			continue
		}
		go f.handle(c)
	}
}

func (f *forward) handle(c net.Conn) {
	defer c.Close()
	n := current()
	if n == nil {
		return
	}

	ctx, cancel := context.WithTimeout(n.ctx, 20*time.Second)
	up, err := n.srv.Dial(ctx, "tcp", f.target)
	cancel()
	if err != nil {
		f.setDialErr(err.Error())
		userLogf("relay: connecting to %s: %v", f.target, err)
		return
	}
	defer up.Close()
	f.setDialErr("")

	f.active.Add(1)
	f.total.Add(1)
	defer f.active.Add(-1)
	pipe(c, up)
}

func (f *forward) setDialErr(msg string) {
	f.dialMu.Lock()
	changed := f.dialErr != msg
	f.dialErr = msg
	f.dialMu.Unlock()
	if changed {
		publish()
	}
}

// pipe copies both ways until both sides are done, passing on half-closes so
// HTTP clients that shut down their write side still get the response.
func pipe(a, b net.Conn) {
	done := make(chan struct{}, 2)
	cp := func(dst, src net.Conn) {
		io.Copy(dst, src)
		if cw, ok := dst.(interface{ CloseWrite() error }); ok {
			cw.CloseWrite()
		} else {
			dst.Close()
		}
		done <- struct{}{}
	}
	go cp(a, b)
	go cp(b, a)
	<-done
	<-done
}
