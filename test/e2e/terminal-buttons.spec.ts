// Plugin terminal buttons (design.md §3 "Plugin terminal buttons"): a plugin's manifest buttons drawn over a Claude tab's
// terminal on the desktop page, hidden until the pointer is over it and while a press on the terminal is held, and the
// person's click handed to the plugin as { tabId, buttonId } with the terminal keeping the keyboard. Main refuses a click
// for a key that is not in the window's catalogue, a tab that is not a Claude tab of the window, and an unknown tab.
//
// No sleeps for "nothing arrived": a refused click is followed by a real one, and the plugin's record must hold exactly
// the real ones (main posts the window's host events in order).
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { HostStatus } from '../../src/main/plugins/host-manager'
import { expect, launchCockpit, test, type Cockpit } from './fixtures'
import { enableWebAccess, openBrowser } from './web-fixtures'

const FIXTURE = join(__dirname, '..', 'fixtures', 'plugins', 'terminal-buttons')
const KEY_NOTE = 'test.terminalbuttons/note'

interface Seen {
  clicks: { tabId: string; buttonId: string }[]
  members: string[] | null
}

function seenOf(c: Cockpit): () => Seen {
  const p = join(c.root, 'home', 'terminal-buttons.json')
  return () => (existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as Seen) : { clicks: [], members: null })
}

async function withPlugin(c: Cockpit): Promise<void> {
  await c.hook('linkPlugin', FIXTURE)
  await c.hook('enablePlugin', c.projectDir, 'test.terminalbuttons')
  await expect
    .poll(async () => {
      const s = await c.hook<HostStatus>('hostStatus', c.projectDir)
      return s.running && s.plugins.some((p) => p.id === 'test.terminalbuttons' && p.state === 'active')
    }, { timeout: 15_000 })
    .toBe(true)
}

async function tabIds(c: Cockpit): Promise<Array<{ id: string; kind: string }>> {
  return c.hook<Array<{ id: string; kind: string }>>('tabs', c.projectDir)
}

/** `terminalButtons.click` from the desktop page itself, as the button would send it. */
async function invokeClick(page: Page, tabId: string, key: string): Promise<unknown> {
  return page.evaluate(
    async ({ tabId, key }) => {
      const api = (window as unknown as { cockpit: { invoke(ch: string, req: unknown): Promise<unknown> } }).cockpit
      try {
        return await api.invoke('terminalButtons.click', { tabId, key })
      } catch (err) {
        return `refused: ${String(err)}`
      }
    },
    { tabId, key }
  )
}

const shownView = (page: Page) => page.locator('.terminal-view:not([hidden])')

test('a Claude terminal shows the buttons on hover, and a click reaches the plugin with the terminal keeping the keys', async ({ cockpit: c }) => {
  const { page } = c
  await withPlugin(c)
  const seen = seenOf(c)
  await c.newTab('claude')
  await c.waitForTerminalText('FAKE-CLAUDE banner')
  const claude = (await tabIds(c)).find((t) => t.kind === 'claude')
  expect(claude).toBeDefined()
  expect(seen().members).toEqual(['onClick'])

  const row = shownView(page).locator('.terminal-buttons')
  // Catalogue order is manifest order within the plugin; the row runs right to left, so the first is the rightmost.
  await expect(row.locator('.terminal-button')).toHaveCount(2)
  const note = row.getByRole('button', { name: 'Note last reply' })
  await expect(note).toHaveAttribute('title', 'Note last reply (Terminal buttons test)')
  const noteBox = await note.boundingBox()
  const talkBox = await row.getByRole('button', { name: 'Talk about it' }).boundingBox()
  expect(noteBox!.x).toBeGreaterThan(talkBox!.x)
  expect(noteBox!.width).toBe(30)

  // Hidden until the pointer is over the terminal (opacity counts as visible to Playwright: read the attribute).
  await page.mouse.move(2, 2)
  await expect(row).not.toHaveAttribute('data-shown', '')
  await expect(row).toHaveCSS('opacity', '0')
  const host = shownView(page).locator('.terminal-host')
  await host.hover()
  await expect(row).toHaveAttribute('data-shown', '')
  await expect(row).toHaveCSS('opacity', '1')

  // In the pane's bottom-right corner: 16 px from the right edge, 4 terminal rows plus 12 px up, the row height the
  // pane's terminal published (never the CSS fallback alone).
  const geometry = await shownView(page).evaluate((view) => {
    const rowPx = parseFloat(getComputedStyle(view).getPropertyValue('--cc-term-row'))
    const pane = view.getBoundingClientRect()
    const buttons = view.querySelector('.terminal-buttons')!.getBoundingClientRect()
    return { rowPx, right: pane.right - buttons.right, bottom: pane.bottom - buttons.bottom }
  })
  expect(geometry.rowPx).toBeGreaterThan(5)
  expect(geometry.right).toBeCloseTo(16, 0)
  expect(Math.abs(geometry.bottom - (4 * geometry.rowPx + 12))).toBeLessThan(1)

  // Not while a press that started on the terminal is held (a selection drag), back once it is released.
  const box = (await host.boundingBox())!
  await page.mouse.move(box.x + 40, box.y + 20)
  await page.mouse.down()
  await expect(row).not.toHaveAttribute('data-shown', '')
  await page.mouse.move(box.x + 80, box.y + 30)
  await page.mouse.up()
  await expect(row).toHaveAttribute('data-shown', '')

  // The terminal has the keyboard before the click and keeps it after.
  await host.click()
  const xtermFocused = (): Promise<boolean> =>
    page.evaluate(() => document.activeElement?.classList.contains('xterm-helper-textarea') === true)
  await expect.poll(xtermFocused).toBe(true)
  await note.click()
  await expect.poll(() => seen().clicks).toEqual([{ tabId: claude!.id, buttonId: 'note' }])
  expect(await xtermFocused()).toBe(true)

  // Leaving the pane hides them again.
  await page.mouse.move(2, 2)
  await expect(row).not.toHaveAttribute('data-shown', '')
})

test('a shell tab draws none, and main refuses a click for a foreign key, a shell tab or an unknown tab', async ({ cockpit: c }) => {
  const { page } = c
  await withPlugin(c)
  const seen = seenOf(c)
  await c.newTab('shell')
  await expect(shownView(page)).toHaveCount(1)
  await expect(shownView(page).locator('.terminal-buttons')).toHaveCount(0)
  await c.newTab('claude')
  await c.waitForTerminalText('FAKE-CLAUDE banner')
  const tabs = await tabIds(c)
  const shell = tabs.find((t) => t.kind === 'shell')!
  const claude = tabs.find((t) => t.kind === 'claude')!
  await expect(shownView(page).locator('.terminal-button')).toHaveCount(2)

  // A key no running plugin declares (another plugin's, a made-up id), a shell tab, an unknown tab: nothing happens.
  expect(await invokeClick(page, claude.id, 'test.other/note')).toBe(false)
  expect(await invokeClick(page, claude.id, 'test.terminalbuttons/gone')).toBe(false)
  expect(await invokeClick(page, shell.id, KEY_NOTE)).toBe(false)
  expect(await invokeClick(page, 'no-such-tab', KEY_NOTE)).toBe(false)
  expect(String(await invokeClick(page, claude.id, 'not a key'))).toBe('false')
  // The real one after them: only it reaches the plugin.
  expect(await invokeClick(page, claude.id, KEY_NOTE)).toBe(true)
  await expect.poll(() => seen().clicks.length).toBe(1)
  expect(seen().clicks).toEqual([{ tabId: claude.id, buttonId: 'note' }])

  // The plugin switched off in the project: its buttons go, and a stale click is refused.
  await page.evaluate(async () => {
    const api = (window as unknown as { cockpit: { invoke(ch: string, req: unknown): Promise<unknown> } }).cockpit
    await api.invoke('settings.projectPluginEnable', { pluginId: 'test.terminalbuttons', enabled: false })
  })
  await expect(shownView(page).locator('.terminal-buttons')).toHaveCount(0, { timeout: 15_000 })
  expect(await invokeClick(page, claude.id, KEY_NOTE)).toBe(false)
  expect(seen().clicks).toHaveLength(1)
})

test('a browser view of the same window draws no button, and its own click is refused', async () => {
  test.setTimeout(120_000)
  const { cockpit: c, close } = await launchCockpit()
  try {
    await withPlugin(c)
    const seen = seenOf(c)
    await c.newTab('claude')
    await c.waitForTerminalText('FAKE-CLAUDE banner')
    await expect(shownView(c.page).locator('.terminal-button')).toHaveCount(2)
    const claude = (await tabIds(c)).find((t) => t.kind === 'claude')!

    const web = await enableWebAccess(c)
    const browser = await openBrowser(web.link)
    try {
      const projects = browser.page.getByRole('list', { name: 'Open projects' }).getByRole('link')
      await expect(projects).toHaveCount(1)
      await projects.click()
      await expect(browser.page.getByRole('tab')).toHaveCount(1)
      await expect(browser.page.locator('.terminal-view:not([hidden]) .terminal-host')).toHaveCount(1)
      await browser.page.locator('.terminal-view:not([hidden]) .terminal-host').hover()
      await expect(browser.page.locator('.terminal-buttons')).toHaveCount(0)
      // The page's own channels, as a tampered browser page would send them: refused before the handler (REMOTE_CLASS `no`).
      for (const [channel, payload] of [
        ['terminalButtons.list', undefined],
        ['terminalButtons.click', { tabId: claude.id, key: KEY_NOTE }]
      ] as const) {
        const answer = await browser.page.evaluate(
          async ({ channel, payload }) => {
            const api = (window as unknown as { cockpit: { invoke(ch: string, req: unknown): Promise<unknown> } }).cockpit
            try {
              return { ok: await api.invoke(channel, payload) }
            } catch (e) {
              return { error: String(e) }
            }
          },
          { channel, payload }
        )
        expect(answer, channel).toHaveProperty('error')
      }
      // The desktop's own click after it: only that one reaches the plugin.
      expect(await invokeClick(c.page, claude.id, KEY_NOTE)).toBe(true)
      await expect.poll(() => seen().clicks.length).toBe(1)
    } finally {
      await browser.close()
    }
  } finally {
    await close()
  }
})

test('a plugin may declare any number, in either corner: all drawn, wrapping inside the pane without overlap', async ({ cockpit: c }) => {
  const { page } = c
  await c.hook('linkPlugin', join(__dirname, '..', 'fixtures', 'plugins', 'terminal-buttons-many'))
  await c.hook('enablePlugin', c.projectDir, 'test.manybuttons')
  await expect
    .poll(async () => {
      const s = await c.hook<HostStatus>('hostStatus', c.projectDir)
      return s.running && s.plugins.some((p) => p.id === 'test.manybuttons' && p.state === 'active')
    }, { timeout: 15_000 })
    .toBe(true)
  await c.newTab('claude')
  await c.waitForTerminalText('FAKE-CLAUDE banner')
  const view = shownView(page)
  // The fixture declares 40: every 4th (b3, b7, ...) top-right, the other 30 in the default bottom-right corner.
  const bottom = view.locator(".terminal-buttons[data-corner='bottom-right']")
  const top = view.locator(".terminal-buttons[data-corner='top-right']")
  await expect(bottom.locator('.terminal-button')).toHaveCount(30)
  await expect(top.locator('.terminal-button')).toHaveCount(10)
  await expect(top.locator('.terminal-button').first()).toHaveAttribute('data-key', 'test.manybuttons/b3')
  await view.locator('.terminal-host').hover()
  await expect(bottom).toHaveAttribute('data-shown', '')
  await expect(top).toHaveAttribute('data-shown', '')
  const pane = (await view.boundingBox())!
  const boxesOf = (row: typeof bottom) =>
    row.locator('.terminal-button').evaluateAll((els) =>
      els.map((e) => {
        const r = e.getBoundingClientRect()
        return { x: r.x, y: r.y, w: r.width, h: r.height }
      })
    )
  const low = await boxesOf(bottom)
  const high = await boxesOf(top)
  const all = [...low, ...high]
  // Every one inside the pane, none on another (across both corners too).
  for (const b of all) {
    expect(b.x).toBeGreaterThanOrEqual(pane.x)
    expect(b.x + b.w).toBeLessThanOrEqual(pane.x + pane.width)
    expect(b.y).toBeGreaterThanOrEqual(pane.y)
    expect(b.y + b.h).toBeLessThanOrEqual(pane.y + pane.height)
  }
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const a = all[i]!
      const b = all[j]!
      const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y
      expect(apart, `buttons ${i} and ${j}`).toBe(true)
    }
  }
  // Bottom-right: the first stays at the bottom right, later ones go left, then up.
  const lowRows = new Set(low.map((b) => Math.round(b.y)))
  expect(Math.round(low[0]!.y)).toBe(Math.max(...lowRows))
  expect(low[0]!.x).toBe(Math.max(...low.map((b) => b.x)))
  // Top-right: the first sits at the top right, 10 px below the pane's top, above every bottom-right button.
  expect(Math.round(high[0]!.y - pane.y)).toBe(10)
  expect(high[0]!.x).toBe(Math.max(...high.map((b) => b.x)))
  expect(Math.max(...high.map((b) => b.y + b.h))).toBeLessThan(Math.min(...low.map((b) => b.y)))
})
