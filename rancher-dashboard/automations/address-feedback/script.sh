#!/bin/sh
# Address the review feedback on a pull request of mine: the developer workspace's "Address the
# feedback" button, as one request to dev-api's workspace API. The prompt goes into the workspace's
# own conversation about the PR - typed in if it is running, resumed with it if it stopped - or a new
# "Feedback on #N", and never into one waiting on my answer. Only for a reviewer on my team ($TEAM);
# anyone else's review is left for me.
set -eu
field() { node -p "String(process.argv[1].split('.').reduce((o, k) => o?.[k], require(process.env.EVENT_FILE).payload) ?? '')" "$1"; }
on_team() {
  [ -z "${TEAM:-}" ] && return 0
  case " $(printf '%s' "$TEAM" | tr 'A-Z' 'a-z') " in *" $(printf '%s' "$1" | tr 'A-Z' 'a-z') "*) return 0 ;; esac
  return 1
}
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
PR=$(field number)
WHO=$(field review.author)
WS=${EVENT_WORKSPACE:-}
if [ -z "$PR" ] || [ -z "$REPO" ] || [ -z "$WS" ]; then
  echo "No developer workspace to address feedback in: this runs on a review of a pull request that has one. To try it by hand, open one on Events and use 'Run an automation on this'." >&2
  exit 2
fi
if ! on_team "$WHO"; then
  echo "@$WHO is not on my team, so their review of $REPO#$PR is left for me in $WS; nothing was sent to the agent."
  exit 0
fi
echo "Addressing @$WHO's review of $REPO#$PR in $WS."
workspace "$(WS=$WS node -p '
  const p = require(process.env.EVENT_FILE).payload;
  const n = Number(p.number);
  JSON.stringify({
    name: process.env.WS, repo: p.repo, create: false,
    message: { template: "address-feedback", pr: n, find: "any", newTitle: "Feedback on #" + n, from: "pr-" + n + "-feedback" },
  })')"
