#!/usr/bin/env node
// The harness's view of one PR ($CLAUDE_HARNESS_API/my-work/pr/<N>: meta, files with patches, commits,
// reviewComments, localComments, discussion, threads, run, viewer), fetched once and shared.
//
// A full review fans out into a dozen agents, and each used to GET the same context several times
// (477 fetches across 40 conversations). This keeps one copy in /workspace/artifacts/review/ and
// refetches it only when it is older than --max-age, or when you pass --refresh because you need
// what changed since (the pending localComments after a phase files or deletes some).
//
//   node pr-context.mjs <PR>                 print the cached file's path, fetching it first if stale
//   node pr-context.mjs <PR> --refresh       fetch now, then print the path
//   node pr-context.mjs <PR> --max-age 60    seconds a copy stays fresh (default 300)
//   node pr-context.mjs <PR> --summary       one screen: title, head, files, CI, comment counts, last run
//
// Read it with jq:  jq '.localComments[] | select(.status=="pending")' "$(node pr-context.mjs 123)"

import { promises as fs } from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const pr = args.find((a) => /^\d+$/.test(a))
const flag = (name) => args.includes(name)
const opt = (name, dflt) => {
  const i = args.indexOf(name)

  return i >= 0 && args[i + 1] ? args[i + 1] : dflt
}

if (!pr) {
  console.error('usage: node pr-context.mjs <PR> [--refresh] [--max-age <s>] [--summary]')
  process.exit(2)
}
const api = process.env.CLAUDE_HARNESS_API

if (!api) {
  console.error('CLAUDE_HARNESS_API is not set. In a non-interactive shell: set -a; . /workspace/.env; set +a')
  process.exit(2)
}

const dir = '/workspace/artifacts/review'
const file = path.join(dir, `pr-${ pr }-context.json`)
const maxAge = Number(opt('--max-age', 300)) * 1000

async function fresh() {
  if (flag('--refresh')) {
    return false
  }
  try {
    return Date.now() - (await fs.stat(file)).mtimeMs < maxAge
  } catch {
    return false
  }
}

if (!(await fresh())) {
  // The copy's `rev`, so a stale copy that is still current costs one tiny answer, not the 120 KB again:
  // dev-api answers { unchanged: true } when neither the PR nor its review document has moved since.
  const held = await fs.readFile(file, 'utf8').then((t) => JSON.parse(t).rev || '').catch(() => '')
  const res = await fetch(`${ api }/my-work/pr/${ pr }${ held && !flag('--refresh') ? `?since=${ encodeURIComponent(held) }` : '' }`)

  if (!res.ok) {
    console.error(`GET my-work/pr/${ pr } answered ${ res.status }: ${ (await res.text()).slice(0, 200) }`)
    process.exit(1)
  }
  const body = await res.text()
  const answer = JSON.parse(body) // refuse to cache something that is not the context

  if (answer.unchanged) {
    const now = new Date()

    await fs.utimes(file, now, now)
  } else {
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(`${ file }.tmp`, body)
    await fs.rename(`${ file }.tmp`, file)
  }
}

if (!flag('--summary')) {
  console.log(file)
  process.exit(0)
}

const c = JSON.parse(await fs.readFile(file, 'utf8'))
const m = c.meta || {}
const pending = (c.localComments || []).filter((x) => x.status === 'pending')

console.log(`#${ m.number } ${ m.title }  (${ m.repo }, ${ m.state }${ m.draft ? ', draft' : '' }${ m.merged ? ', merged' : '' })`)
console.log(`head ${ (m.headSha || '').slice(0, 10) } on ${ m.headRef } -> ${ m.baseRef }   by ${ m.author }   +${ m.additions } -${ m.deletions } in ${ m.changedFiles } files`)
console.log(`CI: ${ m.ci ? `${ m.ci.total } checks, ${ m.ci.failing } failing, ${ m.ci.pending } pending` : 'unknown' }`)
console.log(`comments: ${ (c.reviewComments || []).length } on GitHub, ${ pending.length } pending here, ${ (c.discussion || []).length } discussion`)
console.log(`last review run: ${ c.run ? `${ c.run.state } ${ c.run.updatedAt || '' } - ${ c.run.note || '' }` : 'none' }`)
for (const f of c.files || []) {
  console.log(`  ${ f.status.padEnd(9) } +${ String(f.additions).padEnd(5) } -${ String(f.deletions).padEnd(5) } ${ f.path }`)
}
console.log(file)
