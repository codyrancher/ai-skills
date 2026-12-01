#!/usr/bin/env node
// Side-by-side comparison screenshot of two pages (before/after).
//
// Usage:
//   node /workspace/.claude/skills/my-browser-screenshot-comparison/my-browser-screenshot-comparison.mjs [options]
//
// Options:
//   --url URL                One URL for both panels: the single dev server, with the build
//                            cycled between two runs (needs --side)
//   --side before|after      Capture only this panel now. The comparison is written once
//                            both sides have been captured for the same --output
//   --before-url URL         Full URL for the "before" screenshot (two deployments)
//   --after-url URL          Full URL for the "after" screenshot (two deployments)
//   --before-label TEXT      Label for the before panel (default: "master")
//   --after-label TEXT       Label for the after panel (default: current git branch)
//   --path PATH              Page path appended to both base URLs (use with env vars)
//   --highlight SELECTOR     CSS selector of element to highlight (repeatable, at least one)
//   --wait-for SELECTOR      Wait for this element instead of networkidle (use for dev servers)
//   --scroll-to SELECTOR     Centre this element in the viewport before capturing
//   --settle MS              Extra wait once the page is ready, for layout that moves when late data lands
//   --output PATH            Output file (default: /workspace/screenshots/comparison.png)
//
// Environment variables (fallbacks when flags are not provided):
//   COMPARISON_BEFORE_URL    URL for the "before" deployment
//   COMPARISON_AFTER_URL     URL for the "after" deployment
//   COMPARISON_BEFORE_LABEL  Label for the before panel
//   COMPARISON_AFTER_LABEL   Label for the after panel

import { chromium } from 'playwright-core'
import { promises as fs } from 'node:fs'
import { execSync } from 'node:child_process'
import path from 'node:path'
// This workspace's own context in the shared browser (cdp.mjs, laid out at the workspace's root); the
// browser's default context where there is no such file.
const { workspaceContext } = await import('/workspace/cdp.mjs').catch(() => ({ workspaceContext: async(b) => b.contexts()[0] || await b.newContext() }))

const CDP = process.env.CLAUDE_BROWSER_CDP || 'http://localhost:9222'

const PANEL_WIDTH = 1280
const PANEL_HEIGHT = 720
const HEADER_HEIGHT = 52
const DIVIDER_WIDTH = 4
const HIGHLIGHT_PADDING = 4
const HIGHLIGHT_COLOR = '#ff3333'
const HIGHLIGHT_BORDER_WIDTH = 2

const SIDES = ['before', 'after']
const HEADER_STYLE = {
  before: { word: 'BEFORE', background: '#2a1a1a', title: '#ff6b6b', label: '#cc8888' },
  after:  { word: 'AFTER', background: '#1a1a2a', title: '#6bc5ff', label: '#88aacc' },
}

function fail(message) {
  console.error(`Error: ${message}`)
  process.exit(1)
}

function parseArgs(argv) {
  const args = {
    url:         '',
    side:        '',
    beforeUrl:   process.env.COMPARISON_BEFORE_URL   || '',
    afterUrl:    process.env.COMPARISON_AFTER_URL     || '',
    beforeLabel: process.env.COMPARISON_BEFORE_LABEL  || 'master',
    afterLabel:  process.env.COMPARISON_AFTER_LABEL   || '',
    highlights:  [],
    output:      '/workspace/screenshots/comparison.png',
    path:        '',
    waitFor:     '',
    scrollTo:    '',
    settle:      0,
  }

  for (let i = 0; i < argv.length; i++) {
    switch (argv[i]) {
      case '--url':          args.url         = argv[++i]; break
      case '--side':         args.side        = argv[++i]; break
      case '--before-url':   args.beforeUrl   = argv[++i]; break
      case '--after-url':    args.afterUrl    = argv[++i]; break
      case '--before-label': args.beforeLabel = argv[++i]; break
      case '--after-label':  args.afterLabel  = argv[++i]; break
      case '--highlight':    args.highlights.push(argv[++i]); break
      case '--output':       args.output      = argv[++i]; break
      case '--path':         args.path        = argv[++i]; break
      case '--wait-for':     args.waitFor     = argv[++i]; break
      case '--scroll-to':    args.scrollTo    = argv[++i]; break
      case '--settle':       args.settle      = Number(argv[++i]) || 0; break
    }
  }

  if (args.path) {
    const suffix = args.path.startsWith('/') ? args.path : `/${args.path}`
    if (args.beforeUrl) args.beforeUrl = args.beforeUrl.replace(/\/+$/, '') + suffix
    if (args.afterUrl)  args.afterUrl  = args.afterUrl.replace(/\/+$/, '') + suffix
  }

  if (args.url) {
    args.beforeUrl = args.url
    args.afterUrl = args.url
  }

  if (!args.afterLabel) {
    try {
      args.afterLabel = execSync('git branch --show-current', { encoding: 'utf8', cwd: '/workspace/dashboard' }).trim() || 'current branch'
    } catch {
      args.afterLabel = 'current branch'
    }
  }

  if (args.side && !SIDES.includes(args.side)) {
    fail(`--side expects "before" or "after", got "${args.side}"`)
  }

  if (!args.beforeUrl || !args.afterUrl) {
    fail('give --url with --side (one dev server), or --before-url and --after-url (or COMPARISON_BEFORE_URL / COMPARISON_AFTER_URL)')
  }

  // One run against one URL photographs the same build twice, which is not a comparison.
  if (!args.side && args.beforeUrl === args.afterUrl) {
    fail('both panels point at the same URL. With one dev server, capture each build in its own run: --side after on the fix, put the base build under the page, then --side before (see SKILL.md)')
  }

  if (!args.highlights.length) {
    fail('at least one --highlight is required. A comparison with nothing outlined makes the reader hunt for what changed')
  }

  return args
}

function insidePanel(box) {
  return box.width > 0 && box.height > 0
    && box.x + box.width > 0 && box.x < PANEL_WIDTH
    && box.y + box.height > 0 && box.y < PANEL_HEIGHT
}

async function capturePanel(ctx, side, args) {
  const name = HEADER_STYLE[side].word
  const url = side === 'before' ? args.beforeUrl : args.afterUrl
  const page = await ctx.newPage()

  try {
    await page.setViewportSize({ width: PANEL_WIDTH, height: PANEL_HEIGHT })

    if (args.waitFor) {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 })
      await page.locator(args.waitFor).first().waitFor({ state: 'visible', timeout: 30_000 })
    } else {
      await page.goto(url, { waitUntil: 'networkidle', timeout: 30_000 })
    }

    if (args.settle) await page.waitForTimeout(args.settle)

    if (args.scrollTo) {
      const target = page.locator(args.scrollTo).first()
      if (!(await target.count())) {
        throw new Error(`--scroll-to "${args.scrollTo}" matched nothing in the ${name} panel. Pick an element both builds render, or the two panels will not be framed alike`)
      }
      await target.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }))
      await page.waitForTimeout(300)
    }

    const highlights = []
    let outside = 0
    for (const sel of args.highlights) {
      let boxes = []
      try {
        boxes = await page.$$eval(sel, els => els.map(el => {
          const r = el.getBoundingClientRect()
          return { x: r.x, y: r.y, width: r.width, height: r.height }
        }))
      } catch { /* invalid selector, reported as no match */ }

      if (!boxes.length) console.warn(`Warning: --highlight "${sel}" matched nothing in the ${name} panel`)
      for (const box of boxes) {
        if (insidePanel(box)) highlights.push(box)
        else outside++
      }
    }
    if (outside) {
      console.warn(`Warning: ${outside} highlight(s) fell outside the ${name} panel (try --scroll-to)`)
    }

    const buffer = await page.screenshot({ type: 'png' })

    return {
      side,
      url,
      label: side === 'before' ? args.beforeLabel : args.afterLabel,
      base64: buffer.toString('base64'),
      highlights,
    }
  } finally {
    await page.close()
  }
}

function escapeHtml(str) {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function highlightDivs(highlights) {
  return highlights.map(box => {
    const x = box.x - HIGHLIGHT_PADDING
    const y = box.y - HIGHLIGHT_PADDING
    const w = box.width + HIGHLIGHT_PADDING * 2
    const h = box.height + HIGHLIGHT_PADDING * 2
    return `<div style="
      position:absolute;
      left:${x}px; top:${y}px;
      width:${w}px; height:${h}px;
      border:${HIGHLIGHT_BORDER_WIDTH}px solid ${HIGHLIGHT_COLOR};
      border-radius:3px;
      pointer-events:none;
      box-sizing:border-box;
    "></div>`
  }).join('\n')
}

// One panel: its header bar, its screenshot, and its outlines clipped to the screenshot.
function panelHtml(panel, x) {
  const style = HEADER_STYLE[panel.side]

  return `
  <div style="
    position:absolute; left:${x}px; top:0;
    width:${PANEL_WIDTH}px; height:${HEADER_HEIGHT}px;
    background:${style.background}; border-bottom:1px solid #444;
    padding:8px 16px;
  ">
    <div style="font-size:14px; font-weight:700; color:${style.title}; letter-spacing:0.5px;">
      ${style.word} <span style="font-weight:400; color:${style.label};">(${escapeHtml(panel.label)})</span>
    </div>
    <div style="
      font-size:11px; color:#888;
      font-family:ui-monospace,SFMono-Regular,Menlo,monospace;
      margin-top:2px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
    ">${escapeHtml(panel.url)}</div>
  </div>

  <div style="
    position:absolute; left:${x}px; top:${HEADER_HEIGHT}px;
    width:${PANEL_WIDTH}px; height:${PANEL_HEIGHT}px;
    overflow:hidden;
  ">
    <img src="data:image/png;base64,${panel.base64}" style="
      position:absolute; left:0; top:0;
      width:${PANEL_WIDTH}px; height:${PANEL_HEIGHT}px;
    ">
    ${highlightDivs(panel.highlights)}
  </div>`
}

function pageHtml(width, body) {
  return `<!DOCTYPE html>
<html><head><style>
  * { margin:0; padding:0; box-sizing:border-box; }
  body {
    width:${width}px; height:${HEADER_HEIGHT + PANEL_HEIGHT}px;
    overflow:hidden; background:#1a1a2e;
    font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',system-ui,sans-serif;
  }
</style></head>
<body>
${body}
</body></html>`
}

function comparisonHtml(before, after) {
  const totalWidth = PANEL_WIDTH * 2 + DIVIDER_WIDTH
  const divider = `
  <div style="
    position:absolute; left:${PANEL_WIDTH}px; top:0;
    width:${DIVIDER_WIDTH}px; height:${HEADER_HEIGHT + PANEL_HEIGHT}px;
    background:#444;
  "></div>`

  return pageHtml(totalWidth, panelHtml(before, 0) + divider + panelHtml(after, PANEL_WIDTH + DIVIDER_WIDTH))
}

async function renderPng(ctx, html, width, output) {
  const page = await ctx.newPage()

  try {
    await page.setViewportSize({ width, height: HEADER_HEIGHT + PANEL_HEIGHT })
    await page.setContent(html, { waitUntil: 'load' })
    await page.waitForFunction(() => {
      const imgs = document.querySelectorAll('img')
      return Array.from(imgs).every(img => img.complete && img.naturalWidth > 0)
    })
    await fs.mkdir(path.dirname(output), { recursive: true })
    await page.screenshot({ path: output, type: 'png' })
  } finally {
    await page.close()
  }
}

// A panel captured with --side waits here, beside the output, for its other half. Hidden,
// so a *.png glob over the screenshots directory does not pick the preview up.
function halfPath(args, side, ext) {
  const base = path.basename(args.output).replace(/\.png$/i, '')

  return path.join(path.dirname(args.output), `.${base}.${side}.${ext}`)
}

async function readHalf(args, side) {
  try {
    return JSON.parse(await fs.readFile(halfPath(args, side, 'json'), 'utf8'))
  } catch {
    return null
  }
}

function describe(panel) {
  return `${HEADER_STYLE[panel.side].word} "${panel.label}": ${panel.highlights.length} highlight(s)`
}

async function main() {
  const args = parseArgs(process.argv.slice(2))

  const browser = await chromium.connectOverCDP(CDP)
  const ctx = await workspaceContext(browser, CDP)
  const panels = {}

  try {
    for (const side of args.side ? [args.side] : SIDES) {
      console.log(`Capturing ${HEADER_STYLE[side].word}: ${side === 'before' ? args.beforeUrl : args.afterUrl}`)
      panels[side] = await capturePanel(ctx, side, args)
    }

    if (args.side) {
      const other = SIDES.find(side => side !== args.side)
      const preview = halfPath(args, args.side, 'png')

      await fs.mkdir(path.dirname(args.output), { recursive: true })
      await fs.writeFile(halfPath(args, args.side, 'json'), JSON.stringify(panels[args.side]))
      await renderPng(ctx, pageHtml(PANEL_WIDTH, panelHtml(panels[args.side], 0)), PANEL_WIDTH, preview)

      panels[other] = await readHalf(args, other)
      if (!panels[other]) {
        console.log(`Saved the ${describe(panels[args.side])}`)
        console.log(`Check it: ${preview}`)
        console.log(`Then put the other build under the page and run the same command with --side ${other}`)
        return
      }
    }

    if (!panels.before.highlights.length && !panels.after.highlights.length) {
      throw new Error('no highlight is visible in either panel, so the image would not show what changed. Fix the --highlight selectors or add --scroll-to, then capture again')
    }
    for (const side of SIDES) {
      if (!panels[side].highlights.length) console.warn(`Warning: nothing is outlined in the ${HEADER_STYLE[side].word} panel`)
    }

    console.log('Compositing comparison image...')
    await renderPng(ctx, comparisonHtml(panels.before, panels.after), PANEL_WIDTH * 2 + DIVIDER_WIDTH, args.output)

    for (const side of SIDES) {
      for (const ext of ['json', 'png']) await fs.rm(halfPath(args, side, ext), { force: true })
    }

    console.log(`Saved comparison screenshot: ${args.output} (${describe(panels.before)}, ${describe(panels.after)})`)
  } finally {
    try { await browser.close() } catch {}
  }
}

main().catch(err => {
  console.error(`Error: ${err.message || err}`)
  process.exit(1)
})
