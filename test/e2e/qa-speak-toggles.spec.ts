// QA (Verify, the Speak run): the plugin tab switch and reply text against the design's acceptance lines, the cases
// tab-toggles.spec.ts leaves out: two tabs and two plugins (a reply goes only to the plugin whose replies switch is on in
// that tab, under its own toggle id, and a plugin never sees another plugin's switch ids), a switch without `replies`
// gets no text, a marker click on a background tab selects nothing, a new tab is off, and the 64 KiB cap (UTF-8 bytes,
// cut on a character boundary) with a payload over 1 MiB delivering nothing.
//
// No sleeps for "nothing arrived": main posts replies to the window's one plugin host in order, so once a later reply
// from the same window has arrived, an earlier one that was going to arrive has too.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { HostStatus } from '../../src/main/plugins/host-manager'
import { expect, launchCockpit, test, type Cockpit } from './fixtures'
import { enableWebAccess, openBrowser } from './web-fixtures'

const READER = join(__dirname, '..', 'fixtures', 'plugins', 'toggle-reader')
const OTHER = join(__dirname, '..', 'fixtures', 'plugins', 'qa-toggle-other')

interface Reply {
  tabId: string
  toggle: string
  text: string
  truncated: boolean
}
interface Seen {
  replies: Reply[]
  toggles: string[][][]
  clicks: { tabId: string; toggleId: string }[]
}

function seenOf(c: Cockpit, file: string): () => Seen {
  const p = join(c.root, 'home', file)
  return () => (existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as Seen) : { replies: [], toggles: [], clicks: [] })
}

async function withPlugins(c: Cockpit, both: boolean): Promise<void> {
  await c.hook('linkPlugin', READER)
  await c.hook('enablePlugin', c.projectDir, 'test.togglereader')
  const want = [{ id: 'test.togglereader', state: 'active' }]
  if (both) {
    await c.hook('linkPlugin', OTHER)
    await c.hook('enablePlugin', c.projectDir, 'test.qatoggleother')
    want.push({ id: 'test.qatoggleother', state: 'active' })
  }
  await expect
    .poll(async () => {
      const s = await c.hook<HostStatus>('hostStatus', c.projectDir)
      return s.running && want.every((w) => s.plugins.some((p) => p.id === w.id && p.state === 'active'))
    }, { timeout: 15_000 })
    .toBe(true)
}

const tab = (page: Page, i: number) => page.getByRole('tab').nth(i)

async function claudeTabIds(c: Cockpit): Promise<string[]> {
  const list = await c.hook<Array<{ id: string; kind: string }>>('tabs', c.projectDir)
  return list.filter((t) => t.kind === 'claude').map((t) => t.id)
}

/** Switch a menu item of tab i, from that tab's menu (the person's gesture), and close nothing else. */
async function flip(page: Page, i: number, name: string): Promise<void> {
  await tab(page, i).click({ button: 'right' })
  await expect(page.getByRole('menu')).toBeVisible()
  await page.getByRole('menuitemcheckbox', { name }).click()
  await expect(page.getByRole('menu')).toHaveCount(0)
}

/** Select tab i and type a line into its terminal. */
async function typeIn(c: Cockpit, i: number, line: string): Promise<void> {
  await tab(c.page, i).click()
  await expect(tab(c.page, i)).toHaveAttribute('aria-selected', 'true')
  await c.typeLine(line)
}

async function twoClaudeTabs(c: Cockpit): Promise<string[]> {
  await c.newTab('claude')
  await c.waitForTerminalText('FAKE-CLAUDE banner')
  await c.newTab('claude')
  await c.waitForTerminalText('FAKE-CLAUDE banner')
  const ids = await claudeTabIds(c)
  expect(ids).toHaveLength(2)
  return ids
}

test('two tabs, two plugins: a reply reaches only the plugin switched on in that tab, under its own id', async ({ cockpit: c }) => {
  const { page } = c
  await withPlugins(c, true)
  const [a, b] = await twoClaudeTabs(c)
  const reader = seenOf(c, 'toggle-reader.json')
  const other = seenOf(c, 'qa-toggle-other.json')

  // Tab B: only the reader's "Mark only" (no `replies`). Tab A: the reader's "Read replies".
  await flip(page, 1, 'Mark only (Toggle reader)')
  await flip(page, 0, 'Read replies (Toggle reader)')
  await expect(page.locator('.tab-toggle-marker')).toHaveCount(2)
  await expect.poll(() => reader().toggles.at(-1)).toEqual([['read'], ['mark']])
  // The other plugin's sessions list never carries the reader's ids.
  await expect.poll(() => other().toggles.length).toBeGreaterThan(0)
  expect(other().toggles.flat(2)).toEqual([])

  await typeIn(c, 1, '/stop from tab B, a switch without replies')
  await c.waitForTerminalText('from tab B, a switch without replies')
  await typeIn(c, 0, '/stop from tab A')
  await expect.poll(() => reader().replies.length).toBe(1)
  expect(reader().replies[0]).toMatchObject({ tabId: a, toggle: 'read', text: 'from tab A', truncated: false })
  expect(other().replies).toEqual([])

  // The other plugin's own switch on in tab A as well: one call per plugin, each under its own toggle id.
  await flip(page, 0, 'Hear replies (QA other toggle)')
  await expect.poll(() => other().toggles.at(-1)).toEqual([['hear'], []])
  expect(reader().toggles.at(-1)).toEqual([['read'], ['mark']])
  await typeIn(c, 0, '/stop to both plugins')
  await expect.poll(() => other().replies.length).toBe(1)
  await expect.poll(() => reader().replies.length).toBe(2)
  expect(other().replies[0]).toMatchObject({ tabId: a, toggle: 'hear', text: 'to both plugins' })
  expect(reader().replies[1]).toMatchObject({ tabId: a, toggle: 'read', text: 'to both plugins' })
  expect(reader().replies.some((r) => r.tabId === b)).toBe(false)
})

test('a new tab is off, and a marker click on a background tab reaches the plugin and selects nothing', async ({ cockpit: c }) => {
  const { page } = c
  await withPlugins(c, false)
  await c.newTab('claude')
  await c.waitForTerminalText('FAKE-CLAUDE banner')
  await flip(page, 0, 'Read replies (Toggle reader)')
  const [a] = await claudeTabIds(c)

  await c.newTab('claude')
  await c.waitForTerminalText('FAKE-CLAUDE banner')
  await expect(tab(page, 1)).toHaveAttribute('aria-selected', 'true')
  // The marker is the tab's sibling button, not inside it: one in the strip means the new tab has none.
  await expect(page.locator('.tab-toggle-marker')).toHaveCount(1)
  await tab(page, 1).click({ button: 'right' })
  await expect(page.getByRole('menuitemcheckbox', { name: 'Read replies (Toggle reader)' })).toHaveAttribute('aria-checked', 'false')
  await page.keyboard.press('Escape')

  const reader = seenOf(c, 'toggle-reader.json')
  await page.getByRole('button', { name: 'Read replies (Toggle reader) is on. Click to tell Toggle reader.' }).click()
  await expect.poll(() => reader().clicks).toEqual([{ tabId: a, toggleId: 'read' }])
  await expect(tab(page, 1)).toHaveAttribute('aria-selected', 'true')
  await expect(tab(page, 0)).toHaveAttribute('aria-selected', 'false')
})

test('reply size: 64 KiB in UTF-8 bytes, cut on a character boundary; over 1 MiB delivers nothing', async ({ cockpit: c }) => {
  const { page } = c
  await withPlugins(c, false)
  await c.newTab('claude')
  await c.waitForTerminalText('FAKE-CLAUDE banner')
  await flip(page, 0, 'Read replies (Toggle reader)')
  const reader = seenOf(c, 'toggle-reader.json')

  const exact = 'e'.repeat(65536) // exactly the cap: not truncated
  const cyrillic = 'Сборка началась: ' + 'ж'.repeat(40000) // about 80 KB, two bytes a letter
  const huge = 'h'.repeat(1_258_291) // 1.2 MiB: the CLI's stdin cap makes the payload null
  const files = { exact, cyrillic, huge }
  for (const [name, text] of Object.entries(files)) writeFileSync(join(c.root, `${name}.txt`), text)

  await c.typeLine(`/stopfile ${join(c.root, 'exact.txt')}`)
  await expect.poll(() => reader().replies.length).toBe(1)
  expect(reader().replies[0]!.truncated).toBe(false)
  expect(reader().replies[0]!.text).toBe(exact)

  await c.typeLine(`/stopfile ${join(c.root, 'cyrillic.txt')}`)
  await expect.poll(() => reader().replies.length).toBe(2)
  const cut = reader().replies[1]!
  expect(cut.truncated).toBe(true)
  expect(Buffer.byteLength(cut.text, 'utf8')).toBeLessThanOrEqual(65536)
  expect(Buffer.byteLength(cut.text, 'utf8')).toBeGreaterThan(65536 - 4)
  expect(cut.text.includes('�')).toBe(false)
  expect(cyrillic.startsWith(cut.text)).toBe(true)

  await c.typeLine(`/stopfile ${join(c.root, 'huge.txt')}`)
  await c.typeLine('/stop the reply after the huge one')
  await expect.poll(() => reader().replies.length).toBe(3)
  expect(reader().replies[2]!.text).toBe('the reply after the huge one')
  const sessions = await c.hook<Array<{ tabId: string; status: string }>>('sessions', c.projectDir)
  expect(sessions.map((s) => s.status)).toEqual(['waiting'])
})

test("a browser view of the same window: no switch in its menu, no marker, and its own request to flip one is refused", async () => {
  test.setTimeout(120_000)
  const { cockpit: c, close } = await launchCockpit()
  try {
    await withPlugins(c, false)
    await c.newTab('claude')
    await c.waitForTerminalText('FAKE-CLAUDE banner')
    await flip(c.page, 0, 'Read replies (Toggle reader)')
    await expect(c.page.locator('.tab-toggle-marker')).toHaveCount(1)
    const [a] = await claudeTabIds(c)

    const web = await enableWebAccess(c)
    const browser = await openBrowser(web.link)
    try {
      const projects = browser.page.getByRole('list', { name: 'Open projects' }).getByRole('link')
      await expect(projects).toHaveCount(1)
      await projects.click()
      await expect(browser.page.getByRole('tab')).toHaveCount(1)
      await expect(browser.page.locator('.tab-toggle-marker')).toHaveCount(0)
      await browser.page.getByRole('tab').first().click({ button: 'right' })
      await expect(browser.page.getByRole('menu')).toBeVisible()
      await expect(browser.page.getByRole('menuitemcheckbox', { name: /Toggle reader/ })).toHaveCount(0)
      await browser.page.keyboard.press('Escape')

      // The page's own channel, as a tampered browser page would send it: refused, and the switch stays on.
      const answer = await browser.page.evaluate(async (tabId) => {
        const api = (window as unknown as { cockpit: { invoke(ch: string, req: unknown): Promise<unknown> } }).cockpit
        try {
          return { ok: await api.invoke('tabs.pluginToggle', { tabId, key: 'test.togglereader/read', on: false }) }
        } catch (e) {
          return { error: String(e) }
        }
      }, a)
      expect(answer).toHaveProperty('error')
      await expect(c.page.locator('.tab-toggle-marker')).toHaveCount(1)
      await c.typeLine('/stop still on after the browser tried')
      const reader = seenOf(c, 'toggle-reader.json')
      await expect.poll(() => reader().replies.map((r) => r.text)).toEqual(['still on after the browser tried'])
    } finally {
      await browser.close()
    }
  } finally {
    await close()
  }
})
