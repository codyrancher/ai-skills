#!/usr/bin/env node
// CDP helper for driving the browser sidecar via Playwright.
// Usage:
//   node /workspace/browser.mjs screenshot <url> <out.png>
//   node /workspace/browser.mjs record <url> <out.webm> [durationMs]
//   node /workspace/browser.mjs goto <url>                # just navigate the active tab
//   node /workspace/browser.mjs eval "<js>"              # run JS in the active tab, print result
//
// Pass `--new-tab` (anywhere in the args) to open a fresh tab for the
// command and auto-close it on exit, instead of reusing the user's active
// tab. Use this for any transient/automated work (e.g. scraping, uploading,
// background checks) so the user's open tabs aren't navigated away from.
//
// `record` injects a visual overlay into the page (cursor dot that tracks mouse
// movement, click ripples, and keystroke badges) so the resulting webm shows
// the pointer and input actions even though CDP screencast only captures the
// viewport. The URL is drawn as a strip *below* the captured viewport, so it
// never covers page content: the video is the viewport plus 28px.
//
// CDP endpoint comes from $CLAUDE_BROWSER_CDP (set in .bashrc by init.sh), with any
// hostname in it resolved to an IP first - see cdp.mjs for why that is not optional.

import { chromium } from 'playwright-core'
import { promises as fs, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { cdpEndpoint, workspaceContext } from './cdp.mjs'

const CDP = await cdpEndpoint()

// The theme every recording is made in. The dashboard takes it from the signed-in user's
// `theme` preference on whichever Rancher serves the page, so the BEFORE of a comparison
// (rancher-master, in front of a shared Rancher) and the AFTER (this workspace's Rancher) came out one
// light and one dark. `RECORD_THEME=dark` records dark; `RECORD_THEME=user` keeps whatever
// that Rancher's preference says.
const RECORD_THEME = (() => {
  const t = (process.env.RECORD_THEME || 'light').trim().toLowerCase()
  if (t === 'user' || t === 'off' || t === 'none') return null
  if (t !== 'light' && t !== 'dark') {
    console.error(`RECORD_THEME=${ process.env.RECORD_THEME }: expected light, dark or user; recording in light`)
    return 'light'
  }
  return t
})()

// Runs in the page. `prefs/load` changes the preference in this page's store and nowhere else:
// nothing is saved to the Rancher, so the theme the person sees in their own tabs is untouched.
// The watch puts it back when the dashboard loads the stored preference after this has run.
const PIN_THEME = (theme) => {
  if (window.__hn_theme === theme) return
  window.__hn_theme = theme
  const pin = () => {
    const store = (document.querySelector('[data-v-app]') || document.getElementById('app'))?.__vue_app__?.config?.globalProperties?.$store
    if (!store?.getters) return false
    try {
      if (store.getters['prefs/get']('theme') !== theme) store.commit('prefs/load', { key: 'theme', value: theme })
    } catch { return false } // preferences not defined yet
    store.watch((s, g) => g['prefs/get']('theme'), (v) => {
      if (v !== theme) store.commit('prefs/load', { key: 'theme', value: theme })
    })
    return true
  }
  if (pin()) return
  const poll = setInterval(() => { if (pin()) clearInterval(poll) }, 100)
  setTimeout(() => clearInterval(poll), 60_000) // not a dashboard page
}

// Overlay installed into the page for `record`. Idempotent - safe to run on
// every navigation. The URL bar is not part of it: the recorder draws that as
// a strip below the captured frame (see `urlStrip`), so nothing in the page's
// viewport is covered. Cursor, ripples, key badges, highlights and banners
// float above the page.
const OVERLAY_SCRIPT = () => {
  if (document.getElementById('__hn_cursor')) return

  const style = document.createElement('style')
  style.textContent = `
    @keyframes __hn_ripple { to { width: 56px; height: 56px; opacity: 0; } }
    @keyframes __hn_keyfade {
      0%   { opacity: 0; transform: translateY(8px); }
      12%  { opacity: 1; transform: translateY(0); }
      70%  { opacity: 1; }
      100% { opacity: 0; transform: translateY(-6px); }
    }
  `
  document.documentElement.appendChild(style)

  // --- Cursor dot ---------------------------------------------------------
  // No CSS transition on top/left. The recorder interpolates pointer position
  // itself (dozens of small mouse-move steps per gesture), so the dot must
  // follow each mousemove 1:1. A positional transition would smear across the
  // per-step moves and leave the dot visibly trailing the true pointer.
  // `transform` keeps a short transition purely for the click press effect.
  const cursor = document.createElement('div')
  cursor.id = '__hn_cursor'
  cursor.style.cssText = [
    'position:fixed', 'width:14px', 'height:14px',
    'background:rgba(220,60,100,0.85)', 'border:2px solid #fff',
    'border-radius:50%', 'box-shadow:0 2px 8px rgba(0,0,0,0.4)',
    'pointer-events:none', 'z-index:2147483646',
    'transform:translate(-50%,-50%)', 'transition:transform .08s ease-out',
    'top:-100px', 'left:-100px',
  ].join(';')
  document.documentElement.appendChild(cursor)

  // --- Force continuous frame emission ------------------------------------
  // CDP Page.startScreencast only emits frames when the compositor produces
  // new content. During a quiet hold with no motion the stream would stop and
  // the recording would compress that hold to nothing. Animate a 1px invisible
  // canvas via rAF so the compositor always has work, which together with the
  // measured-fps encode keeps playback locked to wall time.
  const __hn_ff = document.createElement('canvas')
  __hn_ff.width = 1; __hn_ff.height = 1
  __hn_ff.style.cssText = 'position:fixed;bottom:0;right:0;width:1px;height:1px;pointer-events:none;opacity:0.003;z-index:2147483645'
  document.documentElement.appendChild(__hn_ff)
  const __hn_ffctx = __hn_ff.getContext('2d')
  let __hn_fft = 0
  const __hn_tick = () => {
    __hn_ffctx.fillStyle = (__hn_fft++ & 1) ? '#000' : '#fff'
    __hn_ffctx.fillRect(0, 0, 1, 1)
    requestAnimationFrame(__hn_tick)
  }
  requestAnimationFrame(__hn_tick)

  // --- Glides are drawn here, one frame at a time ---------------------------
  // The recorder moves the real pointer over CDP, and a dot that follows those
  // events 1:1 is only as smooth as the link to the browser. On a browser in
  // the same pod that is fine. On a shared browser reached over the cluster a
  // changed frame costs 100-250ms to draw, capture and acknowledge, so three
  // or four positions are all a glide ever got, and the dot crossed 240px
  // between two of them - a teleport. Animating by the clock in here does not
  // help either: the page itself only gets 4-10 frames a second while it is
  // being captured.
  //
  // So a glide is stepped, not timed. The recorder asks for each position in
  // turn (`__hn_place`), this draws it and answers when that frame is on its
  // way, and the recorder notes when - which lets the encode lay those frames
  // out a thirtieth of a second apart however long each took to capture.
  // Pointer events that arrive while a glide is being stepped are ignored for
  // position.
  let gliding = false
  const place = (x, y) => { cursor.style.left = x + 'px'; cursor.style.top = y + 'px' }
  window.__hn_place = (x, y, last) => new Promise((resolve) => {
    gliding = !last
    // Answered from the second animation frame after placing it: by then the
    // first has been committed with the dot here. Frames keep coming from the
    // compositor alone while the page is busy (a ripple, a spinner, a fade),
    // and one of those arriving after an earlier stamp would be taken for the
    // frame that shows this position when it still shows the last.
    place(x, y)
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(Date.now())))
  })

  document.addEventListener('mousemove', (e) => {
    if (gliding) return
    place(e.clientX, e.clientY)
  }, true)

  // --- Click ripples ------------------------------------------------------
  // The dot also squashes on press and springs back on release, so the dwell
  // between mousedown and mouseup reads as a deliberate click rather than a
  // ripple appearing out of nowhere.
  document.addEventListener('mouseup', () => {
    cursor.style.transform = 'translate(-50%,-50%) scale(1)'
  }, true)

  document.addEventListener('mousedown', (e) => {
    cursor.style.transform = 'translate(-50%,-50%) scale(0.68)'
    const r = document.createElement('div')
    r.style.cssText = [
      'position:fixed', `top:${e.clientY}px`, `left:${e.clientX}px`,
      'width:10px', 'height:10px',
      'background:rgba(220,60,100,0.35)',
      'border:2px solid rgba(220,60,100,0.85)',
      'border-radius:50%', 'pointer-events:none',
      'z-index:2147483646', 'transform:translate(-50%,-50%)',
      'animation:__hn_ripple .6s ease-out forwards',
    ].join(';')
    document.documentElement.appendChild(r)
    setTimeout(() => r.remove(), 700)
  }, true)

  // --- Keystroke badges ---------------------------------------------------
  const tray = document.createElement('div')
  tray.id = '__hn_keys'
  tray.style.cssText = [
    'position:fixed', 'right:12px', 'bottom:12px',
    'display:flex', 'flex-direction:column', 'align-items:flex-end',
    'gap:4px', 'pointer-events:none', 'z-index:2147483646',
  ].join(';')
  document.documentElement.appendChild(tray)

  // --- Nuke the webpack-dev-server runtime error overlay ------------------
  // The dev server mounts an iframe (#webpack-dev-server-client-overlay) at
  // max z-index whenever there's a compile/runtime warning. Iframes intercept
  // mouse events even with parent pointer-events:none, so once it's up the
  // cursor dot stops tracking and the recording shows no pointer. Kill it
  // every time it appears.
  const killWebpackOverlay = () => {
    for (const id of ['webpack-dev-server-client-overlay', 'webpack-dev-server-client-overlay-div']) {
      const el = document.getElementById(id)
      if (el) el.remove()
    }
  }
  killWebpackOverlay()
  new MutationObserver(killWebpackOverlay).observe(document.documentElement, { childList: true, subtree: true })

  // --- Highlight API -------------------------------------------------------
  // Accepts an element, a selector, or a static {x,y,width,height} rect. `id`
  // is optional - when omitted one is generated and returned, so raw
  // `window.__highlight({selector, label})` works without the caller having to
  // invent unique ids (two id-less calls would otherwise collide).
  window.__hn_highlights = {}
  let __hn_hlSeq = 0

  window.__highlight = ({ element, selector, rect, label, color = '#ff3333', id }) => {
    const el = element || (selector ? document.querySelector(selector) : null)
    if (!el && !rect) return null
    const hid = id || `__hn_hl_${++__hn_hlSeq}`
    const overlay = document.createElement('div')
    overlay.id = hid
    overlay.style.cssText = `position:fixed;box-sizing:border-box;border:2px solid ${color};border-radius:3px;pointer-events:none;z-index:2147483646;padding:0;`
    let lbl = null
    if (label) {
      lbl = document.createElement('div')
      lbl.textContent = label
      lbl.style.cssText = `position:absolute;width:max-content;background:${color};color:white;font-size:11px;padding:1px 5px;border-radius:2px;`
      overlay.appendChild(lbl)
    }
    document.documentElement.appendChild(overlay)
    // The frame never leaves the viewport, and neither does its label. A target
    // that is flush with the viewport (a full-height drawer, a full-width
    // table) used to lose every side of the box that fell outside it and, with
    // the top side, the label drawn above it.
    const EDGE = 3
    const PAD = 6
    let placed = ''
    const place = (r) => {
      const x = r.left ?? r.x, y = r.top ?? r.y
      const left = Math.max(x - PAD, EDGE)
      const top = Math.max(y - PAD, EDGE)
      const right = Math.min(x + r.width + PAD, window.innerWidth - EDGE)
      const bottom = Math.min(y + r.height + PAD, window.innerHeight - EDGE)
      const at = `${left},${top},${right},${bottom}`
      if (at === placed) return
      placed = at
      overlay.style.left = left + 'px'
      overlay.style.top = top + 'px'
      overlay.style.width = Math.max(0, right - left) + 'px'
      overlay.style.height = Math.max(0, bottom - top) + 'px'
      if (!lbl) return
      // Above the frame when there is room, which is the usual place. With no
      // room above it goes beside the frame, and inside its corner when there
      // is no room beside it either.
      const st = lbl.style
      const beside = left - EDGE - 8
      st.top = st.bottom = st.left = st.right = 'auto'
      if (top >= 22) {
        st.whiteSpace = 'nowrap'
        st.maxWidth = 'none'
        st.bottom = 'calc(100% + 4px)'
        st.left = '-2px'
      } else if (beside >= 160) {
        st.whiteSpace = 'normal'
        st.maxWidth = Math.min(340, beside) + 'px'
        st.top = '8px'
        st.right = 'calc(100% + 8px)'
      } else {
        st.whiteSpace = 'normal'
        st.maxWidth = Math.max(60, right - left - 20) + 'px'
        st.top = '6px'
        st.left = '6px'
      }
      // A long label on a box near the right edge would still run off screen.
      const over = lbl.getBoundingClientRect().right - (window.innerWidth - EDGE)
      if (over > 0 && st.left !== 'auto') st.left = (parseFloat(st.left) - over) + 'px'
    }
    if (el) {
      // Follow the element through scrolls and layout shifts.
      const track = () => {
        if (!document.getElementById(hid)) return
        place(el.getBoundingClientRect())
        requestAnimationFrame(track)
      }
      requestAnimationFrame(track)
    } else {
      place(rect)
    }
    window.__hn_highlights[hid] = overlay
    return hid
  }

  window.__removeHighlight = (id) => {
    const el = document.getElementById(id)
    if (el) el.remove()
    delete window.__hn_highlights[id]
  }

  window.__clearHighlights = () => {
    for (const [id, el] of Object.entries(window.__hn_highlights)) {
      if (el && el.parentNode) el.remove()
    }
    window.__hn_highlights = {}
  }

  // --- Banner API ----------------------------------------------------------
  // Narrative label near the top of frame ("Adding a service to show live
  // update"). Pass {duration} to auto-remove, otherwise __removeBanner(id).
  // Multiple banners stack.
  let __hn_bnSeq = 0
  const bannerWrap = document.createElement('div')
  bannerWrap.id = '__hn_bannerWrap'
  bannerWrap.style.cssText = [
    'position:fixed', 'top:12px', 'left:50%', 'transform:translateX(-50%)',
    'display:flex', 'flex-direction:column', 'align-items:center',
    'gap:6px', 'pointer-events:none', 'z-index:2147483647',
    // `width:max-content` is what makes the cap mean 80vw. With `width:auto`
    // the wrapper is shrink-to-fit against the space from `left:50%` to the
    // right edge, i.e. 50vw, and the translate that re-centres it happens after
    // that width is decided - so the effective cap was 50vw and `max-width`
    // never bound. Sizing to content first hands `max-width` the decision.
    'width:max-content', 'max-width:80vw',
  ].join(';')
  document.documentElement.appendChild(bannerWrap)

  const bannerCSS = document.createElement('style')
  bannerCSS.textContent = `
    @keyframes __hn_bannerIn { from { opacity:0; transform:translateY(-6px); } to { opacity:1; transform:translateY(0); } }
    @keyframes __hn_bannerOut { from { opacity:1; } to { opacity:0; transform:translateY(-6px); } }
  `
  document.documentElement.appendChild(bannerCSS)

  window.__banner = (text, opts = {}) => {
    const id = `__hn_bn_${++__hn_bnSeq}`
    const el = document.createElement('div')
    el.id = id
    el.textContent = text
    el.style.cssText = [
      `background:${opts.color || 'rgba(18,18,22,0.92)'}`, 'color:#fff',
      'font:600 13px/1.3 ui-monospace,SFMono-Regular,Menlo,monospace',
      'padding:8px 14px', 'border-radius:6px',
      'border:1px solid rgba(255,255,255,0.15)',
      'box-shadow:0 4px 12px rgba(0,0,0,0.5)',
      'animation:__hn_bannerIn .25s ease-out forwards',
      // Wraps. A banner that clipped to an ellipsis was unreadable exactly
      // where there was most to read, which is the case the reading-time hold
      // exists for. The wrapper is already capped at 80vw, so long text grows
      // downwards instead of running off the side.
      'white-space:normal', 'overflow-wrap:anywhere', 'text-align:center',
      'max-width:100%',
    ].join(';')
    bannerWrap.appendChild(el)
    if (opts.duration > 0) setTimeout(() => window.__removeBanner(id), opts.duration)
    return id
  }

  window.__removeBanner = (id) => {
    const el = document.getElementById(id)
    if (!el) return
    el.style.animation = '__hn_bannerOut .25s ease-out forwards'
    setTimeout(() => el.remove(), 260)
  }

  window.__clearBanners = () => {
    document.querySelectorAll('[id^="__hn_bn_"]').forEach((el) => el.remove())
  }

  // --- Keystroke badges (with bare modifier hold support) -------------------
  const __hn_heldMods = {}

  document.addEventListener('keydown', (e) => {
    const key = e.key

    if (['Control', 'Meta', 'Alt', 'Shift'].includes(key)) {
      if (__hn_heldMods[key]) return
      const b = document.createElement('div')
      b.textContent = `${key === 'Meta' ? '⌘' : key} (hold)`
      b.style.cssText = [
        'background:rgba(18,18,22,0.92)', 'color:#fff',
        'font:600 11px/1 ui-monospace,SFMono-Regular,Menlo,monospace',
        'padding:6px 9px', 'border-radius:4px',
        'border:1px solid rgba(255,255,255,0.15)',
      ].join(';')
      tray.appendChild(b)
      __hn_heldMods[key] = b
      return
    }

    for (const [mod, badge] of Object.entries(__hn_heldMods)) {
      badge.remove()
      delete __hn_heldMods[mod]
    }

    const parts = []
    if (e.ctrlKey) parts.push('Ctrl')
    if (e.metaKey) parts.push('⌘')
    if (e.altKey) parts.push('Alt')
    if (e.shiftKey && key.length > 1) parts.push('Shift')
    parts.push(key === ' ' ? 'Space' : key)

    const b = document.createElement('div')
    b.textContent = parts.join('+')
    b.style.cssText = [
      'background:rgba(18,18,22,0.92)', 'color:#fff',
      'font:600 11px/1 ui-monospace,SFMono-Regular,Menlo,monospace',
      'padding:6px 9px', 'border-radius:4px',
      'border:1px solid rgba(255,255,255,0.15)',
      'animation:__hn_keyfade 1.2s ease-out forwards',
    ].join(';')
    tray.appendChild(b)
    setTimeout(() => b.remove(), 1300)
  }, true)

  document.addEventListener('keyup', (e) => {
    if (__hn_heldMods[e.key]) {
      __hn_heldMods[e.key].remove()
      delete __hn_heldMods[e.key]
    }
  }, true)
}

async function connect({ newTab = false } = {}) {
  const browser = await chromium.connectOverCDP(CDP)
  // This workspace's own context in the shared browser (cdp.mjs): "the active tab" is this workspace's.
  const ctx = await workspaceContext(browser, CDP)
  let page
  let createdPage = false
  if (newTab || ctx.pages().length === 0) {
    page = await ctx.newPage()
    createdPage = true
  } else {
    page = ctx.pages()[0]
  }
  return { browser, ctx, page, createdPage }
}

async function disconnect({ browser, page, createdPage }) {
  if (createdPage) { try { await page.close() } catch { /* ignore */ } }
  try { await browser.close() } catch { /* ignore */ }
}

async function installOverlay(page, ctx) {
  // addInitScript runs on every future navigation.
  await ctx.addInitScript(OVERLAY_SCRIPT)
  // Also install on the currently-loaded document, if any.
  try { await page.evaluate(OVERLAY_SCRIPT) } catch { /* about:blank etc. */ }
}

async function screenshot(url, out, opts) {
  const conn = await connect(opts)
  if (url && url !== '-') await conn.page.goto(url, { waitUntil: 'networkidle' })
  await conn.page.screenshot({ path: out, fullPage: true })
  console.log(`saved ${out}`)
  await disconnect(conn)
}

async function goto(url, opts) {
  const conn = await connect(opts)
  await conn.page.goto(url, { waitUntil: 'networkidle' })
  console.log(`navigated to ${url}`)
  await disconnect(conn)
}

async function evalJs(expr, opts) {
  const conn = await connect(opts)
  const result = await conn.page.evaluate(expr)
  console.log(JSON.stringify(result, null, 2))
  await disconnect(conn)
}

// Uses CDP Page.startScreencast to capture frames, then ffmpeg to assemble webm.
// Overlay (URL bar + cursor + click/key indicators) is injected before capture.
async function record(url, out, durationMs, opts) {
  await runRecording(out, opts, async (page) => {
    if (url && url !== '-') await page.goto(url, { waitUntil: 'domcontentloaded' })
    await new Promise(r => setTimeout(r, Number(durationMs) || 10_000))
  })
}

// Deterministic PRNG. Every "human" variation below draws from this, so a
// rerun of the same script produces the same settles and the same keystroke
// cadence. Override with $RECORD_SEED.
function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v

// Minimum-jerk reach profile (the standard model of a human arm movement),
// warped so peak velocity lands early. Result: quick acceleration, long
// deceleration into the target, which is what a real pointer does.
const reachProfile = (t) => {
  const w = Math.pow(t, 0.85)
  return 10 * w ** 3 - 15 * w ** 4 + 6 * w ** 5
}

// How long a viewer needs to read a piece of on-screen text: a fixation cost
// to notice and locate it, plus a words-per-minute budget.
//
// The ceiling is a runaway guard, not a pacing knob. It used to be 3000ms,
// which silently cut every banner longer than eleven words - a 26-word label
// was being held at an implied 520wpm, i.e. not readable, in exactly the case
// where reading time matters most. If a beat computes to something absurd the
// answer is shorter text, not a shorter hold, so the cap sits far above any
// sane banner and `say()` warns before it bites.
//
// WORD_MS is the one number that sets it: milliseconds of hold per word shown.
// Every piece of text the recorder puts on screen - a banner, a highlight's
// label - is held for `base + words * WORD_MS`. 240 is 250 words a minute.
// `RECORD_WORD_MS` changes it for a whole recording; `{ wordMs }` (or the older
// `{ wpm }`) changes it for one call.
const WORD_MS = Number(process.env.RECORD_WORD_MS) > 0 ? Number(process.env.RECORD_WORD_MS) : 240
function readingTime(text, opts = {}) {
  const { base = 350, min = 650, max = 12_000 } = opts
  const wordMs = opts.wordMs ?? (opts.wpm ? 60_000 / opts.wpm : WORD_MS)
  const words = (String(text ?? '').trim().match(/\S+/g) || []).length
  return Math.round(clamp(base + words * wordMs, min, max))
}

// The beat before an action: one length, for every kind of action. The viewer
// gets the same quarter second to see what is about to happen whether it is a
// press, a first keystroke, a key chord, a scroll, or the page being navigated
// or reloaded.
//
//   click       the pointer arrives, holds still for the beat, then presses
//   type        the click moves the focus; the beat passes before the first character
//   typeText    the beat, then the first character
//   key press   page.keyboard.press waits the beat first
//   scroll      scrollTo / wheel called by the script wait the beat first
//   navigation  page.goto / reload / goBack / goForward wait the beat first
//
// The last three only wait once the script has called startRecording(): a
// goto during off-camera setup is not something anybody is watching.
// PRE_CLICK_MS and PRE_TYPE_MS are the same number under their older names.
const PRE_ACTION_MS = 250
const PRE_CLICK_MS = PRE_ACTION_MS
const PRE_TYPE_MS = PRE_ACTION_MS

// Longest hold that is not tied to text or to a UI condition before `pause`
// complains. The symmetric guard to `say`'s 6.5s reading warning: `say` catches
// "too much text to hold", this catches "no text at all, held anyway".
const PAUSE_WARN_MS = 1200

// Selectors that mean "this view is still loading" in the Rancher dashboard.
const SPINNERS = [
  '.loading-indicator', '[data-testid="loading-indicator"]',
  '.data-loading', '.icon-spinner', '.loading',
]

// Which pages have a live helper layer, and how to reach that layer's `idle`.
//
// `Locator` in playwright-core is a module-level class: every page in the
// process shares one prototype. Patching `waitFor` on it therefore patches it
// for pages this recorder knows nothing about, and a patch that closed over one
// page's ramble would drive the wrong pointer (or a dead one, once that page is
// closed). So the patch is installed once, keyed on the locator's own page, and
// falls through to the original for any page without a helper layer. The patch
// is removed again when the last live page is disposed.
const LIVE_PAGES = new WeakMap()
const LOCATOR_PATCHES = new Map()   // Locator.prototype -> { raw, own, live }

// Build interaction helpers for record-script.
//
// Pointer motion is interpolated: every gesture is a straight, eased path made
// of many small mouse-move steps, ending on the target, with a quarter-second
// hold before the button goes down. Typing has variable inter-key
// timing that slows at word boundaries and punctuation. Waits are expressed as
// "wait for the condition, then hold only as long as a person needs to read
// what appeared" rather than as fixed sleeps.
function buildHelpers(page) {
  // Kept for backwards compatibility: scripts written against the old helpers
  // use these as waitForTimeout arguments.
  const MOVE_DELAY = 180
  const TYPE_DELAY = 60

  const rand = mulberry32(Number(process.env.RECORD_SEED) || 0xC0FFEE)
  const rnd = (a, b) => a + rand() * (b - a)
  // The idle ramble gets its own stream, seeded once from the main one. It is
  // paced by the wall clock, so how many values it spends depends on CDP
  // latency and on how long the page took - and anything it drew from the main
  // stream would shift every gesture after it by an amount that depends on the
  // machine. Off its own stream it cannot: main-stream consumption stays a
  // function of the script alone.
  const rambleRand = mulberry32((rand() * 4294967296) >>> 0)
  const sleep = (ms) => new Promise(r => setTimeout(r, Math.max(0, ms)))

  const loc = (sel) => typeof sel === 'string' ? page.locator(sel) : sel

  // --- Network quiet tracking ---------------------------------------------
  // Rancher holds websockets open forever, so waitForLoadState('networkidle')
  // never resolves. Count only the requests that actually gate rendering.
  let inflight = 0
  let lastNetChange = Date.now()
  const gating = (req) => !['websocket', 'eventsource', 'media', 'ping'].includes(req.resourceType())
  page.on('request', (r) => { if (gating(r)) { inflight++; lastNetChange = Date.now() } })
  const done = (r) => { if (gating(r)) { inflight = Math.max(0, inflight - 1); lastNetChange = Date.now() } }
  page.on('requestfinished', done)
  page.on('requestfailed', done)

  // --- Pointer state -------------------------------------------------------
  // Starts near the middle of the viewport so the first gesture glides in from
  // somewhere plausible instead of teleporting from off-screen.
  let ptr = { x: 640, y: 400 }
  let primed = false

  // Two pieces of code can want the pointer at the same time: a gesture (a
  // glide, a scroll, the press inside `click`) and the idle ramble running
  // underneath a wait. `pointerBusy` is held by the gesture; the ramble stands
  // aside while it is set and picks up from wherever the gesture left the
  // cursor. Without this, an `idle(...)` wrapped around a wait that overlaps a
  // click would have two writers fighting over the mouse.
  let pointerBusy = 0
  let driftActive = false
  let rambleMoving = 0

  // Claiming the pointer is not instant: a ramble step can already be in flight
  // over CDP, and that one cannot be cancelled, only waited for. Without the
  // drain, a stray 1-2px ramble move lands between mousedown and mouseup, which
  // is enough to read as a drag to anything watching for one. Bounded, so a
  // hung page delays a click rather than hanging it.
  async function acquirePointer() {
    pointerBusy++
    for (let i = 0; i < 40 && rambleMoving; i++) await sleep(5)
  }
  const releasePointer = () => { pointerBusy-- }

  // Captured before `installLiveWaits` wraps `page.mouse` so the recorder's own
  // moves go straight out rather than back through the wrapper.
  const bindIf = (o, k) => typeof o?.[k] === 'function' ? o[k].bind(o) : null
  const rawMouse = {
    move: bindIf(page.mouse, 'move'),
    down: bindIf(page.mouse, 'down'),
    up: bindIf(page.mouse, 'up'),
    click: bindIf(page.mouse, 'click'),
    dblclick: bindIf(page.mouse, 'dblclick'),
  }

  // The dot is on screen wherever the pointer is from the moment there is a
  // page to draw it in, and `runRecording` puts it back after every load, so
  // no frame of a recording is without a cursor.
  page.__hnPtr = { ...ptr }
  page.evaluate(([x, y]) => window.__hn_place?.(x, y, true), [ptr.x, ptr.y]).catch(() => {})

  // The beat before an action that is not a click (see PRE_ACTION_MS). Off
  // camera it is nothing: `recordingStarted` is called when capture begins.
  let onCamera = false
  const recordingStarted = () => {
    onCamera = true
    // The dot is on screen from the first frame, where the pointer is, rather
    // than appearing out of nowhere at the start of the first move.
    page.__hnPtr = { ...ptr }
    page.evaluate(([x, y]) => window.__hn_place?.(x, y, true), [ptr.x, ptr.y]).catch(() => {})
  }
  async function beat() {
    if (onCamera) await sleep(PRE_ACTION_MS)
  }

  async function moveTo(x, y) {
    page.__hnPtr = { x, y }
    await rawMouse.move(x, y)
    ptr = { x, y }
    primed = true
  }

  // One eased traversal from the current pointer position to (tx, ty), in a
  // straight line: every step is on the segment between the two, so the cursor
  // goes directly at its target. It used to bow sideways by up to 45px and, on
  // longer travel, sail past and pull back; together with a detour before a
  // scroll that read as the pointer going across and then down rather than
  // toward anything. The pace is unchanged - same duration for the distance,
  // same quick start and long deceleration. Driven by wall time rather than
  // step index so CDP round-trip latency does not stretch the gesture.
  async function glide(tx, ty, opts = {}) {
    // `opts.rng` lets a caller whose own loop count depends on the page (see
    // `scrollTo`) run this gesture off a local stream, so the main stream's
    // draw count stays a function of the script and not of the machine.
    const from = { ...ptr }
    const dist = Math.hypot(tx - from.x, ty - from.y)
    if (!primed) { await moveTo(from.x, from.y) }
    if (dist < 1.5) { await moveTo(tx, ty); return }

    const duration = clamp(180 + 0.6 * dist, 240, 800) * (opts.speed ?? 1)
    // Stepping is paced by the CDP round trip, not by this sleep. Measured
    // in-page under a live screencast (mousemove timestamps over six
    // full-width glides): a step every 14-17ms, 15-16ms overall - about twice
    // the rate the idle ramble runs at, and near the capture period measured on
    // the same recording (raw frame arrivals: median 16ms, mean 14-15ms, p10-p90
    // 8-20ms). So a gesture is the part of a recording where frames mostly do
    // NOT tie: 8-16% of consecutive captured frames came out byte-identical
    // inside gesture motion, against most of them during the holds either side,
    // where the ramble's 28ms sets the pace (see STEP_MS and `drift`). That
    // split holds only while the round trip stays where it is. Driving from
    // wall time keeps the gesture the length it claims to be whatever the
    // round trip does.
    await acquirePointer()
    try {
      // Stepped in the page, one position per output frame (see `__hn_place`
      // in the overlay): the dot is on every thirtieth-of-a-second position of
      // the eased line whatever a frame costs to capture, and `warp` records
      // when each was drawn so the encode can space them evenly. Never faster
      // than real time, so on a quick link this is simply the timed glide.
      // A whole number of output frames, each exactly one frame long: a step
      // a hair shorter or longer than a frame drifts against the 30fps grid
      // until two positions land in one frame and the dot skips.
      const steps = Math.max(2, Math.round(duration / 1000 * 30))
      const dt = 1000 / 30
      const stepTo = (x, y, last) => page.evaluate(
        ([x, y, last]) => (typeof window.__hn_place === 'function' ? window.__hn_place(x, y, last) : null), [x, y, last],
      ).catch(() => null)
      const began = await stepTo(from.x, from.y, false)
      if (began != null) {
        const warp = page.__hnWarp || (page.__hnWarp = { shift: 0, knots: [] })
        const cap = page.__hnCapture
        const v0 = began - warp.shift
        const t0 = Date.now()
        let px = Math.round(from.x), py = Math.round(from.y)
        for (let i = 1; i <= steps; i++) {
          const t = i === steps ? 1 : reachProfile(i / steps)
          // Aim at where the target is now, not where it was when the glide
          // began. A page that shifts under the pointer (a banner inserted
          // and removed, a row re-rendering) then bends the path gently onto
          // the target, the way a hand follows what it is reaching for,
          // instead of arriving beside it and correcting afterwards.
          if (opts.track) {
            const now = await opts.track().catch(() => null)
            if (now) { tx = now.x; ty = now.y }
          }
          const x = from.x + (tx - from.x) * t, y = from.y + (ty - from.y) * t
          const placed = await stepTo(x, y, i === steps)
          // Wait for the frame that shows this position, and pin it to its
          // place on the video's clock: step i of the glide, whenever it was
          // really captured. A step that did not move the dot a whole pixel
          // draws no frame, so there is nothing to wait for.
          const moved = Math.round(x) !== px || Math.round(y) !== py
          px = Math.round(x); py = Math.round(y)
          let shownAt = null
          if (placed != null && moved && cap?.capturing()) {
            // Two frames, not one: the first to arrive after the dot was
            // placed can be one that was already on its way and still shows
            // the position before. The one after it cannot.
            const inFlight = await cap.frameAfter(placed)
            const shown = inFlight == null ? null : await cap.frameAfter(inFlight + 0.01)
            if (shown != null) {
              warp.shift = Math.max(warp.shift, shown - (v0 + i * dt))
              warp.knots.push({ real: shown, shift: warp.shift })
              shownAt = shown
            }
          }
          // When (on the browser's clock) the dot came to rest on the target:
          // `click` measures the beat before its press from here.
          if (i === steps && placed != null) page.__hnArrivedAt = shownAt ?? placed
          const due = t0 + i * dt
          if (Date.now() < due) await sleep(due - Date.now())
        }
        // The pointer itself arrives in one event, once the dot has. Events
        // sent during the glide would only slow the frames down further.
        await moveTo(tx, ty)
      } else {
        // No overlay in this page (a script that never recorded): move the
        // real pointer along the line by the clock, as before.
        const t0 = Date.now()
        for (;;) {
          const raw = (Date.now() - t0) / duration
          const t = raw >= 1 ? 1 : reachProfile(raw)
          await moveTo(from.x + (tx - from.x) * t, from.y + (ty - from.y) * t)
          if (raw >= 1) break
          await sleep(4)
        }
      }
    } finally { releasePointer() }
    ptr = { x: tx, y: ty }
  }

  // --- Idle pointer motion --------------------------------------------------
  // OFF by default. The ramble below was on for every hold, on the theory that
  // a perfectly still pointer reads as generated — but in a bug reproduction it
  // reads as a cursor wandering in circles while nothing happens, which draws
  // the eye away from the thing the video is about. Set
  // `RECORD_CURSOR_RAMBLE=1` to bring it back.
  //
  // Nothing else depends on it. Frame emission is held up by the overlay's 1px
  // rAF keepalive canvas (see the injected overlay above), not by pointer
  // motion, so a still cursor still yields a hold at wall-clock length rather
  // than a compressed one.
  const IDLE_RAMBLE = /^(1|true|on|yes|ramble)$/i.test(process.env.RECORD_CURSOR_RAMBLE || '')
  //
  // What the ramble does when it is on: a hand resting on a mouse never holds
  // still, and a pointer that holds one pixel for half a second is the loudest
  // tell that a video was generated.
  //
  // The pointer rambles: a heading that random-walks, a speed that never drops
  // to zero, and a pull back towards where the hand is resting so the whole
  // excursion stays inside ~18px. Constant-ish speed is the point - a sum of
  // sines has moments of zero velocity, and those land as long still runs.
  //
  // Consecutive captured frames are NOT all distinct, and cannot be. Capture
  // runs at a 15-17ms median period (58-68fps, the overlay's rAF keepalive
  // driving it) and emission at 28ms, so `1 - 15/28` of frame pairs must show a
  // position the previous frame already showed. Measured live on the 2.5s
  // opening hold of three recordings: 49.4%, 41.0%, 49.4% repeated, against
  // 47%, 39%, 47% predicted. What the ramble actually buys is that the repeats
  // stay isolated - longest still run 3-4 frame intervals, 0.050-0.060s - not
  // that no two frames ever tie.
  //
  // How far the cursor moves between two captured frames is NOT speed x frame
  // interval. A captured frame shows the last position that was dispatched, so
  // a frame-to-frame delta spans one *or two* emitter steps depending on where
  // the frame boundary falls. The bound is therefore
  //
  //     v_max x (frame_period + step_period)
  //
  // = 55 x 1.22 px/s over 15 + 28ms ~= 2.9px at the median frame period, with a
  // floor of 0: the walk can double back inside a frame. Measured live
  // (cursor-dot centroid, 58.2-68.3fps, three runs): min 0.00, p25 0.00, median
  // 0.34-0.99, mean 0.79-0.92, p90 2.07-2.14, max 2.50-3.29px. Evaluated per
  // pair against that pair's own interval, 2 of 170 sit above the bound by
  // under 20% - the frame times are arrival times, and delivery jitter moves a
  // boundary by more than that. Treat the formula as the shape of the ceiling.
  //
  // STEP_MS paces emission off the wall clock instead of "whatever the round
  // trip cost, plus 4". Below it the loop cannot outrun the target; above it the
  // round trip is the pace and the sleep contributes nothing, which is the
  // regime where the duplicate rate climbs further (it cannot be driven to zero
  // from here: no amount of sleeping makes CDP answer faster).
  //
  // Everything random in here comes off `rambleRand`, never the main stream:
  // both how many iterations a hold runs *and* how many holds there are depend
  // on timing (a `settle` that finds three spinners instead of five is three
  // holds instead of five), so a single draw from the main stream anywhere in
  // this path would desynchronise every gesture after it. One local stream per
  // call, so a given hold's shape depends only on how many holds preceded it.
  const TAU = Math.PI * 2
  // Target emission period for the ramble. A wall-clock target rather than a
  // fixed trailing sleep: on a fast link it stops the loop spending round trips
  // nobody sees, and on a slow one it adds nothing on top of the round trip the
  // way `sleep(4)` did. It sits *above* the 15-17ms capture period, not below
  // it - which is where the duplicate-frame rate above comes from. Lowering it
  // would not fix that: at 8ms of synthetic round trip the emitter still cannot
  // beat the compositor, and every step costs a CDP round trip nobody sees.
  const STEP_MS = 28
  async function drift(shouldStop) {
    // Still cursor: hold the pointer where the last gesture left it and just
    // wait the caller out. Same contract as the ramble — return when
    // `shouldStop()` says the wait is over — so `pause`, `idle` and `settle`
    // behave identically either way.
    if (!IDLE_RAMBLE) {
      while (!shouldStop()) await sleep(20)
      return
    }
    // Another ramble already owns the pointer (a `pause` inside an `idle`, or
    // nested `idle`s - and `settle` is both, since every locator wait inside it
    // is an `idle` of its own). Two would fight, so wait it out - and then take
    // over, rather than staying in the poll for the rest of the caller's wait.
    // Standing down permanently is how `settle`'s network-quiet phase, which
    // has no inner wait to ramble for it, ended up frozen.
    while (!shouldStop() && driftActive) await sleep(20)
    if (shouldStop()) return
    driftActive = true
    let warned = false
    try {
      if (!primed) { try { await moveTo(ptr.x, ptr.y) } catch { /* reported below */ } }
      const local = mulberry32((rambleRand() * 4294967296) >>> 0)
      const lrnd = (a, b) => a + local() * (b - a)
      let home = { ...ptr }
      const speed = lrnd(35, 55)        // px/s
      const radius = lrnd(6.5, 9)       // px, soft bound on the excursion
      const turn = lrnd(1.8, 3.2)       // rad/s of heading wander
      let ang = lrnd(0, TAU)
      let phase = lrnd(0, TAU)
      let x = ptr.x, y = ptr.y
      // One frame in the past, not "now": a first step with dt=0 emits the
      // position the pointer is already at, and that duplicate is a
      // pixel-identical frame pair at capture rate - the exact thing the
      // ramble exists to prevent.
      let last = Date.now() - 16
      while (!shouldStop()) {
        // A real gesture owns the pointer (a glide, a scroll, the press inside
        // `click`). Stand aside, then pick up from wherever it left the cursor.
        if (pointerBusy) {
          await sleep(15)
          x = ptr.x; y = ptr.y; home = { ...ptr }; last = Date.now() - 16
          continue
        }
        const now = Date.now()
        const dt = Math.min(0.12, (now - last) / 1000)
        last = now
        ang += (local() * 2 - 1) * turn * dt
        // Steer home, harder the further out it has wandered.
        const ox = x - home.x, oy = y - home.y
        const r = Math.hypot(ox, oy)
        if (r > 0.5) {
          const homeAng = Math.atan2(-oy, -ox)
          let diff = ((homeAng - ang + Math.PI * 3) % TAU) - Math.PI
          ang += diff * Math.min(1, (r / radius) ** 2) * Math.min(1, 6 * dt)
        }
        phase += dt * 2.1
        const v = speed * (1 + 0.22 * Math.sin(phase))   // never near zero
        x += Math.cos(ang) * v * dt
        y += Math.sin(ang) * v * dt
        // A move can be rejected mid-navigation. Say so once and keep the hold
        // alive rather than throwing: the caller's wait still has to finish,
        // and a rejected ramble used to leave the rest of it frozen in silence.
        rambleMoving++
        let failed = null
        try { await moveTo(x, y) } catch (e) { failed = e } finally { rambleMoving-- }
        if (failed) {
          if (!warned) {
            console.error(`drift(): pointer move failed (${failed.message}); retrying, this part of the hold has no motion.`)
            warned = true
          }
          x = ptr.x; y = ptr.y; home = { ...ptr }; last = Date.now() - 16
          await sleep(30)
          continue
        }
        // Pace off the wall clock: whatever the round trip cost comes out of
        // the target, so the emission period is STEP_MS on a fast link and the
        // round trip on a slow one. The 1ms floor is there to yield, not to add.
        await sleep(Math.max(1, STEP_MS - (Date.now() - now)))
      }
    } finally { driftActive = false }
  }

  // Run an await that has nothing to do with the pointer (a UI wait, a
  // navigation) with the idle drift going underneath it, so waiting for the
  // page does not freeze the cursor either.
  async function idle(work) {
    let over = false
    const task = (async () => {
      try { return await (typeof work === 'function' ? work() : work) } finally { over = true }
    })()
    // `drift` handles a failing mouse move itself, so anything that lands here
    // is unexpected. It must not take the wait down with it, but it must not
    // be swallowed either - a silent catch is how the rest of a wait ends up
    // frozen with nothing in the log to explain it.
    const motion = drift(() => over).catch((e) => {
      console.error(`idle(): pointer ramble stopped (${e && e.message}); the rest of this wait is frozen.`)
    })
    const [result] = await Promise.all([task, motion])
    return result
  }

  // --- Scrolling ------------------------------------------------------------
  // `scrollIntoViewIfNeeded` jumps the page in a single frame: measured against
  // the dashboard's main scroller, 556px between one rendered frame and the
  // next. That was the one gesture left in a recording that still teleported -
  // the cursor glided while the document under it cut. This eases the same
  // travel over a few hundred milliseconds instead, one step per rendered
  // frame. Measured live on 332px of that scroller: 38-45 steps over three
  // runs, one of them 1,1,1,2,3,3,4,5,7,5,10,9,12,10,14,15,17,18,22,22,16,15,
  // 17,19,13,12,10,9,8,7,6,4,8,2,2,1,1,1 - accelerate, peak, decelerate. The
  // count is duration/render period, so it moves with the frame rate: the same
  // travel came out as 15-16 much larger steps back when render ran ~25fps.
  async function wheel(dy, opts = {}) {
    const R = opts.rng ?? rand
    const dist = Math.abs(dy)
    if (dist < 8) return
    if (!primed) await moveTo(ptr.x, ptr.y)
    const dir = dy < 0 ? -1 : 1
    // The tween runs inside the page rather than as a stream of CDP wheel
    // events. Measured: under an active screencast each round-tripped
    // `mouse.wheel` costs 40-140ms, so the scroll lands in 6-10 jumps of up to
    // 140px - the same teleport in smaller pieces. Animating in the page puts
    // exactly one eased step on every rendered frame, and still fires real
    // scroll events on whichever container a wheel would have moved.
    await acquirePointer()
    try {
      await page.evaluate(({ x, y, delta, fixedDuration }) => new Promise((resolve) => {
        const scrollerFor = (el) => {
          for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
            const s = getComputedStyle(n)
            if (/(auto|scroll|overlay)/.test(s.overflowY) && n.scrollHeight > n.clientHeight + 4) return n
          }
          return document.scrollingElement || document.documentElement
        }
        const el = scrollerFor(document.elementFromPoint(x, y) || document.body)
        const prevBehavior = el.style.scrollBehavior
        el.style.scrollBehavior = 'auto'   // do not fight a CSS smooth-scroll
        const from = el.scrollTop
        // Clamp to what the scroller can actually give before the tween starts.
        // Unclamped, a request past the end spends its whole deceleration half
        // pressed against the boundary: measured on a `wheel(-600)` against a
        // scroller with ~330px left, the per-frame steps ran
        // -2,-4,-6,-9,-14,-17,-22,-25,-32,-38,-45,-49,-63 and then simply
        // stopped - all acceleration, no arrival. Clamping first means the ease
        // describes the travel that exists, so the scroll still lands softly.
        const room = Math.max(0, el.scrollHeight - el.clientHeight)
        const d = Math.max(-from, Math.min(delta, room - from))
        if (Math.abs(d) < 1) { el.style.scrollBehavior = prevBehavior; return resolve(0) }
        // Duration follows the clamped distance for the same reason.
        const duration = fixedDuration ?? Math.max(380, Math.min(1600, 260 + 1.5 * Math.abs(d)))
        const ease = (t) => t < 0.5 ? 4 * t ** 3 : 1 - Math.pow(2 - 2 * t, 3) / 2
        const t0 = performance.now()
        const step = () => {
          const t = Math.min(1, (performance.now() - t0) / duration)
          el.scrollTop = from + d * ease(t)
          if (t < 1) return requestAnimationFrame(step)
          el.style.scrollBehavior = prevBehavior
          resolve(d)
        }
        requestAnimationFrame(step)
      }), {
        // Which scroller moves is decided by a point on screen, the way a wheel
        // decides it. Callers that know what they are scrolling towards (see
        // `scrollTo`) pass the target's own position, so a pointer parked over
        // the side nav does not scroll the side nav instead of the content.
        x: Math.round(clamp(opts.at?.x ?? ptr.x, 2, (page.viewportSize()?.width ?? 1280) - 2)),
        y: Math.round(clamp(opts.at?.y ?? ptr.y, 2, (page.viewportSize()?.height ?? 720) - 2)),
        delta: dir * dist, fixedDuration: opts.duration ?? null,
      })
    } finally { releasePointer() }
    await sleep(90 + R() * 80)   // the page comes to rest before the hand acts
  }

  // Bring a target into comfortable view by scrolling, not by jumping. Falls
  // back to Playwright's instant scroll only when the tween cannot move it at
  // all (nested scrollers, or a target with no box), so a script never fails
  // to reach something just because the scroll is prettier now.
  async function scrollTo(target, opts = {}) {
    const l = loc(target)
    const vp = page.viewportSize() || { width: 1280, height: 720 }
    const margin = opts.margin ?? 90
    // How many attempts this loop runs is decided by the page, not by the
    // script, so anything drawn inside it would shift the main stream by an
    // amount that depends on what the page did. One draw, then spend a local
    // stream seeded from it - see `drift` for the same treatment.
    const rng = mulberry32((rand() * 4294967296) >>> 0)
    const box2 = () => idle(() => l.boundingBox({ timeout: opts.timeout ?? 5000 }).catch(() => null))
    for (let attempt = 0; attempt < 3; attempt++) {
      // Short timeout: if the element is not there yet this is not the call
      // that should spend 30s finding out - the click/hover that follows will
      // report it properly. Wrapped in `idle` because Playwright spends that
      // timeout with the pointer parked otherwise.
      const box = await box2()
      if (!box) { await l.scrollIntoViewIfNeeded().catch(() => {}); return }
      let dy = 0
      if (box.y < margin) dy = box.y - margin
      else if (box.y + box.height > vp.height - margin) dy = box.y + box.height - (vp.height - margin)
      if (Math.abs(dy) < 8) return
      // The pointer stays where it is while the page scrolls. It used to be
      // taken to the middle of the viewport above the target first, which made
      // the move that followed a second leg at right angles to the first.
      await wheel(dy, { at: { x: box.x + box.width / 2, y: box.y + box.height / 2 }, rng })
      const after = await box2()
      if (!after || Math.abs(after.y - box.y) < 4) {
        if (attempt >= 1) { await l.scrollIntoViewIfNeeded().catch(() => {}); return }
      }
    }
  }

  // The whole of a move: one straight glide that ends on the target. No
  // overshoot and correction - the cursor stops where it is going.
  async function reach(tx, ty, target) {
    const l = target ? loc(target).first() : null
    const track = l && (async () => {
      const box = await l.boundingBox({ timeout: 500 })
      return box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null
    })
    await glide(tx, ty, track ? { track } : {})
  }

  // A hand does not leave a button on the frame it pressed it. The pointer
  // stays for the beat after a press before it goes anywhere, which is also
  // what gives the page time to settle before the next target is measured: a
  // move that set off at once aimed at wherever a banner the click had just
  // flashed up had pushed things.
  let lastPressAt = 0
  async function afterPress() {
    const left = lastPressAt + PRE_ACTION_MS - Date.now()
    if (left > 0) await sleep(left)
  }

  async function centreOf(target) {
    await afterPress()
    const l = loc(target)
    await scrollTo(l)
    // `boundingBox()` has its own actionability wait: on a target that is not
    // there yet it can sit for seconds, and it does that with the pointer
    // parked unless the ramble is running underneath it.
    const box = await idle(() => l.boundingBox())
    if (!box) return null
    return { box, x: box.x + box.width / 2, y: box.y + box.height / 2 }
  }

  async function move(target, opts = {}) {
    const p = await centreOf(target)
    if (!p) { await loc(target).hover(); await sleep(MOVE_DELAY); primed = true; return }
    await reach(p.x, p.y, target)
    // The target can move while the pointer is on its way - a banner the page
    // inserts and removes, a row re-rendering. Arriving where it used to be
    // leaves the cursor resting on nothing, so look again and close the gap.
    const now = await loc(target).first().boundingBox().catch(() => null)
    if (now) {
      const nx = now.x + now.width / 2, ny = now.y + now.height / 2
      if (Math.hypot(nx - ptr.x, ny - ptr.y) > 3) await reach(nx, ny, target)
    }
    await sleep(opts.settle ?? rnd(60, 130))   // settle: the hand arrives before the finger acts
  }

  // --- Page animations, captured in slow motion ------------------------------
  //
  // A glide is stepped one captured frame at a time, so it is smooth however
  // slowly frames arrive (see `glide`). A CSS transition is not: it runs on the
  // page's clock, and where capture manages a few frames a second a 0.5s
  // drawer slide lands in the video as two of them. So whatever starts a
  // transition runs in here: the page's animations and the timers set while it
  // is slowed run at `rate`, every frame of the motion gets captured, and the
  // stretch goes onto the same warp a glide uses so the encode plays it back at
  // the speed it really has. Nothing animating costs a few hundred
  // milliseconds of real time and none of the video's.
  const SMOOTH_RATE = Number(process.env.RECORD_SMOOTH_RATE) > 0 ? Math.min(1, Number(process.env.RECORD_SMOOTH_RATE)) : 0.1
  let animationCdp = null
  const SLOW_TIMERS = () => {
    if (window.__hnSlow) return
    const realSet = window.setTimeout
    const realClear = window.clearTimeout
    const slow = window.__hnSlow = { rate: 1, on: false, live: new Map() }
    const fire = (id) => {
      const t = slow.live.get(id)
      if (!t) return
      slow.live.delete(id)
      if (typeof t.fn === 'function') t.fn(...t.args)
      else (0, eval)(t.fn)
    }
    window.setTimeout = function (fn, ms, ...args) {
      if (!slow.on) return realSet.call(window, fn, ms, ...args)
      const delay = Number(ms) || 0
      const id = realSet.call(window, () => fire(id), delay / slow.rate)
      slow.live.set(id, { fn, args, delay, at: performance.now(), native: id, slowed: true })
      return id
    }
    window.clearTimeout = function (id) {
      const t = slow.live.get(id)
      if (!t) return realClear.call(window, id)
      slow.live.delete(id)
      return realClear.call(window, t.native)
    }
    slow.start = (rate) => { slow.rate = rate; slow.on = true }
    // A timer set while slowed still has slowed time left on it. Put the rest
    // back on the real clock, or a five second toast outlives the recording.
    slow.stop = () => {
      const now = performance.now()
      for (const [id, t] of slow.live) {
        if (!t.slowed) continue
        realClear.call(window, t.native)
        t.native = realSet.call(window, () => fire(id), Math.max(0, t.delay - (now - t.at) * slow.rate))
        t.slowed = false
      }
      slow.on = false
      slow.rate = 1
    }
  }
  // Something on the page (not the overlay) is part-way through a transition
  // or an animation that ends. A spinner never ends, so it does not count.
  const ANIMATING = () => document.getAnimations().some((a) => {
    if (a.playState !== 'running') return false
    if (String(a.animationName || '').startsWith('__hn')) return false
    const el = a.effect && a.effect.target
    if (el && el.closest && el.closest('[id^="__hn_"]')) return false
    const timing = a.effect && a.effect.getComputedTiming ? a.effect.getComputedTiming() : null
    return !timing || Number.isFinite(timing.endTime)
  })

  async function smoothly(trigger, opts = {}) {
    const rate = opts.rate ?? SMOOTH_RATE
    if (!(rate > 0 && rate < 1) || !page.__hnCapture?.capturing()) return trigger()
    const pageNow = () => page.evaluate(() => Date.now())
    let began = null
    try {
      animationCdp = animationCdp || await page.context().newCDPSession(page)
      await animationCdp.send('Animation.enable')
      await page.evaluate(SLOW_TIMERS)
      await page.evaluate((r) => window.__hnSlow.start(r), rate)
      await animationCdp.send('Animation.setPlaybackRate', { playbackRate: rate })
      began = await pageNow()
    } catch (e) {
      console.error(`smoothly: could not slow the page (${String(e && e.message).split('\n')[0]}); this transition is recorded in real time`)
    }
    if (began != null && typeof opts.onBegan === 'function') opts.onBegan(began)
    try {
      const result = await trigger()
      if (began != null) {
        // Long enough for the page to start what the trigger caused, then for
        // as long as it is still moving, up to `max` of the video's own time.
        const deadline = Date.now() + (opts.max ?? 2000) / rate
        let still = 0
        await sleep(120)
        while (Date.now() < deadline && still < 2) {
          still = (await page.evaluate(ANIMATING).catch(() => false)) ? 0 : still + 1
          if (still < 2) await sleep(80)
        }
        if (still < 2) console.error(`smoothly: the page was still animating after ${opts.max ?? 2000}ms; moving on`)
      }
      return result
    } finally {
      if (began != null) {
        const ended = await pageNow().catch(() => null)
        await animationCdp.send('Animation.setPlaybackRate', { playbackRate: 1 }).catch(() => {})
        await page.evaluate(() => window.__hnSlow && window.__hnSlow.stop()).catch(() => {})
        if (ended != null && ended > began) {
          // The same knots a glide leaves: across the stretch the video's clock
          // advances `rate` as fast as the real one, and everything after it
          // is moved back by what was dropped.
          const warp = page.__hnWarp || (page.__hnWarp = { shift: 0, knots: [] })
          const before = warp.shift
          for (let real = began + 50; real < ended; real += 50) {
            warp.knots.push({ real, shift: before + (real - began) * (1 - rate) })
          }
          warp.shift = before + (ended - began) * (1 - rate)
          warp.knots.push({ real: ended, shift: warp.shift })
        }
      }
    }
  }

  async function click(target, opts = {}) {
    const { smooth, ...pressOpts } = opts
    const l = loc(target)
    page.__hnArrivedAt = null
    await move(target, { settle: 0 })
    // Arrived; hold still for the beat before the press. A dead sleep on
    // purpose - this is the one hold where the cursor must not move.
    await sleep(PRE_CLICK_MS)
    // Playwright runs its own actionability wait *inside* `click()`, with the
    // pointer wherever it was. Do the visibility half of that wait out here,
    // with the ramble underneath, so the only frozen part is the press itself
    // (~55-105ms). The rest of the actionability check is normally instant by
    // this point, because `move` already resolved the element's box.
    await idle(() => l.first().waitFor({ state: 'visible', timeout: 10_000 })).catch(() => {})
    // `delay` is the dwell between mousedown and mouseup. Zero reads as a
    // machine; 55-105ms is what a person's finger does. The pointer is owned
    // for the press so a ramble running under some outer wait cannot drag the
    // cursor out from under the button between mousedown and mouseup.
    //
    // Playwright also moves the pointer itself, to the point it is about to
    // press. Left to choose, that is the element's centre as it is *now*, and
    // an element that shifted a few pixels since the glide (a label drawn over
    // it, a row re-rendering) made the dot hop there in one frame. So if it
    // has moved, travel the difference first, and then tell Playwright to
    // press exactly where the dot already is.
    let position
    if (pressOpts.position === undefined) {
      const box = await l.first().boundingBox().catch(() => null)
      if (box) {
        const cx = box.x + box.width / 2, cy = box.y + box.height / 2
        if (Math.hypot(cx - ptr.x, cy - ptr.y) > 1.5) {
          await glide(cx, cy)
          await sleep(PRE_CLICK_MS)
        }
        position = { x: ptr.x - box.x, y: ptr.y - box.y }
      }
    }
    // The press is what starts a drawer sliding or a menu fading, so it runs
    // in slow motion (see `smoothly`). `{ smooth: false }` presses in real time.
    const press = () => l.click({ delay: Math.round(rnd(55, 105)), ...(position ? { position } : {}), ...pressOpts })
    // Between the dot coming to rest and the press, the video should hold
    // for the beat above and no longer. What the recorder does in that gap
    // (the actionability checks, setting up slow motion: several round trips
    // to a browser that may be across the cluster) is not the user's hand,
    // and left in it reads as input lag: the cursor sits on the button for
    // half a second before anything happens. The frames in that gap show the
    // same still cursor on the same idle page, so dropping them from the
    // video's clock (the same warp a glide uses) cuts nothing anyone sees.
    const arrivedAt = page.__hnArrivedAt
    const dropDeadTime = (pressAt) => {
      if (arrivedAt == null || pressAt == null || !page.__hnCapture?.capturing()) return
      const keep = PRE_CLICK_MS + 40
      const extra = pressAt - arrivedAt - keep
      if (!(extra > 30)) return
      const warp = page.__hnWarp || (page.__hnWarp = { shift: 0, knots: [] })
      warp.knots.push({ real: arrivedAt + keep, shift: warp.shift })
      warp.shift += extra
      warp.knots.push({ real: pressAt, shift: warp.shift })
    }
    await acquirePointer()
    try {
      if (smooth === false) {
        dropDeadTime(await page.evaluate(() => Date.now()).catch(() => null))
        await press()
      } else {
        await smoothly(press, { ...(typeof smooth === 'object' ? smooth : {}), onBegan: dropDeadTime })
      }
    } finally { releasePointer(); lastPressAt = Date.now() }
  }

  async function type(target, text, opts = {}) {
    await click(target)
    // The click moved the focus; the caret sits in the field for the beat
    // before the first character. `lead: false` because this is that beat.
    await sleep(PRE_TYPE_MS)
    await typeText(text, { ...opts, lead: false })
  }

  // Variable-cadence typing. The first keystroke lands after a beat (the hand
  // finding the keys, not a longer gap *after* character one, which reads as
  // the second character lagging), the first few characters run slightly slow
  // and then settle into a rhythm, gaps stretch after spaces and punctuation,
  // and there is the occasional short think-pause.
  async function typeText(text, opts = {}) {
    const base = opts.delay || TYPE_DELAY
    const chars = [...String(text)]
    if (opts.lead !== false && chars.length) await sleep(PRE_ACTION_MS)
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i]
      await page.keyboard.type(ch)
      if (i === chars.length - 1) break
      const warmup = i < 3 ? 1.3 - 0.1 * i : 1      // settles by the 4th key
      let d = base * rnd(0.55, 1.5) * warmup
      if (ch === ' ') d += base * rnd(0.5, 1.2)
      else if ('.,;:!?/\\-_@()[]{}'.includes(ch)) d += base * rnd(0.8, 1.6)
      if (rand() < 0.05) d += base * rnd(2, 4)
      await sleep(d)
    }
  }

  // A hold that is not dead air: the pointer wanders continuously for the whole
  // hold (see `drift`). Emission is slower than capture, so ~41-49% of frame
  // pairs do repeat a position; what the ramble guarantees is that they stay
  // isolated - measured longest still run 0.050-0.060s, against the 18.9s
  // freezes this replaced. `{ still: true }` opts out and really does freeze the
  // pointer - only use it when the frame has its own motion.
  async function pause(ms, opts = {}) {
    const total = Math.max(0, Math.round(ms))
    if (total <= 0) return
    // A live cursor makes a hold *look* recorded; it does not make it earn its
    // place. A long beat with nothing to read and nothing loading is still the
    // video sitting and waiting, so warn on it the way `say` warns on a banner
    // too long to read. `{ ack: true }` is the acknowledgement; holds that
    // `read`/`say` derive from actual on-screen text pass `tied` and never warn.
    if (total > PAUSE_WARN_MS && !opts.tied && !opts.ack) {
      const why = opts.legacy
        ? 'page.waitForTimeout() is a guess by construction - use waitFor()/settle() for a UI wait and say()/read() for a reading beat'
        : 'keep untied beats under ~1.2s, or pass { ack: true } if the frame really needs it'
      console.error(`pause(): ${total}ms hold with nothing tied to it. ${why}.`)
    }
    // Under about three captured frames there is nothing to ramble through:
    // spinning up a hold, priming the pointer and tearing it down again costs
    // more than the two or three frames it could move on. The idiom this
    // protects is the hand-rolled `page.mouse.move` loop with a short wait
    // between steps - those raw moves now claim the pointer and publish where
    // they left it, so a longer hold inside such a loop is merely pointless
    // rather than actively harmful.
    if (opts.still || total < 120) { await sleep(total); return }
    // `drift` primes the pointer, so the first hold of a recording is never a
    // frame with no cursor in it at all.
    const t0 = Date.now()
    await drift(() => Date.now() - t0 >= total)
  }

  // Hold for as long as the given text takes to read (or a literal ms count).
  // Tied to text by definition, so it never trips the untied-hold warning.
  async function read(textOrMs, opts = {}) {
    // A script written before `banner` and `highlight` held their own text
    // follows them with `read(sameText)`. That text has just been held for
    // its reading time; holding it again doubles the pause.
    if (typeof textOrMs === 'string' && textOrMs === justHeld.text && Date.now() - justHeld.at < 250) return
    await pause(typeof textOrMs === 'number' ? textOrMs : readingTime(textOrMs, opts), { ...opts, tied: true })
  }

  // Wait for the view to actually be ready: spinners gone, then a short quiet
  // window with no gating requests in flight. Returns as soon as both hold,
  // so a page that is ready in 200ms costs 200ms. Never blocks past `timeout`.
  // The idle drift runs underneath both waits, so a slow view does not buy the
  // video a frozen cursor on top of a frozen page.
  // On camera a view that never goes quiet (a detail page with live lists)
  // would hold the video still for the whole timeout, so once recording the
  // default wait is short and says so. An explicit `timeout` is left alone.
  let settleWarned = false
  async function settle(opts = {}) {
    const onCamera = !!page.__hnCapture?.capturing()
    const { quiet = 400, timeout = onCamera ? 1500 : 8000, spinners = SPINNERS } = opts
    if (onCamera && opts.timeout === undefined && !settleWarned) {
      settleWarned = true
      console.error('settle: called after startRecording(), so it waits 1.5s at most instead of 8s. Wait on the element that means the view is ready (waitFor) rather than on the network.')
    }
    await idle(async () => {
      const deadline = Date.now() + timeout
      for (const sel of spinners) {
        const left = deadline - Date.now()
        if (left <= 0) break
        try { await page.locator(sel).first().waitFor({ state: 'hidden', timeout: left }) } catch { /* absent or stuck */ }
      }
      while (Date.now() < deadline) {
        if (inflight === 0 && Date.now() - lastNetChange >= quiet) return
        await sleep(60)
      }
    })
  }

  // `.first()` so a selector that happens to match several elements is a wait,
  // not a strict-mode violation. Waiting is never ambiguous the way a click is.
  async function waitFor(target, opts = {}) {
    await idle(() => loc(target).first().waitFor(opts))
  }

  // --- Annotations ----------------------------------------------------------
  //
  // Every one of these is a call into the overlay, and the overlay can
  // genuinely be absent for a moment. It is installed as an init script and
  // re-injected from `page.on('load')`, and that listener is async: a full
  // document load between putting an annotation up and taking it down leaves a
  // fresh `window` whose `__removeHighlight` does not exist yet. An unguarded
  // call there threw `window.__removeHighlight is not a function` out through
  // the script body and past the encode, which discarded a completed recording
  // - 20s of captured frames, no webm at all. Nothing cosmetic is allowed to
  // cost the recording, so every call goes through here: the missing API is a
  // no-op, the destroyed execution context is caught, and either way one stderr
  // line goes out so an annotation that never appeared is not also silent.
  const MISSING = '__hn_no_overlay'
  async function overlayCall(what, fn, arg, target = null) {
    try {
      const r = await (target ? target.evaluate(fn, arg) : page.evaluate(fn, arg))
      if (r === MISSING) {
        console.error(`overlay: ${what} skipped, the overlay is not on this document yet (a page load landed between the annotation and this call)`)
        return null
      }
      return r
    } catch (e) {
      console.error(`overlay: ${what} skipped (${String(e && e.message).split('\n')[0]})`)
      return null
    }
  }

  // Text put on screen is held long enough to read, every time, whichever
  // helper put it there. `say` and `point` are the whole beat (show, hold,
  // remove); `banner` and a labelled `highlight` show the text, hold for its
  // reading time and return with it still up, for the script to act under and
  // remove. `{ hold: 0 }` opts out, for text something else is about to hold.
  let justHeld = { text: null, at: 0 }
  async function holdFor(text, opts, defaults = {}) {
    const hold = opts.hold ?? (text ? readingTime(text, { ...defaults, ...opts }) : 0)
    if (hold > 0) await pause(hold, { tied: true })
    justHeld = { text: text == null ? null : String(text), at: Date.now() }
  }

  async function highlight(target, label, opts = {}) {
    const id = await drawHighlight(target, label, opts)
    await holdFor(label, opts, { base: 550, min: 1000 })
    return id
  }

  async function drawHighlight(target, label, opts = {}) {
    const color = opts.color || '#ff3333'
    return overlayCall('highlight', (el, { label, color }) => (
      typeof window.__highlight === 'function'
        ? window.__highlight({ element: el, label, color })
        : '__hn_no_overlay'
    ), { label, color }, loc(target))
  }

  async function removeHighlight(id) {
    if (!id) return
    await overlayCall('removeHighlight', (id) => (
      typeof window.__removeHighlight === 'function' ? (window.__removeHighlight(id), null) : '__hn_no_overlay'
    ), id)
  }

  async function clearHighlights() {
    await overlayCall('clearHighlights', () => (
      typeof window.__clearHighlights === 'function' ? (window.__clearHighlights(), null) : '__hn_no_overlay'
    ))
  }

  async function banner(text, opts = {}) {
    const id = await drawBanner(text, opts)
    await holdFor(text, opts)
    return id
  }

  async function drawBanner(text, opts = {}) {
    return overlayCall('banner', ({ text, opts }) => (
      typeof window.__banner === 'function' ? window.__banner(text, opts) : '__hn_no_overlay'
    ), { text, opts })
  }

  async function removeBanner(id) {
    if (id) {
      await overlayCall('removeBanner', (id) => (
        typeof window.__removeBanner === 'function' ? (window.__removeBanner(id), null) : '__hn_no_overlay'
      ), id)
    } else {
      await overlayCall('clearBanners', () => (
        typeof window.__clearBanners === 'function' ? (window.__clearBanners(), null) : '__hn_no_overlay'
      ))
    }
  }

  // Show a narrative banner, hold it exactly long enough to be read, drop it.
  // This is the replacement for banner + waitForTimeout(4500) + removeBanner.
  async function say(text, opts = {}) {
    const hold = opts.hold ?? readingTime(text, opts)
    if (hold > 6500 && opts.hold === undefined) {
      console.error(`say(): "${String(text).slice(0, 40)}..." needs ${hold}ms to read. Shorten the banner rather than holding the frame that long.`)
    }
    const id = await drawBanner(text, { color: opts.color })
    await read(hold, opts)
    // `id` is null only if the banner never went up. Do not fall through to
    // `removeBanner()`'s clear-everything branch on the strength of that.
    if (id) await removeBanner(id)
    await pause(140)   // the banner's fade-out is 250ms; do not cut it dead
  }

  // Highlight a thing, hold for its label's reading time, drop it. Moves the
  // pointer onto the target first when the target is a discrete control rather
  // than a whole region, because a person points at what they are looking at.
  async function point(target, label, opts = {}) {
    const p = opts.move === false ? null : await centreOf(target)
    const vp = page.viewportSize() || { width: 1280, height: 720 }
    if (p && p.box.width * p.box.height < vp.width * vp.height * 0.25) {
      await reach(p.x, p.y, target)
      await sleep(rnd(60, 130))
    }
    const id = await drawHighlight(target, label, opts)
    await read(opts.hold ?? readingTime(label ?? '', { base: 550, min: 1000, ...opts }), opts)
    await removeHighlight(id)
  }

  // --- Raw Playwright waits, made live -------------------------------------
  //
  // The helpers above only fix the scripts that use them. Every script that
  // reaches for `page.waitForTimeout(4000)` - which is what scripts written
  // before these helpers existed do, and what a script written from Playwright
  // habit does - freezes the pointer, the page and the compositor for its full
  // duration. Preserving that is preserving the exact defect this recorder
  // exists to remove, so the raw calls are routed through the live-pointer
  // paths instead. One assignment covers every existing and future script,
  // including ones this repo does not own.
  //
  // `page.waitForTimeout` becomes a `pause` (rambling pointer, warning when the
  // hold is long and untied); the condition waits become `idle(...)` so they
  // keep the ramble underneath while they wait. None of these paths calls back
  // into the patched methods, so there is no recursion; `drift` yields to any
  // gesture that owns the pointer and swallows its own move failures, so there
  // is no deadlock and no throw where Playwright would not have thrown.
  //
  // The same treatment goes to raw `page.mouse.*`, for the mirror-image reason:
  // a wait that was registered but not yet awaited leaves a ramble running
  // underneath the script's own `page.mouse.move` loop, and an unwrapped raw
  // move neither claims the pointer nor updates `ptr`, so the ramble keeps
  // steering back to where the last helper left the cursor and interleaves
  // foreign moves into the script's gesture.

  // How long a raw pointer call keeps the ramble at bay after it returns. Long
  // enough to cover the settle-and-press at the end of a hand-rolled move loop
  // (`waitForTimeoutStill(90)` then a click), short enough that a real wait
  // after the loop starts rambling promptly.
  const EXTERNAL_LEASE_MS = 120
  let leaseHeld = false
  let leaseTimer = null
  function renewLease() {
    if (!leaseHeld) { leaseHeld = true; pointerBusy++ }
    if (leaseTimer) clearTimeout(leaseTimer)
    leaseTimer = setTimeout(dropLease, EXTERNAL_LEASE_MS)
    leaseTimer.unref?.()
  }
  function dropLease() {
    if (leaseTimer) { clearTimeout(leaseTimer); leaseTimer = null }
    if (leaseHeld) { leaseHeld = false; pointerBusy-- }
  }

  // Explicit form of the same thing, for a script that drives the pointer by
  // hand for longer than one call: `const done = await ownPointer()` ... then
  // `done({ x, y })` with wherever it left the cursor. Held until released
  // (no expiry), and the release hands back through the normal lease so the
  // ramble does not snap in the instant the script lets go.
  async function ownPointer() {
    renewLease()
    if (leaseTimer) { clearTimeout(leaseTimer); leaseTimer = null }
    // A ramble step can already be in flight over CDP; it cannot be cancelled,
    // only waited for, or it lands *after* the caller's own move.
    for (let i = 0; i < 40 && rambleMoving; i++) await sleep(5)
    let released = false
    return (pos) => {
      if (released) return
      released = true
      if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
        ptr = { x: pos.x, y: pos.y }
        primed = true
      }
      renewLease()
    }
  }

  async function external(fn, pos) {
    const release = await ownPointer()
    try { return await fn() } finally { release(pos) }
  }

  function installLiveWaits() {
    if (page.__hnLiveWaits) return false
    page.__hnLiveWaits = true

    const rawTimeout = page.waitForTimeout.bind(page)
    // Escape hatch for a script that really wants a dead sleep (an off-camera
    // transition, a frame with its own animation).
    page.waitForTimeoutStill = rawTimeout
    page.waitForTimeout = (ms) => pause(ms, { legacy: true })

    // Condition waits: same result, same timeouts, pointer alive throughout.
    // Each is invoked synchronously inside `idle` so the listener-registering
    // ones (`waitForEvent`, `waitForResponse`, `waitForNavigation`) still
    // subscribe before the caller triggers the thing they are waiting for.
    for (const name of [
      'waitForSelector', 'waitForURL', 'waitForResponse', 'waitForRequest',
      'waitForLoadState', 'waitForFunction', 'waitForEvent', 'waitForNavigation',
    ]) {
      const raw = page[name]
      if (typeof raw !== 'function') continue
      page[name] = (...args) => idle(() => raw.apply(page, args))
    }

    // Navigation and key presses are actions like any other, so they get the
    // same beat a click does before they happen. Instance properties: this
    // page and this page's keyboard only.
    for (const name of ['goto', 'reload', 'goBack', 'goForward']) {
      const raw = page[name]
      if (typeof raw !== 'function') continue
      page[name] = async (...args) => { await beat(); return raw.apply(page, args) }
    }
    const kb = page.keyboard
    if (kb && typeof kb.press === 'function' && !kb.__hnBeat) {
      kb.__hnBeat = true
      const rawPress = kb.press.bind(kb)
      kb.press = async (...args) => { await beat(); return rawPress(...args) }
    }

    // Raw pointer calls: claim the pointer for the call plus a short lease, and
    // publish where the caller put the cursor. Instance properties, so this is
    // this page's mouse only. `moveTo` was bound to the originals above, so the
    // recorder's own moves do not come back through here.
    const m = page.mouse
    if (m && !m.__hnLiveWaits) {
      m.__hnLiveWaits = true
      if (rawMouse.move) m.move = (x, y, ...r) => external(() => rawMouse.move(x, y, ...r), { x, y })
      if (rawMouse.click) m.click = (x, y, ...r) => external(() => rawMouse.click(x, y, ...r), { x, y })
      if (rawMouse.dblclick) m.dblclick = (x, y, ...r) => external(() => rawMouse.dblclick(x, y, ...r), { x, y })
      // No coordinates of their own; they still must not have a ramble move
      // land between the press and the release.
      if (rawMouse.down) m.down = (...a) => external(() => rawMouse.down(...a))
      if (rawMouse.up) m.up = (...a) => external(() => rawMouse.up(...a))
    }

    // `locator.waitFor` is the other one scripts reach for directly. It has to
    // be patched on the prototype, since locators are created per call - and in
    // playwright-core that prototype is a module-level class shared by every
    // page in the process. A patch that closed over *this* page's ramble would
    // therefore drive the wrong pointer for a locator belonging to some other
    // page, and a dead one once this page is closed. So the patch is installed
    // once per prototype, resolves the helper layer from the locator's own
    // page, and calls straight through for a page that has none.
    LIVE_PAGES.set(page, { idle })
    try {
      const proto = Object.getPrototypeOf(page.locator('html'))
      if (proto && typeof proto.waitFor === 'function') {
        let entry = LOCATOR_PATCHES.get(proto)
        if (!entry) {
          entry = { raw: proto.waitFor, own: Object.hasOwn(proto, 'waitFor'), live: 0 }
          const { raw } = entry
          proto.waitFor = function (...args) {
            let owner = null
            try { owner = typeof this.page === 'function' ? this.page() : this._frame?.page?.() ?? null } catch { owner = null }
            const live = owner && LIVE_PAGES.get(owner)
            return live ? live.idle(() => raw.apply(this, args)) : raw.apply(this, args)
          }
          LOCATOR_PATCHES.set(proto, entry)
        }
        entry.live++
        patchedProto = proto
      }
    } catch (e) {
      console.error(`record-script: could not make locator.waitFor live (${e.message}); explicit locator waits will hold the pointer still.`)
    }
    return true
  }

  // Undo everything `installLiveWaits` did to shared state. The page-local
  // patches die with the page; the `Locator.prototype` one does not, so it is
  // reference-counted and restored when the last live page lets go of it.
  let patchedProto = null
  function disposeLiveWaits() {
    if (!LIVE_PAGES.has(page)) return
    LIVE_PAGES.delete(page)
    dropLease()
    const entry = patchedProto && LOCATOR_PATCHES.get(patchedProto)
    if (entry && --entry.live <= 0) {
      if (entry.own) patchedProto.waitFor = entry.raw
      else delete patchedProto.waitFor
      LOCATOR_PATCHES.delete(patchedProto)
    }
    patchedProto = null
  }
  // Only the call that actually installed owns the undo; a second
  // `buildHelpers` on the same page early-returns and must not replace it with
  // a closure that has nothing to give back.
  if (installLiveWaits()) page.__hnDisposeLiveWaits = disposeLiveWaits

  return {
    click, type, move, waitFor,
    // Added: slow motion for a page transition something other than a click
    // starts (a key press, a route change). `click` already runs in it.
    smoothly,
    highlight, removeHighlight, clearHighlights,
    banner, removeBanner,
    // Added: pacing helpers so scripts stop hand-rolling sleeps.
    settle, pause, read, readingTime, say, point, typeText,
    // Added: scrolling that does not teleport, and a way to run any other
    // await (page.waitForURL, waitForResponse) without freezing the pointer.
    // The script's own scrolls wait the beat first; the scroll inside a move
    // or a click does not, because that gesture has its beat before the press.
    scrollTo: async (target, opts) => { await beat(); return scrollTo(target, opts) },
    wheel: async (dy, opts) => { await beat(); return wheel(dy, opts) },
    idle,
    // Added: explicit pointer ownership for a script that drives the cursor by
    // hand across several calls. Single `page.mouse.*` calls do not need it.
    ownPointer,
    // Added: the beat itself, for an action none of the above covers (an API
    // call that changes what is on screen), and the switch that turns it on.
    beat, recordingStarted,
    MOVE_DELAY, TYPE_DELAY, WORD_MS, PRE_ACTION_MS, PRE_CLICK_MS, PRE_TYPE_MS,
  }
}

// Run a user-provided playwright script while recording. The script receives:
//
//   input       click(target, opts?)   move(target)   type(target, text, opts?)
//               typeText(text, opts?)   scrollTo(target)   wheel(dy)
//               smoothly(fn, opts?)
//   waiting     waitFor(target, opts?)   settle(opts?)   idle(promiseOrFn)
//   pacing      pause(ms, opts?)   read(textOrMs, opts?)   readingTime(text, opts?)
//   annotation  say(text, opts?)   point(target, label, opts?)
//               highlight / removeHighlight / clearHighlights
//               banner / removeBanner
//   control     page, ctx, startRecording, beat(), PRE_ACTION_MS, WORD_MS
//
// `startRecording` gates frame capture - call it after page load / setup is
// done so the video only captures the interactions, not the initial load.
// Recording stops the moment the script's promise resolves.
// Viewport is pinned to 1280x720, or to RECORD_VIEWPORT=<w>x<h> when set.
//
// Prefer `settle()` over a fixed sleep after navigation, `say`/`point` over
// banner + sleep + removeBanner, and `pause`/`read` over waitForTimeout. All
// of them hold only as long as there is something to wait for or read, and the
// pointer wanders continuously underneath them, so the longest stretch a hold
// sits still for is 0.050-0.060s (see `drift` for what that does and does not
// mean frame by frame).
//
// Scripts that do none of that still get the floor: `buildHelpers` rebinds the
// raw Playwright waits on this page before the script body runs -
// `page.waitForTimeout` becomes a rambling `pause`, and the condition waits
// (`waitForSelector`, `waitForURL`, `waitForResponse`, `locator.waitFor`, ...)
// run inside `idle`. Same durations, same results, live pointer. The dead sleep
// is still available as `page.waitForTimeoutStill(ms)` for an off-camera beat.
// `idle(...)` remains the wrapper for a wait none of those covers.
//
// The script must default-export an async function that accepts
// {page, ctx, startRecording, click, type, move, waitFor, settle, say, point, ...}.
async function recordScript(scriptPath, out, opts) {
  const path = await import('node:path')
  const { pathToFileURL } = await import('node:url')
  const abs = path.resolve(scriptPath)
  const mod = await import(pathToFileURL(abs).href)
  const action = mod.default || mod.run
  if (typeof action !== 'function') {
    throw new Error(`script ${scriptPath} must default-export (or export 'run') an async function ({page, ctx, startRecording, click, type, ...}) => ...`)
  }
  // Always use a new tab so the script doesn't trample on whatever the user is
  // currently looking at, and so the overlay's cursor starts in a clean place.
  // deferCapture: script controls when frames start being saved via startRecording().
  // viewport: pinned for consistent recording output, 1280×720 unless
  // RECORD_VIEWPORT=<w>x<h> asks for another size (a layout bug that only shows
  // wide, or a reviewer who tested at 1920). The caption names whichever it was.
  const [vw, vh] = (process.env.RECORD_VIEWPORT || '1280x720').split('x').map(Number)
  if (!(vw >= 320 && vh >= 240)) throw new Error(`RECORD_VIEWPORT must be <width>x<height>, e.g. 1920x1080 (got ${process.env.RECORD_VIEWPORT})`)
  await runRecording(out, { ...opts, newTab: true, deferCapture: true, viewport: { width: vw, height: vh } }, async (page, ctx, startRecording) => {
    const helpers = buildHelpers(page)
    // `buildHelpers` patches `Locator.prototype`, which outlives the page and
    // the recording. Hand it back whatever the script does.
    try {
      // The beats before navigation, key presses and scrolls only apply once
      // frames are being kept.
      const start = () => { startRecording(); helpers.recordingStarted() }
      await action({ page, ctx, ...helpers, startRecording: start })
    } finally {
      try { page.__hnDisposeLiveWaits?.() } catch { /* nothing left to undo */ }
    }
  })
}

// --- URL strip ---------------------------------------------------------------
//
// The URL bar used to be a fixed element inside the page, which covered the
// bottom 28px of whatever was being recorded. It now lives outside the
// viewport: the recorder notes the frame index at every main-frame navigation
// (Playwright reports pushState, replaceState and hash changes as
// `framenavigated` too), renders one bar image per URL in the browser itself so
// the font matches, and ffmpeg stacks that strip under the captured frames.
// A navigation during capture flashes the strip pink and fades it back over 3s,
// as the in-page bar did.
const STRIP_H = 28
const STRIP_BASE = [18, 18, 22]
const STRIP_FLASH = [139, 43, 69]
const STRIP_FLASH_MS = 3000
const STRIP_FLASH_STEPS = 10

function stripColour(step) {
  if (step === null) return STRIP_BASE
  const t = step / STRIP_FLASH_STEPS
  const ease = 1 - (1 - t) * (1 - t)
  return STRIP_FLASH.map((c, i) => Math.round(c + (STRIP_BASE[i] - c) * ease))
}

async function renderStripImages(ctx, marks, width, dir) {
  const page = await ctx.newPage()
  const files = new Map()
  try {
    await page.setViewportSize({ width, height: STRIP_H })
    const urls = [...new Set(marks.map(m => m.url))]
    for (const [u, url] of urls.entries()) {
      const flashes = marks.some(m => m.url === url && m.flash)
      const steps = flashes ? [null, ...Array.from({ length: STRIP_FLASH_STEPS }, (_, k) => k)] : [null]
      for (const step of steps) {
        const [r, g, b] = stripColour(step)
        await page.setContent(`<!doctype html><html><body style="margin:0"><div id="bar" style="box-sizing:border-box;width:${ width }px;height:${ STRIP_H }px;background:rgb(${ r },${ g },${ b });color:#eaeaea;font:12px/${ STRIP_H }px ui-monospace,SFMono-Regular,Menlo,monospace;padding:0 10px;border-top:1px solid rgba(255,255,255,0.1);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:flex;align-items:center;gap:8px"><span style="opacity:0.55;font-size:11px">URL</span><span></span></div></body></html>`)
        await page.locator('#bar span').nth(1).evaluate((el, text) => { el.textContent = text }, url)
        const file = `${ dir }/strip-${ u }-${ step === null ? 'base' : step }.png`
        await page.locator('#bar').screenshot({ path: file, scale: 'css' })
        files.set(`${ url }\u0000${ step }`, file)
      }
    }
  } finally {
    await page.close().catch(() => {})
  }
  return files
}

// ffmpeg concat-demuxer list that plays the right strip image for every frame.
function stripConcatList(marks, files, totalFrames, fps) {
  const lines = []
  let last = null
  const add = (file, frames) => {
    if (frames <= 0) return
    lines.push(`file '${ file }'`, `duration ${ (frames / fps).toFixed(6) }`)
    last = file
  }
  const flashFrames = Math.max(1, Math.round(STRIP_FLASH_MS / 1000 * fps / STRIP_FLASH_STEPS))
  marks.forEach((m, i) => {
    const end = i + 1 < marks.length ? marks[i + 1].frame : totalFrames
    let at = m.frame
    if (m.flash) {
      for (let k = 0; k < STRIP_FLASH_STEPS && at < end; k++) {
        const n = Math.min(flashFrames, end - at)
        add(files.get(`${ m.url }\u0000${ k }`), n)
        at += n
      }
    }
    add(files.get(`${ m.url }\u0000null`), end - at)
  })
  if (last) lines.push(`file '${ last }'`)
  return lines.join('\n') + '\n'
}

// Shared recording machinery - sets up overlay + screencast, runs the body,
// then stops + ffmpeg-assembles. `body` controls what happens during capture
// (fixed duration for `record`, scripted actions for `recordScript`).
//
// opts.deferCapture: if true, frames are discarded until body calls
// startRecording(). Use for record-script so the initial page load
// (blank → spinner → content) stays out of the video.
async function runRecording(out, opts, body) {
  const conn = await connect(opts)
  // A tab we opened ourselves gets the standard recording size; a tab the user
  // already had open is never resized out from under them.
  const viewport = opts.viewport || (conn.createdPage ? { width: 1280, height: 720 } : null)
  if (viewport) await conn.page.setViewportSize(viewport)
  // Every mode pins the screencast to the page's CSS-pixel viewport, not just
  // record-script. The sidecar runs at devicePixelRatio 2, so unpinned frames
  // come back at twice the size in each axis: several times the bytes and the
  // encode time of the thing anyone actually watches.
  const capSize = viewport
    || conn.page.viewportSize()
    || await conn.page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight })).catch(() => null)
  await installOverlay(conn.page, conn.ctx)
  try { await conn.page.evaluate(OVERLAY_SCRIPT) } catch {}
  // On the page, not the context: the context is the shared browser's, and every other
  // tab in it belongs to somebody else.
  if (RECORD_THEME) {
    await conn.page.addInitScript(PIN_THEME, RECORD_THEME)
    try { await conn.page.evaluate(PIN_THEME, RECORD_THEME) } catch {}
  }
  // addInitScript can miss navigations on CDP connections - re-inject on load.
  conn.page.on('load', async () => {
    try {
      if (RECORD_THEME) await conn.page.evaluate(PIN_THEME, RECORD_THEME).catch(() => {})
      await conn.page.evaluate(OVERLAY_SCRIPT)
      // A new document has a new dot, parked off screen. Put it back where
      // the pointer is, or the cursor vanishes until the next move.
      const at = conn.page.__hnPtr
      if (at) await conn.page.evaluate(([x, y]) => window.__hn_place?.(x, y, true), [at.x, at.y])
    } catch {}
  })
  const client = await conn.page.context().newCDPSession(conn.page)
  const tmpDir = `/tmp/screencast-${Date.now()}`
  await fs.mkdir(tmpDir, { recursive: true })
  let frame = 0
  let capturing = !opts.deferCapture
  // One mark per URL the strip shows, keyed by the frame it starts on. Changes
  // before capture starts all collapse onto frame 0 and do not flash.
  const urlMarks = []
  const markUrl = (url) => {
    if (!url || url === 'about:blank') return
    const at = capturing ? frame : 0
    const prev = urlMarks[urlMarks.length - 1]
    if (prev && prev.url === url) return
    if (prev && prev.frame === at) urlMarks.pop()
    const before = urlMarks[urlMarks.length - 1]
    if (before && before.url === url) return
    urlMarks.push({ frame: at, url, flash: capturing && at > 0 })
  }
  markUrl(conn.page.url())
  conn.page.on('framenavigated', (f) => { if (f === conn.page.mainFrame()) markUrl(f.url()) })
  let t0 = capturing ? Date.now() : 0
  let t1 = 0
  // Everything in here is best-effort: a frame can arrive while the page is
  // being torn down, and an unhandled rejection from the ack would kill the
  // process between the last frame and the encode, losing the whole recording.
  // When each kept frame was drawn, in ms. Frames do not arrive evenly: the
  // browser sends the next one only after the last was acknowledged, and while
  // pointer events are in flight on a slow link it sends none for 200ms at a
  // time. Encoding them as if they were evenly spaced turned that gap into a
  // single frame, so the cursor crossed a third of the screen in it. The
  // stamps are what lets the encode put every frame back where it happened.
  const stamps = []
  // A glide waits for the frame that shows each of its positions (see `glide`).
  const waiters = []
  conn.page.__hnCapture = {
    capturing: () => capturing,
    frameAfter: (t, timeout = 3000) => new Promise((resolve) => {
      const w = { t, resolve }
      waiters.push(w)
      setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) { waiters.splice(i, 1); resolve(null) } }, timeout)
    }),
  }
  client.on('Page.screencastFrame', async ({ data, sessionId, metadata }) => {
    try {
      // Acknowledge first: the write below is the slow half, and the browser
      // holds the next frame until it hears back.
      const ack = client.send('Page.screencastFrameAck', { sessionId }).catch(() => {})
      if (capturing) {
        const at = frame++
        stamps[at] = metadata?.timestamp ? metadata.timestamp * 1000 : Date.now()
        for (let i = waiters.length - 1; i >= 0; i--) {
          if (stamps[at] >= waiters[i].t) { waiters[i].resolve(stamps[at]); waiters.splice(i, 1) }
        }
        await fs.writeFile(`${tmpDir}/f${String(at).padStart(6, '0')}.jpg`, Buffer.from(data, 'base64'))
        t1 = Date.now()
      }
      await ack
    } catch { /* page closed mid-frame */ }
  })
  await client.send('Page.startScreencast', {
    format: 'jpeg', quality: 80, everyNthFrame: 1,
    ...(capSize ? { maxWidth: Math.round(capSize.width), maxHeight: Math.round(capSize.height) } : {}),
  })
  const startRecording = () => { if (!capturing) { capturing = true; t0 = Date.now() } }
  // Frames already on disk are worth more than the throw is. A script that dies
  // at second 20 of a 24s run has still recorded the thing it was demonstrating,
  // and re-running costs minutes; discarding the frames to re-raise immediately
  // is the most expensive possible way to report the error. Encode first, then
  // re-throw, so the exit code and the message are unchanged.
  let bodyError = null
  let stripFiles = null
  try {
    await body(conn.page, conn.ctx, startRecording)
  } catch (err) {
    bodyError = err
  } finally {
    capturing = false
    try { await client.send('Page.stopScreencast') } catch { /* page may be closed */ }
    // The one case the pin cannot win: Rancher's global `ui-theme` setting outranks every
    // user's preference. Say so rather than hand back a pair that silently does not match.
    if (RECORD_THEME && frame > 0) {
      const cls = await conn.page.evaluate(() => document.body?.className || '').catch(() => '')
      if (/\btheme-(light|dark)\b/.test(cls) && !cls.includes(`theme-${ RECORD_THEME }`)) {
        console.error(`RECORD_THEME=${ RECORD_THEME }: the page ended in ${ cls.match(/theme-(light|dark)/)[0] } (a global ui-theme setting on that Rancher?); this recording will not match one made in ${ RECORD_THEME }`)
      }
    }
    if (frame > 0 && urlMarks.length) {
      try {
        stripFiles = await renderStripImages(conn.ctx, urlMarks, Math.floor((capSize?.width || 1280) / 2) * 2, tmpDir)
      } catch (err) {
        console.error(`url strip: could not render (${ err.message || err }); encoding without it`)
      }
    }
    await disconnect(conn)
  }

  // Encode at the rate the frames actually arrived at, not a hardcoded 15.
  // Screencast emits on compositor activity, so the rate is a property of the
  // machine, not a constant: a fixed 15 fps input stretched every recording by
  // a third and turned every pause into a longer one. Measuring keeps playback
  // locked to wall-clock time whatever the compositor does.
  //
  // The ceiling is a guard against a divide-by-a-tiny-elapsed, not a rate
  // policy. It was 60, written when capture ran ~20 fps and could not reach it.
  // The overlay's rAF keepalive now drives capture to 61-68 fps, so 60 clamped
  // the encode below the true rate and stretched playback by up to 13% - the
  // same defect as the original hardcoded 15, arrived at from the other side.
  // Anything the compositor can actually produce must pass through untouched.
  const elapsed = (t1 - t0) / 1000
  if (frame === 0) {
    await fs.rm(tmpDir, { recursive: true, force: true })
    throw bodyError || new Error('no frames captured - the script failed before startRecording(), or the browser sidecar went away mid-run')
  }
  let fps = (frame > 2 && elapsed > 0.5) ? clamp(frame / elapsed, 4, 240) : 15
  let pattern = 'f%06d.jpg'
  // Put the frames on an even timeline by their own stamps: one output frame
  // every 1/30s, each showing the newest captured frame drawn by then. A gap
  // in capture becomes a hold of its true length rather than vanishing, and
  // nothing plays faster or slower than it happened.
  if (frame > 2 && stamps.length === frame && stamps[frame - 1] > stamps[0]) {
    const OUT_FPS = 30
    // A stepped glide took longer to capture than it lasts (see `glide`); its
    // knots say how much real time to drop from each moment on, so the frames
    // of a glide land a thirtieth of a second apart and everything else keeps
    // its real length.
    const knots = (conn.page.__hnWarp?.knots || []).slice().sort((a, b) => a.real - b.real)
    const videoTime = (t) => {
      let lo = -1
      for (let i = 0; i < knots.length && knots[i].real <= t; i++) lo = i
      const v = t - (lo < 0 ? 0 : knots[lo].shift)
      const next = knots[lo + 1]
      return next ? Math.min(v, next.real - next.shift) : v
    }
    for (let i = 0; i < frame; i++) stamps[i] = videoTime(stamps[i])
    for (let i = 1; i < frame; i++) if (stamps[i] < stamps[i - 1]) stamps[i] = stamps[i - 1]
    const total = Math.max(1, Math.round((stamps[frame - 1] - stamps[0]) / 1000 * OUT_FPS) + 1)
    const firstOut = new Array(frame).fill(-1)
    let j = 0
    for (let k = 0; k < total; k++) {
      const t = stamps[0] + k * 1000 / OUT_FPS
      while (j + 1 < frame && stamps[j + 1] <= t) j++
      if (firstOut[j] < 0) firstOut[j] = k
      const src = `${tmpDir}/f${String(j).padStart(6, '0')}.jpg`
      const dst = `${tmpDir}/g${String(k).padStart(6, '0')}.jpg`
      await fs.link(src, dst).catch(() => fs.copyFile(src, dst))
    }
    // The URL marks are in captured-frame numbers; move them onto the new ones.
    for (const m of urlMarks) {
      let k = -1
      for (let i = Math.min(m.frame, frame - 1); i < frame && k < 0; i++) k = firstOut[i]
      m.frame = k < 0 ? total : k
    }
    console.log(`captured ${frame} frames over ${elapsed.toFixed(1)}s (${(frame / Math.max(0.001, elapsed)).toFixed(1)} fps as drawn) -> ${total} frames at ${OUT_FPS} fps`)
    frame = total
    fps = OUT_FPS
    pattern = 'g%06d.jpg'
  } else {
    console.log(`captured ${frame} frames over ${elapsed.toFixed(1)}s -> encoding at ${fps.toFixed(2)} fps`)
  }
  await new Promise((resolve, reject) => {
    // yuv420p needs even dimensions and a viewport can be an odd number of
    // pixels tall, so round down rather than fail the encode.
    const even = 'scale=trunc(iw/2)*2:trunc(ih/2)*2'
    const input = ['-y', '-framerate', fps.toFixed(3), '-i', `${tmpDir}/${pattern}`]
    let video = ['-vf', even]
    if (stripFiles) {
      const list = `${ tmpDir }/strip.txt`
      writeFileSync(list, stripConcatList(urlMarks, stripFiles, frame, fps))
      input.push('-f', 'concat', '-safe', '0', '-i', list)
      video = ['-filter_complex', `[0:v]${ even }[m];[1:v]fps=${ fps.toFixed(3) },format=yuv420p[s];[m]format=yuv420p[m2];[m2][s]vstack=inputs=2:shortest=1`]
    }
    const ff = spawn('ffmpeg', [
      ...input,
      ...video,
      '-c:v', 'libvpx-vp9', '-b:v', '1M', '-pix_fmt', 'yuv420p',
      '-deadline', 'good', '-cpu-used', '4', '-row-mt', '1',
      out,
    ], { stdio: 'inherit' })
    ff.on('exit', code => code === 0 ? resolve() : reject(new Error(`ffmpeg exit ${code}`)))
  })
  await fs.rm(tmpDir, { recursive: true, force: true })
  console.log(`saved ${out}`)
  if (bodyError) {
    console.error(`script failed after ${frame} frames; ${out} holds the recording up to that point`)
    throw bodyError
  }
}

const argv = process.argv.slice(2)
const newTab = argv.includes('--new-tab')
const positional = argv.filter(a => a !== '--new-tab')
const [cmd, ...rest] = positional
const opts = { newTab }
try {
  if (cmd === 'screenshot') await screenshot(rest[0], rest[1] || 'screenshot.png', opts)
  else if (cmd === 'record') await record(rest[0], rest[1] || 'recording.webm', rest[2], opts)
  else if (cmd === 'record-script') await recordScript(rest[0], rest[1] || 'recording.webm', opts)
  else if (cmd === 'goto') await goto(rest[0], opts)
  else if (cmd === 'eval') await evalJs(rest[0], opts)
  else {
    console.error(`Unknown command: ${cmd}`)
    console.error(`Usage: browser.mjs {screenshot|record|record-script|goto|eval} ... [--new-tab]`)
    process.exit(1)
  }
} catch (err) {
  console.error(err.message || err)
  process.exit(1)
}
