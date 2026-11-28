package tsrelay

import (
	"fmt"
	"log"
	"strings"
	"sync"
	"time"
)

// Recent log lines, shown in the app so problems can be diagnosed without
// adb. Backend (tsnet) lines are kept but not sent to logcat: they're many.
const maxLogLines = 400

var (
	logMu    sync.Mutex
	logLines []string
)

func appendLog(line string) {
	line = time.Now().Format("15:04:05 ") + strings.TrimRight(line, "\n")
	logMu.Lock()
	logLines = append(logLines, line)
	if over := len(logLines) - maxLogLines; over > 0 {
		logLines = append([]string(nil), logLines[over:]...)
	}
	logMu.Unlock()
}

// userLogf records messages meant for the user, and sends them to logcat.
func userLogf(format string, args ...any) {
	line := fmt.Sprintf(format, args...)
	appendLog(line)
	log.Print("tsrelay: " + line)
}

func backendLogf(format string, args ...any) {
	appendLog("tsnet: " + fmt.Sprintf(format, args...))
}

// GetLog returns the recent log lines, oldest first.
func GetLog() string {
	logMu.Lock()
	defer logMu.Unlock()
	return strings.Join(logLines, "\n")
}

// Note adds a message from the app (e.g. what the network scan found) to
// the relay log.
func Note(message string) {
	userLogf("%s", message)
}
