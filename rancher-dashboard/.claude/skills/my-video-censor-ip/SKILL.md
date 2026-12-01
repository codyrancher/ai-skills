---
name: my-video-censor-ip
description: Black out IP addresses (and other sensitive strings) in screen recordings before publishing them to GitHub PRs, frame by frame with one tight box per value, never a static bar over a whole column or region. Two paths — pure ffmpeg `drawbox` for values that sit still (the URL bar, a form field), or a Node+sharp per-frame scanner (censor-column.mjs anchors on a table's column header) when values move, scroll or are too many to enumerate. Use whenever a recorded Rancher video shows the dev IP in the URL bar, form fields, or summary/review screens — anywhere `192.168.x.x`, `10.x.x.x`, or `172.16.x.x` is visible.
---

The IP that leaks into Rancher recordings is the dev host's RFC1918 address — it shows up in the URL bar, in any "API host" / "Server URL" / "Callback URL" form field the user typed it into, in summary/review screens that echo back the config, and inline in things like SAML metadata XML or kubeconfigs. **Censor before publishing.** None of these IPs are useful to a reviewer and they leak the recorder's lan topology.

## Box each value, in each frame

Go frame by frame and black out each individual value, with a box sized to that value's text in that frame. **Never draw one large static bar over a whole column, table or screen region for a time window**, even when it is quicker. Two reasons:

- **Coverage.** A static bar is placed from a few sampled frames. Layout shifts, scrolling, a row that appears late and the transition frames at either end of its window all put a value outside it, and one uncovered frame is a leak.
- **The reviewer's experience.** A bar across a column blanks the neighbouring text and reads as a chunk of the page missing. Small boxes over just the values show that only the IPs were removed, and the rest of the page stays legible.

A static `drawbox` is only right for a value that really does sit at one rect for its whole window, like the URL bar or a form field that doesn't move. Keep it tight to that one value.

## Quick decision

| Situation | Use |
|-----------|-----|
| 1-6 IP occurrences that each sit still while visible (URL bar, a form field) | **Path A — ffmpeg drawbox**, one tight box per value, time-windowed if needed |
| IPs in a table column (a pod or node list's IP column), including when it scrolls or rows arrive mid-video | **Path B — `censor-column.mjs`**, anchored on the column header |
| Many occurrences across views, or the value moves between views | **Path B — Node + sharp scanner**, per-frame |

Don't reach for OCR. **Tesseract isn't installed in the harness and won't `apt-get install` cleanly. Python's PIL/Pillow isn't either, and `pip`/`ensurepip` is missing.** Use ffmpeg directly or Node with `sharp` — both are already on the path.

## Toolchain probe (do once)

```bash
which ffmpeg ffprobe   # must succeed — both are baked into the project image
ffprobe -v quiet -select_streams v:0 -show_entries stream=width,height,r_frame_rate,duration \
  -of default=nokey=1:noprint_wrappers=1 <input>.mp4
```

For the scanner path, install `sharp` **in the same command as the `playwright-core` already there**:

```bash
cd /workspace && npm install --no-save --silent sharp \
  playwright-core@$(node -p "require('/workspace/node_modules/playwright-core/package.json').version")
```

`npm install --no-save sharp` on its own prunes every other package that isn't in `package.json`, and `playwright-core` is one of them. That breaks `browser.mjs` and every recording script until it is reinstalled, and after the prune nothing records which version it was.

## The URL

`browser.mjs record` / `record-script` draw the URL in a 28px strip **below** the page, not over it: a 1280x720 viewport comes out as a 1280x748 video, the page in rows 0-719 and the URL in rows 720-747. The page's own content is never covered, so nothing in it has to be censored around a bar. If the URL shows an IP, it sits at one rect inside that strip for each navigation: box just the address with Path A, windowed to each URL change.

Older recordings (and `record-template.mjs`, which still injects an in-page bar) have the URL overlaid on the bottom 28px of the page instead. Find its rect once per video size by extracting a frame and looking.

## Path A — ffmpeg `drawbox`, time-windowed

When you can hand-enumerate the redaction rects, one ffmpeg pass does everything. Each `drawbox` is a black box drawn over the named rect; the `enable=` expression scopes it to a time window so a single command covers form view → submit → summary view where the IP moves to a different rect.

```bash
ffmpeg -y -i input.mp4 -vf "\
drawbox=x=265:y=4:w=100:h=22:color=black:t=fill,\
drawbox=x=858:y=557:w=98:h=18:color=black:t=fill:enable='lte(t,7.5)',\
drawbox=x=1033:y=744:w=70:h=18:color=black:t=fill:enable='lte(t,7.5)',\
drawbox=x=506:y=376:w=96:h=18:color=black:t=fill:enable='gte(t,7.0)'\
" -c:v libx264 -preset medium -crf 18 -pix_fmt yuv420p input-censored.mp4
```

- The first `drawbox` (no `enable=`) is an address that stays at one rect for the whole video.
- The next three are the form-field IPs that disappear after submission at ~t=7.5s.
- The last one is the summary-view IP that only appears after t=7.0s.
- `-pix_fmt yuv420p` is mandatory — without it Safari/QuickTime can't play the output.
- `-crf 18` keeps quality close to the source; raise to 23 if file size matters.

### Finding the coordinates

1. Extract one frame per second so you can scrub through what's visible:

   ```bash
   mkdir -p /tmp/frames && \
   ffmpeg -y -i input.mp4 -vf "fps=1" /tmp/frames/frame_%03d.png
   ```

2. Open the frames in VSCode or the harness Browser tab. Eyeball the rect around each IP. Tight crops to verify:

   ```bash
   ffmpeg -y -i input.mp4 -ss 7 -vf "crop=100:22:858:557" \
     -frames:v 1 -update 1 /tmp/probe.png
   ```

   Use `-update 1` when writing a single image to a non-numbered filename, or ffmpeg warns.

3. Add 4-6px of padding to your rect so anti-aliased edges don't peek out.

## Path B — Node + sharp, per frame

### A table column: `censor-column.mjs`

For values in a table column (a pod list's IP column, a node list's addresses), use the script beside this skill. In each frame it template-matches the column header, which tells it that the frame shows the list and where the list sits after any scroll. It then finds each text run beneath the header and boxes just that value, sized to its text in that frame. Frames without the header pass through untouched, so no time window is needed.

```bash
# 1. Pick a frame showing the header and crop just its text tightly (here "IP").
ffmpeg -y -i in.webm -vf "select=eq(n\,199)" -frames:v 1 -update 1 /tmp/f200.png
ffmpeg -y -i in.webm -vf "select=eq(n\,199),crop=32:22:950:210" -frames:v 1 -update 1 /tmp/anchor.png

# 2. Censor. --anchor is <frame (1-based)>,<x>,<y>,<w>,<h> of that crop.
node /workspace/.claude/skills/my-video-censor-ip/censor-column.mjs in.webm out.mp4 \
  --anchor 200,950,210,32,22 --debug
```

`--debug` prints each list frame's header match and its boxes, and keeps the extracted frames next to the output in `.censor-<name>/` for inspection. The summary line reports the first and last list frames, and those two boundaries are what to check first. `--band` widens how far right of the header a value can run (default 110px), `--search x0,x1,y0,y1` narrows where the header is looked for, and `--stop-y` keeps boxes off the URL (default: frame height minus 28, the top of the URL strip, or of the in-page bar in an older recording). An `.mp4` output is H.264 yuv420p, anything else VP9. The URL bar IP is still Path A's job.

A frame inside a run of header matches can still miss the header, most often because the cursor dot is parked on it, and without help those frames go out with the values unboxed. The script fills such a gap from the nearest match when there is a match on both sides within 8 frames (`--debug` marks those `filled`); gaps at either end of a run are left alone, since that is the page changing.

**One anchor covers one layout of the table.** Column widths move by a few pixels when the page reloads or the row count changes, and a header that is 6px to the left no longer matches the crop, so every frame of that layout goes out unboxed while the run still exits 0. Compare the summary line's list-frame range with where the table is actually on screen. For each stretch it missed, run the script again on the previous pass's output with an anchor cropped from a frame in that stretch (frame numbers do not change between passes).

**Prove the coverage, don't eyeball it.** A contact sheet of 300 frames is too small to see one leak. Measure instead: in every frame `--debug` logged a header for, count the pixels in the column under the header that are as bright as the value text (grey > 150 on the dark theme; reverse it for light). Run it on the input first, where every list frame should count in the hundreds, which proves the check can see an IP, then on the output, where every frame must count 0:

```bash
node -e '
const sharp = require("sharp"), fs = require("fs");
const [dir, log] = process.argv.slice(1);
(async () => {
  let worst = 0;
  for (const l of fs.readFileSync(log, "utf8").split("\n")) {
    const m = l.match(/^(\d+) header@(\d+),(\d+)/); if (!m) continue;
    const [n, hx, hy] = m.slice(1).map(Number);
    const { data, info } = await sharp(`${dir}/f_${String(n).padStart(5, "0")}.png`).greyscale().raw().toBuffer({ resolveWithObject: true });
    let bright = 0;
    for (let y = hy + 26; y < info.height - 28; y++) for (let x = hx - 6; x < hx + 78; x++) if (data[y * info.width + x] > 150) bright++;
    worst = Math.max(worst, bright);
  }
  console.log("max bright pixels in the column:", worst);
})();' out/.censor-out.webm/out out.log     # then again with .../in
```

### Values that move between views: a pixel-contrast scanner

When IPs appear in many places that aren't one table column, hand-enumerating gets tedious and you'll miss frames. The scanner walks every frame, finds text rows in a given band, and composites black RGBA patches over them. Size each box to the text it found rather than to the band's full width: the sketch below uses `band.w` for simplicity, and a wide band then turns back into the column-wide bar this skill forbids. `censor-column.mjs`'s `cellExtent` shows how to measure a value's own horizontal extent.

Sketch (drop into `/workspace/censor.mjs` and tune the per-video config block):

```js
import sharp from 'sharp'
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'

// Hand-tune per video. Each entry: {x, w, yStart, yEnd, ncc?} — x/w is the
// column band the IP lives in, yStart/yEnd narrows the y search range,
// ncc (optional) is a column-signature for verifying ambiguous text rows.
const CONFIG = {
  'github.mp4': {
    bands: [
      { x: 580, w: 100, yStart: 380, yEnd: 720 },  // Homepage URL
      { x: 650, w: 100, yStart: 380, yEnd: 720 },  // Callback URL
    ],
  },
  // ...add per-video entries as needed
}
const URL_BAR = { x: 265, y: 5, w: 105, h: 22 }  // always

const MIN_CONTRAST = 45   // max-min greyscale across a row to count as text
const MIN_ROWS = 6        // text run-length floor
const MAX_ROWS = 18       // text run-length ceiling (avoid headers)
const PAD_Y = 5
const DEDUPE_X = 30
const DEDUPE_Y = 15

function findTextBands(buf, fw, fh, x0, w, yStart, yEnd) {
  const bands = []
  let runStart = -1
  for (let y = yStart; y < yEnd; y++) {
    let min = 255, max = 0
    for (let x = x0; x < x0 + w; x++) {
      const v = buf[y * fw + x]
      if (v < min) min = v
      if (v > max) max = v
    }
    const isText = (max - min) >= MIN_CONTRAST
    if (isText && runStart < 0) runStart = y
    if ((!isText || y === yEnd - 1) && runStart >= 0) {
      const h = y - runStart
      if (h >= MIN_ROWS && h <= MAX_ROWS) bands.push({ y: runStart, h })
      runStart = -1
    }
  }
  return bands
}

function rgbaBlackBuffer(w, h) {
  // CORRECT way to build an opaque-black RGBA buffer for sharp.composite().
  // Buffer.alloc(...).fill(255, 3, 4) does NOT work — alpha must be set per pixel.
  const buf = Buffer.alloc(w * h * 4)
  for (let p = 0; p < w * h; p++) buf[p * 4 + 3] = 255
  return buf
}

async function censorFrame(framePath, cfg) {
  const img = sharp(framePath)
  const { width: fw, height: fh } = await img.metadata()
  const grey = await img.clone().greyscale().raw().toBuffer()

  const boxes = [{ ...URL_BAR }]
  for (const band of cfg.bands) {
    for (const b of findTextBands(grey, fw, fh, band.x, band.w, band.yStart, band.yEnd)) {
      const box = {
        x: band.x,
        y: Math.max(0, b.y - PAD_Y),
        w: Math.min(band.w, fw - band.x),
        h: Math.min(b.h + PAD_Y * 2, fh - (b.y - PAD_Y)),
      }
      if (!boxes.some(p => Math.abs(p.x - box.x) < DEDUPE_X && Math.abs(p.y - box.y) < DEDUPE_Y)) {
        boxes.push(box)
      }
    }
  }
  const composites = boxes.map(b => ({
    input: rgbaBlackBuffer(b.w, b.h),
    raw: { width: b.w, height: b.h, channels: 4 },
    top: b.y, left: b.x,
  }))
  await sharp(framePath).composite(composites).toFile(framePath + '.out.png')
  await fs.rename(framePath + '.out.png', framePath)
}

function sh(cmd, args) {
  return new Promise((res, rej) => {
    const p = spawn(cmd, args, { stdio: 'inherit' })
    p.on('exit', c => c === 0 ? res() : rej(new Error(`${cmd} exit ${c}`)))
  })
}

for (const input of process.argv.slice(2)) {
  const name = path.basename(input)
  const cfg = CONFIG[name]
  if (!cfg) { console.error(`no CONFIG entry for ${name}`); continue }
  const dir = `/tmp/${name}.frames`
  await fs.rm(dir, { recursive: true, force: true })
  await fs.mkdir(dir, { recursive: true })
  await sh('ffmpeg', ['-y', '-i', input, `${dir}/frame_%04d.png`])
  const frames = (await fs.readdir(dir)).filter(f => f.endsWith('.png')).sort()
  for (const f of frames) await censorFrame(path.join(dir, f), cfg)
  // get source fps
  const { stdout } = await new Promise((res, rej) => {
    const p = spawn('ffprobe', ['-v','quiet','-select_streams','v:0','-show_entries','stream=r_frame_rate','-of','default=nokey=1:noprint_wrappers=1', input])
    let buf = ''
    p.stdout.on('data', d => buf += d)
    p.on('exit', c => c === 0 ? res({ stdout: buf.trim() }) : rej(new Error('ffprobe failed')))
  })
  const [num, den] = stdout.split('/').map(Number)
  const fps = num / (den || 1)
  const out = input.replace(/\.mp4$/, '-censored.mp4')
  await sh('ffmpeg', ['-y','-framerate', String(fps), '-i', `${dir}/frame_%04d.png`,
    '-c:v','libx264','-preset','medium','-crf','18','-pix_fmt','yuv420p', out])
  console.log(`saved ${out}`)
}
```

Run with:

```bash
node /workspace/censor.mjs /workspace/videos/github.mp4 /workspace/videos/saml.mp4
```

### When band-detection over-triggers

Summary/review screens often have sibling text on the same row (labels like `Issuer:` next to the IP value). The contrast scanner accepts both rows. Add an `ncc` reference signature to the config entry and verify each accepted band:

```js
// in CONFIG entry
ncc: { refFrame: 200, x: 480, y: 376, w: 96, h: 18, threshold: 0.6 }
```

Capture the reference column-signature from a known-good frame and skip any candidate whose normalized cross-correlation against it is below `threshold`. Saves you from needing more heuristics; copies the agent's approach for the OIDC summary view.

## Verification

After producing `*-censored.mp4`, re-extract frames at fps=1 and visually scan:

```bash
mkdir -p /tmp/verify && \
ffmpeg -y -i input-censored.mp4 -vf "fps=1" /tmp/verify/frame_%03d.png && \
ls /tmp/verify
```

Open the frames and confirm every IP is covered, and that each box covers one value and not its neighbours. fps=1 skips most frames, so also extract every frame around each point where detection switches on or off (`censor-column.mjs` prints them) and check those one by one. Check edge frames (first second, last second, the moment between form view and summary view) — these are where redactions most often slip.

## Output settings reference

| Flag | Why |
|------|-----|
| `-c:v libx264` | GitHub PR uploads accept H.264 in MP4; widely playable |
| `-preset medium` | Balanced encode speed vs size |
| `-crf 18` | Visually transparent on UI footage; lower = larger file |
| `-pix_fmt yuv420p` | Required for Safari/QuickTime playback |
| `-framerate <src_fps>` | Always match source; otherwise playback speed drifts |

## Gotchas

- **Tesseract / Pillow / pip are not available.** Stick to ffmpeg + node-sharp.
- **`Buffer.alloc(n).fill(255, 3, 4)` does NOT produce a valid opaque-black RGBA buffer.** Use the per-pixel loop shown above.
- **Clip box width/height to image bounds** before passing to `sharp.composite()` — it throws on out-of-range rects.
- **`-pix_fmt yuv420p` is not optional** for shareable output.
- **`-update 1` is required** when writing a single image to a non-numbered filename in ffmpeg.
- **`npm install --no-save sharp` alone uninstalls `playwright-core`.** Install both in one command (Toolchain probe above).
- **One static bar over a column is not a shortcut.** It misses shifted and transition frames and blanks text the reviewer needed. Box each value per frame.
- **The pixel count only covers frames the script matched.** A frame with no header match is not in the `--debug` log, so the count says nothing about it. Tile a crop of the column from every frame outside the matched ranges (every few frames, frame number drawn on each tile) and look for values there too.
- **IP coordinates shift between views** of the same flow (form vs summary). Treat each view as its own band in the config; don't reuse one band entry across views.
- **Don't redact the `localhost` URL** — only the bare IPs. localhost is meaningful to reviewers ("this happens on the dev server too").
