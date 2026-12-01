#!/usr/bin/env node
// Unit coverage of the lines a change touches, not of whole files.
//
//   node changed-coverage.mjs [--base <ref>] [<jest spec or pattern>...]
//
// Run from the dashboard checkout. It lists the source files the change touches (committed on the
// branch since --base, default the merge-base with upstream/master, plus staged, unstaged and
// untracked edits), runs Jest with coverage collected from exactly those files (the specs you name,
// or every spec Jest finds related to them), and reports, per file, how many of the statements,
// functions and branches on changed lines ran. Exit 0 only when every one did; 1 when any did not,
// with the uncovered lines listed; 2 when Jest itself failed. Jest's own output goes to a log file
// rather than a pipe: a pipe closed early (`| head`) kills Jest before it writes its report.
import { spawnSync } from 'child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const args = process.argv.slice(2);
let base = '';
const specs = [];

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--base') {
    base = args[++i];
  } else {
    specs.push(args[i]);
  }
}

const git = (...a) => {
  const r = spawnSync('git', a, { encoding: 'utf8' });

  return r.status === 0 ? r.stdout.trim() : '';
};

if (!base) {
  for (const ref of ['upstream/master', 'origin/master', 'master']) {
    base = git('merge-base', 'HEAD', ref);
    if (base) {
      break;
    }
  }
}
if (!base) {
  console.error('changed-coverage: no merge-base with upstream/master; pass --base <ref>');
  process.exit(2);
}

const isSource = (f) => /^(shell|pkg)\//.test(f) &&
  /\.(vue|ts|js)$/.test(f) &&
  !/(__tests__\/|\.test\.|\.spec\.|\.d\.ts$|\/cypress\/)/.test(f);

const tracked = git('diff', '--name-only', '--diff-filter=AMR', base).split('\n');
const untracked = git('ls-files', '--others', '--exclude-standard').split('\n');
const files = [...new Set([...tracked, ...untracked])].filter((f) => f && isSource(f) && existsSync(f));

if (!files.length) {
  console.log(`changed-coverage: no changed source files under shell/ or pkg/ since ${ base.slice(0, 10) }; nothing to measure`);
  process.exit(0);
}

const changedLines = (file) => {
  if (untracked.includes(file)) {
    return new Set(readFileSync(file, 'utf8').split('\n').map((_, i) => i + 1));
  }
  const lines = new Set();

  for (const m of git('diff', '-U0', base, '--', file).matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);

    for (let i = 0; i < count; i++) {
      lines.add(start + i);
    }
  }

  return lines;
};

const out = mkdtempSync(join(tmpdir(), 'changed-coverage-'));
const log = join(out, 'jest.log');
const jestArgs = [
  'jest', '--ci', '--coverage', '--coverageReporters=json', `--coverageDirectory=${ out }`,
  ...files.map((f) => `--collectCoverageFrom=${ f }`),
  ...(specs.length ? specs : ['--findRelatedTests', ...files]),
];
const jest = spawnSync('npx', jestArgs, { encoding: 'utf8', maxBuffer: 1 << 28 });

writeFileSync(log, `${ jest.stdout || '' }${ jest.stderr || '' }`);
const summary = (jest.stderr || '').split('\n').filter((l) => /^(Tests|Test Suites):/.test(l)).join('; ');

console.log(`jest: ${ summary || 'no summary' } (log: ${ log })`);
if (jest.status !== 0) {
  console.error('changed-coverage: jest failed; fix the tests first');
  process.exit(2);
}

const report = JSON.parse(readFileSync(join(out, 'coverage-final.json'), 'utf8'));
let complete = true;

for (const file of files) {
  const lines = changedLines(file);
  const key = Object.keys(report).find((k) => k.endsWith(`/${ file }`));

  if (!key) {
    complete = false;
    console.log(`${ file }: no spec loaded it, so none of its ${ lines.size } changed lines ran`);
    continue;
  }
  const c = report[key];
  const touches = (loc) => loc?.start && [...lines].some((l) => l >= loc.start.line && l <= loc.end.line);
  const statements = Object.entries(c.statementMap).filter(([, loc]) => touches(loc));
  const functions = Object.entries(c.fnMap).filter(([, fn]) => touches(fn.decl) || touches(fn.loc));
  const branches = Object.entries(c.branchMap)
    .filter(([, b]) => touches(b.loc) || b.locations.some(touches))
    .flatMap(([id, b]) => c.b[id].map((hits, i) => ({ hits, line: (b.locations[i]?.start ? b.locations[i] : b.loc).start.line })));
  const missed = {
    statements: statements.filter(([id]) => !c.s[id]).map(([, loc]) => loc.start.line),
    functions:  functions.filter(([id]) => !c.f[id]).map(([, fn]) => `${ fn.name }@${ fn.decl.start.line }`),
    branches:   branches.filter((b) => !b.hits).map((b) => b.line),
  };
  const pct = (all, miss) => `${ all - miss }/${ all }`;

  console.log(`${ file }: ${ lines.size } changed lines; statements ${ pct(statements.length, missed.statements.length) }, functions ${ pct(functions.length, missed.functions.length) }, branches ${ pct(branches.length, missed.branches.length) }`);
  if (missed.statements.length || missed.functions.length || missed.branches.length) {
    complete = false;
    console.log(`  not run: ${ JSON.stringify(missed) }`);
  }
}

console.log(complete ? 'changed-coverage: 100% of the changed lines ran' : 'changed-coverage: below 100%, add tests for the lines listed');
process.exit(complete ? 0 : 1);
