---
name: my-pr-full-review
description: The complete review pass the harness portal's "Review / Respond" button runs — first review-scope.mjs decides how much review the PR needs (stops at once when nothing changed since the last full review, a short path for lockfile-only bumps), then demo the change, demo the issue it fixes, review the diff with my-pr-review's base review and each of its review passes as a separate agent (acceptance criteria and verification, simplification, unintended consequences, component reuse, test coverage, design fidelity, accessibility), verify every comment filed, refine each one, cut each to 1-3 sentences with my-pr-comment-final-pass, strip every suggested fix with my-pr-comment-remove-suggestions, condense each to 1-2 lines with my-pr-comment-condense, then run my-pr-comment-preexisting as the very last pass to delete comments whose problem is already on master. Runs everything that can overlap in parallel and reports the run's phase back to the portal. Use when asked for a full review of a PR.
---

Eight jobs. The demos, the base review and the review passes don't depend on each other, so they start together; the comment phases run after them, in order.

You are inside the project's container, so everything the project has — its checkout, its Rancher, its browser sidecar, its skills — is available to you and to every agent you spawn. Keep it that way: spawn subagents here rather than reaching outside.

```bash
PR=<number>          # from the prompt
API="$CLAUDE_HARNESS_API/my-work/pr/$PR"
CTX=/workspace/.claude/skills/my-pr-review/pr-context.mjs
node $CTX $PR --summary     # fetches the PR once into /workspace/artifacts/review/pr-$PR-context.json
```

Every agent reads that file instead of fetching the PR again (`jq ... "$(node $CTX $PR)"`, which refetches only when the copy is five minutes old; `--refresh` when you need the comments a phase just filed). Reviews used to fetch the same context hundreds of times.

## Phase 0 — how much review this PR needs

```bash
node /workspace/.claude/skills/my-pr-full-review/review-scope.mjs $PR
```

- **`SCOPE unchanged`**: the head is the one the last full review covered and nobody has commented since. Say so in one line with the last run's note, close the run as `complete`, and stop. Pressing the button twice used to repeat the whole review for the same result.
- **`SCOPE dependency-only`**: lockfiles and version pins, nothing to render. Skip the demos and the passes. Read each lockfile's patch and check that it moves only the package the title names and what that package pulls in, that the resolved version is at or past the advisory's fixed version when the PR cites one, and that CI is green. File a comment only for a real problem; otherwise the review is one PR-level line saying what you checked. A bump PR took four or five agents and $9-17 through the full review.
- **`SCOPE ci-only` / `docs-only`**: the base review alone, plus `my-pr-review-side-effects` for a workflow change.
- **`SCOPE ui`**: the phases below, as written.

Tell the portal where you are as you go — the button spins on this, and a silent agent looks like a hung one:

```bash
curl -s -X POST "$API/review-run" -H 'Content-Type: application/json' \
  -d '{"state":"running","note":"Recording the change and reviewing the diff"}'
```

## Phase 1 — the demos, the review and its passes, at once

Spawn these together and let them run concurrently. None of them needs anything from the others, except the one ordering noted in the table.

| Agent | Skill | Notes |
|---|---|---|
| Demo the change | `my-pr-demo-changes` | skips itself if the change isn't visible in the UI |
| Demo the issue | `my-pr-demo-issue` | needs the base branch, so it works on a worktree or restores the branch after |
| Review the diff | `my-pr-review` | the base review only: tell it the passes, `my-pr-comment-remove-suggestions`, `my-pr-comment-condense` and `my-pr-comment-preexisting` are run by you. Files pending comments through the harness, never submits |
| One agent per review pass | each skill in `my-pr-review`'s "The passes" table | a separate agent for each, so each pass is its own pass. `my-pr-review-acceptance-verify` starts when `my-pr-review-acceptance-criteria` has returned, since it measures against that file |

The passes are listed in one place, `my-pr-review`, so a pass added there is a pass this review runs. A pass with nothing in scope (no design, no new component, nothing rendered) comes back in one line; that is its result.

**Decide the a11y tier before you spawn anything.** If this PR is an
accessibility fix whose evidence will need Orca, run `a11y tier orca` now.
It recreates the browser container and takes every open tab with it, so doing it
later kills whatever the demo agents are part-way through. `a11y tier` on its own
reports what's already on, and if the answer is "nothing audible changed" the
tier stays where it is.

Three cautions:

- The demo-issue agent checks out unfixed code. If it does that in the shared checkout while the review is reading files, they'll fight — give it its own worktree (`git -C /workspace/dashboard worktree add`) or run it after the review finishes. Decide up front and say which you chose.
- Only the review and its pass agents may file comments. The demo agents produce videos and report paths.
- Four passes drive the browser too: acceptance verification, side effects, design fidelity and accessibility (`my-pr-review-a11y`) open tabs, hover, focus and press keys to check the changed components. Each works in a tab of its own and never opens DevTools, so they can overlap the demo agents' planning, but only one of them drives the page at a time, and never while a recording is in progress - a hover in one tab can land in another's frame.
- The test-coverage pass reverts source files to prove tests fail without them. It does that in a worktree of its own, never in `/workspace/dashboard`, which the dev server and every other agent are reading.
- Both demo agents drive the one browser sidecar. They can plan, read the diff and write their scripts concurrently, but the actual recordings are serial, and a `record-script` run fails outright if another agent has DevTools open.
- **Every page-driving run goes through the lease, in every agent's prompt.** Each agent that drives the page wraps every recording, hover or focus walk, axe capture and screenshot run in `bash /workspace/.claude/skills/my-pr-review/browser-lease.sh <its name> -- <command>`, and never makes a lock of its own. On the shared browser (a leased workspace) that gives the agent a browser context of its own, named for it and signed in as the workspace's, and runs the command at once: the passes drive the page together, each in its own tabs. In a workspace with a browser of its own it is one fixed lock that waits in the kernel, so a queued agent costs nothing. Without it each review invented its own lock (seven different paths) and polled it in `until` loops, which was half of all subagent time.
- **Spawn each agent with "Use the `<skill>` skill on PR #N" and the context file's path**, not the skill's text and not a `curl` of the API. The Skill tool loads the instructions, and the file spares every agent a fetch.
- **The demos belong in a PR-level comment, not on a line.** Once both
  recordings exist, file one comment with no path (`"level":"pr"`) carrying
  both: the issue demo first, then the change demo, each its label and its own
  `[[attach:…]]` marker and nothing else (a file with no marker is appended at
  the end, out of order):

  ```
  Before this change:

  [[attach:<issue demo file>]]

  With this change:

  [[attach:<change demo file>]]
  ```

  Each marker on a line of its own with a blank line on both sides: the video's
  URL lands where the marker sits, and after the label's colon GitHub renders it
  as a plain link instead of a player (`.claude/rules/github-video-links.md`).
  Always that order and those two labels, word for word, with no sentence
  describing either video, so every review reads the same way and nobody has to
  work out which video is which. It becomes the draft review's body —
  the top of the PR — which is where a reviewer looks for "what am I about to
  read". Pinning a demo to a line makes it read as a change request against
  code that is fine.

## Phase 2 — verify every comment the review filed

When the review agent and every pass agent have returned, take the comments they created. Two passes that ran at once can file the same point; delete the weaker of any such pair first, so it isn't verified twice:

```bash
jq '[.localComments[] | select(.status == "pending") | {id, path, line, body}]' "$(node $CTX $PR --refresh)"
```

Spawn **one `my-pr-comment-verify` agent per comment, all in parallel** — they touch different comments and nothing shared. Each proves its claim with a recording or screenshot and attaches it, or puts an `Edit:` on top explaining why the claim didn't hold.

The one thing they do share is the browser sidecar, so the same rule as Phase 3 applies: agents proving a claim from the code, a test or the AX tree run concurrently, and agents that need to drive the page queue up behind each other.

If the review filed no comments, say so and skip this phase. That's a clean bill of health, not a failure.

## Phase 3 — refine every comment that survived

Verification decides whether a comment is *true*. This phase decides whether it
is *worth the author's time*, and it runs on every comment still standing.

Take the survivors, skipping any the verify phase deleted:

```bash
jq '[.localComments[] | select(.status == "pending" and .level != "pr") | {id, path, line, body}]' "$(node $CTX $PR --refresh)"
```

Spawn **one `my-pr-comment-refinement` agent per comment**, in parallel for
every comment that needs no new capture. Each rewrites its comment into the
three one-line answers: what the user sees, why we should care to fix it, and
the reproduction with the video or screenshot attached.

**Comments that need a fresh capture run one at a time.** There is a single
browser sidecar per project, so its X session, DevTools and AT bus are a shared
resource: an axe capture holds DevTools open and hangs every `connectOverCDP`
until it closes. Sort the comments into "needs the browser" and "doesn't",
parallelise the second group, and queue the first. A comment whose honest answer is "no user impact" and whose second
line carries no weight is deleted there, so this phase can legitimately end with
fewer comments than it started with.

Two things it must not touch:

- The PR-level comment. That is context for the whole review, not a finding, and
  the filter above already excludes it.
- The technical claim. Refinement changes how a comment reads, never whether it
  stands. A claim that only falls apart under rewriting was a verify-phase miss,
  so say so rather than quietly softening it.

Evidence the verify phase already attached carries over. Don't re-record it.

## Phase 4 — simplify every comment: `my-pr-comment-final-pass`

**This is the main rewrite the review makes**, after refinement; Phases 5 and 6 only take things out of what it leaves. Run `my-pr-comment-final-pass` over every surviving pending line comment: it cuts each one down to 1-3 sentences stating what the problem is and why the developer should fix it, keeps the media the earlier phases attached, and links the finding's Storybook repro where one exists. It only rewrites text, so it needs no browser and can run over every comment at once.

Like refinement, it leaves the PR-level comment alone and never changes a claim or deletes a comment. Skipping it leaves the labelled three-line shape refinement produced, which is not what the user wants to read.

## Phase 5 - remove every suggestion: `my-pr-comment-remove-suggestions`

Run `my-pr-comment-remove-suggestions` over every surviving pending line comment. The user wants the review to say what is wrong and leave the fix to the developer ("Remove all suggestions from the comments."), so it takes out every suggestion block, every sentence proposing a change and every attachment that only shows a proposed fix, and keeps the claim and its evidence. It only rewrites text, so it needs no browser and runs over every comment at once.

## Phase 6 - a line or two each: `my-pr-comment-condense`

Then run `my-pr-comment-condense` over the same comments: it cuts each one to one or two lines, about 230 characters of visible text ("Condense each comment down to 1-2 lines each"), keeping every attachment and the permalinks that are the evidence. It is the last rewrite the review makes, and like the two before it, it never changes a claim, deletes a comment or touches the PR-level comment.

## Phase 7 — the final pass: `my-pr-comment-preexisting`

**This is always the last skill the review runs**, once every other review activity is done. Run `my-pr-comment-preexisting` over every pending comment: it checks whether each problem was introduced by this PR or is already on master, deletes the ones master already has, and records them in `/workspace/artifacts/review/preexisting-on-master.md` so they can become issues of their own. It may swap source files under the dev server to reproduce a claim on master, which is why nothing else may be running; it puts them back before it finishes.

## Phase 8 — hand back

Attach the two videos where they belong: the issue demo and the change demo are context for the *whole* PR, so put them in the review's summary rather than on a line comment, in the order and under the labels Phase 1 gives.

Then close the run out:

```bash
curl -s -X POST "$API/review-run" -H 'Content-Type: application/json' \
  -d '{"state":"complete","note":"8 passes · 5 comments filed, 3 after verify, refine and the master check · change + issue demos recorded"}'
```

Use `"state":"failed"` with a one-line reason if you couldn't finish — a run that dies silently leaves the portal spinning forever.

When the run completed, remember what it covered, so pressing the button again on the same head stops in Phase 0:

```bash
node /workspace/.claude/skills/my-pr-full-review/review-scope.mjs $PR --record
```

## Finish

A short summary for the user: what the change does, whether it does what the issue asked (the acceptance verification's counts), one line per pass, how many comments you filed, how many survived verification, refinement and the master check, where `preexisting-on-master.md` and the videos are. Then stop — the comments are pending, and the user approves each one and submits the review themselves.
