// The overlay kit's measured Original frame (kit/src/original.mjs, "Height"): the frame takes its document's full
// height from the kit's own measuring script, so only the page scrolls, and the walls stay: an opaque origin, and in it
// no inline script, no event handler, no javascript: URL and no other file of the plugin runs, even when markup the
// walk would drop is put straight into the frame document (the twins below), each wall checked on its own. Desktop page
// (cc-plugin://, the header CSP's script-src is the plugin's files) and a browser view (http, the header's script-src
// is the page's /p/<token>/ folder). A mail sized by the frame's own height settles (the script stops reporting).
import { join } from 'node:path'
import type { FrameLocator, Page } from '@playwright/test'
import type { HostStatus } from '../../src/main/plugins/host-manager'
import { expect, launchCockpit, test, type Cockpit } from './fixtures'
import { enableWebAccess, openBrowser } from './web-fixtures'

const FIXTURES = join(__dirname, '..', 'fixtures', 'plugins')
const KIT = 'test.kitdemo'

async function link(c: Cockpit): Promise<void> {
  await c.hook('linkPlugin', join(FIXTURES, 'kit-demo'))
  await c.hook('enablePlugin', c.projectDir, KIT)
  const active = async (): Promise<boolean> => (await c.hook<HostStatus>('hostStatus', c.projectDir)).plugins.some((p) => p.id === KIT && p.state === 'active')
  await expect.poll(active, { timeout: 20_000 }).toBe(true)
  // On Linux a linked folder is polled (dev-watch.ts, every 2 s), and the poller's first comparison sometimes reloads
  // the plugin about 2 s after the link though no file changed, which dismisses an overlay opened meanwhile. Past it.
  await c.page.waitForTimeout(2_500)
  await expect.poll(active, { timeout: 20_000 }).toBe(true)
}
async function run(c: Cockpit, command: string): Promise<void> {
  await expect
    .poll(
      async () => {
        try {
          await c.hook('runPluginCommand', c.projectDir, command)
          return true
        } catch {
          return false
        }
      },
      { timeout: 15_000 }
    )
    .toBe(true)
}
const kitDoc = (p: Page): FrameLocator => p.frameLocator('iframe[title="Kit demo"]')

/** The frame fits its document (no scroll inside it), is taller than the page's column, and the column scrolls. */
async function expectMeasured(page: Page): Promise<number> {
  const kit = kitDoc(page)
  const frame = kit.locator('iframe.cc-kit-original-frame')
  await expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-popups', { timeout: 20_000 })
  const inner = kit.frameLocator('iframe.cc-kit-original-frame')
  await expect(inner.locator('.end')).toHaveText('The end of the mail.', { timeout: 20_000 })
  await expect
    .poll(
      () =>
        inner.locator('html').evaluate(() => {
          const root = document.documentElement
          return root.scrollHeight <= window.innerHeight + 1 && window.innerHeight > 1500
        }),
      { timeout: 15_000 }
    )
    .toBe(true)
  const outer = await frame.evaluate((f) => {
    const main = document.getElementById('main')!
    return { frame: f.getBoundingClientRect().height, column: main.clientHeight, scrolls: main.scrollHeight > main.clientHeight }
  })
  expect(outer.frame).toBeGreaterThan(outer.column)
  expect(outer.scrolls).toBe(true)
  return outer.frame
}

/** Every height message the kit page hears from now on, tagged by sender: the real Original frame, a twin, or other. */
async function listen(page: Page): Promise<void> {
  await kitDoc(page)
    .locator('body')
    .evaluate(() => {
      const w = window as unknown as { heard: string[] }
      w.heard = []
      window.addEventListener('message', (e) => {
        const d = e.data as { type?: unknown; via?: unknown } | null
        const real = document.querySelector('iframe.cc-kit-original-frame') as HTMLIFrameElement | null
        const twins = [...document.querySelectorAll('iframe.twin')] as HTMLIFrameElement[]
        const from = real && e.source === real.contentWindow ? 'real' : twins.some((t) => e.source === t.contentWindow) ? 'twin' : 'other'
        w.heard.push(`${from}:${String(d?.type ?? typeof d)}:${String(d?.via ?? '')}`)
      })
    })
}
const heard = (page: Page): Promise<string[]> => kitDoc(page).locator('body').evaluate(() => (window as unknown as { heard: string[] }).heard)

/** The frame's exact meta policy: the kit's, plus script-src the measuring script's one URL beside the kit. */
const META = (script: string): string => `default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'; script-src ${script}`

const EVIL =
  '<script>parent.postMessage({ type: "evil", via: "inline" }, "*")</script>' +
  '<img src="data:image/gif;base64,AAAA" onerror="parent.postMessage({ type: \'evil\', via: \'onerror\' }, \'*\')">' +
  '<a id="js" href="javascript:parent.postMessage({ type: \'evil\', via: \'href\' }, \'*\')">js link</a>'

/** A twin of the Original frame (same sandbox), its document changed by `changes` (string replaces on the srcdoc). */
async function twin(page: Page, cls: string, changes: Array<[string, string]>): Promise<FrameLocator> {
  await kitDoc(page)
    .locator('body')
    .evaluate(
      (body, { cls, changes }) => {
        const real = document.querySelector('iframe.cc-kit-original-frame')!
        const t = document.createElement('iframe')
        t.className = `twin ${cls}`
        t.setAttribute('sandbox', real.getAttribute('sandbox')!)
        let src = real.getAttribute('srcdoc')!
        for (const [from, to] of changes) {
          if (!src.includes(from)) throw new Error(`no ${from} in the frame document`)
          src = src.replace(from, () => to)
        }
        t.setAttribute('srcdoc', src)
        body.appendChild(t)
      },
      { cls, changes }
    )
  const f = kitDoc(page).frameLocator(`iframe.${cls}`)
  await expect(f.locator('.end')).toHaveText('The end of the mail.', { timeout: 10_000 })
  return f
}

/**
 * The walls, each on its own, in the view `page` shows. `header` reads the kit page's response CSP.
 * - The real frame's height is heard from the real frame, and its meta policy is exactly the kit's (no 'unsafe-inline'
 *   or other source added to the meta alone, which the header would hide).
 * - Twin A (the real document, markup the walk drops put in, another file of the plugin): nothing of it runs; the
 *   kit's script does (the control). The header allows the plugin's files: only the meta policy refuses that one.
 * - Twin B (the meta's script-src opened to everything): only the page's header policy stands, and it still refuses the
 *   inline script, the handler and the javascript: link; the other file then runs (the control that the meta was what
 *   refused it in twin A).
 */
async function expectWalls(page: Page, header: (url: string) => Promise<string>): Promise<void> {
  const kit = kitDoc(page)
  const real = kit.locator('iframe.cc-kit-original-frame')
  const inner = kit.frameLocator('iframe.cc-kit-original-frame')
  // A folded part opened: the real frame reports again (a new count), heard from its own window.
  await inner.locator('summary').click()
  await expect.poll(() => heard(page), { timeout: 10_000 }).toContain('real:cc-kit.frame-height:')
  const pageUrl = await kit.locator('body').evaluate(() => location.href)
  const script = new URL('kit/dist/cc-kit-frame.js', pageUrl).href
  const srcdoc = (await real.getAttribute('srcdoc'))!
  expect(srcdoc.match(/http-equiv="Content-Security-Policy" content="([^"]*)"/)?.[1]?.replace(/&#39;/g, "'")).toBe(META(script))
  // The page's header policy: no inline script, no frames, no same-origin sandbox.
  const csp = await header(pageUrl)
  const directive = (name: string): string => csp.split(';').map((d) => d.trim()).find((d) => d.split(/\s+/)[0] === name) ?? ''
  expect(directive('script-src')).not.toMatch(/'unsafe-inline'|'unsafe-eval'|\*|data:|blob:/)
  // Exactly the plugin's own files: its cc-plugin:// origin, or over http its /p/<token>/<id>/ folder (not http:, not the
  // gateway's whole origin).
  const own = pageUrl.startsWith('cc-plugin:') ? `cc-plugin://${KIT}` : /^https?:\/\/[^/]+\/p\/[^/]+\//.exec(pageUrl)?.[0] + `${KIT}/`
  expect(own).toBeTruthy()
  expect(directive('script-src')).toBe(`script-src ${own}`)
  expect(directive('frame-src')).toBe("frame-src 'none'")
  expect(directive('sandbox')).not.toContain('allow-same-origin')

  const other = '<script src="kit/dist/cc-kit.js"></script>'
  const a = await twin(page, 'twin-a', [['</body>', `${EVIL}${other}</body>`]])
  await a.locator('#js').click()
  await expect.poll(() => heard(page), { timeout: 10_000 }).toContain('twin:cc-kit.frame-height:')
  expect(await a.locator('html').evaluate(() => typeof (window as unknown as { ccKit?: unknown }).ccKit)).toBe('undefined')

  const open = `content="default-src *; script-src * 'unsafe-inline' 'unsafe-eval'; frame-src *"`
  const b = await twin(page, 'twin-b', [
    [/content="default-src 'none'[^"]*"/.exec(srcdoc)![0], open],
    ['</body>', `${EVIL}${other}</body>`],
  ])
  await b.locator('#js').click()
  // The other file runs here (the meta no longer refuses it): ccKit appears. The inline ones stay blocked.
  await expect.poll(() => b.locator('html').evaluate(() => typeof (window as unknown as { ccKit?: unknown }).ccKit), { timeout: 10_000 }).toBe('object')
  await page.waitForTimeout(1_500)
  expect((await heard(page)).filter((h) => h.includes(':evil:'))).toEqual([])
  // Opaque origins: the page cannot reach into any of them.
  expect(await kit.locator('body').evaluate(() => [...document.querySelectorAll('iframe')].map((f) => f.contentDocument === null))).toEqual([true, true, true])
}

/** A mail sized by the frame's own height: the frame stops changing, no more heights come once it has, and it fits. */
async function expectSettles(page: Page): Promise<void> {
  const kit = kitDoc(page)
  const frame = kit.locator('iframe.cc-kit-original-frame')
  await expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-popups', { timeout: 20_000 })
  await expect(kit.frameLocator('iframe.cc-kit-original-frame').locator('.end')).toHaveText('The end of the mail.', { timeout: 20_000 })
  const height = (): Promise<number> => frame.evaluate((f) => f.getBoundingClientRect().height)
  await expect
    .poll(
      async () => {
        const one = await height()
        await page.waitForTimeout(500)
        return one === (await height()) && one > 400
      },
      { timeout: 10_000 }
    )
    .toBe(true)
  const settled = await height()
  const n = (await heard(page)).length
  await page.waitForTimeout(1_500)
  expect(await height()).toBe(settled)
  expect((await heard(page)).length).toBe(n)
  // Stopped at the tallest it measured: the document fits, nothing scrolls inside the frame.
  expect(await kit.frameLocator('iframe.cc-kit-original-frame').locator('html').evaluate(() => document.documentElement.scrollHeight <= window.innerHeight + 1)).toBe(true)
  // 40 reports, then at most one more: the tallest height measured.
  expect((await heard(page)).filter((h) => h.startsWith('real:')).length).toBeLessThanOrEqual(41)
}

test('the Original frame takes its document\'s height, grows when a folded part opens, and runs nothing of the mail', async () => {
  test.setTimeout(120_000)
  const { cockpit: c, close } = await launchCockpit()
  try {
    await link(c)
    const kit = kitDoc(c.page)
    await run(c, `${KIT}/tall`)
    await expect(kit.locator('iframe.cc-kit-original-frame')).toBeVisible({ timeout: 20_000 })
    await listen(c.page)
    const before = await expectMeasured(c.page)
    const inner = kit.frameLocator('iframe.cc-kit-original-frame')
    // The mail's javascript: link is not a link any more (the walk); its script and handler never ran.
    await expect(inner.locator('a', { hasText: 'a link' })).not.toHaveAttribute('href', /javascript/)
    await expectWalls(c.page, (url) => c.app.evaluate(async ({ net }, u) => (await net.fetch(u)).headers.get('content-security-policy') ?? '', url))
    // The folded part opened in expectWalls: the frame grew with it.
    await expect.poll(() => kit.locator('iframe.cc-kit-original-frame').evaluate((f) => f.getBoundingClientRect().height), { timeout: 10_000 }).toBeGreaterThan(before + 300)
    // The page reflows the frame (a narrower column, then back, then narrower still): each width is measured again, so
    // the frame keeps fitting its document with no white left from a narrower width.
    const real = kit.locator('iframe.cc-kit-original-frame')
    const fit = (): Promise<{ fits: boolean; white: number }> =>
      inner.locator('html').evaluate(() => ({
        fits: document.documentElement.scrollHeight <= window.innerHeight + 1,
        white: window.innerHeight - Math.max(document.documentElement.getBoundingClientRect().height, document.body.scrollHeight),
      }))
    const wide = await real.evaluate((f) => f.getBoundingClientRect().height)
    for (const width of ['35%', '100%', '25%']) {
      await real.evaluate((f, w) => (f.style.width = w), width)
      await expect.poll(async () => { const f = await fit(); return f.fits && f.white <= 2 }, { timeout: 10_000 }).toBe(true)
      if (width === '100%') expect(Math.abs((await real.evaluate((f) => f.getBoundingClientRect().height)) - wide)).toBeLessThanOrEqual(2)
    }
  } finally {
    await close()
  }
})

test('a mail sized by the frame\'s own height (vh, a min-height media pair, a cycle of three) settles instead of resizing for ever', async () => {
  test.setTimeout(120_000)
  const { cockpit: c, close } = await launchCockpit()
  try {
    await link(c)
    for (const command of ['loop', 'media', 'cycle']) {
      await run(c, `${KIT}/${command}`)
      await expect(kitDoc(c.page).locator('iframe.cc-kit-original-frame')).toBeVisible({ timeout: 20_000 })
      await listen(c.page)
      await expectSettles(c.page)
      // Closed before the next one (one kit window at a time).
      await c.page.keyboard.press('Escape')
      await expect(c.page.locator('iframe[title="Kit demo"]')).toHaveCount(0, { timeout: 10_000 })
    }
  } finally {
    await close()
  }
})

test('a bare mail keeps the paper\'s margin; a designed one fills the paper edge to edge', async () => {
  test.setTimeout(120_000)
  const { cockpit: c, close } = await launchCockpit()
  try {
    await link(c)
    const paper = async (): Promise<{ padding: string; left: number; top: number }> => {
      const inner = kitDoc(c.page).frameLocator('iframe.cc-kit-original-frame')
      await expect(inner.locator('.end')).toHaveText('The end of the mail.', { timeout: 20_000 })
      return inner.locator('body').evaluate((b) => {
        const first = b.firstElementChild!.getBoundingClientRect()
        return { padding: getComputedStyle(b).padding, left: Math.round(first.left), top: Math.round(first.top) }
      })
    }
    await run(c, `${KIT}/plain`)
    const bare = await paper()
    expect(bare.padding).toBe('16px 20px')
    expect(bare.left).toBe(20)
    await c.page.keyboard.press('Escape')
    await expect(c.page.locator('iframe[title="Kit demo"]')).toHaveCount(0, { timeout: 10_000 })
    await run(c, `${KIT}/tall`)
    const designed = await paper()
    expect(designed.padding).toBe('0px')
    expect(designed.left).toBe(0)
  } finally {
    await close()
  }
})

test('in a browser view (http) the Original frame is measured the same way, behind the same walls', async () => {
  test.setTimeout(180_000)
  const { cockpit: c, close } = await launchCockpit()
  let browser: Awaited<ReturnType<typeof openBrowser>> | undefined
  try {
    await link(c)
    const web = await enableWebAccess(c)
    browser = await openBrowser(web.link)
    const page = browser.page
    await page.getByRole('list', { name: 'Open projects' }).getByRole('link').click()
    await expect(page.locator('.tabs-pane')).toBeVisible()
    // A mail sized by the frame's own height settles in the browser too (first: Escape closes it while no frame has the
    // focus).
    await run(c, `${KIT}/cycle`)
    await expect(kitDoc(page).locator('iframe.cc-kit-original-frame')).toBeVisible({ timeout: 20_000 })
    await listen(page)
    await expectSettles(page)
    await page.keyboard.press('Escape')
    await expect(page.locator('iframe[title="Kit demo"]')).toHaveCount(0, { timeout: 10_000 })
    await run(c, `${KIT}/tall`)
    await expect(kitDoc(page).locator('iframe.cc-kit-original-frame')).toBeVisible({ timeout: 20_000 })
    await listen(page)
    await expectMeasured(page)
    await expectWalls(page, (url) => page.evaluate(async (u) => (await fetch(u)).headers.get('content-security-policy') ?? '', url))
  } finally {
    await browser?.close()
    await close()
  }
})
