#!/usr/bin/env node
// Check a record-script video for cursor stutter: follows the recorder's cursor dot frame by frame and
// reports every glide where the dot sat still mid-travel and then jumped. That pattern is what a viewer
// reads as input lag, and it is what a hand-rolled page.mouse.move loop produces on a slow link.
//
//   node check-cursor.mjs <video.webm>       exit 0 smooth, 1 stutter found, 2 could not read the video
//
// The dot is the overlay's rgba(220,60,100,0.85) fill. Its blue is clearly above its green, which is what
// tells it apart from a highlight's #ff3333 border (green and blue equal) after compression.
import { spawn, execFileSync } from 'node:child_process';

const video = process.argv[2];

if (!video) {
  console.error('usage: check-cursor.mjs <video.webm>');
  process.exit(2);
}

let W, H;

try {
  [W, H] = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', video]).toString().trim().split(',').map(Number);
} catch (e) {
  console.error(`check-cursor: cannot read ${ video }: ${ e.message }`);
  process.exit(2);
}

const FPS = 30;
const FRAME = W * H * 3;
const pos = [];

function locate(f) {
  const xs = [];
  const ys = [];

  for (let p = 0, k = 0; p < f.length; p += 3, k++) {
    const r = f[p], g = f[p + 1], b = f[p + 2];

    if (r > 180 && r < 245 && g > 40 && g < 110 && b > 80 && b < 150 && b - g > 18 && r - b > 60) {
      xs.push(k % W);
      ys.push((k / W) | 0);
    }
  }
  if (xs.length < 15) {
    return null;
  }
  const med = (a) => a.slice().sort((p, q) => p - q)[a.length >> 1];
  const mx = med(xs), my = med(ys);
  let sx = 0, sy = 0, n = 0;

  for (let j = 0; j < xs.length; j++) {
    if (Math.abs(xs[j] - mx) < 12 && Math.abs(ys[j] - my) < 12) {
      sx += xs[j]; sy += ys[j]; n++;
    }
  }

  return n >= 15 ? { x: sx / n, y: sy / n } : null;
}

const ff = spawn('ffmpeg', ['-v', 'error', '-i', video, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
let buf = Buffer.alloc(0);

ff.stdout.on('data', (d) => {
  buf = Buffer.concat([buf, d]);
  while (buf.length >= FRAME) {
    pos.push(locate(buf.subarray(0, FRAME)));
    buf = buf.subarray(FRAME);
  }
});

ff.on('close', () => {
  if (!pos.length) {
    console.error(`check-cursor: no frames decoded from ${ video }`);
    process.exit(2);
  }
  const t = (i) => `${ (i / FPS).toFixed(2) }s`;
  const step = [];

  for (let i = 1; i < pos.length; i++) {
    step[i] = pos[i] && pos[i - 1] ? Math.hypot(pos[i].x - pos[i - 1].x, pos[i].y - pos[i - 1].y) : null;
  }

  // A glide: frames where the dot moves more than 1px, allowing up to 12 still frames inside one.
  const glides = [];
  let cur = null;

  for (let i = 1; i < pos.length; i++) {
    if (step[i] != null && step[i] > 1) {
      if (cur && i - cur.last <= 12) {
        cur.last = i;
      } else {
        if (cur) {
          glides.push(cur);
        }
        cur = { first: i, last: i };
      }
    }
  }
  if (cur) {
    glides.push(cur);
  }

  // Stutter: 3+ still frames inside a glide followed by a move of 8px or more. The beat before a press
  // (still for PRE_CLICK_MS, then Playwright's 1-2px move onto the exact press point) is not stutter.
  const problems = [];

  for (const g of glides) {
    let still = 0;

    for (let i = g.first; i <= g.last; i++) {
      if (step[i] != null && step[i] <= 1) {
        still++;
        continue;
      }
      if (still >= 3 && step[i] != null && step[i] >= 8) {
        problems.push(`${ t(i) }: still for ${ still } frames (${ Math.round(still * 1000 / FPS) }ms) mid-glide, then jumped ${ Math.round(step[i]) }px`);
      }
      still = 0;
    }
  }
  const found = pos.filter(Boolean).length;

  console.log(`${ video }: ${ pos.length } frames, cursor in ${ found }, ${ glides.length } glides`);
  if (found < pos.length * 0.5) {
    console.log('the cursor dot was not found in most frames: is this a record-script video?');
  }
  if (problems.length) {
    console.log(`STUTTER (${ problems.length }):\n  ${ problems.join('\n  ') }`);
    process.exit(1);
  }
  console.log('smooth: no glide stalls and then jumps');
  process.exit(0);
});
