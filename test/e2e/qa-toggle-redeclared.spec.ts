// QA (Verify round 2, C1 in the real app): a switch the person turned on under a toggle declared with `replies: true`
// is dropped when the plugin's running manifest stops declaring it that way, and a later version that declares it
// as before does not bring it back: switching it on again needs the person's gesture. Before 4b3b98c6 the stored key
// only *counted* as off and came back on with the update (design.md §5.1, decisions C1).
//
// The plugin is a linked copy of the toggle-reader fixture, edited in place: dev-watch reloads a linked folder on a
// change. Each edit also renames the toggle, so the menu shows when that reload has landed. No sleeps: main posts a
// window's replies to its one host in order, so once a later reply arrived, an earlier one would have too.
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { HostStatus } from '../../src/main/plugins/host-manager'
import { expect, test, type Cockpit } from './fixtures'

const FIXTURE = join(__dirname, '..', 'fixtures', 'plugins', 'toggle-reader')

interface Seen {
  replies: { tabId: string; toggle: string; text: string }[]
  toggles: string[][][]
}

function setRead(dir: string, title: string, replies: boolean): void {
  const p = join(dir, 'plugin.json')
  const m = JSON.parse(readFileSync(p, 'utf8')) as { contributes: { tabToggles: Array<Record<string, unknown>> } }
  const read = m.contributes.tabToggles.find((t) => t.id === 'read')!
  read.title = title
  if (replies) read.replies = true
  else delete read.replies
  writeFileSync(p, JSON.stringify(m, null, 2))
}

async function menuItem(page: Page, name: string) {
  await page.getByRole('tab').first().click({ button: 'right' })
  await expect(page.getByRole('menu')).toBeVisible()
  return page.getByRole('menuitemcheckbox', { name })
}

test('a switch dropped by a changed declaration stays off when the old declaration comes back', async ({ cockpit: c }) => {
  const { page } = c
  const dir = join(c.root, 'reader-copy')
  cpSync(FIXTURE, dir, { recursive: true })
  const seenFile = join(c.root, 'home', 'toggle-reader.json')
  const seen = (): Seen => (existsSync(seenFile) ? (JSON.parse(readFileSync(seenFile, 'utf8')) as Seen) : { replies: [], toggles: [] })

  await c.hook('linkPlugin', dir)
  await c.hook('enablePlugin', c.projectDir, 'test.togglereader')
  await expect
    .poll(async () => (await c.hook<HostStatus>('hostStatus', c.projectDir)).plugins.some((p) => p.id === 'test.togglereader' && p.state === 'active'))
    .toBe(true)
  await c.newTab('claude')
  await c.waitForTerminalText('FAKE-CLAUDE banner')

  await (await menuItem(page, 'Read replies (Toggle reader)')).click()
  await expect(page.locator('.tab-toggle-marker')).toHaveCount(1)

  // v2: the same id without `replies`. The stored switch (replies: true) no longer matches: dropped.
  setRead(dir, 'Read v2', false)
  const v2 = await menuItem(page, 'Read v2 (Toggle reader)')
  await expect(v2).toHaveAttribute('aria-checked', 'false')
  await page.keyboard.press('Escape')
  await expect(page.locator('.tab-toggle-marker')).toHaveCount(0)

  // v3: `replies: true` again, as when the person switched it on. It must stay off.
  setRead(dir, 'Read v3', true)
  const v3 = await menuItem(page, 'Read v3 (Toggle reader)')
  await expect(v3).toHaveAttribute('aria-checked', 'false')
  await page.keyboard.press('Escape')
  await expect(page.locator('.tab-toggle-marker')).toHaveCount(0)
  await expect.poll(() => seen().toggles.length).toBeGreaterThan(0)
  expect(seen().toggles.at(-1)).toEqual([[]])

  // A reply now reaches nobody; then the person's own gesture switches it on and the next reply arrives alone.
  await c.typeLine('/stop while it is off')
  await c.waitForTerminalText('while it is off')
  await (await menuItem(page, 'Read v3 (Toggle reader)')).click()
  await expect(page.locator('.tab-toggle-marker')).toHaveCount(1)
  await c.typeLine('/stop after the gesture')
  await expect.poll(() => seen().replies.length).toBe(1)
  expect(seen().replies[0]).toMatchObject({ toggle: 'read', text: 'after the gesture' })
})
