---
name: my-pr-review-design-fidelity
description: The design-fidelity pass of a rancher/dashboard PR review - when the PR, its issue or a comment links a Figma design or attaches a mock, read the frames it points at and compare them with the PR build for a 1:1 implementation, measured rather than eyeballed (layout, spacing, size, type, colour, copy, icons, every state, both themes), and file each difference that is not deliberate. One of my-pr-review's passes; stops in one line when there is no design. Use on its own when asked whether a PR matches its design.
---

The bar is a 1:1 implementation of the design the work points at. A difference found in review costs a comment; found after release, it costs a second PR and a designer's afternoon.

## 0. Is there a design?

Look in the PR body, the issue body, every comment on both, and the criteria file if the criteria pass wrote one:

```bash
PR=<number>
gh pr view $PR -R rancher/dashboard --json body,comments,closingIssuesReferences
gh issue view <N> -R rancher/dashboard --json body,comments
grep -n -i "figma\|mock\|design" /workspace/artifacts/review/acceptance-criteria.md
```

A design is a `figma.com/design/...` or `figma.com/file/...` link, or an image the thread presents as the target: a mock, a wireframe, a designer's annotated screenshot. A screenshot of the bug is not a design. If there is none, say so in one line and stop.

## 1. Read the design

**Figma.** Use the `figma` MCP tools: `get_figma_data` for the structure and values, `download_figma_images` for the frames as images. Read the frames the link points at, from the `node-id` in the URL (`node-id=12-345` is node `12:345`). A link to a whole file needs the frame the comment describes; when you cannot tell which, compare against the closest one and name it.

From the data, write down for each element: size, padding and gap, font family, size, weight and line height, colours (and the style or variable name when the design uses one), border and radius, icon, the exact copy, and every state the design draws (hover, focus, disabled, empty, error, dark).

**An image.** Download it (`curl -sL <url> -o <file>`, or a screenshot in a `--new-tab` when that fails) and Read it. An image has no exact values, so measure against something of known size in it, and say the numbers came from a picture.

**What you cannot see, say.** No `figma` tools in this conversation, a 403 (the key in the Dev extension's Settings may have expired), a frame the key cannot open: write it in your report and in the PR-level comment, and compare only what you could read. A review that describes what the design probably says is worse than one that says it could not be read.

## 2. Capture the implementation in the same state

The PR build is at `https://localhost:8005` (`node /workspace/bin/rancher-login.mjs` first if signed out). Open it in a page of your own at the frame's width, and bring the component into each state the design draws. Take a plain screenshot per state, in light and dark when the design has both.

Measure, do not eyeball. In a `playwright-core` script on a new page (`.claude/rules/browser-control.md`), read `getBoundingClientRect()` and `getComputedStyle()` for each element from step 1: width, height, padding, gap, font size, weight and line height, colour, background, border, radius. For colours, resolve the CSS variable the implementation uses: a design value that is a dashboard theme token is matched by using the token, not by matching its hex.

## 3. Compare

Put each frame beside its capture at the same height and Read the result:

```bash
ffmpeg -y -i design.png -i impl.png -filter_complex '[0]scale=-2:900[a];[1]scale=-2:900[b];[a][b]hstack' side-by-side.png
```

Then go element by element through the list from step 1:

- **Layout and order**: what is where, alignment, wrapping.
- **Size and spacing**: within 1-2px is a match.
- **Type**: family, size, weight, line height, case.
- **Colour**: the right token, in both themes.
- **Copy**: the exact words, capitalisation and punctuation. The design's copy is the spec unless the thread says it is placeholder.
- **Icons and imagery**: the same icon at the same size.
- **States**: every state the design draws exists and looks as drawn.

Not every difference is a defect. One the thread agreed on, a design value the dashboard already has as a token, or a shared component the design approximates is deliberate: leave it out, or mention it once in the PR-level comment if a designer should know.

## 4. File the differences

One pending comment per difference, filed the way `my-pr-review` describes, anchored on the template or style line that produces it. Give the design's value and the implementation's, measured, with the frame's link, and attach the side-by-side for that element:

> The section title renders at 14px/400; the [design](<figma link with node-id>) has 16px/600. Side by side attached.

Read `localComments` and `reviewComments` first and do not repeat a point already made.

## Finish

Report the design compared against (links and frames), what could not be read and why, each state and theme captured, and each difference filed or deliberately left out. One line if there was no design.
