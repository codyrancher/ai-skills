#!/usr/bin/env node
// Edit the workspace skills, rules and CLAUDE.md at their source, and publish them everywhere.
//
// The source is the skills repository the cluster uses (rancher-dashboard/ in it): Dev's skillsRepo
// setting, which dev-api reports at /skills, or SKILLS_REPO=owner/name. Every workspace's .claude/ is
// laid out from it by the Dev extension's dev-api, which pulls that repository's main. So publishing is:
// commit to main, wait until dev-api serves that commit, then lay the new seed out in every
// workspace on this node now, rather than whenever each next happens to refresh. Workspaces made
// later get it from dev-api the same way.
//
//   node /workspace/.claude/skills/my-skill-upsert/skill-upsert.mjs prepare [--discard]
//   node /workspace/.claude/skills/my-skill-upsert/skill-upsert.mjs diff
//   node /workspace/.claude/skills/my-skill-upsert/skill-upsert.mjs check
//   node /workspace/.claude/skills/my-skill-upsert/skill-upsert.mjs publish -m "message" [--body-file F] [--dry-run] [--no-workspaces]
//   node /workspace/.claude/skills/my-skill-upsert/skill-upsert.mjs refresh
//
//   prepare   a clean clone of main to edit, at <workspace>/.skill-upsert/ai-skills (or --dir)
//   diff      what the clone changes against main
//   check     the same checks publish runs, without publishing
//   publish   check, commit, push to main, wait for dev-api, re-lay every workspace
//   refresh   re-lay every workspace from what dev-api serves now, publishing nothing
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BRANCH = 'main';
const SOURCE = 'rancher-dashboard';
const ATTRIBUTION = /co-authored-by:\s*claude|@anthropic\.com|claude-session:|generated with .?claude|claude\.ai\/code/i;

const argv = process.argv.slice(2);
const command = argv[0];
const opt = (name) => {
  const i = argv.indexOf(name);

  return i < 0 ? undefined : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true);
};

function die(message) {
  console.error(`skill-upsert: ${ message }`);
  process.exit(1);
}

// ── Where this is running ──────────────────────────────────────────────────────────────────────

// The workspace's tree: /workspaces/<name> in a workspace pod. Elsewhere (the conversations pod)
// there is none, and the clone goes under the home directory instead.
const WORKSPACE = (() => {
  const named = process.env.PROJECT_NAME || process.env.HARNESS_PROJECT || '';

  return named && fs.existsSync(`/workspaces/${ named }`) ? `/workspaces/${ named }` : '';
})();

function dotenv(root) {
  try {
    return Object.fromEntries(fs.readFileSync(path.join(root, '.env'), 'utf8').split('\n')
      .map((l) => /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2]]));
  } catch {
    return {};
  }
}

const ENV = { ...(WORKSPACE ? dotenv(WORKSPACE) : {}), ...process.env };
const API = (ENV.CLAUDE_HARNESS_API || ENV.HARNESS_API || 'http://dev-api.dev-system.svc:8080').replace(/\/+$/, '');
// The repository dev-api lays the workspaces out from, unless SKILLS_REPO names another.
const REPO = ENV.SKILLS_REPO || await fetch(`${ API }/skills`, { signal: AbortSignal.timeout(20_000) }).then((r) => (r.ok ? r.json() : {})).then((j) => j?.repo || '').catch(() => '');

if (!REPO && ['prepare', 'publish'].includes(command)) {
  die(`no skills repository: dev-api (${ API }/skills) names none; set SKILLS_REPO=owner/name`);
}
const CLONE = typeof opt('--dir') === 'string' ? opt('--dir') : path.join(WORKSPACE || path.join(os.homedir()), '.skill-upsert', 'ai-skills');

function token() {
  let t = ENV.GH_TOKEN || ENV.GITHUB_TOKEN || (spawnSync('gh', ['auth', 'token'], { encoding: 'utf8' }).stdout || '').trim();

  if (!t && !WORKSPACE && fs.existsSync('/workspaces')) {
    for (const d of fs.readdirSync('/workspaces')) {
      const helper = `/workspaces/${ d }/bin/git-credential-dev`;
      const shell = `/workspaces/${ d }/bin/dev-shell`;

      if (fs.existsSync(helper) && fs.existsSync(shell)) {
        t = (spawnSync(shell, ['git-credential-dev token'], { encoding: 'utf8' }).stdout || '').trim();
        if (t) {
          break;
        }
      }
    }
  }
  if (!t) {
    die(`no GitHub token: set GH_TOKEN (a workspace has it in its .env). Pushing to ${ REPO } needs one with write access.`);
  }

  return t;
}

// The token rides in a header for each git call, so it is never written into the clone's config.
function git(args, { cwd = CLONE, auth = false, allowFail = false } = {}) {
  const pre = auth ? ['-c', `http.https://github.com/.extraheader=AUTHORIZATION: basic ${ Buffer.from(`x-access-token:${ token() }`).toString('base64') }`] : [];
  const r = spawnSync('git', [...pre, ...args], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

  if (r.status !== 0 && !allowFail) {
    die(`git ${ args[0] } failed: ${ (r.stderr || r.stdout).trim().slice(0, 600) }`);
  }

  return allowFail ? r : r.stdout.trim();
}

async function api(p, { text = false } = {}) {
  const r = await fetch(`${ API }${ p }`);

  if (!r.ok) {
    throw new Error(`dev-api ${ p } -> ${ r.status }: ${ (await r.text()).slice(0, 200) }`);
  }

  return text ? r.text() : r.json();
}

// ── The clone ──────────────────────────────────────────────────────────────────────────────────

function changes() {
  if (!fs.existsSync(path.join(CLONE, '.git'))) {
    die(`no clone at ${ CLONE }; run prepare first`);
  }
  // Untrimmed: porcelain's first column is often a space, and trimming the output eats it.
  const status = git(['status', '--porcelain', '--untracked-files=all'], { allowFail: true }).stdout.split('\n').filter(Boolean);
  const ahead = git(['rev-list', '--count', `origin/${ BRANCH }..HEAD`]);

  return {
    files: status.map((l) => ({ code: l.slice(0, 2).trim(), file: l.slice(3).replace(/^"|"$/g, '').replace(/^.* -> /, '') })),
    ahead: Number(ahead),
  };
}

/**
 * Point the clone at REPO. A clone made while the cluster used another skills repository still has
 * that one as origin, and would fetch from it and publish to it; this puts it right first.
 */
function pointAtRepo() {
  git(['remote', 'set-url', 'origin', `https://github.com/${ REPO }.git`]);
}

function prepare() {
  fs.mkdirSync(path.dirname(CLONE), { recursive: true });

  if (!fs.existsSync(path.join(CLONE, '.git'))) {
    git(['clone', '--quiet', '--branch', BRANCH, `https://github.com/${ REPO }.git`, CLONE], { cwd: path.dirname(CLONE), auth: true });
  } else {
    const { files, ahead } = changes();

    if ((files.length || ahead) && !opt('--discard')) {
      console.error(`The clone has work in it that was never published:\n${ files.map((f) => `  ${ f.code } ${ f.file }`).join('\n') }${ ahead ? `\n  ${ ahead } commit(s) not on ${ BRANCH }` : '' }`);
      die('publish it, or run prepare --discard to throw it away');
    }
    pointAtRepo();
    git(['fetch', '--quiet', 'origin', BRANCH], { auth: true });
    git(['checkout', '--quiet', '-B', BRANCH, `origin/${ BRANCH }`]);
    git(['reset', '--quiet', '--hard', `origin/${ BRANCH }`]);
    git(['clean', '-fdq']);
  }
  const src = path.join(CLONE, SOURCE);
  const skills = fs.readdirSync(path.join(src, '.claude', 'skills')).filter((d) => fs.existsSync(path.join(src, '.claude', 'skills', d, 'SKILL.md')));

  console.log(`ai-skills ${ BRANCH } at ${ git(['rev-parse', '--short', 'HEAD']) }, ${ skills.length } skills, cloned at ${ CLONE }

Edit here - these are the source files every workspace is laid out from:
  skills     ${ src }/.claude/skills/<name>/SKILL.md   (plus any scripts beside it)
  rules      ${ src }/.claude/rules/
  CLAUDE.md  ${ src }/CLAUDE.md   (what it says about the environment is CLAUDE.dev.md, in dev-extension's agent-seed/)
  scripts    ${ src }/seed/   (the layout step, bin/, the commit hook; commit these with git, check skips them)

Never edit a workspace's own .claude/ copy: its paths are rewritten to that one workspace, and it is
overwritten on the next refresh.`);
}

// ── Checks ─────────────────────────────────────────────────────────────────────────────────────

function check({ quiet = false } = {}) {
  const { files } = changes();
  const errors = [];
  const warnings = [];
  const touched = new Set();

  for (const { code, file } of files) {
    if (!file.startsWith(`${ SOURCE }/`) && file !== 'README.md') {
      errors.push(`${ file }: outside ${ SOURCE }/ - only the workspace seed and the README belong in this change`);
      continue;
    }
    const m = /^rancher-dashboard\/\.claude\/skills\/([^/]+)\//.exec(file);

    if (m) {
      touched.add(m[1]);
    }
    if (code === 'D' || !fs.existsSync(path.join(CLONE, file))) {
      continue;
    }
    const text = fs.readFileSync(path.join(CLONE, file), 'utf8');
    const isSeedScript = file.startsWith(`${ SOURCE }/seed/`);

    if (!isSeedScript && /\/workspaces\/[a-z0-9][a-z0-9-]*\//.test(text)) {
      errors.push(`${ file }: contains a /workspaces/<name>/ path - that is one workspace's laid-out copy; write /workspace/... and let layout rewrite it`);
    }
    if (/\b(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|token-[a-z0-9]{5}:[a-z0-9]{20,})/.test(text)) {
      errors.push(`${ file }: looks like it contains a token`);
    }
    if (/\{\{[#/]?\w+\}\}/.test(text) && !/\.mjs$/.test(file)) {
      warnings.push(`${ file }: has {{...}} template syntax; nothing renders it any more - use $PROJECT_NAME, $RANCHER_HOST_NAME or /workspace`);
    }
    if (/\.(mjs|js|cjs)$/.test(file)) {
      const r = spawnSync(process.execPath, ['--check', path.join(CLONE, file)], { encoding: 'utf8' });

      if (r.status !== 0) {
        errors.push(`${ file }: does not parse: ${ (r.stderr || '').split('\n').slice(0, 4).join(' ').slice(0, 300) }`);
      }
    }
  }

  for (const name of touched) {
    const dir = path.join(CLONE, SOURCE, '.claude', 'skills', name);

    if (!fs.existsSync(dir)) {
      continue; // removed
    }
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
      errors.push(`skills/${ name }: a skill's directory name is lowercase letters, digits and dashes`);
    }
    const skill = path.join(dir, 'SKILL.md');

    if (!fs.existsSync(skill)) {
      errors.push(`skills/${ name }: has no SKILL.md`);
      continue;
    }
    const front = /^---\n([\s\S]*?)\n---\n/.exec(fs.readFileSync(skill, 'utf8'));
    const field = (k) => (front && new RegExp(`^${ k }:\\s*(.*)$`, 'm').exec(front[1]))?.[1]?.trim() || '';

    if (!front) {
      errors.push(`skills/${ name }/SKILL.md: no frontmatter (--- name / description ---)`);
      continue;
    }
    if (field('name') !== name) {
      errors.push(`skills/${ name }/SKILL.md: frontmatter name is "${ field('name') }", the directory is "${ name }"`);
    }
    if (!field('description')) {
      errors.push(`skills/${ name }/SKILL.md: no description - it is how an agent decides to use the skill`);
    } else if (field('description').length > 1024) {
      errors.push(`skills/${ name }/SKILL.md: description is ${ field('description').length } characters; keep it under 1024`);
    }
  }

  if (!quiet) {
    if (!files.length) {
      console.log('No changes in the clone.');
    }
    errors.forEach((e) => console.log(`ERROR    ${ e }`));
    warnings.forEach((w) => console.log(`warning  ${ w }`));
    if (files.length && !errors.length) {
      console.log(`${ files.length } file(s) changed, ${ touched.size } skill(s) touched: checks pass${ warnings.length ? ` (${ warnings.length } warning(s))` : '' }`);
    }
  }

  return { files, errors, warnings, touched };
}

function diff() {
  const { files } = changes();

  git(['add', '--intent-to-add', '--all'], { allowFail: true });
  console.log(files.map((f) => `  ${ f.code.padEnd(2) } ${ f.file }`).join('\n') || 'No changes.');
  const stat = git(['diff', '--stat', `origin/${ BRANCH }`], { allowFail: true }).stdout;

  if (stat) {
    console.log(`\n${ stat.trim() }`);
  }
  git(['reset', '--quiet'], { allowFail: true });
}

// ── Workspaces ─────────────────────────────────────────────────────────────────────────────────

async function waitForServed(sha, timeoutMs) {
  const short = sha.slice(0, 12);
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    const version = (await api('/agent-seed/version').catch(() => ({}))).version || '';

    if (version.includes(short)) {
      return version;
    }
    if (Date.now() > deadline) {
      return null;
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
}

/**
 * Lay what dev-api serves out in every workspace on this node that has been set up, the way the
 * Dev extension's ensureSeed does it: its layout step, each workspace's own name, issue or PR and
 * Rancher, and the version marker that tells the extension it is already current.
 */
async function relayAll() {
  const seed = await api('/agent-seed');
  const { version } = await api('/agent-seed/version');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-upsert-'));
  const seedFile = path.join(tmp, 'seed.json');
  const layout = path.join(tmp, 'layout.mjs');

  fs.writeFileSync(seedFile, JSON.stringify(seed));
  fs.writeFileSync(layout, seed['layout.mjs']);

  const names = ((await api('/workspaces').catch(() => ({}))).workspaces || []).map((w) => w.name);
  const results = [];

  for (const name of names) {
    const root = `/workspaces/${ name }`;

    if (!fs.existsSync(path.join(root, '.claude', 'skills'))) {
      continue; // never set up, or not on this node: it gets the seed when it is
    }
    const wsEnv = dotenv(root);

    if (!wsEnv.API) {
      results.push({ name, ok: false, note: 'no API in its .env, so its settings.json cannot be written; the Dev extension will lay it out' });
      continue;
    }
    // The issue or PR the Dev extension laid it out for, as its marker recorded it: an action can
    // name one the workspace's name does not (a pr-N workspace made to fix issue M). Only a
    // workspace with no marker falls back to its name.
    let marker = '';

    try {
      marker = fs.readFileSync(path.join(root, '.dev-seed'), 'utf8').trim();
    } catch { /* never laid out by the extension */ }
    const recorded = /:(\d*):(\d*):([^:]+)$/.exec(marker);
    const issue = recorded && recorded[3] === name ? recorded[1] : /^issue-(\d+)$/.exec(name)?.[1] || '';
    const pr = recorded && recorded[3] === name ? recorded[2] : /^pr-(\d+)$/.exec(name)?.[1] || '';
    const env = {
      ...process.env, API: wsEnv.API, DEV_PROJECT: name, DEV_ISSUE: issue, DEV_PR: pr, DEV_SEED_FILE: seedFile, DEV_ROOT: root, DEV_WORKDIR: `${ root }/dashboard`, DEV_HOME: `${ root }/.home`,
    };

    delete env.RANCHER_URL;
    const r = spawnSync(process.execPath, [layout], { env, encoding: 'utf8' });

    if (r.status !== 0) {
      results.push({ name, ok: false, note: (r.stderr || r.stdout).trim().split('\n').pop().slice(0, 200) });
      continue;
    }
    try {
      fs.writeFileSync(path.join(root, '.dev-seed'), `${ version }:${ issue }:${ pr }:${ name }\n`);
    } catch { /* the layout itself is what matters */ }
    results.push({ name, ok: true, note: (r.stdout || '').trim().split('\n').pop() });
  }
  fs.rmSync(tmp, { recursive: true, force: true });

  // Also keep the agent pod's own home skills (~/.claude/skills) and Antigravity's (~/.gemini/config)
  // in step with the seed, so global Claude and Antigravity conversations get the update at the same time.
  const agentHome = !WORKSPACE && fs.existsSync('/workspace/.home') ? '/workspace/.home' : '';

  if (agentHome) {
    const syncScript = path.join(agentHome, '.local', 'bin', 'sync-agent-skills.mjs');

    if (fs.existsSync(syncScript)) {
      const sr = spawnSync(process.execPath, [syncScript], {
        env: { ...process.env, HOME: agentHome, CLAUDE_HARNESS_API: API }, encoding: 'utf8',
      });

      results.push({
        name: 'agent-home',
        ok:   sr.status === 0,
        note: (sr.stdout || sr.stderr || '').trim().split('\n').slice(0, 2).join(' — '),
      });
    } else {
      const homeSkills = path.join(agentHome, '.claude', 'skills');
      const here = (text) => text.split('/workspace/.claude/skills/').join(`${ homeSkills }/`);
      let synced = 0;

      for (const [key, body] of Object.entries(seed)) {
        const m = /^skills\/([^/]+)\/(.+)$/.exec(key);

        if (m) {
          const dest = path.join(homeSkills, m[1], m[2]);

          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.writeFileSync(dest, here(body));
          if (/\.(mjs|sh)$/.test(m[2])) {
            fs.chmodSync(dest, 0o755);
          }
          synced++;
        }
      }
      results.push({ name: 'agent-home', ok: true, note: `${ synced } skill files synced to ${ homeSkills }` });
    }
  }

  return { version, results };
}

function report({ version, results }) {
  console.log(`\nWorkspaces (seed ${ version }):`);
  if (!results.length) {
    console.log('  none set up on this node');
  }
  for (const r of results) {
    console.log(`  ${ r.ok ? 'updated' : 'FAILED '} ${ r.name.padEnd(22) } ${ r.note }`);
  }
}

// ── Publish ────────────────────────────────────────────────────────────────────────────────────

async function publish() {
  const message = typeof opt('-m') === 'string' ? opt('-m') : '';
  const bodyFile = opt('--body-file');
  const body = typeof bodyFile === 'string' ? fs.readFileSync(bodyFile, 'utf8').trim() : '';
  const full = body ? `${ message }\n\n${ body }` : message;

  if (!message) {
    die('publish needs -m "what changed" (the commit title)');
  }
  if (ATTRIBUTION.test(full)) {
    die('the commit message carries AI attribution; these commits are the person\'s alone');
  }
  const { files, errors, touched } = check();

  if (errors.length) {
    die('fix the errors above first');
  }
  if (!files.length) {
    die('nothing to publish');
  }
  if (opt('--dry-run')) {
    diff();
    console.log('\n--dry-run: nothing committed or pushed.');

    return;
  }

  // The commit is the person's: their identity as this workspace's checkout carries it.
  const checkout = WORKSPACE ? `${ WORKSPACE }/dashboard` : '';
  const fromWorkspaces = (k) => {
    if (!fs.existsSync('/workspaces')) {
      return '';
    }
    for (const d of fs.readdirSync('/workspaces')) {
      const dir = `/workspaces/${ d }/dashboard`;

      if (fs.existsSync(path.join(dir, '.git'))) {
        const v = git(['config', `user.${ k }`], { cwd: dir, allowFail: true }).stdout.trim();

        if (v) {
          return v;
        }
      }
    }

    return '';
  };
  const ident = (k) => ENV[`GIT_AUTHOR_${ k.toUpperCase() }`] || (checkout && git(['config', `user.${ k }`], { cwd: checkout, allowFail: true }).stdout.trim()) || git(['config', `user.${ k }`], { allowFail: true }).stdout.trim() || fromWorkspaces(k);
  const name = ident('name');
  const email = ident('email');

  if (!name || !email) {
    die('no git identity: set GIT_AUTHOR_NAME and GIT_AUTHOR_EMAIL, or user.name/user.email');
  }
  git(['add', '--all']);
  const msgFile = path.join(os.tmpdir(), `skill-upsert-msg-${ process.pid }`);

  fs.writeFileSync(msgFile, `${ full }\n`);
  git(['-c', `user.name=${ name }`, '-c', `user.email=${ email }`, 'commit', '--quiet', '-F', msgFile]);
  fs.rmSync(msgFile, { force: true });
  const landed = git(['log', '-1', '--format=%B']);

  if (ATTRIBUTION.test(landed)) {
    git(['reset', '--quiet', '--soft', 'HEAD~1']);
    die('a commit hook added AI attribution to the message; the commit was undone - remove it and publish again');
  }

  // Someone may have published since prepare: replay onto their commit and try once more.
  pointAtRepo();
  let push = git(['push', '--quiet', 'origin', `HEAD:${ BRANCH }`], { auth: true, allowFail: true });

  if (push.status !== 0) {
    git(['fetch', '--quiet', 'origin', BRANCH], { auth: true });
    const rebase = git(['-c', `user.name=${ name }`, '-c', `user.email=${ email }`, 'rebase', '--quiet', `origin/${ BRANCH }`], { allowFail: true });

    if (rebase.status !== 0) {
      git(['rebase', '--abort'], { allowFail: true });
      die(`${ BRANCH } moved and the change conflicts with it. The commit is kept in ${ CLONE }; resolve it there (git rebase origin/${ BRANCH }) and publish again`);
    }
    push = git(['push', '--quiet', 'origin', `HEAD:${ BRANCH }`], { auth: true, allowFail: true });
    if (push.status !== 0) {
      die(`push failed: ${ (push.stderr || '').trim().slice(0, 400) }`);
    }
  }
  const sha = git(['rev-parse', 'HEAD']);

  console.log(`\nPublished ${ [...touched].map((t) => `/${ t }`).join(', ') || `${ files.length } file(s)` } to ${ REPO }@${ BRANCH }: https://github.com/${ REPO }/commit/${ sha }`);

  if (opt('--no-workspaces')) {
    console.log('--no-workspaces: every workspace picks it up on its next refresh, within minutes.');

    return;
  }
  const timeout = Number(opt('--timeout')) || 180;

  console.log(`Waiting for dev-api to serve ${ sha.slice(0, 12) } (it checks ${ REPO } once a minute)...`);
  const served = await waitForServed(sha, timeout * 1000);

  if (!served) {
    console.log(`dev-api has not served it after ${ timeout }s. Nothing is lost: every workspace gets it when dev-api does. Run "refresh" later to push it out at once.`);
    process.exitCode = 2;

    return;
  }
  report(await relayAll());
  console.log('\nA conversation reads its skills when it starts: new ones and changed descriptions show up in a new conversation, or after /exit resumes this one.');
}

// ── Main ───────────────────────────────────────────────────────────────────────────────────────

switch (command) {
case 'prepare':
  prepare();
  break;
case 'diff':
  diff();
  break;
case 'check':
  process.exitCode = check().errors.length ? 1 : 0;
  break;
case 'publish':
  await publish();
  break;
case 'refresh':
  report(await relayAll());
  break;
default:
  console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 20).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exitCode = command ? 1 : 0;
}
