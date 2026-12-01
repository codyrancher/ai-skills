---
name: my-browser-record-video
description: Record a smooth browser video against this project's Rancher instance. Iterate against the live UI to discover the exact action sequence, save it as a Playwright script, then play it back through `browser.mjs record-script` to capture a single uninterrupted recording, then check the cursor is smooth with check-cursor.mjs. Use whenever capturing reproduction videos, fix demonstration videos, or any browser interaction recording.
---

Record a video of browser interaction against this project's Rancher instance. Videos are VP9 webm with an injected overlay (cursor dot, click ripples, keystroke badges, highlights, banners) and the URL in a strip below the page, flashing on every navigation.

## Workflow: iterate → script → reset → record

**Do not record while you're still figuring out the steps.** If you record live during exploration, every "what do I click next" pause becomes a multi-second dead zone in the video. Instead:

1. **Iterate against the live UI** to discover the exact sequence of clicks/inputs/waits that produces the bug or demonstrates the fix. Use `browser.mjs --new-tab goto`, and for "does this selector match, is it visible, where is it, what does it say" use `node /workspace/.claude/skills/my-browser-record-video/dom-probe.mjs [--url <url>] <selector>...` instead of writing a throwaway probe script (past reviews wrote `probe.mjs` through `probe5.mjs` for the same questions). **Don't record yet.**
2. **Capture the sequence as a small Playwright script** at e.g. `/workspace/repro.mjs`. The script must default-export an `async ({page, ctx, startRecording}) => ...` function. Include the navigation that gets you to the start state - the script is responsible for everything from `goto` through the final assertion.
3. **Verify the script reaches the goal end-to-end** by running it via `record-script` once. If a step fails, edit and re-run. Iterate until a single clean run produces what you want.
4. **Reset state** if the script created/mutated Rancher resources that would prevent a clean re-run (delete the cluster you made, randomise resource names with `Date.now()`, etc.). Often this is unnecessary for read-only repros.
5. **Final recording** - re-run with `record-script` against a fresh sidecar state. The video captures only the smooth scripted execution, no agent-thinking pauses.
6. **Check the cursor is smooth** before the video goes anywhere: `node /workspace/.claude/skills/my-browser-record-video/check-cursor.mjs <video.webm>`. It follows the cursor dot frame by frame and names every glide where the dot sat still mid-travel and then jumped, which a viewer reads as input lag. Exit 1 means fix the script step at that timestamp (almost always a hand-rolled `page.mouse` loop, see below) and record again; do not hand over a video it flags.

## The `record-script` command

```bash
# script default-exports async ({page, ctx, startRecording}) => { ... }
node /workspace/browser.mjs record-script /workspace/repro.mjs /workspace/videos/before-fix.webm
```

Recording is **deferred** - frames are not saved until your script calls `startRecording()`. This keeps the initial page load (blank → spinner → content) out of the video. Call `startRecording()` after the page is loaded and ready, right before the first visible user action.

Always uses a fresh tab so the user's open tabs are untouched.

Save scripts and videos under `/workspace/videos/` (and keep the script next to its video - it's the source of truth for "what was recorded" and is easy to replay or tweak).

### Script template

The script function receives helpers in its argument. They fall into four groups:

| Group | Helpers |
|-------|---------|
| Input | `click(target, opts?)`, `move(target)`, `type(target, text, opts?)`, `typeText(text, opts?)`, `scrollTo(target)`, `wheel(dy)`, `smoothly(fn, opts?)`, `ownPointer()` |
| Waiting | `waitFor(target, opts?)`, `settle(opts?)`, `idle(promiseOrFn)` |
| Pacing | `pause(ms, opts?)`, `read(textOrMs, opts?)`, `readingTime(text, opts?)` |
| Annotation | `say(text, opts?)`, `point(target, label, opts?)`, `highlight`, `removeHighlight`, `clearHighlights`, `banner`, `removeBanner` |

Plus `page`, `ctx`, `startRecording`, `MOVE_DELAY`, `TYPE_DELAY`, `WORD_MS`, `PRE_ACTION_MS`, `beat()`. Viewport is pinned to 1280x720 automatically, and the video is 1280x748: the page, then the 28px URL strip. `RECORD_VIEWPORT=1920x1080` (any `<w>x<h>`) pins another size, for a layout bug that only shows wide or when the issue or a reviewer names a size. Whichever it was, the caption says so ("at 1920x1080"): the user had to ask "Which viewport resolution is this verified against?"

The input helpers do not teleport the pointer. Every `move`, `click` and `type` scrolls the target into view a frame at a time, glides the cursor **in a straight line directly to the target** (eased: a quick start and a long deceleration, at a duration set by the distance), stops on it, holds still for `PRE_CLICK_MS` (250ms) before the press, and holds the mouse button down for a human interval. There is no sideways bow, no overshoot-and-correct, and no detour before a scroll: a pointer that goes across and then down reads as navigating a grid, not as going to something. Typing starts `PRE_TYPE_MS` (250ms) after the click that moved the focus, so the caret is seen in the field first, and has variable inter-key timing: the first few characters slightly slow, longer gaps at word boundaries and punctuation. `locator.click()` and `page.fill()` give you none of that.

What the helpers cover is the motion and the waiting around it. The press itself is still Playwright's: `click` runs the visibility wait out here with the pointer alive and then holds the pointer still for the mousedown-to-mouseup dwell (55-105ms), and if Playwright's remaining actionability check finds the element covered or moving, that part waits with the pointer parked. In practice it is already resolved, because `move` measured the element's box a moment earlier. If a control animates into place, wait for the thing that means it has arrived before clicking it. Whatever else the recorder does between the dot coming to rest and the press (that actionability check, setting up slow motion: several round trips to a browser that may be across the cluster) is dropped from the video's clock, so the press always lands `PRE_CLICK_MS` after arrival. Left in, it was another 200-400ms of a still cursor on the button, which reads as input lag.

**Every kind of action gets the same beat before it happens: `PRE_ACTION_MS`, 250ms.** It is one number, not one per helper, so the viewer always has the same quarter second to see what is about to change:

| Action | Where the beat falls |
|--------|----------------------|
| `click` | after the pointer arrives, before the press |
| a move after a `click` | the pointer stays on what it pressed for the beat before leaving |
| `type` | after the click has moved the focus, before the first character |
| `typeText` | before the first character |
| `page.keyboard.press` | before the key goes down |
| `scrollTo` / `wheel` called by the script | before the page moves |
| `page.goto` / `reload` / `goBack` / `goForward` | before the page changes |

The recorder applies all of these itself; do not add a `pause(250)` in front of them. The last three rows only wait after `startRecording()`, so setup navigation stays fast. For an action none of them covers, such as an API call that changes what is on screen, call `await beat()` first. (`PRE_CLICK_MS` and `PRE_TYPE_MS` still exist and are the same number.)

## Page transitions are captured in slow motion (automatic)

A drawer sliding in, a modal fading, a menu opening: these run on the page's clock, not the recorder's. Where the browser delivers only a few screencast frames a second while the page animates (the shared browser does), a 0.5s slide lands in the video as two frames. A reviewer described that as "laggy, it's like we're only sampling some frames".

So `click` runs its press in slow motion. The page's CSS transitions and animations, and the timers set while they run, are slowed to a tenth; every frame of the motion is captured; and the stretch goes onto the same time warp a glide uses, so the video plays it at the speed it really has. A click that animates nothing costs a few hundred milliseconds of real time and none of the video's. You do not call anything for a click, and you do not add a pause after one to let a transition finish: the wait is already inside it.

Anything else that starts a transition, wrap yourself:

```js
await smoothly(() => page.keyboard.press('Escape'))   // a key press that closes a drawer
```

`smoothly` waits for as long as something on the page is still part-way through a transition or an animation that ends, up to 2s of the video's time (`{ max }`), and says so on stderr if it gave up. A spinner never ends, so it does not hold the wait open. `click(target, { smooth: false })` presses in real time, and `RECORD_SMOOTH_RATE=1` turns it off for a whole recording. Motion driven from JavaScript frame by frame is not covered and stays on the real clock.

Check a transition the way you check a banner, in the finished video. Tile it at 30fps and look for the panel in a different place in every frame:

```bash
ffmpeg -ss <seconds> -t 1 -i out.webm -vf "fps=30,scale=320:-1,tile=8x4" -frames:v 1 slide.png
```

## Idle pointer motion is off by default

Between and before actions the cursor **stays where the last gesture left it**.
It used to ramble continuously through every hold, so that a still pointer never
gave the recording away; in a bug reproduction that reads instead as a cursor
wandering in circles while nothing happens, right where the viewer should be
looking at the page. Set `RECORD_CURSOR_RAMBLE=1` in the environment to bring it
back.

Only the motion is switched off. Holds keep their full wall-clock length either
way — frames are kept flowing by the overlay's 1px rAF keepalive canvas, not by
the pointer — and `pause`, `read`, `idle` and `settle` behave identically. The
ramble arithmetic below (duplicate-frame rates, per-pair travel, the 28ms
emission target) describes the recorder with `RECORD_CURSOR_RAMBLE=1`; with it
off, a hold is simply still.

**A glide is drawn one output frame at a time, not by the clock.** The recorder places the cursor dot at each thirtieth-of-a-second position of the eased line in turn, waits for the frame that shows it, and the encode puts those frames a thirtieth of a second apart whatever each took to capture. Every frame is encoded at its own timestamp rather than assumed evenly spaced. That is what makes a glide smooth on the shared browser a leased workspace uses, where a changed frame costs 100-250ms: timed by the clock, a glide there got three or four positions and the dot crossed 240px in one frame, which reads as a teleport. The real pointer arrives in a single event when the dot does, so a hover state appears on arrival rather than along the way. A glide takes longer to record than it lasts in the video, and anything else the page does during it is compressed with it.

The paragraphs below measure the idle ramble (`RECORD_CURSOR_RAMBLE=1`) and the raw `page.mouse.*` path, which are still paced by the round trip.

The pointer therefore moves **slower than the capture**, and that is arithmetic, not a defect: with a step every 28ms and a frame every 15-17ms, `1 - 15/28` of frames must show a position the previous frame already showed. Measured over the 2.5s opening hold of three live recordings: 49.4%, 41.0% and 49.4% of frame pairs repeated a position, against 47%, 39% and 47% predicted. The repeats are isolated, which is what matters - the longest run with the cursor in one place was 3-4 frame intervals, 0.050-0.060s. A hold still reads as a live hand because a fifth of a second never passes without the cursor moving; it is only successive *frames* that sometimes tie.

Emission is the thing a slow link can take away, and nothing in this process can make CDP answer faster than it does. Measured against the helper layer with a synthetic round trip, resampled at 27.407fps: 0% duplicate-position frames at 8, 17, 29 and 34ms, 22% at 45ms, 41.4% at 60ms - i.e. the duplicate rate is set by the ratio of the two periods and rises as either moves. If a recording comes back looking stepped rather than merely tied, measure the round trip before looking anywhere else.

`say(text)` is the whole banner beat in one call: show the label, hold it for exactly as long as the text takes to read, remove it. `point(target, label)` is the same for highlights: move the cursor onto the thing, draw the labelled box, hold for the label's reading time, drop it. Use these instead of assembling `banner` + sleep + `removeBanner` by hand.

```js
// /workspace/repro.mjs
export default async function ({ page, startRecording, click, type, waitFor, say, point, pause }) {
  // --- Setup (not recorded) ------------------------------------------------
  await page.goto('https://$RANCHER_HOST_NAME')
  await waitFor('[data-testid="login-submit"]')

  // --- Start recording ------------------------------------------------------
  startRecording()
  await pause(400)               // opening beat; the pointer rambles underneath

  // --- Visible interactions (recorded) --------------------------------------
  // `type` does move -> click -> keystroke-by-keystroke for you.
  await type('input[name="username"]', 'admin')
  await click('button[type="submit"]')

  await page.waitForURL(/\/dashboard/)
  await waitFor('nav.side-nav')  // wait on the UI, not on the clock or the network

  await say('The cluster switcher is what crashes')
  await point('button.cluster-switch', 'Crashes here')

  // ... rest of the repro
}
```

The helpers accept either a string selector (`'button.submit'`) or a Playwright Locator (`page.locator('button.submit')`); use whichever is shorter at the call site. Drop down to raw `page.mouse.*` only when you need coord-based clicks.

Every random choice the input layer makes (path curvature, whether a given reach overshoots, each keystroke gap) comes from a seeded PRNG, so replaying the same script produces the same gestures. Set `RECORD_SEED` in the environment if you want a different but still reproducible variation.

Two things in the recorder are paced by the wall clock rather than by the script: the idle pointer ramble, and the 1-3 attempt loop inside `scrollTo`. How many values those spend depends on CDP latency and on what the page did, so each runs on its **own** stream, seeded with a single draw from the main one. The main stream's consumption is therefore a function of the script alone, and a slower machine no longer shifts every gesture after the first hold. The flip side is the honest one: what runs off a local stream is not bit-identical between runs, only its statistics are. That is the ramble's path, and also the two gestures `scrollTo` spends its local stream on - the bow direction and curvature of the glide it makes on its second attempt, and the trailing settle after each `wheel`. A page that needs a different number of scroll attempts therefore changes the shape of those, not just the ramble. It cannot move anything else.

## One theme for both halves of a comparison

A before/after pair is only comparable when nothing but the change differs, and the theme is the easiest thing to differ by accident. The dashboard takes it from the signed-in user's preference **on whichever Rancher serves the page**, so `rancher-master` (in front of a shared Rancher) and this workspace's Rancher can give one light video and one dark one from the same script.

`record-script` therefore pins the theme for the tab it records in: **light by default**, `RECORD_THEME=dark` for dark, `RECORD_THEME=user` to keep that Rancher's own preference. The pin lives in that tab's preferences store only. Nothing is saved to the Rancher, and the theme the person sees in their own tabs is untouched.

- Record both halves of a comparison with the same `RECORD_THEME`. Leaving it unset on both is the usual way to do that.
- Use different themes only when the theme is the point, for example a dark-mode-only bug shown beside the same screen in light. Say so in the caption.
- If the recorder prints `RECORD_THEME=...: the page ended in theme-...`, that Rancher has a global `ui-theme` setting that outranks every user preference. Do not change that shared setting. Report that the pair does not match, or record both halves against Ranchers without that setting.

## Before recording, ensure sidecars are up

```bash
wait-for-sidecars browser
```

The browser sidecar takes several seconds to boot, and CDP refuses connections until it is fully up. Skipping this leaves you with empty videos.

## Quick fallback: live recording with fixed duration

When you genuinely need a freeform recording (not from a script), the original mode still works:

```bash
node /workspace/browser.mjs record https://$RANCHER_HOST_NAME /workspace/videos/freeform.webm 15000
```

`<url> <out.webm> [durationMs]`. Default duration 10s. Avoid for reproductions - pauses in your driving show up as pauses in the video. With `--new-tab` the recorder pins the tab to 1280x720; a tab you already had open is never resized, and either way the capture is pinned to the CSS viewport rather than coming back at the sidecar's 2x device pixel ratio.

## CRITICAL: never move the pointer yourself

**Use `click`, `type` and `move` for every visible interaction.** They interpolate the pointer: one straight, accelerating-then-decelerating path that ends on the control, a 250ms hold on arrival before the press, and a real dwell between mousedown and mouseup. **Never split a move into a horizontal leg and a vertical leg, and never route it through a waypoint**: one `move`/`click` per target, from wherever the pointer is. If the target moves while the pointer is travelling (the page inserts a banner, a row re-renders), the helper makes one short second move onto it; and the press always lands exactly where the dot is, so there is no hop at the click. The cursor dot follows every step 1:1, so the viewer sees the pointer travel to the control and press it.

Anything else teleports. `locator.click()` fires mousedown wherever the pointer already was, so the dot jumps or does not appear at all. `.hover()` snaps the pointer to the target in a single event, which reads as a cut rather than a movement. `page.fill()` sets a value with no keystrokes at all.

```js
// Wrong - pointer teleports, or never moves and the click looks like a ghost
await page.locator('button.submit').click()
await page.locator('button.submit').hover()
await page.fill('input[name="user"]', 'admin')
await page.locator('button.submit').scrollIntoViewIfNeeded()   // page jumps in one frame

// Right
await click('button.submit')
await move('button.submit')
await type('input[name="user"]', 'admin')
await scrollTo('button.submit')
```

### Scrolling

`click`, `move`, `type` and `point` scroll the target into view themselves, so most scripts never scroll explicitly. When you do want the scroll to be the visible action, use `scrollTo(target)` or `wheel(dy)` (positive is down).

Never call `scrollIntoViewIfNeeded()` during a recording. Measured against the dashboard's `main.main-layout` scroller: it moves the page 556px in a single rendered frame, so the document cuts while the cursor glides. `scrollTo` eases the same travel instead, one step per rendered frame: measured live on 332px of travel against that same scroller, 38-45 steps (three runs), one run running 1, 1, 1, 2, 3, 3, 4, 5, 7, 5, 10, 9, 12, 10, 14, 15, 17, 18, 22, 22, 16, 15, 17, 19, 13, 12, 10, 9, 8, 7, 6, 4, 8, 2, 2, 1, 1, 1 px - accelerate, peak, decelerate, arrive. The step count is the tween's duration over the render period, so it moves with the frame rate: the same travel measured at ~25fps came out at 15-16 much larger steps.

The tween clamps to what the scroller can actually give before it starts. Without that, `wheel(-600)` against a container with 330px left above spends its whole deceleration half pressed against the boundary: the measured step series ran -2, -4, -6, -9, -14, -17, -22, -25, -32, -38, -45, -49, -63 and then stopped dead at peak velocity, which reads as a cut. Clamping first means the ease describes travel that exists, so an over-long request still lands softly.

The scroll is tweened inside the page rather than dispatched as a stream of CDP wheel events, because under an active screencast each round-tripped wheel event costs 40-140ms - that is one step every 2-4 captured frames, which is the same jump in fewer pieces. It picks which container moves from a point on screen the way a wheel does - `scrollTo` uses the target's own position, `wheel` uses the pointer's - so it works on the dashboard's inner scroll container as well as on the document.

**A hand-rolled pointer loop is the last resort, and on the shared browser it stutters.** Each raw `page.mouse.move` is its own round trip under a live capture (100-250ms), and the encode cannot space those frames out the way it does a helper's glide: a 10-step eased loop played back as 6-7 still frames then a jump, eight times over two seconds. So when there is any locator for the place you mean to press, use a helper, including when something covers it. `click(target, { force: true })` glides there and presses where the dot is without Playwright's hit-target check, so a click "outside" an open menu on, say, the page heading lands on the menu's backdrop and closes it, which is the usual reason to reach for raw coordinates.

For coord-based clicks where there's genuinely no locator (e.g. clicking inside an iframe by pixel position), interpolate it yourself rather than jumping, and run `check-cursor.mjs` on the result:

```js
for (let i = 1; i <= 20; i++) {
  const t = 1 - Math.pow(1 - i / 20, 3)              // ease out
  await page.mouse.move(fromX + (x - fromX) * t, fromY + (y - fromY) * t)
  await page.waitForTimeoutStill(14)                  // your loop owns the pointer here
}
await page.waitForTimeoutStill(90)                    // settle
await page.mouse.click(x, y, { delay: 80 })           // dwell on the press
```

Raw `page.mouse.move` / `down` / `up` / `click` / `dblclick` are live under `record-script` too. Each one claims the pointer for the call plus a 120ms lease and publishes where it left the cursor, so a ramble running under some outer wait stands aside for your loop instead of interleaving its own moves into it, and the next `click`/`move` glides from where your loop finished rather than from where the last helper was.

That is what makes the pattern this design is built around safe - register a wait, then trigger it:

```js
const nav = page.waitForURL(/\/dashboard/)          // a ramble starts here
for (...) { await page.mouse.move(x, y); await page.waitForTimeoutStill(14) }
await nav                                           // your loop owned the pointer throughout
```

Still prefer `waitForTimeoutStill` inside a loop like that: it is a dead sleep, so it cannot spend a gap your loop means to be still on a hold of its own. And if you drive the pointer by hand across something longer than a single call - a drag, a canvas gesture, an iframe you are poking at by coordinate - take the lease explicitly rather than leaning on its expiry:

```js
const done = await ownPointer()
try { /* raw mouse work, any duration */ } finally { done({ x, y }) }   // where you left it
```

## CRITICAL: the inputs must never sit and wait while nothing happens

There are two separate reasons a recording pauses, and only one of them is legitimate:

1. **Waiting for the UI.** Wait for the actual condition and continue the instant it holds. Never guess a duration.
2. **Letting the viewer read.** Hold only as long as the text on screen takes to read, derived from the text itself.

Anything else is dead air. A frozen cursor over a static page is the single most obvious tell that a video was generated rather than recorded.

### Waiting for the UI

`waitForTimeout(N)` always burns its full N milliseconds even if the page was ready 50ms in. Use `waitFor(target, opts?)` for element presence, `settle(opts?)` for "the view has finished loading", and `page.waitForURL` / `page.waitForResponse` for navigation and specific requests.

**The raw Playwright waits are live under `record-script`.** A script that calls `page.waitForTimeout(4000)` used to freeze the pointer, the page and the compositor for four seconds, and the two scripts this repo ships did it seven times each. The recorder now routes them:

| Raw call | What it does under `record-script` |
|----------|------------------------------------|
| `page.waitForTimeout(ms)` | a `pause(ms)`: same duration, pointer rambling, and a warning on stderr if the hold is long and untied |
| `page.waitForSelector` / `waitForURL` / `waitForResponse` / `waitForRequest` / `waitForLoadState` / `waitForFunction` / `waitForEvent` / `waitForNavigation` | wrapped in `idle(...)`: same result, same timeout, pointer alive while they wait |
| `locator.waitFor(...)` | the same, patched on `Locator.prototype` so it applies to locators you create yourself. That prototype is shared by every page in the process, so the patch resolves the ramble from the locator's own page and calls straight through for a page the recorder does not own |
| `page.mouse.move` / `down` / `up` / `click` / `dblclick` | claims the pointer for the call plus a 120ms lease and publishes the new position, so a ramble under a pending wait cannot interleave moves into your own gesture |
| `page.waitForTimeoutStill(ms)` | the original dead sleep, for a genuinely off-camera beat or a frame with its own animation |

This is a floor, not a licence. A routed `waitForTimeout` is still a guessed duration that burns its full length whether or not the UI was ready - it just no longer looks like the recording froze. Write the wait against the condition.

| Don't | Do |
|-------|-----|
| `await page.waitForTimeout(2000)` // wait for page | `await waitFor('table.cluster-list')` |
| `await page.waitForTimeout(12000)` // wait after nav | `await page.waitForURL(/\/cluster\/local/)` then `await settle()` |
| `await page.waitForTimeout(1000)` // wait for modal | `await waitFor('.modal')` |
| `await page.waitForTimeout(3000)` // wait for API | `await page.waitForResponse(r => r.url().includes('/v1/clusters'))` |
| `await page.waitForTimeout(1500)` // wait for spinner | `await waitFor('.loading-indicator', { state: 'hidden' })` |

`settle()` waits for the dashboard's loading indicators to disappear and then for a short window with no page requests in flight, and returns as soon as both hold - a view that is ready in 200ms costs 200ms. It ignores websockets, which is why it works where `waitForLoadState('networkidle')` hangs forever against Rancher. Tune it with `settle({ quiet, timeout })`; it never blocks past `timeout` (default 8s).

**After `startRecording()`, do not call `settle()` on a page that keeps requesting.** A Rancher detail page with live lists (a workload's Pods tab, for one) never goes quiet, so `settle()` runs to its timeout and the video sits still for 8-10 seconds with nothing to read. That is what a reviewer described as the first half being too slow. Once recording, `waitFor` the element the next step needs (the table's rows) and carry on; keep `settle()` for the setup before `startRecording()`, where its length costs nothing. The recorder holds you to this: once recording, `settle()` waits 1.5s at most and prints why, unless you pass a `timeout` yourself.

If you find yourself reaching for `waitForTimeout(1500)` because "the table needs a moment to load", that's wrong - the table has a selector you can wait on. Inspect the DOM live during the iterate phase and write the wait against whatever appears when the UI settles.

### Letting the viewer read

**Anything the viewer is expected to read stays on screen long enough to read comfortably, and `readingTime` alone does not guarantee that.** Its 250wpm budget fits plain prose. A short banner made of rule names, identifiers or counts (`axe: 1 nested-interactive violation (serious)` computes to about 1.5s) is gone before a viewer who was watching the page has found it, parsed it and looked back; a reviewer described exactly that banner as not staying up for a second. So pass an explicit `hold`: at least 3s for any `say` banner, 4-5s for the result banner the video exists to show, and at least 3s for a `point` label. Then check the finished video, not the script: sample the top strip (`ffmpeg -i out.webm -vf "fps=2,crop=1280:60:0:0,tile=1x60" -frames:v 1 strip.png`) and count the half-second frames each banner appears in. Running a few seconds over the pacing budget is fine; text nobody had time to read is not.

**Every time text is displayed, the recording pauses for it.** That holds for all four helpers that put text on screen: `say` and `point` show it, hold, and remove it; `banner(text)` and `highlight(target, label)` show it, hold for the same reading time, and return with it still up. Pass `{ hold: 0 }` to `banner`/`highlight` only when something else is about to hold the frame. Do not add a `read()` after them: a `read` of the same text straight after is skipped, since that text has just been held.

Reading time is a function of the text, not a number you pick, and one variable sets it: **`WORD_MS`, the milliseconds of hold per word displayed** (default 240, which is 250wpm). `readingTime(text)` is a fixation cost plus `words * WORD_MS`, floored so a one-word label still registers. Set `RECORD_WORD_MS` in the environment to slow or speed every hold in a recording at once. There is a ceiling but it is a runaway guard, not a pacing knob - it used to be 3000ms, which held a 26-word banner at an implied 520wpm, i.e. unreadably fast, in exactly the case where the hold matters most. Banners wrap rather than clipping to an ellipsis, so long text is legible; `say` warns on anything that needs more than 6.5s. If a beat computes long, cut the text, don't cut the hold. `say` and `point` apply the budget for you:

```js
// Don't - the same magic number regardless of how much there is to read
const id = await banner('Endpoints in the masthead')
await page.waitForTimeout(4500)
await removeBanner(id)

// Do - held for as long as those four words take to read, then gone
await say('Endpoints in the masthead')
```

```js
// Don't
const hl = await highlight('ul[role="tablist"]', 'No HTTPRoutes tab here')
await page.waitForTimeout(4500)
await removeHighlight(hl)

// Do - cursor moves onto the target, box appears, held for the label, dropped
await point('ul[role="tablist"]', 'No HTTPRoutes tab here')
```

Override a specific beat with `say(text, { hold: 2500 })` or `point(target, label, { hold: 2500 })` when you genuinely need longer, pass `{ wordMs, min, max }` to change the per-word budget for one call, and set `RECORD_WORD_MS` if a whole video should read faster or slower.

For a beat that is not tied to any text - the opening frame, a final hold - use `pause(ms)`. By default the pointer simply holds still for it. With `RECORD_CURSOR_RAMBLE=1` it rambles for the whole hold instead: a heading that wanders, a speed that never reaches zero, and a pull back towards where the hand is resting, so the excursion stays inside about 18px and the longest stretch with the cursor in one place is 0.050-0.060s (measured). A whole recording peaks higher than a pure hold does, at the click dwells - see below.

Measured live on the 2.5s opening `pause` of three recordings (a deliberately long hold, to stress the ramble rather than to model a good beat), by tracking the cursor dot's centroid across every captured frame at 58.2-68.3fps: excursion 17-24 x 18px, and a per-pair travel distribution of min 0.00, p25 0.00, median 0.34-0.99, mean 0.79-0.92, p90 2.07-2.14, max 2.50-3.29px. 41.0-49.4% of pairs repeated a position exactly, and the longest run with the cursor in one place was 3-4 frame intervals (0.050-0.060s) - see the duplicate arithmetic near the top of this document, which is where those repeats come from.

Do not read a narrow band into that. Per-frame travel is **not** speed x frame interval, because a captured frame shows the *last dispatched* pointer position: a frame-to-frame delta spans one or two emitter steps depending on where the frame boundary falls. The bound is `v_max x (frame_period + step_period)` - 55px/s x 1.22 over 15 + 28ms, about 2.9px at the median frame period - with a floor of 0, since the walk can double back inside a frame. Evaluated per pair against that pair's own frame interval, 2 of 170 pairs came out above it and both by under 20%, which is the frame timestamps being *arrival* times: delivery jitter moves a frame boundary by more than that. Take the distribution as the description and the formula as the shape of the ceiling, not as a threshold to assert in a test.

A live cursor is what stops a hold *looking* frozen; it is not what makes the hold worth having. A beat with nothing to read and nothing loading is still the video sitting and waiting. So `pause` warns above 1200ms unless you acknowledge it with `pause(ms, { ack: true })` - the same guard from the other end as `say`'s warning above 6.5s of reading. Holds that `read` and `say` derive from on-screen text never warn, because those are tied to something. `pause(ms, { still: true })` really does freeze the pointer; only use it when something else on screen is moving.

Everything else that waits - `settle()`, `waitFor()`, the reading holds inside `say`/`point`, and the raw Playwright waits listed above - runs the same ramble underneath. `idle(...)` is still there for a wait none of them covers (a poll you wrote, a promise from somewhere else): `await idle(myOwnCondition())`.

Four places the pointer legitimately holds still: the 250ms between arriving on a target and pressing it, the 250ms between a click focusing a field and the first typed character, the mousedown-to-mouseup dwell of a click, and the Playwright actionability check inside `click()` if it has anything left to do. The first two are deliberate and fixed; do not shorten them with a raw click or `typeText` straight after a raw focus. All four are short, and they are what sets the longest still stretch of a whole recording: a couple of tenths of a second, not the 0.05-0.06s of a pure hold. Measured 0.13-0.28s across five earlier recordings of the two scripts in `artifacts/` and four this round, the top of that range being the click that opens a tab, against the 16.9-18.9s freezes the same two scripts produced before the waits went live. If a wait longer than that comes out frozen, look for a `mouse.move` rejection - the ramble prints one line to stderr per hold when a move fails and keeps the hold alive without motion, rather than dying silently. Verified by forcing every move to reject under two consecutive holds: two lines, and both holds ran their full duration.

When you check a recording for freezes, say what you counted and what rate you sampled at, because one recording gives several answers. The definition here: a frame counts as frozen when it is byte-identical to the frame before it, measured on the raw screencast jpgs rather than on the webm, whose lossy re-encode ties at its own rate. On this round's four recordings of the two scripts in `artifacts/`, two of each: 36-38% of frame pairs tied at the rate the frames actually arrived (68-69fps), 22-24% resampled to 45fps, 13-15% at 36fps, 4-8% at 27fps. Same frames, same definition, and the answer swings by five to eight times - at 68fps the sample period is roughly half the ramble's 28ms emission, so consecutive frames tie by construction. That is the same arithmetic as the duplicate-pair rate above, and it lands lower than the 41-49% quoted there because that figure is a pure hold while a whole recording is mostly gestures, page loads and banner animations, where successive frames differ. The rate-independent number is the longest run: 0.26-0.28s in these four, in every one of them the click that opens a tab.

## Type character-by-character, never use fill()

`page.fill()` sets the value instantly - invisible in a recording. The `type` helper clicks into the field, waits 250ms (`PRE_TYPE_MS`) after the focus has moved and before the first letter, then drives the keystrokes with human cadence: the first few characters slightly slower before the rhythm settles, variable gaps in between, longer pauses after spaces and punctuation, the occasional short think-pause. Each keystroke appears as a badge in the overlay.

```js
await type('input[name="user"]', 'admin')
```

`TYPE_DELAY` (60ms) is the base gap the variation is applied around, not a fixed interval. Override it for a specific field with `await type(loc, 'verylongvalue', { delay: 40 })`. Use `typeText(text, opts?)` when the field is already focused and you only want the keystrokes. Don't reach for `page.fill()` even when nobody's watching the typing happen - silently-set values look like glitches in playback.

## Show the load-bearing steps, not every step

Show the steps a viewer needs to reproduce the bug or believe the fix: navigation, the specific control being acted on, the resulting state. **Cut anything that doesn't carry weight** - don't open the hamburger menu to navigate if the collapsed-sidebar icon is already clickable; don't expand a section if the bug appears in the collapsed view; don't visit an intermediate page just because a human would. Each non-load-bearing step adds seconds of dead air for a reviewer who's seen the dashboard a hundred times.

**Pick the lightest thing that shows it.** The same drawer opened on a Namespace is on screen in half a second, and on a Deployment it renders for several; that wait is dead air the viewer sits through, and a reviewer called it out as exactly that. Choose the resource, the row or the page for how quickly it gets to the point, not for being first in the list.

## Pacing budget

Target **10-25 seconds total** for a single before- or after-video. Most of that should be pointer travel, typing and page transitions, not holds. If you let `say`, `point` and `settle` set the pacing, four or five narrated beats land around 12-15 seconds on their own.

Verify the duration after every recording:

```bash
ffprobe -v error -show_entries format=duration -of csv=p=0 /workspace/videos/after-fix.webm
```

The recorder prints `captured N frames over Xs -> encoding at F fps` and encodes at the rate the frames actually arrived at, so **the video's duration equals the wall-clock duration of the recorded section**. If ffprobe disagrees with how long the run felt, something went wrong - and both times it has gone wrong it was a *constant* in the encode rate. An older `browser.mjs` hardcoding 15 fps stretches every recording by a third; a version whose measured rate is clamped at 60 stretches a 61-68fps capture by up to 13%. Compare ffprobe against the `over Xs` in that line, not against your memory of the run: they should agree to a few hundredths.

If a draft runs long, in order: replace timeout waits with `settle`/`waitFor`, replace hand-rolled banner holds with `say`/`point`, then cut non-load-bearing navigation steps. Do not fix a long video by shortening reading holds below what the text needs - that trades one bad video for another.

## Keep credentials out of the recording

Do login (and any other secret entry) in the **un-recorded setup phase**, before `startRecording()`. Keystrokes appear as visible badges in the overlay, and these videos get posted to public PRs, so typing a real password on camera leaks it. Navigate to the authenticated start state during setup, then call `startRecording()` once you're on the page the video should actually show.

## The URL strip

The URL is not drawn in the page. An in-page bar covered the bottom 28px of every recording, which is where Rancher keeps a form's Cancel and Save buttons. The recorder instead notes the frame at every main-frame navigation (full loads, `pushState`, `replaceState` and hash changes all reach it as Playwright's `framenavigated`), renders a bar per URL in the browser so its font matches, and stacks that under the captured frames when it encodes. So the whole viewport is page, and the video is the viewport plus 28px.

A navigation during capture flashes the strip pink and fades it back over 3 seconds, which makes route transitions pop in the recording. URLs visited before `startRecording()` collapse into the opening strip without a flash.

`record-template.mjs` (the standalone fallback) still injects an in-page bar from `overlay.mjs`. Prefer `record-script`.

## Highlighting elements

To call attention to a specific element - the bug location, the changed control, the affected row - use the `highlight` helper. It draws a red labeled rectangle (2px `#ff3333`, 4px padding, 3px radius) that repositions every frame so it tracks scrolling and layout shifts, sits `pointer-events:none` above the cursor dot, and accepts the same selector/locator inputs as `click`:

```js
await point('button.cluster-switch', 'Crashes here')
// = move the cursor onto it, draw the box, hold for the label, remove the box
```

The frame and its label never leave the viewport. A target flush with the edge of the page (a full-height drawer, a full-width table) used to lose every side of the box that fell outside it, and the label above it with them. The frame is now drawn just inside the edge, and the label goes above it when there is room, beside it when there is not, and inside its corner as a last resort. So point at the drawer itself; there is no need to pick something smaller inside it to keep the box on screen.

`highlight(target, label)` holds for the label's reading time before it returns, the same as `point`. Use `highlight` / `removeHighlight` directly only when the box has to stay up across other actions (for example while a resource is being created and you want the count cell boxed the whole time). Otherwise `point` is the call.

Color is overridable per call: `await point(loc, 'New', { color: '#22cc66' })`. Drop all open highlights at once with `await clearHighlights()`.

**A highlight is bound to the element it was given, so a target Vue replaces gets no box.** `point`, `highlight` and `window.__highlight({ selector })` all resolve the element once and follow that node. When the component re-renders (a workload's Pods card does whenever its data changes), the node is detached and the box is never drawn or collapses, and the recording holds on a label nobody can see: the viewer gets a pause with nothing pointed at. For a target like that, box its on-screen rectangle instead, which stays put for the whole hold:

```js
await move(target)
const rect = await page.locator(target).boundingBox()
const id = await page.evaluate(({ rect, label }) => window.__highlight({ rect, label }), { rect, label })
await pause(4500, { ack: true })
await page.evaluate((id) => window.__removeHighlight(id), id)
```

Either way, find the box in the sampled frames of the finished video before you call it done. A hold with no box in it is the same failure as a banner nobody had time to read.

Use highlights sparingly - one or two per video, held just long enough for the viewer to see them, then cleared before the next interaction. Highlight the SINGLE thing the viewer should look at, not "all three cards on the page".

**Highlight DOM elements only - never the overlay itself.** Keystroke badges and the cursor dot are part of the recording overlay, not the page, and the URL strip is not in the page at all. Highlighting them is meaningless to the viewer.

## Bare modifier keys render as "(hold)" badges

The keystroke-badge handler emits a held-modifier badge (e.g. `Alt (hold)`) whenever `Alt`, `Ctrl`, `Meta`, or `Shift` is pressed on its own. The badge stays on screen for as long as the key is held and drops on keyup. Combos like `Ctrl+K` and `Alt+F4` continue to render as a single combined badge that fades after 1.2s. You shouldn't need to inject anything for repros that hinge on holding a modifier alone - just drive the key the way you would in real use:

```js
await page.keyboard.down('Alt')
await click('button.thing')
await page.keyboard.up('Alt')
```

## Webpack dev-server runtime overlay

The Rancher dashboard runs under webpack-dev-server, which mounts a runtime-error iframe (`#webpack-dev-server-client-overlay`) at max z-index whenever there's a compile or runtime warning. That iframe intercepts mouse events even though it looks like an overlay, which kills the cursor dot, click ripples, and keystroke badges. The injected overlay continuously removes that iframe via MutationObserver, so you don't need to handle it manually. Don't add your own `dismissOverlay` calls; they're redundant and can race with the navigation re-inject.

## Compositor keepalive (automatic - don't reimplement)

CDP screencast only emits frames when the compositor produces new content. During a quiet pause with no animation the stream would otherwise go silent. Both overlays keep the compositor busy for the whole recording with a rAF loop on an element at `opacity:0.003` - just above the threshold where chromium short-circuits the layer. They do it differently: `browser.mjs` (the `record-script` path) repaints a 1px canvas in the corner, `overlay.mjs` (the `record-template.mjs` path) hue-rotates a 2px strip down the left edge. Either way, don't add your own canvas/rAF loops to scripts; they're redundant.

The cursor dot has no CSS position transition. It is not supposed to: during a helper's glide the recorder places it frame by frame, and for raw `page.mouse.*` moves it must land on each event, or it visibly trails the true pointer. If you are hand-rolling pointer motion, interpolate it (see the coord-based click snippet above) rather than reinstating a transition.

## Troubleshooting: cursor not visible in the recording

If the playback shows clicks happening but no pink cursor dot or ripples:
1. Confirm `browser.mjs` has the webpack-overlay killer (search for `killWebpackOverlay`). Older copies don't.
2. Make sure every interaction goes through `click` / `type` / `move`. A bare `page.click()` with no prior pointer move means the cursor never moved, so there's nothing to render.
3. Check that you called `startRecording()` *after* the page is idle. If you call it before the navigation finishes, the overlay may have been re-injected mid-frame.

## Maintaining this skill (it exists twice)

The same playbook is installed under two names, `my-browser-record-video` and `record-browser-video`, because both names are referenced elsewhere. They are not hand-synced copies and must not be edited directly:

- **Source:** `.claude/skills/my-browser-record-video/SKILL.md.hbs`, plus `overlay.mjs` and `record-template.mjs` in the same directory.
- **Generated:** `my-browser-record-video/SKILL.md`, `record-browser-video/SKILL.md`, and copies of the two `.mjs` files in `record-browser-video/`. The only differences between the two SKILL.md files are the frontmatter `name:`; the project name is substituted into both from the same placeholder.

```bash
node .claude/skills/my-browser-record-video/sync-skills.mjs           # regenerate after editing the .hbs
node .claude/skills/my-browser-record-video/sync-skills.mjs --check   # exit 1 if an output is stale or the overlays drifted
```

Nothing runs this for you, so run it in the same change that edits the source.

### The overlay exists twice too, and the generator does not own both

There are two overlay implementations, and which one runs depends on how you record:

| Path | Overlay that actually runs | Owned by |
|------|----------------------------|----------|
| `browser.mjs record-script` (the recommended path) | the inline `OVERLAY_SCRIPT` in `browser.mjs` (`__hn_`-prefixed element ids) | `browser.mjs` itself. Edit it there. |
| `record-template.mjs` (standalone fallback) | `overlay.mjs`, imported and `page.evaluate`d | this directory, copied to the other skill by the generator. |

They are not copies of each other: different element ids, different compositor keepalive, different `__highlight` signature (the inline one takes a live element from `locator.evaluate`, `overlay.mjs` takes a selector or a rect). **Editing `overlay.mjs` changes nothing about a `record-script` recording, and vice versa.** The generator copies `overlay.mjs` between skill directories; it does not and cannot generate the inline one.

What `--check` does about that is a **parity check**, not an identity check: it asserts that a list of viewer-visible behaviours (banner text wrapping, the 80vw banner width cap, the compositor keepalive, the cursor press squash, no positional transition on the dot, ripples, key badges, the webpack-overlay killer, the highlight API, the highlight staying inside the viewport, the banner API) is present in **both** copies, and names the copy and the behaviour when one goes missing. That is the failure mode that actually happened - a banner-wrap fix hand-applied twice, with nothing to catch it if it had landed once. It does not prove the two overlays are equivalent, and nothing does short of merging them. URL tracking is checked separately, because the two copies do it differently: `overlay.mjs` has to follow SPA navigation in the page (`pushState`, `replaceState`, `popstate`, `hashchange`), and `browser.mjs` has to draw the strip from `framenavigated`.

