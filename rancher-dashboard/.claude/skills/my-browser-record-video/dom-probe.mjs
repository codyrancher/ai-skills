#!/usr/bin/env node
// Look at the live page before scripting against it: does a selector match, how many times, is it
// visible, where is it, what does it say, how is it styled, what does assistive tech get.
//
//   node dom-probe.mjs [--url <url>] [--styles color,background-color] [--wait <ms>] <selector>...
//
// Without --url it reads the tab you have open and changes nothing in it. With --url it opens a tab
// of its own, loads the URL, probes it and closes it, so it never navigates a page somebody else is
// using. Prints one block per selector; nothing is clicked or hovered.
//
// This replaces the throwaway probe.mjs / probe2..5.mjs / explore.mjs scripts reviews kept writing.

import { chromium } from 'playwright-core'
// This workspace's own context in the shared browser (cdp.mjs, laid out at the workspace's root); the
// browser's default context where there is no such file.
const { workspaceContext } = await import('/workspace/cdp.mjs').catch(() => ({ workspaceContext: async(b) => b.contexts()[0] || await b.newContext() }))

const CDP = process.env.CLAUDE_BROWSER_CDP || 'http://localhost:9222'
const args = process.argv.slice(2)
const opt = (name) => {
  const i = args.indexOf(name)

  if (i < 0) {
    return undefined
  }
  const v = args[i + 1]

  args.splice(i, 2)

  return v
}
const url = opt('--url')
const styles = (opt('--styles') || 'display,visibility,color,background-color,font-size,font-weight,cursor').split(',')
const wait = Number(opt('--wait') || 0)
const selectors = args

if (!selectors.length) {
  console.error('usage: node dom-probe.mjs [--url <url>] [--styles a,b] [--wait <ms>] <selector>...')
  process.exit(2)
}

const browser = await chromium.connectOverCDP(CDP)
const ctx = await workspaceContext(browser, CDP)
let page
let own = false

if (url) {
  page = await ctx.newPage()
  own = true
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {})
} else {
  page = ctx.pages().find((p) => !p.url().startsWith('devtools://')) || ctx.pages()[0]
}
if (wait) {
  await page.waitForTimeout(wait)
}

console.log(`page: ${ page.url() }  viewport: ${ JSON.stringify(page.viewportSize()) }`)
for (const sel of selectors) {
  const found = await page.evaluate(({ sel, styles }) => {
    let nodes

    try {
      nodes = [...document.querySelectorAll(sel)]
    } catch (e) {
      return { error: String(e.message || e) }
    }

    return {
      count: nodes.length,
      items: nodes.slice(0, 5).map((el) => {
        const r = el.getBoundingClientRect()
        const cs = getComputedStyle(el)

        return {
          tag:     el.tagName.toLowerCase() + (el.id ? `#${ el.id }` : '') + [...el.classList].slice(0, 4).map((c) => `.${ c }`).join(''),
          visible: !!(r.width && r.height) && cs.visibility !== 'hidden' && cs.display !== 'none',
          box:     [r.x, r.y, r.width, r.height].map(Math.round),
          inView:  r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth,
          text:    (el.innerText || el.value || '').replace(/\s+/g, ' ').trim().slice(0, 120),
          aria:    Object.fromEntries(['role', 'aria-label', 'aria-labelledby', 'aria-expanded', 'aria-selected', 'aria-disabled', 'disabled', 'data-testid']
            .filter((a) => el.hasAttribute(a)).map((a) => [a, el.getAttribute(a)])),
          style: Object.fromEntries(styles.map((s) => [s, cs.getPropertyValue(s)])),
        }
      })
    }
  }, { sel, styles })

  console.log(`\n${ sel }`)
  if (found.error) {
    console.log(`  invalid selector: ${ found.error }`)
    continue
  }
  console.log(`  ${ found.count } match${ found.count === 1 ? '' : 'es' }${ found.count > 5 ? ' (first 5 shown)' : '' }`)
  for (const it of found.items) {
    console.log(`  - ${ it.tag }  ${ it.visible ? 'visible' : 'HIDDEN' }${ it.inView ? '' : ' (off screen)' }  box=${ it.box.join(',') }`)
    if (it.text) {
      console.log(`    text: ${ it.text }`)
    }
    if (Object.keys(it.aria).length) {
      console.log(`    attrs: ${ JSON.stringify(it.aria) }`)
    }
    console.log(`    style: ${ Object.entries(it.style).map(([k, v]) => `${ k }=${ v }`).join('; ') }`)
  }
}

if (own) {
  await page.close()
}
await browser.close().catch(() => {}) // connectOverCDP: closes the connection, not the sidecar's browser
