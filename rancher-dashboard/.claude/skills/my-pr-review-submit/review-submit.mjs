#!/usr/bin/env node
// Submit a pull request's review to GitHub, with a verdict.
//
// The findings a review produces are kept in the workspace's API until the person has been
// through them: each one is pending until they mark it good. This posts the ones marked good as
// one review - an approval, an approval carrying comments, comments alone, or a request for
// changes - and stamps them submitted so they are never posted twice. It refuses while any
// finding is still pending, because a comment nobody has read does not go out under their name.
//
//   node review-submit.mjs <pr> approve [--discard-findings] [--body <text>]
//   node review-submit.mjs <pr> approve-with-comments
//   node review-submit.mjs <pr> comment
//   node review-submit.mjs <pr> request-changes
//
//   --repo <owner/name>   the repository, rancher/dashboard unless said
//   --body <text>         the review's own message, ahead of any PR-level finding
//   --dry-run             say what would be posted; upload nothing, post nothing, change nothing
//
// Exit 0 when the review is on GitHub (or would be, with --dry-run), 2 when it was refused and
// nothing was sent, 1 when something failed.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const VERDICTS = {
  approve:                 { event: 'APPROVE', comments: false },
  'approve-with-comments': { event: 'APPROVE', comments: true },
  comment:                 { event: 'COMMENT', comments: true },
  'request-changes':       { event: 'REQUEST_CHANGES', comments: true },
};

// The secrets live in /workspace/.env rather than in the process environment; read them from
// there when the shell did not.
const env = { ...process.env };

try {
  for (const line of fs.readFileSync('/workspace/.env', 'utf8').split('\n')) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line);

    if (m && !env[m[1]]) {
      env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
} catch { /* no .env: the environment is all there is */ }

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : '');
const positional = args.filter((arg, n) => !arg.startsWith('--') && !['--repo', '--body'].includes(args[n - 1]));
const num = Number(positional[0]);
const verdict = VERDICTS[positional[1]];
const repo = value('--repo') || 'rancher/dashboard';
const message = value('--body');
const dry = flag('--dry-run');

const say = (text) => process.stdout.write(`${ text }\n`);
const refuse = (text) => {
  say(`Refused, nothing was sent: ${ text }`);
  process.exit(2);
};

if (!Number.isInteger(num) || num <= 0 || !verdict) {
  say('usage: review-submit.mjs <pr> <approve|approve-with-comments|comment|request-changes> [--discard-findings] [--body <text>] [--repo <owner/name>] [--dry-run]');
  process.exit(1);
}

const API = (env.CLAUDE_HARNESS_API || '').replace(/\/$/, '');
const GITHUB = (env.GITHUB_API_URL || 'https://api.github.com').replace(/\/$/, '');

if (!API) {
  say('CLAUDE_HARNESS_API is not set, so the findings cannot be read.');
  process.exit(1);
}

async function api(path, init = {}) {
  const response = await fetch(`${ API }${ path }`, { ...init, headers: { 'content-type': 'application/json', ...(init.headers || {}) } });
  const text = await response.text();

  if (!response.ok) {
    throw new Error(`${ init.method || 'GET' } ${ path } -> ${ response.status } ${ text.slice(0, 200) }`);
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function githubToken() {
  if (env.GH_TOKEN || env.GITHUB_TOKEN) {
    return env.GH_TOKEN || env.GITHUB_TOKEN;
  }

  return execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
}

async function github(method, path, body) {
  const response = await fetch(`${ GITHUB }${ path }`, {
    method,
    headers: {
      authorization: `Bearer ${ githubToken() }`, accept: 'application/vnd.github+json', 'content-type': 'application/json', 'user-agent': 'review-submit',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data = null;

  try {
    data = JSON.parse(text);
  } catch { /* not JSON: the status is the answer */ }
  if (!response.ok) {
    const why = [data?.message, ...(data?.errors || []).map((e) => (typeof e === 'string' ? e : e?.message))].filter(Boolean).join(' - ');

    throw new Error(`GitHub ${ method } ${ path } -> ${ response.status } ${ why || text.slice(0, 200) }`);
  }

  return data;
}

/** Where a finding is, in the words somebody would look for it by. */
const where = (c) => (c.path ? `${ c.path }${ c.line ? `:${ c.line }` : '' }` : 'the PR-level comment');
const first = (text) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, 70);

// ── Evidence ────────────────────────────────────────────────────────────────────────────────
//
// The same three shapes the review panel submits: a text file is inlined as a code block, a
// screenshot or a recording goes to GitHub's CDN through the workspace's API and is embedded,
// and anything that cannot be embedded is named rather than silently dropped.
const CODE_LANG = {
  '.ts': 'ts', '.js': 'js', '.mjs': 'js', '.vue': 'vue', '.json': 'json', '.yaml': 'yaml', '.yml': 'yaml', '.sh': 'bash', '.log': 'text', '.txt': 'text', '.md': 'md',
};
const MARKER = /\[\[attach:([^\]]+)\]\]/g;
const MAX_INLINE = 60_000;

// A recording's URL lands wherever its marker sat, and GitHub makes a player of it only when it
// is a paragraph of its own: after "Repro: ... click Create:" it posts as a plain link. So every
// video link gets a blank line on each side. Only the whitespace around it changes, which leaves
// screenshots, link syntax, code blocks and hard line breaks alone (.claude/rules/github-video-links.md).
const VIDEO_LINK = /\s*(?<![(\[<"=/])(\[\[attach:[^\]\n]+\.(?:webm|mp4|mov)\]\]|https:\/\/github\.com\/user-attachments\/assets\/[0-9a-f-]+|https?:\/\/[^\s)\]]+\.(?:webm|mp4|mov))(?![)\]"])[.,;]?\s*/g;
const videosOnOwnLines = (text) => String(text || '').replace(VIDEO_LINK, '\n\n$1\n\n').replace(/^\n+|\n+$/g, '');

async function textOf(item) {
  try {
    return fs.readFileSync(item.path, 'utf8');
  } catch {
    const response = await fetch(`${ API }/my-work/pr/${ num }/artifact?path=${ encodeURIComponent(item.path) }`).catch(() => null);

    return response?.ok ? response.text() : '';
  }
}

async function embedOf(item) {
  const ext = item.name.slice(item.name.lastIndexOf('.')).toLowerCase();

  if (CODE_LANG[ext] && item.found) {
    const text = await textOf(item);

    if (text && text.length <= MAX_INLINE) {
      return `\`\`\`${ CODE_LANG[ext] }\n${ text.replace(/```/g, '```') }\n\`\`\``;
    }
  }
  if (item.kind === 'image' || item.kind === 'video') {
    if (!item.found) {
      throw new Error(`The evidence on one finding is gone: ${ item.path } is no longer in the workspace. Re-record it or take it off the finding, then submit again.`);
    }
    if (dry) {
      return `<${ item.kind } ${ item.name }, uploaded on a real run>`;
    }
    const { href } = await api(`/my-work/pr/${ num }/upload`, { method: 'POST', body: JSON.stringify({ path: item.path, repo }) });

    if (!href) {
      throw new Error(`${ item.name } could not be uploaded to GitHub.`);
    }

    // A still is markdown image syntax; a recording is its bare URL on a line of its own, which
    // is what GitHub turns into a player.
    return item.kind === 'image' ? `![${ item.name }](${ href })` : href;
  }

  return `_${ item.kind } \`${ item.name }\`, recorded in the workspace at \`${ item.path }\`_`;
}

async function bodyOf(c) {
  let body = c.body;
  const trailing = [];

  for (const item of c.attachments || []) {
    const embed = await embedOf(item);
    let used = false;

    body = body.replace(MARKER, (whole, ref) => {
      if (ref.trim() !== item.name && ref.trim() !== item.path) {
        return whole;
      }
      used = true;

      return embed;
    });
    if (!used) {
      trailing.push(embed);
    }
  }

  return videosOnOwnLines(trailing.length ? `${ body }\n\n${ trailing.join('\n\n') }` : body);
}

// ── The review ──────────────────────────────────────────────────────────────────────────────
try {
  const unsent = (await api(`/my-work/pr/${ num }/comments`)).filter((c) => !c.submitted_at);
  const pending = unsent.filter((c) => c.status !== 'approved');
  const target = `${ repo }#${ num }`;

  if (!verdict.comments) {
    if (unsent.length && !flag('--discard-findings')) {
      refuse(`${ unsent.length } finding${ unsent.length === 1 ? ' has' : 's have' } not been sent. Approving with no comments discards them: say --discard-findings if that is what was asked for, or use approve-with-comments.`);
    }
    if (dry) {
      say(`Would approve ${ target } with ${ message ? 'this message' : 'no message' } and no comments${ unsent.length ? `, discarding ${ unsent.length } unsent finding${ unsent.length === 1 ? '' : 's' }` : '' }.`);
      if (message) {
        say(message);
      }
      process.exit(0);
    }

    const review = await github('POST', `/repos/${ repo }/pulls/${ num }/reviews`, { event: 'APPROVE', ...(message ? { body: videosOnOwnLines(message) } : {}) });

    for (const c of unsent) {
      await api(`/my-work/pr/${ num }/comments/${ c.id }`, { method: 'DELETE' });
    }
    say(`Approved ${ target } with no comments${ unsent.length ? `; ${ unsent.length } unsent finding${ unsent.length === 1 ? ' was' : 's were' } discarded` : '' }.`);
    say(review?.html_url || '');
    process.exit(0);
  }

  if (!unsent.length) {
    refuse(`there are no findings to send with ${ target }. Use approve to approve it with none.`);
  }
  if (pending.length) {
    say(`${ pending.length } of ${ unsent.length } finding${ unsent.length === 1 ? '' : 's' } on ${ target } ${ pending.length === 1 ? 'is' : 'are' } still waiting on a pass:`);
    for (const c of pending) {
      say(`  - ${ where(c) }: ${ first(c.body) }`);
    }
    refuse('every finding has to be marked good or dropped by the person first.');
  }

  const sent = [];

  for (const c of unsent) {
    sent.push({ ...c, body: await bodyOf(c) });
  }
  const inline = sent.filter((c) => c.path);
  const body = videosOnOwnLines([message, ...sent.filter((c) => !c.path).map((c) => c.body)].filter(Boolean).join('\n\n'));
  const payload = {
    event:    verdict.event,
    ...(body ? { body } : {}),
    comments: inline.map((c) => ({
      path: c.path,
      line: c.line ?? undefined,
      side: c.side || 'RIGHT',
      ...(c.start_line ? { start_line: c.start_line, start_side: c.side || 'RIGHT' } : {}),
      body: c.body,
    })),
  };

  if (dry) {
    say(`Would submit ${ unsent.length } finding${ unsent.length === 1 ? '' : 's' } to ${ target } as ${ verdict.event }:`);
    say(JSON.stringify(payload, null, 2));
    process.exit(0);
  }

  const review = await github('POST', `/repos/${ repo }/pulls/${ num }/reviews`, payload);
  const stamp = new Date().toISOString();
  const unstamped = [];

  for (const c of unsent) {
    await api(`/my-work/pr/${ num }/comments/${ c.id }`, { method: 'PUT', body: JSON.stringify({ submitted_at: stamp }) }).catch(() => unstamped.push(c.id));
  }
  say(`Submitted ${ unsent.length } finding${ unsent.length === 1 ? '' : 's' } to ${ target } as ${ verdict.event }.`);
  say(review?.html_url || '');
  if (unstamped.length) {
    say(`The review is on GitHub, but ${ unstamped.length } finding${ unstamped.length === 1 ? ' was' : 's were' } not marked as sent (ids ${ unstamped.join(', ') }). Do not run this again: it would post them a second time.`);
    process.exit(1);
  }
} catch (e) {
  say(`Failed: ${ e?.message || e }`);
  process.exit(1);
}
