#!/usr/bin/env node
// Check a comment or reply against the user's comment rules (.claude/rules/github-comment-style.md)
// before anyone reads it. Every rule here is a correction the user typed more than once.
//
//   node comment-lint.mjs <file>             a body you are about to post or draft
//   echo "$BODY" | node comment-lint.mjs -   the same, from stdin
//   node comment-lint.mjs --pr <N>           every pending comment and reply draft in the harness panel
//   add --review for review findings, which may carry SHA-pinned permalinks and a reproduction
//
// Prints each problem with the text that tripped it; exit 1 if there is any. It only reads.
//
// The rules are the person's stored comment-style profile (Settings → Comment style), checked by dev-api
// (POST $CLAUDE_HARNESS_API/comment-style/check) - the same check the review panel shows under each unsent
// finding and reply. The copy of the rules below is only what runs when dev-api cannot be asked.

import { readFileSync } from 'node:fs'

const args = process.argv.slice(2)
const review = args.includes('--review')
const prIdx = args.indexOf('--pr')

function visible(body) {
  return body
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[\[attach:[^\]]+\]\]/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function lint(body) {
  const out = []
  const text = visible(body)
  const sentences = text.split(/(?<=[.!?])\s+(?=[A-Z`"(])/).filter((s) => s.trim().length > 2)
  const noUrls = body.replace(/https?:\/\/\S+/g, ' ')
  const hit = (rule, m) => m && out.push(`${ rule}: "${ String(m[0]).slice(0, 80) }"`)

  if (sentences.length > 2) {
    out.push(`${ sentences.length } sentences: keep it to 1-2`)
  }
  if (text.length > 230) {
    out.push(`${ text.length } characters of visible text: aim for about 230`)
  }
  hit('commit ID (say what changed, not where)', noUrls.match(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/))
  hit('commit reference', body.match(/\b(pushed|fixed|addressed|done) in `?[0-9a-f]{7,}`?|\bin commit\b/i))
  hit('class or selector name', body.match(/`\.[a-z][\w-]*`|`[a-z]+(?:-[a-z]+){2,}`/))
  hit('agreeing instead of stating what was done', body.match(/\b(I agree|agreed|good (catch|call|point)|you'?re right|great (catch|point|suggestion)|makes sense)\b/i))
  hit('suggested command or script (let the reviewer derive it)', body.match(/```(?:bash|sh|shell|console|js|ts)?\n[\s\S]*?```/))
  hit('em dash', body.match(/—/))
  if (!review) {
    hit('suggestion block', body.match(/```suggestion/))
  }
  for (const m of body.matchAll(/\S*(\[\[attach:[^\]]+\.(webm|mp4|mov)\]\]|https:\/\/github\.com\/user-attachments\/assets\/[0-9a-f-]+|https?:\/\/\S+\.(webm|mp4|mov))\S*/g)) {
    const before = body.slice(0, m.index)
    const after = body.slice(m.index + m[0].length)

    if (!/(^|\n\n)$/.test(before) || !/^(\n\n|\s*$)/.test(after)) {
      out.push(`video link not on a line of its own with blank lines around it: "${ m[0].slice(0, 60) }"`)
    }
  }

  return out
}

let items = []

if (prIdx >= 0) {
  const pr = args[prIdx + 1]
  const api = process.env.CLAUDE_HARNESS_API

  if (!api) {
    console.error('CLAUDE_HARNESS_API is not set (set -a; . /workspace/.env; set +a)')
    process.exit(2)
  }
  const c = await (await fetch(`${ api }/my-work/pr/${ pr }`)).json()

  items = [
    ...(c.localComments || []).filter((x) => x.status === 'pending').map((x) => ({ id: `comment ${ x.id } ${ x.path || 'PR-level' }:${ x.line || '' }`, body: x.body || '', review: x.level !== 'pr' })),
    ...(c.replyDrafts || []).map((x) => ({ id: `reply draft ${ x.id || x.commentId }`, body: x.body || '', review: false })),
  ]
} else {
  const src = args.find((a) => !a.startsWith('--'))

  if (!src) {
    console.error('usage: node comment-lint.mjs <file|-> [--review]   or   node comment-lint.mjs --pr <N>')
    process.exit(2)
  }
  items = [{ id: src === '-' ? 'stdin' : src, body: readFileSync(src === '-' ? 0 : src, 'utf8'), review }]
}

let bad = 0

const styleApi = process.env.CLAUDE_HARNESS_API || process.env.HARNESS_API || ''

/** The stored profile's verdict, from dev-api; null when it cannot be asked, and the copy below is used. */
async function checked(body, review) {
  if (!styleApi) {
    return null
  }
  try {
    const res = await fetch(`${ styleApi }/comment-style/check`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ body, review }), signal: AbortSignal.timeout(10000),
    })

    return res.ok ? (await res.json()).problems : null
  } catch {
    return null
  }
}

for (const it of items) {
  const problems = ((await checked(it.body, !!it.review)) || lint(it.body)).filter((p) => !(it.review && /^commit ID/.test(p)))

  if (problems.length) {
    bad++
    console.log(`${ it.id }\n${ problems.map((p) => `  - ${ p }`).join('\n') }`)
  }
}
console.log(bad ? `${ bad } of ${ items.length } need another pass` : `${ items.length } clean`)
process.exit(bad ? 1 : 0)
