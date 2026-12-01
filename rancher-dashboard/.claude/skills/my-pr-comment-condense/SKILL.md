---
name: my-pr-comment-condense
description: Condense every pending line comment of a PR review to 1-2 lines - one or two short sentences on what is wrong and why it matters - keeping the claim, the permalinks that prove it and every attachment. The last rewrite a review makes, after my-pr-comment-remove-suggestions, in my-pr-full-review, my-pr-review and my-pr-review-new-commits, and before my-pr-comment-preexisting wherever that runs; use on its own when asked to condense, shorten or cut review comments to a line or two.
---

The user reads every comment of a review in one sitting and wants each one to be a line or two: "Condense each comment down to 1-2 lines each". `my-pr-comment-final-pass` gets a comment down to a few sentences; this pass gets it down to what fits in one or two lines of a GitHub review comment.

It only rewrites text and never drives the browser, so every comment can be done at once, in one agent.

```bash
PR=<number>
API="$CLAUDE_HARNESS_API/my-work/pr/$PR"
curl -s "$API" | jq -r '.localComments[] | select(.status == "pending" and .level == "line")
  | "=== \(.id) \(.path):\(.line)\n\(.body)\nATT: \(.attachments | map(.name + " (" + .caption + ")") | join(", "))\n"'
```

## The shape

**One or two sentences, at most about 230 characters of visible text** (link text counts, the URL behind it does not). That is two lines at GitHub's review width. Then the media on a line of its own, and nothing else:

```
Collapsing and re-expanding Registries loses the pull secret and username, and Create stays disabled with nothing on screen saying why.

[[attach:registries-collapse.webm]]
```

- **The problem as it is met**, with the one number, name or quote that makes it concrete ("reads Images 5 over 3 chips", "2.84:1").
- **Why it matters**, folded into the same sentence where it fits, or the second sentence when it does not. Omit it on missing-test comments: don't state that regressions could occur without the test.
- **Every `[[attach:...]]` marker kept.** The recording or screenshot is the reproduction, so the text never walks through the clicks.
- **Permalinks only where they are the evidence**, such as the backend code that proves a behavior or the design a comparison is measured against. Drop the rest, and never point at the line the comment is already pinned to.
- **How the evidence was captured** (a mocked backend, a theme, a user role) can move into the attachment's caption when the sentence cannot hold it. It stays somewhere the reader sees it.

House style still holds: no em dashes, no preamble, American English. A comment that already fits is left as it is.

## Write it back

Body only, so the attachments stay:

```bash
put(){ jq -n --arg b "$2" '{body:$b}' | curl -s -X PUT "$API/comments/$1" -H 'Content-Type: application/json' --data @- >/dev/null; }
```

A caption that changes means sending `attachments` with every one of the comment's files, each with its `path` and new `caption`, since a PUT with `attachments` replaces the list.

Then measure what the reader sees, text without markers or URLs, and check the markers and dashes:

```bash
curl -s "$API" | jq -c '.localComments[] | select(.status == "pending" and .level == "line")
  | {id, visible: (.body | gsub("\\[\\[attach:[^]]+\\]\\]"; "") | gsub("\\]\\([^)]*\\)"; "]") | gsub("[\\[\\]]"; "") | gsub("\\s+$"; "") | length),
     markers: ([.body | scan("\\[\\[attach:([^]]+)\\]\\]")[0]]), att: [.attachments[].name], em: (.body | test("\u2014"))}'
```

Every `visible` should be about 230 or less, every marker should name a file in `att`, and `em` should be `false`.

## What it must not do

- **Change or soften the claim.** Shorter, never weaker. If cutting exposes that the claim is wrong, that was a verify miss: say so rather than rewording it away.
- **Put a fix back.** `my-pr-comment-remove-suggestions` took them out, and a shorter comment is not a reason to add one.
- **Delete a comment.** Verify and refinement already decided which ones stand.
- **Touch the PR-level comment** (`"level":"pr"`) or **submit the review.** Every comment stays pending; the user approves and submits.

## Finish

Check what you wrote back against the user's comment rules (`.claude/rules/github-comment-style.md`): `node /workspace/.claude/skills/my-pr-comment-condense/comment-lint.mjs --pr <N>` lists any pending comment that is still over two sentences, names a commit or a class, or has a video link mid-line. Fix those, then report one line per comment: its id, its visible length, and the attachments still on it. Then `my-pr-comment-preexisting` runs where the review has one.
