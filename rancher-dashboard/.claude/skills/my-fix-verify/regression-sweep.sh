#!/usr/bin/env bash
# What the code this change removes was protecting, and which tests still exercise it.
#
#   bash regression-sweep.sh [<base>]     default base: the merge-base with upstream/master
#
# For every removed line that looks like a guard (a condition, an early return, optional chaining,
# a `|| default`, a try/catch), it finds the commit that introduced that line and the issue or PR that
# commit names, so you can open that issue and check its scenario still works with your change. Then
# it lists the unit and e2e tests that mention the identifiers on those lines. The user asked for this
# by hand more than once ("We deleted an entire guard... make sure an old issue won't resurface").
#
# Workspace checkouts are shallow, so it deepens the history first when it has to (a minute or so).

set -u
cd "$(git rev-parse --show-toplevel)" || exit 2
remote=$(git remote | grep -qx upstream && echo upstream || echo origin)

if [ "$(git rev-parse --is-shallow-repository)" = true ]; then
  echo "deepening history so the removed lines can be traced (git fetch --deepen=4000 $remote)..." >&2
  git fetch --quiet --deepen=4000 "$remote" 2>/dev/null || git fetch --quiet --deepen=4000 2>/dev/null
fi
base=${1:-$(git merge-base HEAD "$remote/master" 2>/dev/null)}
[ -n "$base" ] || { echo "no base: pass one, or fetch $remote/master first" >&2; exit 2; }

guard='^\s*(if\b|else if\b|return\b|.*\?\.|.*\|\||.*&&|.*\?\?|.*\bcatch\b|.*\btry\b|.*!==?|.*===?\s*(null|undefined)|.*typeof\b)'
found=0
idents=$(mktemp)

while IFS= read -r file; do
  git diff -U0 "$base" -- "$file" | grep -E '^-[^-]' | sed 's/^-//' | grep -E "$guard" | while IFS= read -r line; do
    snippet=$(echo "$line" | sed -E 's/^\s+//; s/\s+$//' | cut -c1-80)
    [ ${#snippet} -ge 8 ] || continue
    echo "$snippet" | grep -oE '[A-Za-z_$][A-Za-z0-9_$]{3,}' >> "$idents"
    origin=$(git log "$base" -S"$snippet" --format='%h %as %s' --reverse -- "$file" 2>/dev/null | head -1)
    # PRs as "(#18074)", issues as "#15347" or "[15347]" at the start of the subject
    refs=$(echo "$origin" | grep -oE '#[0-9]+|\[[0-9]{3,}\]' | tr -d '[]#' | sed 's/^/#/' | sort -u | tr '\n' ' ')
    echo "- $file"
    echo "    removed: $snippet"
    echo "    added by: ${origin:-not found in the fetched history}"
    [ -n "$refs" ] && echo "    check: ${refs}(open each and confirm its scenario still works)"
  done
  found=1
done < <(git diff --name-only "$base" -- '*.js' '*.ts' '*.vue' | grep -vE '__tests__|\.test\.|\.spec\.|cypress/')

[ "$found" = 1 ] || echo "no source files changed against $base"
if [ -s "$idents" ]; then
  echo
  echo "tests that mention the removed identifiers (run these, and read the ones that are not yours):"
  sort -u "$idents" | grep -vE '^(this|null|undefined|return|true|false|const|value|item|length|props|data)$' | head -25 | while read -r id; do
    git grep -lw -- "$id" -- '*__tests__*' '*.test.*' 'cypress/e2e/**' 2>/dev/null | head -5 | sed "s|^|    $id: |"
  done | sort -u
fi
rm -f "$idents"
