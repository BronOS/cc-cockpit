// Plugin tab toggles (design.md §3 "Plugin tab toggles"): a plugin's toggles show in a Claude tab's menu under its name;
// the person switches one on, the tab shows its marker (pulsing while the plugin says busy, a click reaching the
// plugin), a Stop's reply reaches the plugin only while its replies switch is on, an unavailable toggle is greyed with
// the plugin's reason, the switch survives a relaunch, and the plugin has no way to flip one. Written for the lead's
// e2e run (the fake claude's `/stop <text>` sends last_assistant_message).
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { HostStatus } from '../../src/main/plugins/host-manager'
import { expect, launchCockpit, test, type Cockpit } from './fixtures'

const FIXTURE = join(__dirname, '..', 'fixtures', 'plugins', 'toggle-reader')

interface Seen {
  replies: { tabId: string; toggle: string; text: string; truncated: boolean }[]
  toggles: string[][][]
  clicks: { tabId: string; toggleId: string }[]
  serverMode?: boolean
  writers?: string[]
  opened?: string
}

function seenOf(c: Cockpit): () => Seen {
  const file = join(c.root, 'home', 'toggle-reader.json')
  return () => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Seen) : { replies: [], toggles: [], clicks: [] })
}

async function withReader(c: Cockpit): Promise<void> {
  await c.hook('linkPlugin', FIXTURE)
  await c.hook('enablePlugin', c.projectDir, 'test.togglereader')
  await expect
    .poll(() => c.hook<HostStatus>('hostStatus', c.projectDir), { timeout: 15_000 })
    .toMatchObject({ running: true, plugins: [{ id: 'test.togglereader', state: 'active' }] })
}

async function openMenu(page: Page, index = 0): Promise<void> {
  await page.getByRole('tab').nth(index).click({ button: 'right' })
  await expect(page.getByRole('menu')).toBeVisible()
}

const item = (page: Page, title: string) => page.getByRole('menuitemcheckbox', { name: `${title} (Toggle reader)` })
// "Turn on in new tabs" under a switch: its name quotes the switch, so it never matches `item` above.
const newTabsItem = (page: Page, title: string) => page.getByRole('menuitemcheckbox', { name: `Turn "${title}" on in new tabs (Toggle reader)` })

test('the person switches a toggle on from the tab menu; replies reach the plugin only while it is on', async ({ cockpit: c }) => {
  const { page } = c
  await withReader(c)
  await c.newTab('claude')
  await c.waitForTerminalText('FAKE-CLAUDE banner')
  const seen = seenOf(c)
  expect(seen().serverMode).toBe(false)

  // Off at first: a reply goes nowhere.
  await c.typeLine('/stop before the switch')
  await c.waitForTerminalText('FAKE-CLAUDE hook Stop')
  await openMenu(page)
  await expect(item(page, 'Read replies')).toHaveAttribute('aria-checked', 'false')
  await item(page, 'Read replies').click()
  await expect(page.locator('.tab-toggle-marker')).toHaveCount(1)
  await expect.poll(() => seen().toggles.at(-1)).toEqual([['read']])

  await c.typeLine('/stop the reply text')
  await expect.poll(() => seen().replies.map((r) => r.text)).toEqual(['the reply text'])
  expect(seen().replies[0]).toMatchObject({ toggle: 'read', truncated: false })

  // Busy: the marker pulses; a click reaches the plugin and selects nothing else.
  await c.hook('runPluginCommand', c.projectDir, 'test.togglereader/busy')
  await expect(page.locator('.tab-toggle-marker')).toHaveAttribute('data-busy', 'true')
  await page.locator('.tab-toggle-marker').click()
  await expect.poll(() => seen().clicks.length).toBe(1)
  await c.hook('runPluginCommand', c.projectDir, 'test.togglereader/idle')
  await expect(page.locator('.tab-toggle-marker')).not.toHaveAttribute('data-busy', /.*/)

  // Off again: no marker, no more replies.
  await openMenu(page)
  await item(page, 'Read replies').click()
  await expect(page.locator('.tab-toggle-marker')).toHaveCount(0)
  await c.typeLine('/stop after the switch')
  await c.waitForTerminalText('after the switch')
  await page.waitForTimeout(500)
  expect(seen().replies.map((r) => r.text)).toEqual(['the reply text'])
})

test('an unavailable toggle is greyed with the reason; the plugin has no writer', async ({ cockpit: c }) => {
  const { page } = c
  await withReader(c)
  await c.newTab('claude')
  await c.waitForTerminalText('FAKE-CLAUDE banner')
  await c.hook('runPluginCommand', c.projectDir, 'test.togglereader/unavailable')
  await openMenu(page)
  await expect(item(page, 'Mark only')).toBeDisabled()
  await expect(item(page, 'Mark only')).toHaveAttribute('title', 'Needs a voice first')
  await page.keyboard.press('Escape')
  await c.hook('runPluginCommand', c.projectDir, 'test.togglereader/available')
  await openMenu(page)
  await expect(item(page, 'Mark only')).toBeEnabled()
  await page.keyboard.press('Escape')
  await c.hook('runPluginCommand', c.projectDir, 'test.togglereader/tryWrite')
  const seen = seenOf(c)
  await expect.poll(() => seen().writers).toEqual([])
})

test('a switch stays on across a relaunch, and its replies still arrive', async () => {
  const first = await launchCockpit()
  const root = first.cockpit.root
  try {
    const c = first.cockpit
    await withReader(c)
    await c.newTab('claude')
    await c.waitForTerminalText('FAKE-CLAUDE banner')
    await openMenu(c.page)
    await item(c.page, 'Read replies').click()
    await expect(c.page.locator('.tab-toggle-marker')).toHaveCount(1)
  } finally {
    await first.close({ keepFiles: true })
  }
  const second = await launchCockpit({ root, folderArg: false })
  try {
    const c = second.cockpit
    await expect
      .poll(() => c.hook<HostStatus>('hostStatus', c.projectDir), { timeout: 15_000 })
      .toMatchObject({ running: true, plugins: [{ id: 'test.togglereader', state: 'active' }] })
    await expect(c.page.locator('.tab-toggle-marker')).toHaveCount(1)
    // Delivery reads main's mirror of the restored switch, not only the strip: a reply still arrives.
    await c.waitForTerminalText('FAKE-CLAUDE banner')
    await c.typeLine('/stop after the relaunch')
    const seen = seenOf(c)
    await expect.poll(() => seen().replies.map((r) => r.text)).toEqual(['after the relaunch'])
  } finally {
    await second.close()
  }
})

test('"Turn on in new tabs": the next Claude tab the person opens starts with the switch on; a plugin\'s tab starts off', async ({ cockpit: c }) => {
  const { page } = c
  await withReader(c)
  await c.newTab('claude')
  await c.waitForTerminalText('FAKE-CLAUDE banner')
  const seen = seenOf(c)
  const markers = page.locator('.tab-toggle-marker')

  // Ticking the default never changes the tab whose menu it was ticked in.
  await openMenu(page)
  await expect(newTabsItem(page, 'Read replies')).toHaveAttribute('aria-checked', 'false')
  await newTabsItem(page, 'Read replies').click()
  await expect(markers).toHaveCount(0)
  await openMenu(page)
  await expect(newTabsItem(page, 'Read replies')).toHaveAttribute('aria-checked', 'true')
  await expect(item(page, 'Read replies')).toHaveAttribute('aria-checked', 'false')
  await expect(newTabsItem(page, 'Mark only')).toHaveAttribute('aria-checked', 'false')
  await page.keyboard.press('Escape')

  // The + button's new Claude tab is born with it: the marker, and a reply reaches the plugin.
  await c.newTab('claude')
  await expect(page.getByRole('tab')).toHaveCount(2)
  await expect(markers).toHaveCount(1)
  await c.waitForTerminalText('FAKE-CLAUDE banner')
  await c.typeLine('/stop from a default')
  await expect.poll(() => seen().replies.map((r) => r.text)).toEqual(['from a default'])
  expect(seen().replies[0]).toMatchObject({ toggle: 'read', truncated: false })

  // A Claude tab the plugin opens (ctx.sessions.open) starts with every switch off.
  await c.hook('runPluginCommand', c.projectDir, 'test.togglereader/openTab')
  await expect.poll(() => seen().opened).toBeTruthy()
  await expect(page.getByRole('tab')).toHaveCount(3)
  await expect.poll(() => (seen().toggles.at(-1) ?? []).length).toBe(3)
  expect(
    seen()
      .toggles.at(-1)!
      .map((t) => t.join(','))
      .sort()
  ).toEqual(['', '', 'read'])
  await expect(markers).toHaveCount(1)

  // Unticked: the next new tab starts off again.
  await openMenu(page)
  await newTabsItem(page, 'Read replies').click()
  await openMenu(page)
  await expect(newTabsItem(page, 'Read replies')).toHaveAttribute('aria-checked', 'false')
  await page.keyboard.press('Escape')
  await c.newTab('claude')
  await expect(page.getByRole('tab')).toHaveCount(4)
  await c.waitForTerminalText('FAKE-CLAUDE banner')
  await expect(markers).toHaveCount(1)
})
