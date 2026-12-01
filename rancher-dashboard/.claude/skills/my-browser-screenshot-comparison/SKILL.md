---
name: my-browser-screenshot-comparison
description: Take a side-by-side comparison screenshot showing BEFORE (master) vs AFTER (current branch) of a page, with labeled headers, URLs, and red highlight rectangles around changed elements. Works with the workspace's one dev server by capturing each side in its own run with the build cycled in between (--url with --side), or with two deployments (--before-url/--after-url). Use for every before/after still, in a fix, a PR or a review, and whenever the user wants to visually compare UI changes between branches. Never assemble a before/after image by hand.
---

Generate a side-by-side comparison screenshot of the same page before and after a change (typically master vs the current fix branch) with labeled panels, URL display, and red highlight rectangles around changed elements.

**Every before/after still goes through this script.** Do not stitch one together from video frames, ImageMagick or ffmpeg, and do not present two loose screenshots as a pair. The header bars, the divider and the red outlines are the visual language every PR and review here uses, and a hand-made image without them gets sent back to be redone.

## When to use

- A fix, a PR or a review needs a still of what changed: `my-fix-demonstrate` when a video is the wrong medium, and any time a still sits beside the videos.
- The user says things like "make a comparison screenshot", "compare the before and after", "show the diff between master and my branch", "screenshot the changes".

## One dev server (the usual case)

A workspace has one dev server, so there is one build to look at, never two side by side. Capture each side in its own run and cycle the build under the page in between. `--side` captures one panel and keeps it beside the output; the comparison is written when the other side arrives.

```bash
CMP=/workspace/.claude/skills/my-browser-screenshot-comparison/my-browser-screenshot-comparison.mjs
SHOT=(--url "<dev server url>/c/local/explorer/configmap" \
      --wait-for ".sortable-table" \
      --scroll-to ".some-changed-element" \
      --highlight ".some-changed-element" \
      --output /workspace/screenshots/comparison-issue-<N>.png)

# 1. The tree has the fix: capture AFTER, then Read the preview it prints.
node $CMP --side after "${SHOT[@]}"

# 2. Put the base build under the page (see below), wait for the rebuild, capture BEFORE.
node $CMP --side before "${SHOT[@]}"

# 3. Put the fix back.
```

Step 2 depends on whether the fix is committed yet. Either way, touch only the source files the fix changes, and prove the fix is back before you move on:

```bash
cd /workspace/dashboard

# Not committed yet (my-issue-fix records its evidence before the commit): park it.
git stash push -- <source files the fix touches>
#   ... capture --side before ...
git stash pop && git stash list        # your stash is gone from the list, and git diff shows the fix again

# Already committed (a PR branch): swap those files for master's.
git checkout upstream/master -- <source files the fix touches>
#   ... capture --side before ...
git checkout HEAD -- <the same files> && git status -s        # empty means restored
```

Never `git checkout upstream/master -- <files>` over an uncommitted fix: it replaces the files and the fix is gone.

Wait for the dev server to finish rebuilding before the second capture (`dev-server logs` shows a new `Build finished` or `Compiled successfully` line after your change). Then check the BEFORE panel in the result really shows the bug. A before panel that looks like the after panel means the rebuild had not landed, not that there is nothing to see.

Both runs take the same flags, which is what keeps the two panels comparable: same URL, same scroll position, same outlines. Each side remembers its own label, so the defaults are right as long as the branch is checked out: `master` on the left, the current branch on the right.

## Two deployments

When master and the branch really are served from two places, give both URLs and the script captures both panels in one run. Set them via environment variables in `.env` or your shell profile, or pass them as CLI flags.

| Variable | Purpose | Default |
|---|---|---|
| `COMPARISON_BEFORE_URL` | Base URL for the master deployment | (none) |
| `COMPARISON_AFTER_URL` | Base URL for the dev branch deployment | (none) |
| `COMPARISON_BEFORE_LABEL` | Label for the left panel | `master` |
| `COMPARISON_AFTER_LABEL` | Label for the right panel | current git branch |

When the env vars are set, use `--path` to append the same page path to both base URLs:

```bash
node /workspace/.claude/skills/my-browser-screenshot-comparison/my-browser-screenshot-comparison.mjs \
  --path /dashboard/c/local/explorer/configmap \
  --highlight ".some-changed-element" \
  --output /workspace/screenshots/comparison.png
```

Or with flags only:

```bash
node /workspace/.claude/skills/my-browser-screenshot-comparison/my-browser-screenshot-comparison.mjs \
  --before-url https://rancher-master.example.com/dashboard/c/local/explorer/configmap \
  --after-url  https://rancher-dev.example.com/dashboard/c/local/explorer/configmap \
  --before-label "master" \
  --after-label "issue-16755 branch" \
  --highlight ".some-changed-element" \
  --highlight "table.sortable-table" \
  --output /workspace/screenshots/comparison.png
```

The workspace's own Rancher is not a "before" deployment for a fix: it serves a released dashboard, not master, so what differs between the panels would be the release, not your change.

`rancher-master` is a "before" deployment: master already built (`tools url rancher-master`, or `curl -s "$CLAUDE_HARNESS_API/rancher-master" | jq -r .url`). It fronts a different Rancher than your dev server, though, so use it only for a page whose content does not depend on that Rancher's data - a form, an empty state, a settings page. Where the two panels would show different clusters or resources, the file swap above is the comparison that isolates your change.

## CLI flags

Flags override environment variables when both are set.

| Flag | Purpose |
|---|---|
| `--url URL` | One URL for both panels: the single dev server. Needs `--side` |
| `--side before\|after` | Capture only this panel in this run. The comparison is written once both sides exist for the same `--output` |
| `--before-url URL` | Full URL for the left (before) panel |
| `--after-url URL` | Full URL for the right (after) panel |
| `--path PATH` | Page path appended to both base URLs from env vars |
| `--before-label TEXT` | Label shown in the header (default: env or `master`) |
| `--after-label TEXT` | Label shown in the header (default: env or current git branch) |
| `--highlight SELECTOR` | CSS selector of element(s) to wrap with a red outline (repeatable, at least one) |
| `--wait-for SELECTOR` | Wait for this element to appear instead of `networkidle` (use for dev servers) |
| `--scroll-to SELECTOR` | Centre this element in the viewport before capturing. It has to exist in both builds |
| `--settle MS` | Extra wait once the page is ready, for layout that moves when late data arrives |
| `--output PATH` | Output file path (default: `/workspace/screenshots/comparison.png`) |

## Output format

The script produces a single PNG image:
- Two panels side by side, each 1280x720
- A 52px header bar above each panel showing the label and page URL
- A 4px vertical divider between panels
- Red outline rectangles (2px border, 4px padding) around any highlighted elements
- Total image size: 2564 x 772 pixels

With `--side`, the first run writes only a one-panel preview (a hidden file beside the output, whose path it prints) and the second run writes the comparison and removes the preview.

## Prerequisites

The browser (Playwright CDP endpoint) and the target pages must be reachable and signed in before running. If your environment uses sidecars or separate containers for the browser or the target apps, make sure they are started and responding first.

**Dev servers:** Webpack/Vite dev servers keep WebSocket connections open for HMR, so `networkidle` never resolves. Pass `--wait-for` with a CSS selector of an element that signals the page is ready (e.g., `.sortable-table`, `.dashboard-content`). The script will use `domcontentloaded` + wait for that element instead.

## Workflow

1. **Find the CSS selectors for the changed elements.** This is the most important step. The red highlight rectangles are what make the comparison useful - without them the viewer has to hunt for what changed. Review the code diff to understand which DOM elements were affected by the change. Then inspect the page (via `browser.mjs eval`, a Playwright script, or the DOM) to find stable CSS selectors for those elements. Every comparison MUST include at least one `--highlight` selector, and the script refuses to run without one.

2. **Capture the first side and look at it.** With one dev server that is `--side after`, while the tree still has the fix. Open the preview with `Read` before you cycle the build: the outline has to be on the right element and the element has to be in frame. A wrong selector found now costs one run; found after the second capture it costs the whole build cycle again.

3. **Capture the other side with the same flags.** Pass one `--highlight SELECTOR` flag per element that was affected by the change. If either side is a dev server (webpack/Vite), also pass `--wait-for SELECTOR`, otherwise the script will hang waiting for `networkidle` which never resolves on dev servers.

4. **Verify the result.** Open the output with `Read` to confirm the before panel shows the problem, the after panel shows it gone, and the red outlines are visible around the changed elements in both. Read the script's warnings too: it says when a selector matched nothing or an outline fell outside a panel, and it writes nothing at all when no outline is visible in either panel. Adjust and re-run rather than shipping an image that needs explaining.

## Getting the framing right

- **The element is below the fold.** Each panel is the 1280x720 viewport, so anything further down is not in the picture and its outline is dropped with a warning. Pass `--scroll-to SELECTOR`: it centres that element, the same way on both sides. Scroll to something both builds render (the field or the row, not an element the fix adds).
- **The layout moves after the page is ready.** Forms that fill in from late requests reflow once the data lands, and a capture taken in between gives two panels that differ for reasons that are not the fix. Wait for an element that only exists once the data is in, or add `--settle 5000`.
- **Dev server routes have no `/dashboard` prefix.** `<dev server url>/c/local/...` is the page; `<dev server url>/dashboard/c/local/...` is the 404 page, and two matching 404 pages make a clean-looking, useless comparison.
- **State that lives in the URL goes in the URL.** A tab's `#fragment`, `?mode=edit`, a resource id. The script loads the page and scrolls; it does not click, so a state only a click reaches (an open dropdown, a modal) is one it cannot frame. Say so and let the videos carry that state, rather than faking the pair by hand.

## Highlight selectors (required)

Every comparison screenshot MUST include `--highlight` flags. A comparison without highlights does not clearly communicate what changed.

The `--highlight` flag accepts any CSS selector. It resolves all matching elements on both pages independently, so:
- If an element exists on both pages, both get a red outline
- If an element only exists on one page (e.g., a new feature), only that side shows the highlight, and the script warns that the other panel has nothing outlined
- Multiple `--highlight` flags can target different elements

### How to find the right selectors

1. Look at the code diff to understand which components or DOM elements changed.
2. Inspect the live page to find a selector that targets the affected element. Use `browser.mjs eval "document.querySelector('.my-selector')?.getBoundingClientRect()"` to verify a selector matches and where it sits.
3. Prefer IDs, data-testid attributes, or structural selectors (`.sortable-table tbody tr:nth-child(3)`) over fragile class names.
4. Outline the one thing the reader should look at. A selector that matches a whole table draws a box around the whole table.

## Tips

- The viewport is fixed at 1280x720.
- Screenshots are saved under `/workspace/screenshots/` by default. Use these in PRs via the `my-pr-create` skill's media upload flow. Name the file for what it shows (`comparison-issue-<N>.png`): the two sides of a `--side` capture find each other by `--output`.
