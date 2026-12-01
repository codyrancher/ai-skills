---
name: my-pr-review-acceptance-verify
description: Check a pull request against its acceptance criteria one at a time, in the running PR build, its tests and its code, and file every criterion it does not fully satisfy as a gap that points at the words in the issue asking for it and at the place in the change where it falls short. The second pass of my-pr-review, after my-pr-review-acceptance-criteria; use on its own when asked whether a PR does everything its issue asks.
---

The criteria file says what the change was supposed to do. This pass says, criterion by criterion, whether it does, and for every gap it points at two places: the words in the issue that ask for it, and the code where the PR falls short.

## 0. The criteria

```bash
cat /workspace/artifacts/review/acceptance-criteria.md
```

If it is missing, or its header names another PR, run `my-pr-review-acceptance-criteria` first. Do not work from the issue directly: a pass that writes its own criteria while checking them grades its own homework.

Open questions in the file are not gaps. Name them in your report and leave them to the human.

## 1. Check each criterion

For each one, use the strongest check available:

1. **The running PR build.** The workspace dev server serves the PR branch at `https://localhost:8005` (`node /workspace/bin/rancher-login.mjs` first if the browser is signed out). Do what the criterion's "Check by" line says, in a tab of your own (`--new-tab`, `.claude/rules/browser-control.md`), and look. A behaviour criterion is only met when you saw it happen.
2. **A test that asserts it.** Name the spec and run it (`npx jest --ci <spec>`). A test that exists but asserts something adjacent does not count.
3. **The code.** Trace the path from the user's action to the outcome, and say it was checked by reading, because that is a weaker claim.

Try the edges of each criterion as well: a second resource of the same kind, the empty state, every role the criterion names. A criterion met for the one case the author tried is partly met.

One verdict per criterion:

- **Met**, with what you saw.
- **Partly met**, with the case that fails.
- **Not met**.
- **Not in this PR**, only for criteria the file already lists that way.
- **Could not check**, with the reason (it needs a downstream cluster, a role this Rancher has no user for). Never upgrade this to Met.

## 2. Write it down

`/workspace/artifacts/review/acceptance-verification.md`:

```markdown
# Acceptance verification: PR #<n> against <issue url>

| | Criterion | Verdict | How it was checked |
|---|---|---|---|
| AC1 | Empty Name shows an inline required error | Met | PR build, issue steps 1-5 |
| AC2 | Same on the StorageClass form | Not met | PR build; the form submits with an empty Name |

## Gaps

### AC2: the StorageClass form does not validate its Name
Asked for in: [@maintainer, 2026-09-02](<comment url>) "this should apply to the StorageClass form too"
Falls short at: <permalink, pinned to the PR head SHA, to the line where the fix belongs or the file the PR never touched>
What happens: <one or two sentences, and the capture's path>
```

Permalinks follow `.claude/rules/github-links.md`: pinned to the PR head SHA (`gh pr view $PR -R rancher/dashboard --json headRefOid`).

## 3. File the gaps

Every criterion that is **not met** or **partly met** becomes a pending comment, filed the way `my-pr-review` describes under "Where to file the comments". Each one carries both pointers:

- **Where it is asked for**: the link to the issue body or comment, and the words quoted. Without it, a gap reads as the reviewer's preference.
- **Where it falls short**: anchor the comment on the diff line where the fix belongs (the validation the other form also needs, the filter that drops the case). When there is no such line, because the gap is in a file the PR never touched, put it in the PR-level comment with the permalink in its text.

Attach the capture that shows it (a plain screenshot, or `my-browser-record-video` for a sequence). A gap found only by reading code says so.

Met, not in this PR and could not check earn no comment; they go in the report. Read `localComments` and `reviewComments` first and do not repeat a point already made.

## Finish

Report the counts (met, partly met, not met, not in this PR, could not check), each gap filed with its criterion, the open questions, and the path of the verification file. If every criterion is met, one line saying so.
