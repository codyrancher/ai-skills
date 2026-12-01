#!/usr/bin/env bash
# One lease on the project's browser sidecar, shared by every agent in a review.
#
#   browser-lease.sh <who> -- <command> [args...]    run the command while holding the lease
#   browser-lease.sh --status                         who holds it, since when, and for what
#
# Agents that drive the page (recordings, hovers, focus walks, axe captures) cannot overlap: input
# in one tab lands in another's recording, and an open DevTools hangs every connectOverCDP. Before
# this existed each review invented its own lock (seven different paths across 40 conversations)
# and spun in `until` loops waiting on it, which was half of all subagent wall time.
#
# flock blocks in the kernel, so a waiting agent costs nothing and needs no polling loop. Run a long
# wait with run_in_background rather than a foreground sleep. <who> is a short label ("side-effects",
# "demo-issue"); it is what the waiting agents see. The lease is released when the command exits,
# however it exits. BROWSER_LEASE_WAIT (seconds, default 1800) bounds the wait; a timeout exits 75.

set -u

# On the shared browser each agent drives a context of its own (2026-11-20): dev-api hands one out per label
# (cdp.mjs reads BROWSER_AGENT), started with the workspace's cookies, so there is no front tab to share and
# nothing to wait for - the command runs at once. A workspace with a browser of its own (a sidecar), or
# BROWSER_LEASE=lock, still takes turns below.
shared_browser() {
  c=${CLAUDE_BROWSER_CDP:-}; g=${GITHUB_BROWSER_CDP:-}
  [ -n "$c" ] && [ -n "$g" ] || return 1
  ch=$(printf %s "$c" | sed -E 's#^[a-z]+://([^:/]+).*#\1#'); gh=$(printf %s "$g" | sed -E 's#^[a-z]+://([^:/]+).*#\1#')
  [ "$ch" = "$gh" ] && return 0
  ci=$(getent hosts "$ch" 2>/dev/null | awk '{print $1; exit}'); gi=$(getent hosts "$gh" 2>/dev/null | awk '{print $1; exit}')
  [ -n "$ci" ] && [ "$ci" = "$gi" ]
}
if [ "${1:-}" != "--status" ] && [ "${2:-}" = "--" ] && [ -n "${1:-}" ] && [ $# -ge 3 ] && [ "${BROWSER_LEASE:-}" != lock ] && shared_browser; then
  BROWSER_AGENT=$(printf %s "$1" | tr 'A-Z' 'a-z' | tr -c 'a-z0-9-\n' '-' | cut -c1-40)
  export BROWSER_AGENT
  shift 2
  exec "$@"
fi

LOCK_DIR=/workspace/artifacts/.locks
LOCK=$LOCK_DIR/browser.lock
OWNER=$LOCK_DIR/browser.owner
mkdir -p "$LOCK_DIR"

if [ "${1:-}" = "--status" ]; then
  if flock -n "$LOCK" true 2>/dev/null; then echo "free"; else echo "held: $(cat "$OWNER" 2>/dev/null || echo unknown)"; fi
  exit 0
fi

who=${1:-}
[ "${2:-}" = "--" ] && [ -n "$who" ] && [ $# -ge 3 ] || { echo "usage: browser-lease.sh <who> -- <command> [args...]" >&2; exit 2; }
shift 2

exec 9>"$LOCK"
if ! flock -n 9; then
  echo "browser lease held by $(cat "$OWNER" 2>/dev/null || echo unknown); waiting (up to ${BROWSER_LEASE_WAIT:-1800}s)" >&2
  flock -w "${BROWSER_LEASE_WAIT:-1800}" 9 || { echo "timed out waiting for the browser lease, still held by $(cat "$OWNER" 2>/dev/null)" >&2; exit 75; }
fi
echo "$who since $(date -u +%H:%M:%S) ($*)" | cut -c1-200 > "$OWNER"
trap ': > "$OWNER"' EXIT
"$@"
