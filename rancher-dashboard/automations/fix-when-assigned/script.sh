#!/bin/sh
# Fix an issue I am assigned: what My Work's "Start fix" does. One request to dev-api's workspace
# API makes the issue's workspace if it is not there and gives a "Fix #N" conversation in it the fix
# as its first message; dev-api starts it once the workspace is ready. A fix already open is left
# alone. Whoever wrote the issue, the fix starts: being assigned it is what makes it mine, so my
# team ($TEAM), which is about whose pull request it is, does not come into it.
set -eu
field() { node -p "String(process.argv[1].split('.').reduce((o, k) => o?.[k], require(process.env.EVENT_FILE).payload) ?? '')" "$1"; }
workspace() {
  OUT=$(curl -sS --max-time 1700 -w '\n%{http_code}' -X POST -H 'Content-Type: application/json' -d "$1" "$DEV_API/workspaces?wait=480") || { printf '%s\n' "$OUT" >&2; exit 1; }
  CODE=$(printf '%s' "$OUT" | tail -n 1)
  OUT=$(printf '%s' "$OUT" | sed '$d')
  case "$CODE" in
    2??) printf '%s' "$OUT" | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{try{const r=JSON.parse(s);console.log(r.note||r.error||s.trim())}catch{console.log(s.trim())}})' ;;
    409) if printf '%s' "$OUT" | grep -q 'waiting on your answer'; then printf '%s' "$OUT" | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{try{const r=JSON.parse(s);console.log(r.note||r.error||s.trim())}catch{console.log(s.trim())}})'; else printf '%s\n' "$OUT" >&2; exit 1; fi ;;
    *) printf '%s\n' "$OUT" >&2; exit 1 ;;
  esac
}
REPO=$(field repo)
ISSUE=$(field number)
KIND=$(field kind)
if [ "$KIND" = "pr" ]; then
  echo "$REPO#$ISSUE is a pull request, not an issue, so no fix was started: this runs on an issue I am assigned." >&2
  exit 2
fi
if [ "$KIND" != "issue" ] || [ -z "$ISSUE" ] || [ -z "$REPO" ]; then
  echo "No issue to fix: this runs on an issue I am assigned. To try it by hand, open one on Events and use 'Run an automation on this'." >&2
  exit 2
fi
echo "Fixing $REPO#$ISSUE, assigned to me."
workspace "$(node -p '
  const p = require(process.env.EVENT_FILE).payload;
  const n = Number(p.number);
  JSON.stringify({
    name: "issue-" + n, repo: p.repo, title: p.title || "", context: { issue: n },
    message: { title: "Fix #" + n, template: "fix", issue: n, from: "issue-" + n + "-fix", open: "leave" },
  })')"
