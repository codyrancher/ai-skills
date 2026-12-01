---
name: my-pr-review-submit
description: Submit this pull request's review to GitHub with the verdict the user asked for - approve, approve with comments, leave comments, or ask for changes. Posts only the findings the user marked good and refuses while any is still unjudged. Use only when the user has explicitly asked for the review to be submitted, for example from the Focus card's "Finish the review" actions or a direct "approve it" / "post the review" / "ask for changes"; never at the end of a review on your own initiative.
---

A review's findings stay in the workspace until the user has been through them: each one is
pending until they mark it good or drop it. Submitting is the moment they become public comments
under the user's name, and there is no unsending them. So this skill does one thing, and only
when it has been asked for in so many words.

`my-pr-review` still ends with the findings filed and nothing submitted. This skill is the
exception the user makes by asking, not a step of a review.

## Run it

One command, bundled beside this file. `<N>` is the pull request number.

```bash
node /workspace/.claude/skills/my-pr-review-submit/review-submit.mjs <N> <verdict>
```

| The user asked to | `<verdict>` | What goes to GitHub |
| --- | --- | --- |
| approve | `approve --discard-findings` | An approval with no comments. Findings that were never sent are deleted. |
| approve with comments | `approve-with-comments` | An approval carrying every finding marked good. |
| leave comments | `comment` | The findings marked good, with no verdict. |
| ask for changes | `request-changes` | A request for changes carrying every finding marked good. |

- `--body "<text>"` adds a message of the review's own. Use it only for words the user gave you.
- `--repo <owner/name>` when the pull request is not in rancher/dashboard.
- `--dry-run` prints what would be posted and changes nothing. Run it first whenever you are not
  certain which pull request or which verdict was meant.

The script uploads each finding's screenshots and recordings, inlines its text files, posts one
review, and marks the findings as sent so they cannot be posted twice.

## When it refuses

It exits 2, says why, and has sent nothing. Tell the user what it said and stop.

- **Findings are still waiting on a pass.** It lists them. The user marks each one good or drops
  it, on the card or in the workspace's review panel; a PR-level comment is only in the panel.
  Do not mark them good yourself, do not delete them, and do not post them with `gh` instead:
  a finding nobody has read does not go out.
- **There is nothing to send.** A verdict with comments needs at least one finding marked good.
  Say so; do not write a comment to fill the gap unless the user asks for one.
- **`approve` without `--discard-findings`.** Only pass the flag when the user asked for an
  approval with no comments, which is what discarding the unsent findings means.

## When it fails

- **GitHub says no.** Nobody can approve or ask for changes on their own pull request; a comment
  is the only review GitHub takes from its author. Report the message as it came back.
- **"Do not run this again."** The review is on GitHub but a finding could not be marked as sent.
  Running it again would post everything a second time. Report it and stop.
- Anything else failed before the review was posted, and can be run again once it is fixed.

## Finish

Say which verdict went up, how many findings went with it, and give the review's link, which is
the last line the script prints.
