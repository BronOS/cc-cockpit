// Tab groups (docs/design-tab-groups.md): one strip tab per group, the ▾ member list, Group ▸ and Split ▸, a plugin's
// `into`, and what a browser view streams. A group is made by the intents the UI sends (`groups.stack`, `groups.place`)
// through `window.cockpit` where a case is not about the menu itself, so it does not depend on how a menu is drawn.
// Selectors: test/e2e/SELECTORS.md ("Tab groups").
//
// Panes are told apart by what they printed (`pa-2`, `pb-2`, ...: shell arithmetic, so the typed line never contains
// the text a step waits for).
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { HostStatus } from '../../src/main/plugins/host-manager'
import type { GroupsReply } from '../../src/shared/ipc'
import type { StackIntent } from '../../src/shared/tab-groups'
import { expect, test, type Cockpit } from './fixtures'
import { groupOfTab, groupsOf, invoke, leaves, newTaggedShell, roomyDesktop, tabsOf } from './split-fixtures'
import { enableWebAccess, openBrowser, openProjectInBrowser, type WebBrowser } from './web-fixtures'

const PLUGIN = 'test.groupinto'
const FIXTURE = join(__dirname, '..', 'fixtures', 'plugins', 'group-into')

const stack = (page: Page, intent: StackIntent): Promise<GroupsReply> => invoke<GroupsReply>(page, 'groups.stack', intent)

/** Makes a tab group of the given tabs, in that order, through the intent the Group ▸ menu sends. */
async function stackOf(page: Page, ids: readonly string[]): Promise<string> {
  expect(await stack(page, { tabId: ids[0]!, with: ids[1]! })).toMatchObject({ ok: true })
  const gid = groupOfTab(await groupsOf(page), ids[0]!)!.id
  for (const id of ids.slice(2)) expect(await stack(page, { tabId: id, into: gid })).toMatchObject({ ok: true })
  return gid
}

/** The strip tab of a group or split (one per group). */
const groupTab = (page: Page, groupId: string) => page.locator(`.tab[data-group-id="${groupId}"]`)
/** Picks a member from a group's ▾ list. */
async function pickMember(page: Page, groupId: string, tabId: string): Promise<void> {
  await page.locator(`[data-group-caret="${groupId}"]`).click()
  await page.locator(`[role=menu][data-member-list="${groupId}"] [data-member-row="${tabId}"]`).click()
}

interface Logged {
  command: string
  result?: { tabId: string; placed?: boolean }
  error?: string
  placed?: boolean[]
}

async function enable(c: Cockpit): Promise<void> {
  await c.hook('linkPlugin', FIXTURE)
  await c.hook('enablePlugin', c.projectDir, PLUGIN)
  await expect
    .poll(async () => (await c.hook<HostStatus>('hostStatus', c.projectDir)).plugins.map((p) => `${p.id}:${p.state}`), { timeout: 15_000 })
    .toEqual([`${PLUGIN}:active`])
}

const logPath = (c: Cockpit): string => join(c.root, 'home', 'into.log')
function logged(c: Cockpit): Logged[] {
  if (!existsSync(logPath(c))) return []
  return readFileSync(logPath(c), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Logged)
}

/** Runs a fixture command and waits for its log line. */
async function run(c: Cockpit, command: string): Promise<Logged> {
  const n = logged(c).length
  await c.hook('runPluginCommand', c.projectDir, `${PLUGIN}/${command}`)
  await expect.poll(() => logged(c).length, { timeout: 15_000 }).toBe(n + 1)
  return logged(c)[n]!
}

type Follows = Record<string, { remote: true; selected: string | null; followed: string[] }>
const follows = (c: Cockpit): Promise<Follows> => c.hook<Follows>('viewFollows', c.projectDir)

/** Opens the project in a browser view (web-fixtures), roomy so no pane auto-zooms by itself. */
async function joinBrowser(cockpit: Cockpit): Promise<{ browser: WebBrowser; web: Page }> {
  const on = await enableWebAccess(cockpit)
  const browser = await openBrowser(on.link)
  await browser.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1900, 1000))
  await openProjectInBrowser(browser, on.origin, on.projectId)
  await roomyDesktop(cockpit)
  return { browser, web: browser.page }
}

test.describe('a plugin’s into', () => {
  test('opens hidden and unfocused into the anchor’s tab group, focus: true included', async ({ cockpit }) => {
    test.setTimeout(120_000)
    const { page } = cockpit
    await enable(cockpit)
    const anchor = await newTaggedShell(cockpit, 'pa')
    writeFileSync(join(cockpit.root, 'home', 'anchor.txt'), anchor.id)
    await cockpit.typeLine('echo before-$((1+1))')
    await cockpit.waitForTerminalText('before-2')

    const one = await run(cockpit, 'open-shell')
    const two = await run(cockpit, 'open-command')
    expect([one.error, two.error]).toEqual([undefined, undefined])
    expect([one.result!.placed, two.result!.placed]).toEqual([true, true])
    const snap = await groupsOf(page)
    expect(snap.groups).toHaveLength(1)
    expect(snap.groups[0]!.kind).toBe('stack')
    expect(leaves(snap.groups[0]!.root)).toEqual([anchor.id, one.result!.tabId, two.result!.tabId])
    // One strip tab for the group, still showing the anchor.
    const gtab = groupTab(page, snap.groups[0]!.id)
    await expect(gtab).toHaveCount(1)
    await expect(gtab).toHaveAttribute('data-tab-id', anchor.id)
    expect((await tabsOf(page)).map((t) => t.id)).toEqual([anchor.id, one.result!.tabId, two.result!.tabId])
    // The person's keys stayed in the anchor.
    await page.keyboard.type('echo after-$((2+2))')
    await page.keyboard.press('Enter')
    await cockpit.waitForTerminalText('after-4')
  })

  test('refuses into with beside and an unknown anchor; beside a member opens a plain tab (placed: false)', async ({ cockpit }) => {
    test.setTimeout(90_000)
    const { page } = cockpit
    await enable(cockpit)
    const anchor = await newTaggedShell(cockpit, 'pa')
    writeFileSync(join(cockpit.root, 'home', 'anchor.txt'), anchor.id)
    expect((await run(cockpit, 'open-with-beside')).error).toContain('into cannot go with beside or side')
    expect((await run(cockpit, 'open-unknown')).error).toContain('into: no such tab in this window')
    expect(await tabsOf(page)).toHaveLength(1)
    await run(cockpit, 'open-shell')
    const beside = await run(cockpit, 'open-beside-member')
    expect(beside.result?.placed).toBe(false)
    const snap = await groupsOf(page)
    expect(snap.groups.map((g) => [g.kind, leaves(g.root).length])).toEqual([['stack', 2]])
  })
})

test.describe('a browser view and a tab group', () => {
  test('streams only the member it shows, and the successor when that member closes elsewhere', async ({ cockpit }) => {
    test.setTimeout(150_000)
    const { page } = cockpit
    const a = await newTaggedShell(cockpit, 'pa')
    const b = await newTaggedShell(cockpit, 'pb')
    const c = await newTaggedShell(cockpit, 'pc')
    const gid = await stackOf(page, [a.id, b.id, c.id])
    const { browser, web } = await joinBrowser(cockpit)
    try {
      await expect.poll(async () => (await groupsOf(web)).groups.length).toBe(1)
      await pickMember(web, gid, b.id)
      // A view keeps what it joined until it goes (view-terminals.ts); what matters is that showing b joined b alone,
      // where a split would join every pane: c, never shown, is not streamed.
      await expect.poll(async () => Object.values(await follows(cockpit))[0]?.selected).toBe(b.id)
      const shown = Object.values(await follows(cockpit))[0]!
      expect(shown.followed).toContain(b.id)
      expect(shown.followed).not.toContain(c.id)
      // Closed on the desktop: the browser now shows the next member, c, and joins it.
      await invoke(page, 'tabs.close', { tabId: b.id })
      await expect.poll(async () => Object.values(await follows(cockpit))[0]?.selected).toBe(c.id)
      await expect.poll(async () => Object.values(await follows(cockpit))[0]!.followed).toContain(c.id)
      // Ungroup all on the desktop: the browser keeps what it showed.
      await invoke(page, 'groups.dissolve', { groupId: gid })
      await expect.poll(async () => (await groupsOf(web)).groups.length).toBe(0)
      expect(Object.values(await follows(cockpit))[0]!.selected).toBe(c.id)
    } finally {
      await browser.close()
    }
  })
})

// The cases below need the renderer state of the tab groups (the shown member, Ctrl+Tab, the close dialog); they are
// filled in once it is merged.
test.describe('tab groups on the strip', () => {
  test.fixme('Group ▸ makes a group: the strip loses a tab', async () => {})
  test.fixme('▾ and Ctrl+Tab switch the shown member', async () => {})
  test.fixme('Ungroup puts the member right after the group', async () => {})
  test.fixme('Close all asks once and closes every member', async () => {})
  test.fixme('a split is one strip tab whose ▾ moves focus', async () => {})
  test.fixme('the ! shows for a hidden member that needs permission', async () => {})
  test.fixme('a browser view’s strip shows the successor when its shown member closes elsewhere, keys off', async () => {})
  test.fixme('Ungroup of a two-member group elsewhere keeps the shown tab in a browser view', async () => {})
  test.fixme('dragging a plain tab between two others past a group lands where dropped', async () => {})
})
