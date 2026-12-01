---
name: my-pr-comment-final-pass
description: The main rewrite of a PR review's pending comments before a human reads them - simplify every line comment down to its essence, 1-3 sentences stating what the problem is and why the developer should fix it, keeping the media already attached and linking its Storybook repro where one exists. Runs in my-pr-full-review after verify and refinement, just before my-pr-comment-remove-suggestions and my-pr-comment-condense; use on its own when asked for a final pass, or to simplify, shorten or boil down review comments.
---

Verification decides whether a comment is true, and refinement makes it answer the right questions. This pass makes it as short as it can be. A reviewer reads all of the comments at once, and a labelled wall of prose per line is its own kind of noise: the earlier passes already earned the reader's trust, so each comment now states the finding and stops.

It only rewrites text. It captures nothing and never drives the browser, so every comment can be done at once, in one agent or in parallel.

```bash
PR=<number>
API="$CLAUDE_HARNESS_API/my-work/pr/$PR"
curl -s "$API" | jq -r '.localComments[] | select(.status == "pending" and .level == "line")
  | "=== \(.id) \(.path):\(.line)\n\(.body)\nATT: \(.attachments | map(.name) | join(", "))\n"'
```

## The shape

Rewrite each body to **1-3 plain sentences: what the problem is, and why the developer should fix it.** Then the media, and nothing else.

```
Collapsing and re-expanding Registries resets it: the pull secret and username are lost, and the enable checkbox unchecks if no URL was typed. The parent still thinks the registry is enabled, so Create stays disabled with nothing on screen saying why. RcSection unmounts collapsed content where Accordion only hid it, so this state needs to survive a remount.

[[attach:registries-collapse.webm]]

[[attach:registries-collapse.png]]
```

- **The problem**, as the person using Rancher (or a screen reader) meets it, or as the next developer will, when nobody sees it yet. Not the diff restated.
- **Why fix it**: the cost of leaving it in. A one-line fix can ride in the same sentence. For missing-test comments, drop any sentence saying regressions could happen without the test; state what is untested and stop.
- **Drop the scaffolding** refinement added: no `**User impact:**` / `**Why fix it:**` / `**Repro:**` labels, no click-by-click reproduction prose. The attached recording is the reproduction.
- **Keep every `[[attach:...]]` marker**, each on a line of its own with a blank line above it (a recording mid-sentence posts as a plain link, not a player), and leave the attachments as they are. Do not re-capture anything, and do not pass `attachments` in the PUT, or they are replaced.
- **A Storybook repro link**, where the finding has a story on the workspace's published Storybook (`my-server-shared-storybook`): link straight to its `?path=/story/...`. A finding with no story adds no link.

House style from `my-pr-comment-refinement` still holds: no em dashes, no preamble, no "great catch", no file paths or line refs (the comment is pinned to the line), and a literal code fix in backticks when it is the shortest way to say what to do.

## Write it back

Body only, so the attachments stay:

```bash
put(){ jq -n --arg b "$2" '{body:$b}' | curl -s -X PUT "$API/comments/$1" -H 'Content-Type: application/json' --data @- >/dev/null; }
put 1 $'Collapsing and re-expanding Registries resets it: ...\n\n[[attach:registries-collapse.webm]]'
```

Then read every comment back and check that each attachment still resolves and that no em dash crept in:

```bash
curl -s "$API" | jq -c '.localComments[] | select(.status == "pending" and .level == "line")
  | {id, markers: ([.body | scan("\\[\\[attach:([^]]+)\\]\\]")[0]]), att: [.attachments[].name], em: (.body | test("—"))}'
```

Every marker should name a file in `att`, and `em` should be `false`.

## What it must not do

- **Change the technical claim.** Shorter, never softer: a real bug does not become a suggestion. If shortening exposes that the claim is wrong, that was a verify miss. Say so rather than quietly rewording it.
- **Delete a comment.** Verify and refinement already decided which ones stand.
- **Touch the PR-level comment** (`"level":"pr"`). It is context for the whole review, not a finding, and the filter above already leaves it out.
- **Submit the review.** Every comment stays pending; the user approves and submits.

## Finish

List each comment as `path:line` and its new text, say which attachments are still attached, and that everything is still pending for the user to submit.
