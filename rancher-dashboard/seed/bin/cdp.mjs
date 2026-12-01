// Where Chromium's DevTools protocol is, as something that can be connected to.
//
// Chromium refuses a CDP request whose Host header is neither localhost nor an IP address - its
// guard against DNS rebinding - and answers 500 to every request. The shared browser is a
// Kubernetes Service, so the natural way to name it (`github-browser.dev-system.svc.cluster.local`)
// is the one way that cannot work: an agent handed that endpoint got a 500 from every call, and
// had to discover the guard and resolve the name itself before anything would run.
//
// So every script here goes through this. It is written as its own file rather than repeated in
// each one, and the seed lays it out beside both (`$WS/cdp.mjs` and `$WS/bin/cdp.mjs`) so the
// relative import works wherever the script that needs it ended up.
import { lookup } from 'node:dns/promises';

/** The endpoint to connect to: whatever was configured, with any hostname in it resolved. */
export async function cdpEndpoint(configured = '') {
  const raw = (configured || process.env.CLAUDE_BROWSER_CDP || 'http://localhost:9222').trim();

  try {
    const url = new URL(raw);

    // localhost and a bare IP are what Chromium accepts as they are.
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || /^[0-9.]+$/.test(url.hostname) || url.hostname.includes(':')) {
      return url.origin;
    }

    url.hostname = (await lookup(url.hostname)).address;

    return url.origin;
  } catch {
    // An endpoint that cannot be parsed or resolved is handed back as it was: the connect that
    // follows says so far better than a message invented here.
    return raw;
  }
}

/**
 * This workspace's own context in the shared browser, or the browser's default context anywhere else.
 *
 * Every leased workspace drives the one shared Chromium. Until 2026-11-19 every script here took its first
 * context - the default one - so agents in different workspaces were in each other's tabs, shared every
 * cookie (a sign-out anywhere signed everybody out), and the tabs they left open belonged to nobody, so
 * nothing ever closed them. dev-api now hands each workspace a context of its own (`POST /browser/contexts/
 * <workspace>`), with the person's GitHub session copied in, and closes it with all its tabs once nothing
 * has used it for two hours. Asking for it is also what keeps it open, so every script asks.
 *
 * What comes back stands in for a Playwright BrowserContext - `pages()`, `newPage()`, `addInitScript()`,
 * `addCookies()`, `cookies()`, `clearCookies()`, `newCDPSession()` - over that context's tabs only.
 * Playwright files a context it did not create under its default one, so this asks each tab which
 * context it is in, opens new ones there over CDP, and sets cookies in that context's jar. An init script
 * goes on this workspace's tabs, never on somebody else's.
 *
 * `BROWSER_AGENT=<label>` (what browser-lease.sh sets for `<who>`) asks for that agent's own context inside the
 * workspace's instead, started with the workspace context's cookies: the passes of one review then drive the
 * page at once, each in tabs of its own, rather than taking turns for one front tab.
 *
 * Anywhere that is not the shared browser (a sidecar's own Chromium, `BROWSER_CONTEXT=default`), or when
 * dev-api cannot be asked, it is the default context exactly as before.
 *
 *   import { workspaceContext } from './cdp.mjs';
 *
 *   const browser = await chromium.connectOverCDP(endpoint);
 *   const ctx = await workspaceContext(browser, endpoint);
 *   const page = ctx.pages()[0] || await ctx.newPage();
 */
export async function workspaceContext(browser, endpoint = '') {
  const fallback = browser.contexts()[0] || await browser.newContext();
  const id = await workspaceContextId(endpoint);

  return id ? ownContext(browser, fallback, id) : fallback;
}

/** Whether `endpoint` is the shared browser: the same address `$GITHUB_BROWSER_CDP` resolves to. */
async function isSharedBrowser(endpoint) {
  const shared = process.env.GITHUB_BROWSER_CDP;

  if (!shared) {
    return false;
  }
  const [mine, theirs] = await Promise.all([cdpEndpoint(endpoint), cdpEndpoint(shared)]);

  return mine === theirs;
}

async function workspaceContextId(endpoint) {
  const api = process.env.HARNESS_API || process.env.CLAUDE_HARNESS_API;
  const workspace = process.env.HARNESS_PROJECT;

  if (!api || !workspace || process.env.BROWSER_CONTEXT === 'default' || !(await isSharedBrowser(endpoint))) {
    return '';
  }
  const agent = String(process.env.BROWSER_AGENT || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

  try {
    const answer = await fetch(`${ api }/browser/contexts/${ encodeURIComponent(workspace) }${ agent ? `/${ agent }` : '' }`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(15000),
    });
    const body = await answer.json().catch(() => ({}));

    if (!answer.ok || !body.id) {
      throw new Error(body.error || `dev-api answered ${ answer.status }`);
    }

    return body.id;
  } catch (e) {
    console.error(`[cdp] this workspace's own browser context could not be had (${ e.message || e }); using the shared default context, whose tabs are everybody's.`);

    return '';
  }
}

/** The CDP target a Playwright page is: its id, and which context it is in. */
async function targetOf(page) {
  const session = await page.context().newCDPSession(page);

  try {
    return (await session.send('Target.getTargetInfo')).targetInfo;
  } finally {
    await session.detach().catch(() => {});
  }
}

async function ownContext(browser, fallback, id) {
  const mine = [];

  for (const page of fallback.pages()) {
    if ((await targetOf(page).catch(() => null))?.browserContextId === id) {
      mine.push(page);
    }
  }
  const root = await browser.newBrowserCDPSession();
  const scripts = [];
  const adopt = async(page) => {
    for (const [script, arg] of scripts) {
      await page.addInitScript(script, arg);
    }
    mine.push(page);

    return page;
  };

  return {
    /** The context's CDP id, for a script that speaks CDP itself. */
    id,
    browser:  () => browser,
    pages:    () => mine.filter((page) => !page.isClosed()),
    async newPage() {
      const { targetId } = await root.send('Target.createTarget', { url: 'about:blank', browserContextId: id });

      for (let i = 0; i < 100; i++) {
        for (const page of fallback.pages()) {
          if (!mine.includes(page) && (await targetOf(page).catch(() => null))?.targetId === targetId) {
            return adopt(page);
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error('the browser opened a tab in this workspace\'s context and Playwright never saw it');
    },
    async addInitScript(script, arg) {
      scripts.push([script, arg]);
      for (const page of mine) {
        await page.addInitScript(script, arg);
      }
    },
    async addCookies(cookies) {
      // Playwright's -1 for a session cookie is CDP's leaving `expires` out.
      await root.send('Storage.setCookies', { cookies: cookies.map(({ expires, ...c }) => (expires > 0 ? { ...c, expires } : c)), browserContextId: id });
    },
    async cookies() {
      return (await root.send('Storage.getCookies', { browserContextId: id })).cookies;
    },
    async clearCookies() {
      await root.send('Storage.clearCookies', { browserContextId: id });
    },
    newCDPSession: (page) => fallback.newCDPSession(page),
    // The context is dev-api's and outlives the script: closing it is the Tools page's, or idleness's.
    close:         async() => {},
  };
}

/**
 * Drive the browser and always let go of it.
 *
 * A CDP connection is an open websocket, and an open websocket keeps node's event loop alive:
 * a script that connects, does its work and ends without disconnecting does not exit. It has
 * *finished* - the screenshot is written, the answer is printed - and the command hangs anyway.
 * Claude Code then moves it to the background at two minutes and stops it half an hour later,
 * which is a thing that has happened here and cost an agent a slot of its own attention to
 * diagnose (the reproduce probe for issue 12212, 29 September).
 *
 * So the connection is not the caller's to remember. This opens it, hands over a page, and
 * closes both in a `finally` whatever the body did - and arms a watchdog under Claude Code's
 * two-minute threshold, so a script that blocks on something that never answers fails in front
 * of whoever ran it instead of disappearing into the background.
 *
 *   import { withBrowser } from './cdp.mjs';
 *
 *   await withBrowser(async ({ page }) => {
 *     await page.goto(url, { timeout: 30000 });
 *     await page.screenshot({ path: shot });
 *   });
 *
 * `newPage: false` works on the tab that is already in front instead of opening one - which is
 * what a command that continues where the last one left off wants, and what `browser.mjs` does.
 */
export async function withBrowser(run, { newPage = true, deadlineMs = Number(process.env.CDP_DEADLINE_MS || 100000) } = {}) {
  const { chromium } = await import('playwright-core');
  const endpoint = await cdpEndpoint();
  // Unref'd, so it never keeps the process alive by itself - it only fires while something else
  // is holding the loop open, which is exactly the case it is here for.
  const watchdog = setTimeout(() => {
    console.error(`[cdp] still running after ${ Math.round(deadlineMs / 1000) }s against ${ endpoint }; exiting rather than hanging. Raise CDP_DEADLINE_MS if the work really takes longer.`);
    process.exit(3);
  }, deadlineMs);

  watchdog.unref();

  const browser = await chromium.connectOverCDP(endpoint);
  let page = null;

  try {
    const context = await workspaceContext(browser, endpoint);

    page = newPage ? await context.newPage() : (context.pages()[0] || await context.newPage());

    return await run({
      browser, context, page, endpoint,
    });
  } finally {
    // Only the page this opened: a tab somebody else is using is not ours to close. `close()` on
    // a connected browser disconnects this client and leaves the shared Chromium running.
    if (newPage && page) {
      await page.close().catch(() => {});
    }
    await browser.close().catch(() => {});
    clearTimeout(watchdog);
  }
}
