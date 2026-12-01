# GitHub Video Links

GitHub turns a recording into a player only when its URL is a paragraph of its own. After a colon, in the middle of a sentence, in a list item or a table cell, or wrapped in link or image syntax, it shows as a plain link the reader has to click away to, and most will not.

So the last pass over anything you post to GitHub (a PR body, an issue or PR comment, a review comment, a review's summary, a reply in a thread, a summary of your work) is this: **every video link on a line of its own, with a blank line above it and a blank line below it.** The words that introduce it end on the line before.

```markdown
Before this change:

https://github.com/user-attachments/assets/<before-id>

With this change:

https://github.com/user-attachments/assets/<after-id>
```

and never `Before this change: https://github.com/user-attachments/assets/<before-id>`.

A video link is any of:

- a bare `https://github.com/user-attachments/assets/<id>` URL. A screenshot is markdown image syntax, `![name](...)`, and stays where it is.
- any URL ending in `.webm`, `.mp4` or `.mov`.
- an `[[attach:<name>.webm]]` marker in a pending review comment. It becomes the bare URL at submit time in exactly the place the marker sits, so a marker at the end of a sentence posts a dead link. Write it on its own line when you file the comment.

Run the pass on the body file before `gh pr create --body-file`, `gh pr edit --body-file`, `gh pr comment --body-file`, `gh issue comment --body-file`, a `gh api` call that takes the body from a file, or a harness `PUT` of a review comment:

```bash
perl -0pi -e 's{\s*(?<![(\[<"=/])(\[\[attach:[^\]\n]+\.(?:webm|mp4|mov)\]\]|https://github\.com/user-attachments/assets/[0-9a-f-]+|https?://[^\s)\]]+\.(?:webm|mp4|mov))(?![)\]"])[.,;]?\s*}{\n\n$1\n\n}g; s{\A\n+}{}; s{\n*\z}{\n}' body.md
```

It only touches the whitespace around each video link, so screenshots, links in link syntax, code blocks and hard line breaks come through unchanged. `my-pr-review-submit`'s `review-submit.mjs` runs the same pass on every review it posts. The review panel's own Submit does not, which is why a comment is filed with the marker already on its own line.

Read the body back after posting (`gh pr view --json body`, `gh api .../comments`) and check that each video URL has a blank line on both sides.
