---
name: my-pr-review
description: Review a pull request in rancher/dashboard by leaving short, pending inline comments - a base pass over the diff, then one separate pass per review skill (acceptance criteria and their verification, simplification, unintended consequences, component reuse, test coverage, design fidelity, accessibility), then my-pr-comment-remove-suggestions and my-pr-comment-condense to strip every suggested fix and cut each comment to 1-2 lines, and my-pr-comment-preexisting last to drop anything master already had. Never submits the review (the user submits manually). Use when asked to review a PR, when the project name encodes a PR number, or as the review phase of my-pr-full-review.
---

- The PR number to review corresponds to the issue number in the Rancher instance name (e.g., `pr-16383-rancher` corresponds to PR #16383).
- Use `gh` to fetch the PR diff and details.
- Look at the original issue and note what the intended fix is.
- Review each changed file 
    - For every change look for: 
        - edge cases or possible unintended side-effects.
        - verify the change does what's intended to resolve the issue
        - ensure it addresses the intended fix
    - When appropriate leave inline comments using the GitHub API.
        - Never post nit-level comments. Skip purely stylistic preferences, naming bikesheds, formatting that the linter would catch anyway, and "could also be written as" rewrites that don't change behavior. If the only thing wrong is taste, say nothing. Only leave a comment when there's a real concern: a bug, a correctness issue, a missed edge case, a security or performance problem, an accessibility regression, or guidance that materially changes the design.
        - These inline comments should only be 1 to 2 sentences long. 
        - It should clearly state what problem is.
        - Verify that the stated problem is true.
        - When referring to specific lines (in the same file or elsewhere in the codebase), include a GitHub permalink to those lines rather than describing the location in prose.
        - If a screenshot could better convey the intention behind the comment take a screenshot with the important bits highlighted/notated.
        - When using the GitHub API, omit the `event` field from the review creation request to keep it in PENDING state. Using `"event": "COMMENT"` submits the review immediately.
    - As a part of the review verify each of the PR checklist items to ensure they've been completed as expected.
        - Feel free to use the browser, users, light dark mode etc to verify.
- **Then run the passes** below, each as a pass of its own, and `my-pr-comment-preexisting` after them. The accessibility pass (`my-pr-review-a11y`) is one of them.
- Do NOT submit the review. Only create individual review comments as pending so the user can review and submit themselves.

## The passes

The base review above reads the diff for bugs. Each pass asks the diff one other question, and each is its own skill. Run every one as a **separate pass**: with only that skill's question in mind, through to its own Finish step, before it counts as done. Folded into one read, the questions crowd each other out and a whole category gets skipped.

| # | Pass | Skill | Drives the browser |
|---|---|---|---|
| 1 | Acceptance criteria, from the issue and its comments | `my-pr-review-acceptance-criteria` | no |
| 2 | Does the PR satisfy each criterion; every gap points at the words that ask for it | `my-pr-review-acceptance-verify` | yes |
| 3 | Could it be meaningfully simpler | `my-pr-review-simplify` | no |
| 4 | Unintended consequences beyond the diff | `my-pr-review-side-effects` | yes |
| 5 | A new component where an existing or slightly generalised one would do | `my-pr-review-component-reuse` | no |
| 6 | 1:1 with the mocks or Figma design | `my-pr-review-design-fidelity` | yes |
| 7 | WCAG 2.2 AA | `my-pr-review-a11y` | yes |
| 8 | Mutation-tested unit & E2E coverage and Cypress build check | `my-pr-review-test-coverage` | no |

- **Order.** Pass 1 first, because pass 2 measures against the file it writes. The others depend on nothing.
- **Scope first.** `node /workspace/.claude/skills/my-pr-full-review/review-scope.mjs <N>` says when the diff is only lockfiles, CI or docs; those get the base review and none of the passes (`my-pr-full-review`'s Phase 0 says what each needs).
- **One agent per pass, when you can spawn agents.** Pass 1, then 2 to 8 together (Pass 8 runs its source reverts and mutations in a worktree of its own, never in `/workspace/dashboard`). Each pass runs in a fresh agent that has not seen the other passes' results so its judgment is not anchored. The browser passes drive the page through `bash /workspace/.claude/skills/my-pr-review/browser-lease.sh <pass> -- <command>` and never a lock of their own: on the shared browser each pass gets a context of its own and they run together; with a browser of the workspace's own they take turns. When you are already a subagent, run them yourself, one after another, in the table's order.
- **Under `my-pr-full-review`, the orchestrator spawns the passes and runs `my-pr-comment-remove-suggestions`, `my-pr-comment-condense` and `my-pr-comment-preexisting` itself.** When its prompt says so, do the base review only.
- **A pass with nothing in scope stops in one line** (no component introduced, no design, nothing rendered). That is a result, not a skipped step.
- **Every pass files the way this skill does** (below), and reads `localComments` and `reviewComments` first, so a point another pass or another reviewer already made is not filed twice.

## Last: no suggestions, a line or two, and nothing master already had

When the base review and every pass are done, run `my-pr-comment-remove-suggestions` and then `my-pr-comment-condense` over the pending comments: the first takes every suggested fix out, so each comment says what is wrong and why and leaves the fix to the developer, and the second cuts each one to one or two lines. Then run `my-pr-comment-preexisting`. It checks each pending comment against master and deletes those whose problem is already there, so the review holds only what this PR introduced, and it keeps a record of what it removed. It is always the last thing the review does.



## Where to file the comments

Everything above (what deserves a comment, how long it is, permalinks, never submit) applies in both contexts. Only the filing mechanism differs, so pick the right one before you write anything.

**Harness portal ("Review / Respond" on the Pull Request tab).** You are running inside the project's container, and the priming prompt points you at `$CLAUDE_HARNESS_API/my-work/pr`. File through the harness, not `gh`: comments filed with `gh` bypass the portal's approval panel and the user never gets to vet them.

```bash
# Diff, existing GitHub review comments, and already-filed local comments: fetched once into
# /workspace/artifacts/review/pr-<N>-context.json and shared by every pass; --refresh after filing
node /workspace/.claude/skills/my-pr-review/pr-context.mjs <N> --summary

# One pending comment (line = RIGHT-side line number from the diff)
curl -s -X POST $CLAUDE_HARNESS_API/my-work/pr/<N>/comments \
  -H 'Content-Type: application/json' \
  -d '{"path":"<file path>","line":<line>,"body":"<comment>"}'
```

- Only anchor to lines that appear in the diff. `side` defaults to `RIGHT`; pass `"side":"LEFT"` for a removed line, and `startLine` for a range.
- **Anything that isn't about a specific line is a PR-level comment.** Testing
  notes, what a recording shows, a correction to the issue's repro steps, "here
  is the context for this review" — none of those belong pinned to a line, where
  they read as a change request against code that is fine. Omit the path and
  pass `"level":"pr"`; it becomes the body of the draft review, which is what
  GitHub renders at the top of the PR:

  ```bash
  curl -s -X POST $CLAUDE_HARNESS_API/my-work/pr/<N>/comments \
    -H 'Content-Type: application/json' \
    -d '{"level":"pr",
         "body":"Before this change:\n\n[[attach:issue.webm]]\n\nWith this change:\n\n[[attach:demo.webm]]",
         "attachments":[{"path":"/workspace/artifacts/demo-issue/issue.webm",
                         "caption":"the bug"},
                        {"path":"/workspace/artifacts/demo-changes/demo.webm",
                         "caption":"the fix working"}]}'
  ```

  Before/after recordings always go before first, then after, under exactly
  those two labels and no description (`my-pr-full-review` owns the format).

  File one per review at most — several are joined into a single body, since a
  review has exactly one. Attachments and `[[attach:…]]` markers work the same
  as on an inline comment.
- **A comment can carry evidence.** If you have a screenshot or a recording that
  shows the problem, attach it rather than describing it — the panel plays it
  inline, and the harness uploads it to GitHub when the review is submitted:

  ```bash
  curl -s -X POST $CLAUDE_HARNESS_API/my-work/pr/<N>/comments \
    -H 'Content-Type: application/json' \
    -d '{"path":"<file>","line":<line>,
         "body":"The dropdown closes on the first click.\n\n[[attach:dropdown.webm]]",
         "attachments":[{"path":"/workspace/artifacts/review/dropdown.webm",
                         "caption":"closes on the first click"}]}'
  ```

  `[[attach:<filename>]]` marks where it goes in the body; without a marker the
  file lands at the end. A video's marker goes on a line of its own with a blank
  line on both sides, or GitHub shows its URL as a plain link instead of a
  player (`.claude/rules/github-video-links.md`). Never upload it to GitHub yourself — nothing should be
  public before the human submits the review.
- Read `reviewComments` from the GET first and do not repeat a point someone already raised.
- Stop after filing. The user approves each comment in the panel, and the portal's "Create draft review" button is what pushes them to GitHub as a PENDING review. Never call `/submit` yourself. Submitting is a separate act the user asks for in so many words, and `my-pr-review-submit` is the skill for it.
- Finish with a short summary of what you filed and why: one line per pass, including the passes that had nothing in scope, and what `my-pr-comment-preexisting` removed.

**Inside a project container (`*-pr-<N>` project, auto-review, or a direct ask).** No portal panel exists, so use `gh` and the GitHub API exactly as described above, leaving the review PENDING.
