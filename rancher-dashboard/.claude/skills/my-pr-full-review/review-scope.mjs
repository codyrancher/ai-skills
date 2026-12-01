#!/usr/bin/env node
// Decide how much review a PR needs before spawning anything, and remember what was reviewed.
//
//   node review-scope.mjs <PR>            print SCOPE <kind> and the passes it calls for (JSON on the last line)
//   node review-scope.mjs <PR> --record   after a full review completes: remember the head and the time,
//                                         so pressing the button again on an unchanged PR stops at once
//
// Kinds, first match wins:
//   unchanged        the head commit is the one the last completed full review recorded, and nobody has
//                    commented since. Stop: say so in one line and point at the last run.
//   dependency-only  every file is a lockfile, or a package.json whose changed lines are all version
//                    pins. No demos, no browser passes: check the resolutions and CI (see SKILL.md).
//   ci-only          everything is under .github/. Read the workflow change; nothing to render.
//   docs-only        markdown or docusaurus content only.
//   ui               anything else: the full review. `renders`, `newComponents` and `design` say which
//                    passes have something in scope.
//
// Reads the context through pr-context.mjs, so it costs no extra harness call when the cache is fresh.

import { promises as fs } from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'

const here = path.dirname(new URL(import.meta.url).pathname)
const args = process.argv.slice(2)
const pr = args.find((a) => /^\d+$/.test(a))

if (!pr) {
  console.error('usage: node review-scope.mjs <PR> [--record]')
  process.exit(2)
}

const ctxFile = execFileSync('node', [path.join(here, '../my-pr-review/pr-context.mjs'), pr, ...(args.includes('--record') ? ['--refresh'] : [])], { encoding: 'utf8' }).trim().split('\n').pop()
const c = JSON.parse(await fs.readFile(ctxFile, 'utf8'))
const m = c.meta || {}
const files = c.files || []
const memo = `/workspace/artifacts/review/pr-${ pr }-last-full-review.json`

if (args.includes('--record')) {
  await fs.writeFile(memo, JSON.stringify({ headSha: m.headSha, at: new Date().toISOString(), files: files.length }, null, 2))
  console.log(`recorded ${ (m.headSha || '').slice(0, 10) } as reviewed in ${ memo }`)
  process.exit(0)
}

const LOCK = /(^|\/)(yarn\.lock|package-lock\.json|pnpm-lock\.yaml|npm-shrinkwrap\.json)$/
const PIN = /^[+-]\s*"(@?[\w./-]+)":\s*"[^"]*",?\s*$/

function changedLines(patch = '') {
  return patch.split('\n').filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---)/.test(l))
}

function onlyPins(f) {
  return /(^|\/)package\.json$/.test(f.path) && changedLines(f.patch).every((l) => PIN.test(l) || /^[+-]\s*$/.test(l))
}

let kind
let why = ''

try {
  const last = JSON.parse(await fs.readFile(memo, 'utf8'))
  const since = Date.parse(last.at)
  const newer = [...(c.reviewComments || []), ...(c.discussion || [])]
    .filter((x) => Date.parse(x.createdAt || x.created_at || x.updatedAt || 0) > since && x.author !== c.viewer)

  if (last.headSha === m.headSha && newer.length === 0) {
    kind = 'unchanged'
    why = `head ${ m.headSha.slice(0, 10) } was fully reviewed at ${ last.at }, and nobody has commented since`
  }
} catch {}

if (!kind && files.length && files.every((f) => LOCK.test(f.path) || onlyPins(f))) {
  kind = 'dependency-only'
  why = `${ files.length } file(s), all lockfiles or package.json version pins`
}
if (!kind && files.length && files.every((f) => f.path.startsWith('.github/'))) {
  kind = 'ci-only'
}
if (!kind && files.length && files.every((f) => /\.mdx?$/.test(f.path) || f.path.startsWith('docusaurus/'))) {
  kind = 'docs-only'
}
kind = kind || 'ui'

const renders = files.some((f) => /\.(vue|scss|css)$/.test(f.path) || (/^(shell|pkg)\//.test(f.path) && /\.(ts|js)$/.test(f.path) && !/__tests__|\.test\./.test(f.path)))
const newComponents = files.filter((f) => f.status === 'added' && /\.vue$/.test(f.path)).map((f) => f.path)
const design = /figma\.com\/(file|design|proto)/i.test(`${ m.body || '' }`) // screenshots in a body are not a design

const passes = {
  unchanged:         [],
  'dependency-only': ['base review: resolutions and advisory', 'CI'],
  'ci-only':         ['base review', 'my-pr-review-side-effects'],
  'docs-only':       ['base review'],
  // Every pass for a UI change: each one still decides its own scope and stops in one line when it has
  // nothing to do (a design may be linked from the issue or a comment, which this cannot see).
  ui:                ['my-pr-demo-changes', 'my-pr-demo-issue', 'base review', 'my-pr-review-acceptance-criteria', 'my-pr-review-acceptance-verify', 'my-pr-review-simplify',
    'my-pr-review-side-effects', 'my-pr-review-component-reuse', 'my-pr-review-design-fidelity', 'my-pr-review-a11y']
}[kind]

console.log(`SCOPE ${ kind }${ why ? ` - ${ why }` : '' }`)
if (kind === 'ui') {
  console.log(`hints for the passes: renders ${ renders }, new components ${ newComponents.length ? newComponents.join(', ') : 'none' }, design linked in the PR body ${ design }`)
}
console.log(`passes: ${ passes.length ? passes.join(', ') : 'none - stop here' }`)
console.log(JSON.stringify({ kind, why, renders, newComponents, design, passes, headSha: m.headSha, context: ctxFile }))
