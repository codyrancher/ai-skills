#!/bin/sh
# Review a pull request I am asked to review: what My Work's Review button does. One request to
# dev-api's workspace API makes the workspace if it is not there and gives a "Review #N"
# conversation in it the review as its first message; dev-api starts it once the workspace is ready.
# A review already open is left alone. Only for an author on my team ($TEAM): anyone else's pull
# request gets no workspace at all, rather than one with a conversation nothing is said to.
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
WHO=$(field author)
if [ -z "$PR" ] || [ -z "$REPO" ]; then
  echo "No pull request to review: this runs on a pull request's event. To try it by hand, open one on Events and use 'Run an automation on this'." >&2
  exit 2
fi
if ! on_team "$WHO"; then
  echo "Not reviewing $REPO#$PR, and making no workspace for it: @$WHO is not on my team."
  exit 0
fi
echo "Reviewing $REPO#$PR, @$WHO's."
workspace "$(node -p '
  const p = require(process.env.EVENT_FILE).payload;
  const n = Number(p.number);
  JSON.stringify({
    name: "pr-" + n, repo: p.repo, title: p.title || "", context: { pr: n },
    message: { title: "Review #" + n, template: "review", pr: n, from: "pr-" + n + "-review", open: "leave" },
  })')"
