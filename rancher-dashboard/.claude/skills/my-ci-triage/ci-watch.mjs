#!/usr/bin/env node
// Watch a PR's required checks to the end, rerun known flakes, and say plainly what is left.
//
//   node ci-watch.mjs <PR> [--repo rancher/dashboard] [--reruns 2] [--interval 60] [--timeout 5400] [--no-rerun]
//
// Run it with run_in_background: it sleeps between polls, and a foreground sleep is blocked. It ends
// with one of these as its last line, for the skill (or the rerun loop) to act on:
//
//   GREEN                      every required check passed
//   FLAKE-EXHAUSTED <job>      a known flake failed again after --reruns reruns of that job
//   FAILING <job>              a required check failed and is not a known flake: triage it (my-ci-triage)
//   TIMEOUT                    still running after --timeout seconds
//
// For each failure it prints the failing assertion from the job log and how often the same job failed
// on recent master pushes, which is the evidence that decides OURS or FLAKE. Known flakes are dev-api's
// registry (GET $HARNESS_API/ci/flakes, which the review panel's Restart CI reads too), with
// known-flakes.json beside this file as the fallback when dev-api cannot be asked. When triage proves a
// failure is not the PR's, add it there: POST $HARNESS_API/ci/flakes {"job","assertion","note"}.

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const here = path.dirname(new URL(import.meta.url).pathname)
const args = process.argv.slice(2)
const pr = args.find((a) => /^\d+$/.test(a))
const opt = (n, d) => {
  const i = args.indexOf(n)

  return i >= 0 ? args[i + 1] : d
}
const repo = opt('--repo', 'rancher/dashboard')
const maxReruns = args.includes('--no-rerun') ? 0 : Number(opt('--reruns', 2))
const interval = Number(opt('--interval', 60)) * 1000
const deadline = Date.now() + Number(opt('--timeout', 5400)) * 1000
const api = process.env.HARNESS_API || process.env.CLAUDE_HARNESS_API || ''
const flakes = await fetch(`${ api }/ci/flakes`, { signal: AbortSignal.timeout(10000) })
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
  .then((d) => d.flakes)
  .catch(() => JSON.parse(readFileSync(path.join(here, 'known-flakes.json'), 'utf8')))

if (!pr) {
  console.error('usage: node ci-watch.mjs <PR> [--repo owner/name] [--reruns N] [--interval s] [--timeout s] [--no-rerun]')
  process.exit(2)
}

const gh = (a) => execFileSync('gh', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const jobId = (link = '') => (link.match(/\/job\/(\d+)/) || [])[1]
const runId = (link = '') => (link.match(/\/runs\/(\d+)/) || [])[1]

function required() {
  try {
    return JSON.parse(gh(['pr', 'checks', pr, '-R', repo, '--required', '--json', 'name,bucket,state,link']))
  } catch (e) {
    // gh exits 8 while checks are pending and 1 when some failed, but still prints the JSON
    const out = e.stdout?.toString() || ''

    if (out.trim().startsWith('[')) {
      return JSON.parse(out)
    }
    throw e
  }
}

function assertion(job) {
  try {
    const log = gh(['run', 'view', '--job', job, '-R', repo, '--log-failed']).replace(/\x1b\[[0-9;]*m/g, '')
    const hits = [...new Set((log.match(/(AssertionError: .{0,160}|\d+\) "before all" hook for "[^"]+"|✖ +\S+\.spec\.ts|Error: .{0,160}|FAIL .{0,120})/g) || []).map((s) => s.trim()))]

    return hits.slice(0, 4).join(' | ') || '(no assertion found in the failed log)'
  } catch {
    return '(could not read the job log)'
  }
}

function masterRate(run, name) {
  try {
    const wf = JSON.parse(gh(['api', `repos/${ repo }/actions/runs/${ run }`])).workflow_id
    const runs = JSON.parse(gh(['api', `repos/${ repo }/actions/workflows/${ wf }/runs?branch=master&event=push&status=completed&per_page=12`])).workflow_runs
    let failed = 0
    let seen = 0

    for (const r of runs) {
      const j = JSON.parse(gh(['api', `repos/${ repo }/actions/runs/${ r.id }/jobs?per_page=100`])).jobs.find((x) => x.name === name)

      if (j) {
        seen++
        failed += j.conclusion === 'failure' ? 1 : 0
      }
    }

    return seen ? `master failed this job ${ failed } of the last ${ seen } pushes` : 'not run on master recently'
  } catch {
    return 'master rate unknown'
  }
}

const reruns = {}
const handled = new Set() // job ids already analysed; a rerun gets a new id

for (;;) {
  const checks = required()
  const pending = checks.filter((c) => c.bucket === 'pending')
  const failing = checks.filter((c) => (c.bucket === 'fail' || c.bucket === 'cancel') && !handled.has(jobId(c.link)))

  if (!pending.length && !checks.some((c) => c.bucket === 'fail' || c.bucket === 'cancel')) {
    console.log(`all ${ checks.length } required checks passed`)
    console.log('GREEN')
    process.exit(0)
  }

  for (const c of failing) {
    const job = jobId(c.link)
    const why = assertion(job)
    const flake = flakes.find((f) => new RegExp(f.job).test(c.name) && new RegExp(f.assertion).test(why))

    handled.add(job)
    console.log(`failed: ${ c.name }\n  ${ why }\n  ${ masterRate(runId(c.link), c.name) }`)
    if (flake && (reruns[c.name] || 0) < maxReruns) {
      reruns[c.name] = (reruns[c.name] || 0) + 1
      console.log(`  known flake (${ flake.note.split('.')[0] }); rerun ${ reruns[c.name] } of ${ maxReruns }`)
      gh(['run', 'rerun', '--job', job, '-R', repo])
      // Counted in the registry, so how flaky it is shows wherever it is read.
      if (api && flake.id) {
        await fetch(`${ api }/ci/flakes/${ flake.id }/seen`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ repo, pr: Number(pr) }), signal: AbortSignal.timeout(10000),
        }).catch(() => {})
      }
    } else {
      // Not a flake, or a flake out of reruns: it will not go green on its own, so stop waiting now.
      console.log(flake ? `FLAKE-EXHAUSTED ${ c.name }` : `FAILING ${ c.name }`)
      process.exit(1)
    }
  }

  if (Date.now() > deadline) {
    console.log(`still pending: ${ pending.map((c) => c.name).join(', ') }`)
    console.log('TIMEOUT')
    process.exit(3)
  }
  console.log(`${ new Date().toISOString().slice(11, 19) } ${ pending.length } pending, ${ failing.length } failing`)
  await sleep(interval)
}
