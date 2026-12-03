// The overlay kit's measured Original frame (kit/src/original.mjs, "Height"): the frame takes its document's full
// height from the kit's own measuring script, so only the page scrolls, and the walls stay: an opaque origin, and in it
// no inline script, no event handler, no javascript: URL and no other file of the plugin runs, even when markup the
// walk would drop is put straight into the frame document (the twin below). Desktop page (cc-plugin://, the header
// CSP's script-src is the plugin's files) and a browser view (http, the header's script-src 'self').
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
  await expect.poll(async () => (await c.hook<HostStatus>('hostStatus', c.projectDir)).plugins.some((p) => p.id === KIT && p.state === 'active'), { timeout: 20_000 }).toBe(true)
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

test('the Original frame takes its document\'s height, grows when a folded part opens, and runs nothing of the mail', async () => {
  test.setTimeout(120_000)
  const { cockpit: c, close } = await launchCockpit()
  try {
    await link(c)
    const kit = kitDoc(c.page)
    await run(c, `${KIT}/tall`)
    await expect(kit.locator('iframe.cc-kit-original-frame')).toBeVisible({ timeout: 20_000 })
    // Every message the kit page hears, by type: the mail's own script would post 'evil'.
    await kit.locator('body').evaluate(() => {
      const w = window as unknown as { heard: string[] }
      w.heard = []
      window.addEventListener('message', (e) => w.heard.push(String((e.data as { type?: unknown } | null)?.type ?? typeof e.data) + ':' + String((e.data as { via?: unknown } | null)?.via ?? '')))
    })
    const before = await expectMeasured(c.page)
    // A folded part opened: the frame grows with it.
    const inner = kit.frameLocator('iframe.cc-kit-original-frame')
    await inner.locator('summary').click()
    await expect.poll(() => kit.locator('iframe.cc-kit-original-frame').evaluate((f) => f.getBoundingClientRect().height), { timeout: 10_000 }).toBeGreaterThan(before + 300)
    // The mail's javascript: link is not a link any more (the walk); its script and handler never ran.
    await expect(inner.locator('a', { hasText: 'a link' })).not.toHaveAttribute('href', /javascript/)

    // The walls without the walk: a twin of the frame, same sandbox and document, with markup the walk drops put
    // straight in. Only the kit's measuring script runs (it posts a height: the control); the inline script, the
    // onerror handler, the javascript: link and another file of the plugin (allowed by the page's header policy, not
    // by the frame's own) do not.
    await kit.locator('body').evaluate(() => {
      const real = document.querySelector('iframe.cc-kit-original-frame')!
      const evil =
        '<script>parent.postMessage({ type: "evil", via: "inline" }, "*")<\/script>' +
        '<img src="data:image/gif;base64,AAAA" onerror="parent.postMessage({ type: \'evil\', via: \'onerror\' }, \'*\')">' +
        '<a id="js" href="javascript:parent.postMessage({ type: \'evil\', via: \'href\' }, \'*\')">js link</a>' +
        '<script src="kit/dist/cc-kit.js"><\/script>'
      const twin = document.createElement('iframe')
      twin.className = 'twin'
      twin.setAttribute('sandbox', real.getAttribute('sandbox')!)
      twin.setAttribute('srcdoc', real.getAttribute('srcdoc')!.replace('</body>', evil + '</body>'))
      ;(window as unknown as { heard: string[] }).heard = []
      document.body.appendChild(twin)
    })
    const twin = kit.frameLocator('iframe.twin')
    await expect(twin.locator('#js')).toBeVisible({ timeout: 10_000 })
    await twin.locator('#js').click()
    await expect.poll(() => kit.locator('body').evaluate(() => (window as unknown as { heard: string[] }).heard), { timeout: 10_000 }).toContain('cc-kit.frame-height:')
    await c.page.waitForTimeout(1_500)
    const heard = await kit.locator('body').evaluate(() => (window as unknown as { heard: string[] }).heard)
    expect(heard.filter((h) => h.startsWith('evil'))).toEqual([])
    // The other file of the plugin did not run in it (it would define ccKit), and the twin is still its document.
    expect(await twin.locator('html').evaluate(() => typeof (window as unknown as { ccKit?: unknown }).ccKit)).toBe('undefined')
    await expect(twin.locator('.end')).toHaveText('The end of the mail.')
    // An opaque origin: the page cannot reach into the frame.
    expect(await kit.locator('body').evaluate(() => (document.querySelector('iframe.twin') as HTMLIFrameElement).contentDocument)).toBeNull()
  } finally {
    await close()
  }
})

test('in a browser view (http, script-src \'self\') the Original frame is measured the same way', async () => {
  test.setTimeout(180_000)
  const { cockpit: c, close } = await launchCockpit()
  let browser: Awaited<ReturnType<typeof openBrowser>> | undefined
  try {
    await link(c)
    const web = await enableWebAccess(c)
    browser = await openBrowser(web.link)
    await browser.page.getByRole('list', { name: 'Open projects' }).getByRole('link').click()
    await expect(browser.page.locator('.tabs-pane')).toBeVisible()
    await run(c, `${KIT}/tall`)
    await expectMeasured(browser.page)
  } finally {
    await browser?.close()
    await close()
  }
})
