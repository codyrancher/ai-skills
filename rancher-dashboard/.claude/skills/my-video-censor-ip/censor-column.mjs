// Frame-by-frame redaction of one table column in a recording.
// Finds the column header in each frame by template matching, then boxes each
// individual value beneath it, sized to that frame's text. Frames without the
// header are left untouched, so it follows the table through scrolls and view
// changes without a time window.
//
//   node censor-column.mjs <in> <out> --anchor <frame>,<x>,<y>,<w>,<h>
//        [--search <x0>,<x1>,<y0>,<y1>] [--band <px>] [--stop-y <px>] [--debug]
//
// --anchor   a tight crop of the column header's text in one frame (1-based frame number)
// --search   where to look for the header in every frame (default: anchor x +/-100, y 0..stop-y)
// --band     how far right of the header's left edge a value can extend (default 110)
// --stop-y   rows at or below this are never boxed (default: frame height - 28, the top of
//            browser.mjs's URL strip, or of the in-page URL bar in older recordings)
// Output codec follows the extension: .mp4 is H.264 yuv420p, anything else VP9.
import sharp from 'sharp';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const [input, output] = argv.filter((a, i) => !a.startsWith('--') && !argv[i - 1]?.match(/^--(anchor|search|band|stop-y)$/));
const opt = (name) => {
  const i = argv.indexOf(`--${ name }`);

  return i < 0 ? undefined : argv[i + 1];
};
const nums = (v) => v.split(',').map(Number);
const DEBUG = argv.includes('--debug');

if (!input || !output || !opt('anchor')) {
  console.error('usage: node censor-column.mjs <in> <out> --anchor <frame>,<x>,<y>,<w>,<h> [--search x0,x1,y0,y1] [--band px] [--stop-y px] [--debug]');
  process.exit(2);
}
const work = path.join(path.dirname(output), `.censor-${ path.basename(output) }`);
const [aFrame, aX, aY, aW, aH] = nums(opt('anchor'));
const TPL = { frame: aFrame, x: aX, y: aY, w: aW, h: aH };
const BAND = Number(opt('band') ?? 110);
const MATCH_MAX = 14; // mean abs grey difference per pixel for a header hit
const CONTRAST = 45;
const PAD = 4;

fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(`${ work }/in`, { recursive: true });
fs.mkdirSync(`${ work }/out`, { recursive: true });
execFileSync('ffmpeg', ['-loglevel', 'error', '-i', input, `${ work }/in/f_%05d.png`]);
const fps = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=r_frame_rate', '-of', 'csv=p=0', input]).toString().trim();
const files = fs.readdirSync(`${ work }/in`).sort();
const frameH = Number(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=height', '-of', 'csv=p=0', input]).toString().trim());
const URL_BAR_Y = Number(opt('stop-y') ?? frameH - 28);
const [sx0, sx1, sy0, sy1] = opt('search') ? nums(opt('search')) : [Math.max(0, aX - 100), aX + 100, 0, URL_BAR_Y - aH];
const SEARCH = { x0: sx0, x1: sx1, y0: sy0, y1: sy1 };

async function grey(file) {
  const { data, info } = await sharp(file).greyscale().raw().toBuffer({ resolveWithObject: true });

  return { data, w: info.width, h: info.height };
}

const ref = await grey(`${ work }/in/${ files[TPL.frame - 1] }`);
const tpl = new Float64Array(TPL.w * TPL.h);

for (let y = 0; y < TPL.h; y++) {
  for (let x = 0; x < TPL.w; x++) {
    tpl[y * TPL.w + x] = ref.data[(TPL.y + y) * ref.w + TPL.x + x];
  }
}

function sad(img, ox, oy, limit) {
  let s = 0;

  for (let y = 0; y < TPL.h; y++) {
    const row = (oy + y) * img.w + ox;

    for (let x = 0; x < TPL.w; x++) {
      s += Math.abs(img.data[row + x] - tpl[y * TPL.w + x]);
    }
    if (s > limit) {
      return Infinity;
    }
  }

  return s;
}

function findHeader(img) {
  const limit = MATCH_MAX * TPL.w * TPL.h;
  let best = { s: Infinity };

  for (let y = SEARCH.y0; y < SEARCH.y1; y++) {
    for (let x = SEARCH.x0; x < SEARCH.x1; x++) {
      const s = sad(img, x, y, Math.min(limit, best.s));

      if (s < best.s) {
        best = { s, x, y };
      }
    }
  }
  if (best.s === Infinity) {
    return null;
  }
  for (let y = best.y - 1; y <= best.y + 1; y++) {
    for (let x = best.x - 1; x <= best.x + 1; x++) {
      const s = sad(img, x, y, best.s);

      if (s < best.s) {
        best = { s, x, y };
      }
    }
  }

  return best;
}

// Rows below the header whose band holds text, grouped into runs (one run per cell).
function textRuns(img, x0, x1, y0, y1) {
  const runs = [];
  let start = -1;
  let gap = 0;

  for (let y = y0; y < y1; y++) {
    let min = 255;
    let max = 0;

    for (let x = x0; x < x1; x++) {
      const v = img.data[y * img.w + x];

      min = Math.min(min, v);
      max = Math.max(max, v);
    }
    const text = max - min >= CONTRAST;

    if (text) {
      if (start < 0) {
        start = y;
      }
      gap = 0;
    } else if (start >= 0 && ++gap > 3) {
      runs.push({ y0: start, y1: y - gap + 1 });
      start = -1;
      gap = 0;
    }
  }
  if (start >= 0) {
    runs.push({ y0: start, y1: y1 });
  }

  return runs;
}

// Horizontal extent of the text cluster that starts at the column's left edge.
function cellExtent(img, run, x0, x1, left) {
  const cols = [];

  for (let x = x0; x < x1; x++) {
    let min = 255;
    let max = 0;

    for (let y = run.y0; y < run.y1; y++) {
      const v = img.data[y * img.w + x];

      min = Math.min(min, v);
      max = Math.max(max, v);
    }
    cols.push(max - min >= CONTRAST);
  }
  const clusters = [];
  let s = -1;
  let gap = 0;

  cols.forEach((on, i) => {
    if (on) {
      if (s < 0) {
        s = i;
      }
      gap = 0;
    } else if (s >= 0 && ++gap > 7) {
      clusters.push([x0 + s, x0 + i - gap + 1]);
      s = -1;
      gap = 0;
    }
  });
  if (s >= 0) {
    clusters.push([x0 + s, x1]);
  }

  return clusters.find(([a]) => a >= left - 6 && a <= left + 14);
}

let boxed = 0;
const listFrames = [];

// Pass 1: where the header is in each frame that shows it.
const found = [];

for (const f of files) {
  found.push(findHeader(await grey(`${ work }/in/${ f }`)));
}

// A frame inside a run of matches can still miss one: the cursor dot parked on
// the header is enough, and those frames showed the values unboxed. Fill such a
// gap from the nearest match, but only with a match on both sides within GAP
// frames, so the page change at either end of a run is never taken for a gap.
const GAP = 8;
const headers = found.map((hdr, i) => {
  if (hdr) {
    return hdr;
  }
  const back = found.slice(Math.max(0, i - GAP), i).reverse().findIndex(Boolean);
  const fwd = found.slice(i + 1, i + 1 + GAP).findIndex(Boolean);

  if (back < 0 || fwd < 0) {
    return null;
  }

  return { ...(back <= fwd ? found[i - 1 - back] : found[i + 1 + fwd]), filled: true };
});

for (const [i, f] of files.entries()) {
  const src = `${ work }/in/${ f }`;
  const img = await grey(src);
  const hdr = headers[i];
  const boxes = [];

  if (hdr) {
    listFrames.push(i + 1);
    const left = hdr.x;
    const bandX0 = left - 8;
    const bandX1 = Math.min(img.w, left + BAND);

    for (const run of textRuns(img, bandX0, bandX1, hdr.y + TPL.h + 4, URL_BAR_Y)) {
      if (run.y1 - run.y0 < 5 || run.y1 - run.y0 > 40) {
        continue;
      }
      const ext = cellExtent(img, run, bandX0, bandX1, left);

      if (ext) {
        const rows = textRuns(img, ext[0], ext[1], run.y0, run.y1);

        for (const r of rows) {
          const x = Math.max(0, ext[0] - PAD);
          const y = Math.max(0, r.y0 - PAD);

          boxes.push({
            left: x, top: y, width: Math.min(img.w - x, ext[1] - ext[0] + PAD * 2), height: Math.min(URL_BAR_Y - y, r.y1 - r.y0 + PAD * 2)
          });
        }
      }
    }
  }
  const dst = `${ work }/out/${ f }`;

  if (boxes.length) {
    boxed += boxes.length;
    await sharp(src).composite(boxes.map((b) => ({
      input: { create: { width: b.width, height: b.height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } },
      left:  b.left,
      top:   b.top,
    }))).toFile(dst);
  } else {
    fs.copyFileSync(src, dst);
  }
  if (DEBUG && hdr) {
    console.log(i + 1, `header@${ hdr.x },${ hdr.y }${ hdr.filled ? " filled" : "" } score=${ (hdr.s / (TPL.w * TPL.h)).toFixed(1) }`, boxes.map((b) => `${ b.left },${ b.top } ${ b.width }x${ b.height }`).join(' | '));
  }
}

const codec = output.endsWith('.mp4') ? ['-c:v', 'libx264', '-preset', 'medium', '-crf', '18'] : ['-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '30'];

execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-framerate', fps, '-i', `${ work }/out/f_%05d.png`, ...codec, '-pix_fmt', 'yuv420p', output]);
console.log(`frames ${ files.length }, list frames ${ listFrames.length } (${ listFrames[0] }-${ listFrames[listFrames.length - 1] }), boxes ${ boxed }, fps ${ fps } -> ${ output }`);
if (!DEBUG) {
  fs.rmSync(work, { recursive: true, force: true });
}
