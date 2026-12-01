---
name: my-pr-review-new-commits
description: The second round of a rancher/dashboard PR review, after the developer pushed new commits or replied to your submitted review - say of each comment in that review whether it was addressed, answered or not, then review only what the new commits changed for anything new they introduce, filing pending comments through the harness with no suggested fix and a line or two each. Never submits. What the rail's "Review the new commits" button runs; use when asked to re-review a PR, check whether review feedback was addressed, or review what changed since your review.
---

Your review was submitted and the developer has answered with new commits, replies on the threads, or both. A second round asks two questions:

1. Was each comment you made addressed, answered, or neither?
2. What do the new commits introduce that the first round could not have seen?

It is not a second full review. The rest of the diff was reviewed the first time, and new comments on code the developer did not touch move the goalposts after they did what was asked.

## 1. What changed since the review

```bash
PR=<number>          # from the prompt
API="$CLAUDE_HARNESS_API/my-work/pr/$PR"
mkdir -p /workspace/artifacts/review
curl -s "$API" > /workspace/artifacts/review/new-commits-pr.json
curl -s -X POST "$API/review-run" -H 'Content-Type: application/json' \
  -d '{"state":"running","note":"Checking the new commits against the submitted review"}'

# The review's own commit, which is the cut. Commit dates are no use for this, because a rebase rewrites them.
gh api repos/rancher/dashboard/pulls/$PR/reviews \
  --jq "[.[] | select(.user.login==\"$(jq -r .viewer /workspace/artifacts/review/new-commits-pr.json)\")] | last | {id, commit_id, submitted_at}"
```

- **Your comments** are the `.reviewComments` whose `author` is `.viewer` and whose `inReplyTo` is null. Each one's replies are the comments whose `inReplyTo` is its id. Other reviewers' comments are context: read them so you file nothing twice, but judging them is their job.
- **The developer's replies** are those thread replies plus the `.discussion` entries posted after the review's `submitted_at`. Skip bots.
- **The new commits** are everything in `.commits` after the review's `commit_id`. Read them in one diff with `curl -s "$API/commits-diff?shas=<sha>,<sha>"`. If `commit_id` is not in `.commits`, the branch was rebased or force-pushed. In that case use `gh api repos/rancher/dashboard/compare/<commit_id>...<.meta.headSha>` and ignore files the PR does not touch, because those changes are master moving underneath it.
- **No new commits and no replies** means the button was pressed early. Say so in one line, close the run as `complete`, and stop.

When a comment is about behavior, its check has to run against the new code. Bring the workspace checkout up to `.meta.headSha` before you drive the browser, so the running build is the code you are judging. Run `git status` first, and do not discard anything that is not yours.

## 2. Each of your comments

For each thread, read the code it pointed at as it is at head, not just the new diff, because a fix often lands somewhere other than the commented line. Then read the replies. Put the comment in one of three states:

| State | When |
|---|---|
| Addressed | The code at head fixes the problem the comment described, not just the line it sat on. A change that moves the problem, or fixes one case of two, is Not addressed. |
| Answered | The code did not change, and the reply shows the comment was wrong or out of scope in a way you agree with. Check the reply's claim the way you checked the original (read the code it cites, run it) before you accept it. |
| Not addressed | No change and no reply, a reply that does not hold up, or a change that does not fix the problem. Say in one sentence what is still wrong. |

Prove each state the way the first round proved the comment. If the comment carried a recording or a screenshot, run the same steps against the new build. Marking a behavior comment Addressed because the diff looks right is a guess.

## 3. What the new commits introduce

Review the new commits' diff with `my-pr-review`'s bar: only real problems (a bug, a missed edge case, a regression, security, performance, accessibility), never nits, one or two sentences each, a permalink pinned to `.meta.headSha`, and verified before you file it. Read `.localComments` and `.reviewComments` first so nothing is filed twice.

Only what the new commits added or changed is in scope. A problem in code they did not touch is out of scope for this round, even one the first round missed. Put it in your summary to the user instead of filing it, and let them decide.

## 4. File it

File through the harness, as the first round did, so every comment goes through the approval panel. Never file with `gh`, and never submit.

**One PR-level comment with the state of every comment in your review.** It becomes the body of the next review, so it is the first thing the developer reads. List the ones still open first, because those are what they act on:

```bash
curl -s -X POST "$API/comments" -H 'Content-Type: application/json' -d @- <<'EOF'
{"level":"pr","body":"- Not addressed: [the duplicate permission fetch](https://github.com/rancher/dashboard/pull/<PR>#discussion_r<id>) - the editor still makes its own `?checkPermissions=` request.\n- Addressed: [the quota headers in view mode](https://github.com/rancher/dashboard/pull/<PR>#discussion_r<id>)\n- Answered: [the read-only name field](https://github.com/rancher/dashboard/pull/<PR>#discussion_r<id>) - the route guard already covers it."}
EOF
```

Each line has the state, a few words naming the comment linked to its thread (`#discussion_r<comment id>`), and for anything not Addressed, why, in a sentence or a clause. The harness cannot post a reply inside an existing thread. So do not file a Not addressed comment again as a new line comment; that would open a second thread on the same point. The line in the PR-level comment links to the original thread instead.

**One line comment per new problem**, anchored to a line the new commits changed. File it exactly as `my-pr-review`'s "Where to file the comments" describes (path, RIGHT-side line, evidence attached rather than described).

Then run `my-pr-comment-remove-suggestions` and `my-pr-comment-condense`, in that order, over the line comments this round filed, so each says what is wrong and why, without a fix, in one or two lines. Neither touches the PR-level comment.

## Finish

```bash
curl -s -X POST "$API/review-run" -H 'Content-Type: application/json' \
  -d '{"state":"complete","note":"4 comments: 2 addressed, 1 answered, 1 not addressed · 1 new"}'
```

Use `"state":"failed"` with a one-line reason if you could not finish. A run that dies silently leaves the button spinning.

Then give the user a short summary: the counts, each Not addressed comment with its sentence, each new comment, and anything you noticed outside the new commits and did not file. Stop there. The comments are pending and the user approves them. Submitting the review, whether that is approving or asking for changes again, is `my-pr-review-submit`, and it runs only when the user asks. If every comment is Addressed or Answered and nothing new turned up, say the PR looks ready to approve. Do not approve it yourself.
