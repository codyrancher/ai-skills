---
name: my-pr-comment-remove-suggestions
description: Remove every suggested fix from a PR review's pending line comments - suggestion blocks, "use X instead" or "should" sentences, fix snippets, and attachments that only show a proposed fix - so each comment says what is wrong and why it matters and leaves the fix to the developer. Runs in my-pr-full-review after my-pr-comment-final-pass, and in my-pr-review and my-pr-review-new-commits once their comments are filed, always followed by my-pr-comment-condense; use on its own when asked to remove or strip suggestions from review comments.
---

A review comment reports a problem. How to fix it is the developer's call, and the user wants the review to leave it to them: "Remove all suggestions from the comments." Earlier passes may still work out a fix to prove a claim (applying a simplification in a worktree to show the tests still pass), but the text the developer reads carries none of it.

It only rewrites text and never drives the browser, so every comment can be done at once, in one agent.

```bash
PR=<number>
API="$CLAUDE_HARNESS_API/my-work/pr/$PR"
curl -s "$API" | jq -r '.localComments[] | select(.status == "pending" and .level == "line")
  | "=== \(.id) \(.path):\(.line)\n\(.body)\nATT: \(.attachments | map(.name + " (" + .caption + ")") | join(", "))\n"'
```

## What goes

- **Suggestion blocks**, whole: every ```` ```suggestion ```` fence and its contents.
- **Sentences and clauses that propose a change**: "use X instead", "pass `role=\"alert\"`", "drop the column", "keep it and add a tooltip", "consider", "should", "the fix is", "would remove", and a code snippet that is the fix.
- **An attachment that only shows the fix**, such as a screenshot of what the page would look like with it, together with its `[[attach:...]]` marker.

## What stays

- **The claim**: what is wrong, where the person using Rancher or the next developer meets it, and why it matters.
- **The evidence**: permalinks that prove the behavior, and every attachment that shows the problem.
- **The name of what is at fault** (`RcTag`'s disabled color, a component that re-implements shell's `PromptRemove`) when it explains the problem. Naming what is wrong is not prescribing a fix.

## A comment that was only a suggestion

A simplification or component-reuse comment is often nothing but its fix. Rewrite it to the problem the fix would remove (state that guards against nothing, a component that duplicates an existing one, two places that decide the same thing and can drift apart) rather than deleting it. Whether it is worth the developer's time is the user's call in the approval panel.

## Write it back

Body only, so the attachments stay:

```bash
put(){ jq -n --arg b "$2" '{body:$b}' | curl -s -X PUT "$API/comments/$1" -H 'Content-Type: application/json' --data @- >/dev/null; }
```

When an attachment goes, send the ones that remain in `attachments`, each with its `path` and `caption`, because a PUT with `attachments` replaces the list.

Then read every comment back: no suggestion block, every marker naming an attached file, no em dash.

```bash
curl -s "$API" | jq -c '.localComments[] | select(.status == "pending" and .level == "line")
  | {id, suggestion: (.body | test("```suggestion")), markers: ([.body | scan("\\[\\[attach:([^]]+)\\]\\]")[0]]), att: [.attachments[].name], em: (.body | test("\u2014"))}'
```

## What it must not do

- **Change or soften the claim.** Taking the fix out never turns a bug into a question.
- **Delete a comment.** Verify and refinement already decided which ones stand.
- **Touch the PR-level comment** (`"level":"pr"`). It is context for the whole review, not a finding.
- **Submit the review.** Every comment stays pending; the user approves and submits.

## Finish

One line per comment: its id, and what came out (a suggestion block, a sentence, an attachment), or that it carried no suggestion. Then `my-pr-comment-condense` runs.
