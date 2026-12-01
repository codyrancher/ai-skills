# How a comment or reply reads on GitHub

Everything posted or drafted under the user's name on GitHub: review findings, replies to a
reviewer, root comments on a PR or issue, "what I tested" notes. Each rule below is a correction
the user typed more than once, so getting it right the first time saves a round trip.

- **One or two sentences.** "Shorten the reply comment... Get it to 1-2 sentences." A list of what
  was tested is short bullets, a few words each: "Create a succinct bullet list of everything that
  was tested, keep each line very short."
- **Say what changed, not where it lives.** No commit SHAs, no "Pushed in `abc1234`", no class or
  selector names, no file-by-file code details: "We don't need commit IDs, class names etc." and
  "Remove some of the code details". A permalink is still how you point at code in a review finding
  (`github-links.md`); the rule is about prose, not links.
- **State how the feedback was addressed; don't agree with it.** No "I agree", "good catch", "you're
  right": "don't say you agree just state how you addressed the feedback."
- **No suggested commands or scripts.** "Remove the suggested command and script, let the reviewer
  derive that." Say what is wrong or what was done; the reader picks their own way to check it.
- **Missing-test comments don't explain what tests are for.** State what behavior is untested and
  stop; don't add that regressions could slip in or break while CI stays green ("For all of the
  comments about tests we don't need to state that there could be regressions without the test").
- **Answering a comment you cannot reply to in its thread:** post a new root comment that quotes the
  text you are answering, then the answer ("Just post a new root comment and quote the text you're
  replying to").
- Video links on a line of their own (`github-video-links.md`), and screenshots outlined on their
  point of interest (`my-browser-screenshot`).

The person keeps these as one stored profile (Settings → Comment style: the sentence limit and each
rule on or off), and the review panel notes each unsent finding and reply that breaks it. Read it with
`curl -s $CLAUDE_HARNESS_API/comment-style` when it matters which rules are on. Check a body before
you post or draft it (the script asks dev-api to check against the profile); `--pr` checks every
pending comment and reply draft in the harness panel at once:

```bash
node /workspace/.claude/skills/my-pr-comment-condense/comment-lint.mjs body.md
node /workspace/.claude/skills/my-pr-comment-condense/comment-lint.mjs --pr <N>
```
