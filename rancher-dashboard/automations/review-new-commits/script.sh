#!/bin/sh
# Review the new commits on a pull request I reviewed before and am asked to review again: what the
# workspace's "Review the new commits" button does, as one request to dev-api's workspace API. The
# prompt goes into the workspace's own review of it - typed in if it is open, resumed with it if it
# has stopped - once per head commit. A "Review #N" is started with it only when there is none.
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
PR=$(field number)
HEAD=$(field head)
if [ -z "$PR" ] || [ -z "$REPO" ]; then
  echo "No pull request to review: this runs on a review request or a push. To try it by hand, open one of those on Events and use 'Run an automation on this'." >&2
  exit 2
fi
echo "Reviewing the new commits on $REPO#$PR up to ${HEAD:-its head}: $(field commitsSince) since my last review."
workspace "$(node -p '
  const p = require(process.env.EVENT_FILE).payload;
  const n = Number(p.number);
  JSON.stringify({
    name: "pr-" + n, repo: p.repo, title: p.title || "Review #" + n, context: { pr: n },
    message: Object.assign(
      { newTitle: "Review #" + n, template: "review-again", pr: n, from: "pr-" + n + "-again", find: "any", open: "send" },
      p.head ? { once: "review-again:" + p.repo + "#" + n + "@" + p.head } : {}),
  })')"
