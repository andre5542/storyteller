#!/usr/bin/env bash
# Usage: run-logged.sh <title> <command> [args...]
# Runs the command with its output in the job log as usual. If it fails, the
# compiler errors and the last lines of output also become annotations, which
# show on the run's summary page without opening the log.
set -uo pipefail

title="$1"
shift
log=$(mktemp)
"$@" 2>&1 | tee "$log"
status=${PIPESTATUS[0]}

if [ "$status" -ne 0 ]; then
  # Workflow commands need %, CR and LF escaped
  escape() { sed -e 's/%/%25/g' -e 's/\r/%0D/g' | awk 'BEGIN { ORS = "%0A" } { print }'; }
  errors=$(grep -E '\.go:[0-9]+:[0-9]+: |^e: |error: |^\* What went wrong|^> |undefined: |cannot find' "$log" | head -40)
  if [ -n "$errors" ]; then
    echo "::error title=$title errors::$(printf '%s\n' "$errors" | escape)"
  fi
  echo "::error title=$title output::$(tail -50 "$log" | escape)"
fi

rm -f "$log"
exit "$status"
