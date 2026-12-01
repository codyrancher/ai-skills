#!/bin/sh
# Keep the Costs note table up to date: a row for every workspace, from dev-api workspace.cost-update
# event (its role, issue, PR, Claude cost, Agy cost, and total Cost).
# Claude, Agy, and Cost only ever go up so a workspace whose conversations cannot be read does not
# overwrite what the table already says.
set -eu
[ -n "${EVENT_WORKSPACE:-}" ] || { echo "Runs from a workspace.cost-update event, which says the workspace." >&2; exit 1; }
API=${CLAUDE_HARNESS_API:-http://dev-api.dev-system.svc.cluster.local:8080}
DIR=${RUN_DIR:-/tmp}
# The note is the one titled Costs, found by title rather than by id, so a Strata that was reset or a
# note that was recreated still gets its table; made, with the table header, when there is none.
curl -sS -f "$API/strata/notes" > "$DIR/notes.json"
NOTE=$(node -e 'const n = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).find((x) => (x.title || "").trim().toLowerCase() === "costs"); process.stdout.write(n ? n.id : "")' "$DIR/notes.json")
if [ -z "$NOTE" ]; then
  cat > "$DIR/new.json" <<'EOF'
{"title":"Costs","markdown":"| Workspace | Role | Issue | PR | Claude | Agy | Cost |\n| --- | --- | --- | --- | --- | --- | --- |\n|  |  |  |  |  |  |  |"}
EOF
  NOTE=$(curl -sS -f -X POST "$API/strata/notes" -H "Content-Type: application/json" --data-binary @"$DIR/new.json" | node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0, "utf8")).id || "")')
  [ -n "$NOTE" ] || { echo "Could not make the Costs note." >&2; exit 1; }
  echo "Made the Costs note, $NOTE."
fi
curl -sS -f "$API/strata/notes/$NOTE?format=markdown" > "$DIR/note.json"
node -e '
const fs = require("fs");
const p = JSON.parse(fs.readFileSync(process.env.EVENT_FILE, "utf8")).payload || {};
const md = JSON.parse(fs.readFileSync(process.argv[1], "utf8")).markdown || "";
const link = (l) => (l && l.url ? `[${l.label}](${l.url})` : "");
const money = (s) => { const n = Number(String(s || "").replace(/[$,\s]/g, "")); return Number.isFinite(n) && String(s || "").trim() ? n : null; };
const fmt = (n) => `$${(Math.round(n * 100) / 100).toFixed(2)}`;
const rows = md.split("\n").filter((l) => l.trim().startsWith("|")).map((l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()));
const head = rows[0] || [];
const iw = head.indexOf("Workspace");
const icl = head.indexOf("Claude");
const iag = head.indexOf("Agy");
const ic = head.indexOf("Cost");
const row = iw < 0 ? null : rows.slice(2).find((r) => (r[iw] || "").replace(/^\[([^\]]*)\].*$/, "$1") === p.workspace);
const wasClaude = row && icl >= 0 ? money(row[icl]) : null;
const wasAgy = row && iag >= 0 ? money(row[iag]) : null;
const wasCost = row && ic >= 0 ? money(row[ic]) : null;
const nowClaude = money(p.claude !== undefined ? p.claude : p.cost);
const nowAgy = money(p.agy !== undefined ? p.agy : "$0.00");
const nowCost = money(p.cost);
const nextClaude = wasClaude === null ? nowClaude : (nowClaude !== null ? Math.max(wasClaude, nowClaude) : wasClaude);
const nextAgy = wasAgy === null ? nowAgy : (nowAgy !== null ? Math.max(wasAgy, nowAgy) : wasAgy);
const sum = (nextClaude || 0) + (nextAgy || 0);
const nextCost = Math.max(wasCost || 0, nowCost || 0, sum);
const cells = { Workspace: `[${p.workspace}](${p.page})` };
for (const [name, value] of [["Role", p.role || ""], ["Issue", link(p.issue)], ["PR", link(p.pr)]]) {
  const at = head.indexOf(name);
  if (value || !row || at < 0 || !(row[at] || "").trim()) {
    cells[name] = value;
  }
}
if (nextClaude !== null) cells.Claude = fmt(nextClaude);
if (nextAgy !== null) cells.Agy = fmt(nextAgy);
if (wasCost === null || nextCost > wasCost) cells.Cost = fmt(nextCost);
fs.writeFileSync(process.argv[2], JSON.stringify({ key: "Workspace", cells }));
fs.writeFileSync(process.argv[3], wasCost !== null && nextCost <= wasCost ? fmt(wasCost) : "");
' "$DIR/note.json" "$DIR/row.json" "$DIR/kept.txt"
curl -sS -f -X PUT "$API/strata/notes/$NOTE/table-row" -H "Content-Type: application/json" --data-binary @"$DIR/row.json" > "$DIR/answer.json"
node -e '
const fs = require("fs");
const p = JSON.parse(fs.readFileSync(process.env.EVENT_FILE, "utf8")).payload || {};
const a = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const kept = fs.readFileSync(process.argv[2], "utf8");
const what = a.changed ? `row ${a.row}` : "unchanged";
console.log(kept
  ? `${p.workspace}: ${p.cost || "no cost"} (Claude ${p.claude || "$0.00"}, Agy ${p.agy || "$0.00"}) kept at ${kept}; ${what}.`
  : `${p.workspace}: ${p.cost || "no cost yet"} (Claude ${p.claude || "$0.00"}, Agy ${p.agy || "$0.00"}), ${what}.`);
' "$DIR/answer.json" "$DIR/kept.txt"
