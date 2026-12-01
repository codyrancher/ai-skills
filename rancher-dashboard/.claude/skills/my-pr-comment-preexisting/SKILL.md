---
name: my-pr-comment-preexisting
description: The last pass of a PR review, once every other review activity is done - check each pending comment against master and delete the ones whose problem is already there without this PR, so the review only holds what the PR introduced. Records what it removed, with the evidence, in /workspace/artifacts/review/preexisting-on-master.md. Runs last in my-pr-full-review and in my-pr-review; use on its own when asked to drop pre-existing issues from a review.
---

A review comment asks the author to fix something in their PR. If the problem is already on master, the PR did not cause it, and the comment asks them to fix somebody else's bug in a PR about something else. This pass finds those comments and removes them.

It runs after everything else in the review has finished, so nothing else is reading the checkout or driving the browser, and it may swap files under the dev server.

```bash
PR=<number>
API="$CLAUDE_HARNESS_API/my-work/pr/$PR"
curl -s "$API" | jq '[.localComments[] | select(.status == "pending" and .level != "pr") | {id, path, line, body, attachments: [.attachments[].name]}]'
mkdir -p /workspace/artifacts/review
gh pr diff $PR -R rancher/dashboard > /workspace/artifacts/review/pr.diff
git -C /workspace/dashboard fetch --depth=1 upstream master
```

The PR-level comment is context, not a finding. Leave it alone.

## 1. Set aside the comments master cannot settle

- **The PR does not do what it claims.** A gap against the issue or its acceptance criteria (`my-pr-review-acceptance-verify`) describes something master has by definition: it is the bug the PR is meant to fix. Keep it.
- **About code that only exists in the PR**: a missing test for new behaviour, a simpler way to write new code, a new component duplicating an old one, a design difference on a new screen. Master cannot have these. Keep them, unless the code was moved rather than written; step 2 catches that.

Everything else claims something is wrong (a bug, an edge case, a side effect, an accessibility failure, a contrast number) and gets the check.

## 2. Check it against master

Before looking, write in one line what "the same problem" means for the comment: "focus drops to `<body>` after unpinning", "`rows` is undefined when the list is empty". Then:

**In the code.** Read master's version and look for the same construct:

```bash
git -C /workspace/dashboard show upstream/master:<path>
```

- The commented line is new in the PR (a `+` line in `pr.diff`) and nothing like it is on master: **introduced**.
- The line is unchanged from master and nothing else in the PR reaches it: **on master**.
- The PR moved code (the same lines removed elsewhere in `pr.diff`): check the original on master. The same problem in the original is **on master**; moving it does not make it new.
- The PR copied an existing pattern into new code: the new copy is **introduced**. It is a new instance this PR adds, even though the pattern exists elsewhere.

**In the running build.** When the claim is about behaviour and the code does not settle it, reproduce it on master's code.

First choice: **`rancher-master`**, which is master already built and served - `tools url rancher-master`, or `curl -s "$CLAUDE_HARNESS_API/rancher-master" | jq -r .url` where there is no `tools`. Nothing to swap and nothing to rebuild. Note the commit it serves (`status.current`): if the PR's base is newer than that, or it has been held on an earlier build, say so in the verdict. It fronts a different Rancher than your workspace, so when the claim depends on your Rancher's data or version, use the swap below instead.

Otherwise, do every such comment in one swap, so the dev server rebuilds once:

```bash
cd /workspace/dashboard
git checkout upstream/master -- <each source file the PR modifies>   # not tests; files the PR adds or deletes stay as they are
#   ... wait for the rebuild on https://localhost:8005, then run each claim's reproduction ...
git checkout HEAD -- <the same files> && git status -s               # empty means restored
```

Use the same steps the verify phase used and capture the same kind of evidence, so "it happens on master" is shown the way "it happens in the PR" was. For an accessibility finding, run the same `a11y-probe.mjs` state on master; `cypress/e2e/tests/accessibility/baseline.json` lists debt master already accepts. If master's files do not build beside the PR's other files, put everything back and decide from the code, and say so.

One verdict per comment:

- **Introduced**: master does not have it. Keep.
- **Made worse**: master has it, and the PR spreads it to a new place, makes it easier to hit, or makes it more severe. Keep, and add one clause saying so ("master has this on Secrets; this PR adds it to ConfigMaps").
- **On master**: the same problem, in the same place, with master's code. Delete.
- **Could not tell**: keep, and say why in the report. Never delete on a guess.

## 3. Record, then remove

For each **on master** comment, write it to `/workspace/artifacts/review/preexisting-on-master.md` first: path and line, its full text, its attachments' paths, and the evidence that master has it (a permalink pinned to master's SHA, `https://github.com/rancher/dashboard/blob/<sha>/<path>#L<n>`, or the capture made on master). They are real problems, just not this PR's, and that file is what a person files a follow-up issue from. Do not file the issue yourself.

Then delete the comment:

```bash
curl -s -X DELETE "$API/comments/<id>"
```

For **made worse**, change the body only, so the attachments stay:

```bash
jq -n --arg b "<body with the clause added>" '{body:$b}' \
  | curl -s -X PUT "$API/comments/<id>" -H 'Content-Type: application/json' --data @-
```

Outside the portal, where the review was created with `gh`, a pending comment is deleted with `gh api -X DELETE repos/rancher/dashboard/pulls/comments/<id>`.

Nothing is submitted. Every surviving comment stays pending.

## Finish

One line per comment: `path:line`, the verdict, and how master was checked (code, running build, probe). Then the counts, the path of `preexisting-on-master.md`, and confirmation that the PR's files are back (`git status -s` empty).
