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
import type { PaneSplit, StackIntent, TabGroup } from '../../src/shared/tab-groups'
import { expect, test, type Cockpit } from './fixtures'
import {
  domFocusInTerminal,
  focusedPanes,
  groupOfShells,
  groupOfTab,
  groupTab,
  groupTabMenu,
  groupsOf,
  invoke,
  leaves,
  newTaggedShell,
  openMembers,
  paneOf,
  paneShowing,
  paneText,
  plainTab,
  roomyDesktop,
  tabsOf,
  typeInPane,
  visiblePanes,
  waitPaneText
} from './split-fixtures'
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

/** Picks a member from a group's ▾ list (a tab group shows it, a split focuses it). */
async function pickMember(page: Page, groupId: string, tabId: string): Promise<void> {
  await (await openMembers(page, groupId)).locator(`[data-member-row="${tabId}"]`).click()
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

  test('a browser view’s strip shows the successor when its shown member closes elsewhere, with the keys off', async ({ cockpit }) => {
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
      await waitPaneText(paneOf(web, b.id), 'pb-2')
      await paneOf(web, b.id).locator('.xterm').click()
      expect(await domFocusInTerminal(web)).toBe(true)
      await invoke(page, 'tabs.close', { tabId: b.id })
      await expect(groupTab(web, gid)).toHaveAttribute('data-tab-id', c.id)
      await waitPaneText(paneOf(web, c.id), 'pc-2')
      // Done elsewhere: the keys stay off; nothing typed now reaches c.
      await expect.poll(() => domFocusInTerminal(web)).toBe(false)
      await web.keyboard.type('echo stray-$((4+4))')
      await web.keyboard.press('Enter')
      await web.waitForTimeout(500)
      expect(await paneText(paneOf(web, c.id))).not.toContain('stray-8')
    } finally {
      await browser.close()
    }
  })

  test('Ungroup of a two-member group elsewhere keeps the shown tab in a browser view', async ({ cockpit }) => {
    test.setTimeout(150_000)
    const { page } = cockpit
    const a = await newTaggedShell(cockpit, 'pa')
    const b = await newTaggedShell(cockpit, 'pb')
    const gid = await stackOf(page, [a.id, b.id])
    const { browser, web } = await joinBrowser(cockpit)
    try {
      await expect.poll(async () => (await groupsOf(web)).groups.length).toBe(1)
      await pickMember(web, gid, b.id)
      await waitPaneText(paneOf(web, b.id), 'pb-2')
      // The desktop takes b out: the group is gone and b is still open, so the browser keeps showing b.
      expect(await invoke<GroupsReply>(page, 'groups.remove', { tabId: b.id })).toMatchObject({ ok: true })
      await expect.poll(async () => (await groupsOf(web)).groups.length).toBe(0)
      await expect(plainTab(web, b.id)).toBeVisible()
      // b is still what the view shows, alone; done elsewhere, so with the keys off (the strip outlines no tab then).
      await expect(visiblePanes(web)).toHaveCount(1)
      await expect(paneOf(web, b.id)).toBeVisible()
      await expect(web.getByRole('tab', { selected: true })).toHaveCount(0)
      expect(await domFocusInTerminal(web)).toBe(false)
      expect(Object.values(await follows(cockpit))[0]!.selected).toBe(b.id)
    } finally {
      await browser.close()
    }
  })
})

test.describe('tab groups on the strip', () => {
  test('Group ▸ makes a tab group where the tab stood: the strip loses a tab and shows it', async ({ cockpit }) => {
    test.setTimeout(90_000)
    const { page } = cockpit
    const a = await newTaggedShell(cockpit, 'pa')
    const b = await newTaggedShell(cockpit, 'pb')
    const c = await newTaggedShell(cockpit, 'pc')
    await expect(page.getByRole('tab')).toHaveCount(3)
    await plainTab(page, b.id).click({ button: 'right' })
    await page.getByRole('menu', { name: 'Tab' }).getByRole('menuitem', { name: 'Group ▸' }).click()
    // "New group with" lists the other plain tabs in strip order: a, then c.
    await page.getByRole('menu', { name: 'Group' }).getByRole('menuitem').first().click()
    await expect(page.getByRole('tab')).toHaveCount(2)
    const snap = await groupsOf(page)
    expect(snap.groups.map((g) => [g.kind, leaves(g.root)])).toEqual([['stack', [b.id, a.id]]])
    expect(snap.order).toEqual([b.id, a.id, c.id])
    const gtab = groupTab(page, snap.groups[0]!.id)
    await expect(gtab).toHaveAttribute('data-group-kind', 'stack')
    await expect(gtab.locator('[data-group-caret]')).toContainText('▾ 2')
    // One member shown at a time, the whole area.
    await expect(visiblePanes(page)).toHaveCount(1)
  })

  test('▾ and Ctrl+Tab switch the shown member', async ({ cockpit }) => {
    test.setTimeout(90_000)
    const { page } = cockpit
    const a = await newTaggedShell(cockpit, 'pa')
    const b = await newTaggedShell(cockpit, 'pb')
    const c = await newTaggedShell(cockpit, 'pc')
    const gid = await stackOf(page, [a.id, b.id, c.id])
    const gtab = groupTab(page, gid)
    await pickMember(page, gid, a.id)
    await expect(gtab).toHaveAttribute('data-tab-id', a.id)
    await expect(visiblePanes(page)).toHaveCount(1)
    await expect(paneShowing(page, 'pa-2')).toBeVisible()
    // The current row is marked in the list.
    const list = await openMembers(page, gid)
    await expect(list.locator(`[data-member-row="${a.id}"]`)).toHaveAttribute('aria-current', 'true')
    await list.locator(`[data-member-row="${c.id}"]`).click()
    await expect(gtab).toHaveAttribute('data-tab-id', c.id)
    await expect(paneShowing(page, 'pc-2')).toBeVisible()
    await expect(visiblePanes(page)).toHaveCount(1)
    // The tab's text names the shown member when it is not the first.
    await expect(gtab.getByRole('tab')).toHaveAttribute('aria-label', /^Group .+ · .+, 3 tabs$/)
    // A quick Ctrl+Tab goes back to the tab used before: a, shown in its group.
    await page.keyboard.press('Control+Tab')
    await expect(gtab).toHaveAttribute('data-tab-id', a.id)
    await expect(paneShowing(page, 'pa-2')).toBeVisible()
  })

  test('Ungroup puts the member right after the group; the rest stays grouped', async ({ cockpit }) => {
    test.setTimeout(90_000)
    const { page } = cockpit
    const a = await newTaggedShell(cockpit, 'pa')
    const b = await newTaggedShell(cockpit, 'pb')
    const c = await newTaggedShell(cockpit, 'pc')
    const d = await newTaggedShell(cockpit, 'pd')
    const gid = await stackOf(page, [a.id, b.id, c.id])
    await pickMember(page, gid, b.id)
    await (await groupTabMenu(page, gid)).getByRole('menuitem', { name: 'Ungroup', exact: true }).click()
    await expect.poll(async () => (await groupsOf(page)).order).toEqual([a.id, c.id, b.id, d.id])
    expect((await groupsOf(page)).groups.map((g) => leaves(g.root))).toEqual([[a.id, c.id]])
    await expect(page.getByRole('tab')).toHaveCount(3)
    // Nothing closed, and b is still the one in view, now a plain tab.
    await expect(plainTab(page, b.id)).toHaveAttribute('aria-selected', 'true')
    await expect(paneShowing(page, 'pb-2')).toBeVisible()
  })

  test('Close all asks once and closes every member', async ({ cockpit }) => {
    test.setTimeout(90_000)
    const { page } = cockpit
    const a = await newTaggedShell(cockpit, 'pa')
    const b = await newTaggedShell(cockpit, 'pb')
    const c = await newTaggedShell(cockpit, 'pc')
    const keep = await newTaggedShell(cockpit, 'pk')
    const gid = await stackOf(page, [a.id, b.id, c.id])
    await groupTab(page, gid).getByRole('button', { name: /^Close all of .+ \(3 tabs\)$/ }).click()
    const dialog = page.getByRole('alertdialog')
    await expect(dialog).toBeVisible()
    // No "Don't ask again" for a group: it always asks.
    await expect(dialog.getByText("Don't ask again")).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Close 3 tabs', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect.poll(async () => (await tabsOf(page)).map((t) => t.id)).toEqual([keep.id])
    expect((await groupsOf(page)).groups).toEqual([])
  })

  test('a split is one strip tab whose ▾ moves focus between its panes', async ({ cockpit }) => {
    test.setTimeout(90_000)
    const { page } = cockpit
    const [a, b] = await groupOfShells(cockpit, ['pa', 'pb'])
    const gid = (await groupsOf(page)).groups[0]!.id
    await expect(page.getByRole('tab')).toHaveCount(1)
    await expect(groupTab(page, gid)).toHaveAttribute('data-group-kind', 'split')
    await paneOf(page, a).locator('.xterm').click()
    await expect(focusedPanes(page)).toHaveAttribute('data-focused-pane', a)
    await pickMember(page, gid, b)
    // Both panes stay drawn; only the focus moves, and the strip tab stands for the focused pane.
    await expect(visiblePanes(page)).toHaveCount(2)
    await expect(focusedPanes(page)).toHaveAttribute('data-focused-pane', b)
    await expect(groupTab(page, gid)).toHaveAttribute('data-tab-id', b)
    await page.keyboard.type('echo here-$((5+5))')
    await page.keyboard.press('Enter')
    await waitPaneText(paneOf(page, b), 'here-10')
  })

  test('the ! shows for a hidden member that needs permission, and goes once it is shown', async ({ cockpit }) => {
    test.setTimeout(120_000)
    const { page } = cockpit
    await cockpit.newTab('claude')
    await cockpit.waitForTerminalText('FAKE-CLAUDE banner')
    const claude = (await tabsOf(page)).find((t) => t.kind === 'claude')!
    const shell = await newTaggedShell(cockpit, 'ps')
    const gid = await stackOf(page, [claude.id, shell.id])
    await pickMember(page, gid, claude.id)
    await typeInPane(page, paneOf(page, claude.id), '/later 1500 /permission')
    await pickMember(page, gid, shell.id)
    const alert = groupTab(page, gid).locator('[data-group-alert]')
    await expect(alert).toHaveCount(1, { timeout: 10_000 })
    await expect(groupTab(page, gid).locator('[data-group-caret]')).toHaveAttribute('aria-description', /permission/)
    // Shown again: the person sees the prompt itself, so the alert goes.
    await pickMember(page, gid, claude.id)
    await expect(alert).toHaveCount(0)
  })

  test('dragging a plain tab past a group to between two others lands where dropped; the group stays whole', async ({ cockpit }) => {
    test.setTimeout(90_000)
    const { page } = cockpit
    const p1 = await newTaggedShell(cockpit, 'p1')
    const a = await newTaggedShell(cockpit, 'pa')
    const b = await newTaggedShell(cockpit, 'pb')
    const p2 = await newTaggedShell(cockpit, 'p2')
    const p3 = await newTaggedShell(cockpit, 'p3')
    const gid = await stackOf(page, [a.id, b.id])
    expect((await groupsOf(page)).order).toEqual([p1.id, a.id, b.id, p2.id, p3.id])
    const from = (await plainTab(page, p1.id).boundingBox())!
    const to = (await plainTab(page, p3.id).boundingBox())!
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(to.x + 4, to.y + to.height / 2, { steps: 12 })
    await page.mouse.up()
    await expect.poll(async () => (await groupsOf(page)).order).toEqual([a.id, b.id, p2.id, p1.id, p3.id])
    expect((await groupsOf(page)).groups.map((g) => [g.id, leaves(g.root)])).toEqual([[gid, [a.id, b.id]]])
  })
})

test.describe('a split as a member of a tab group', () => {
  /** A group's members as tab lists: a tab group's row children, a split's whole tree as its one member. */
  const membersIn = (g: TabGroup): string[][] => (g.kind === 'stack' && !('tab' in g.root) ? g.root.children.map(leaves) : [leaves(g.root)])
  const shape = async (page: Page): Promise<Array<[string | undefined, string[][]]>> =>
    (await groupsOf(page)).groups.map((g) => [g.kind, membersIn(g)])
  const splitMemberId = async (page: Page, tabId: string): Promise<string> => {
    const g = groupOfTab(await groupsOf(page), tabId)!
    const m = (g.root as PaneSplit).children.find((n) => !('tab' in n) && leaves(n).includes(tabId)) as PaneSplit
    return m.id
  }

  test('a whole split joins, Split ▸ on a member keeps it in the group, Ungroup split and Ungroup all keep splits', async ({ cockpit }) => {
    test.setTimeout(150_000)
    const { page } = cockpit
    const a = await newTaggedShell(cockpit, 'pa')
    const b = await newTaggedShell(cockpit, 'pb')
    const c = await newTaggedShell(cockpit, 'pc')
    const d = await newTaggedShell(cockpit, 'pd')
    const gid = await stackOf(page, [a.id, b.id])
    expect(await invoke<GroupsReply>(page, 'groups.place', { tabId: c.id, at: d.id, edge: 'right' })).toMatchObject({ ok: true })
    const sid = groupOfTab(await groupsOf(page), d.id)!.id
    const splitRoot = groupOfTab(await groupsOf(page), d.id)!.root.id
    // Group ▸ on the split: one member of the tab group, its own group gone in the same snapshot, its id kept.
    expect(await stack(page, { group: sid, into: gid })).toMatchObject({ ok: true })
    expect(await shape(page)).toEqual([['stack', [[a.id], [b.id], [d.id, c.id]]]])
    expect(await splitMemberId(page, d.id)).toBe(splitRoot)
    expect((await groupsOf(page)).order).toEqual([a.id, b.id, d.id, c.id])
    // A pane of a split member is no plain tab for Group ▸; a tab group never joins one.
    expect(await stack(page, { tabId: c.id, with: a.id })).toMatchObject({ ok: false, reason: 'grouped' })
    expect(await stack(page, { group: gid, into: gid })).toMatchObject({ ok: false, reason: 'grouped' })
    // Split ▸ on a tab member: it becomes a split member in place, the group stays.
    const e = await newTaggedShell(cockpit, 'pe')
    expect(await invoke<GroupsReply>(page, 'groups.place', { tabId: e.id, at: a.id, edge: 'down' })).toMatchObject({ ok: true })
    expect(await shape(page)).toEqual([['stack', [[a.id, e.id], [b.id], [d.id, c.id]]]])
    // Ungroup split: the member leaves as its own split right after the block.
    expect(await invoke<GroupsReply>(page, 'groups.remove', { member: splitRoot })).toMatchObject({ ok: true })
    expect(await shape(page)).toEqual([
      ['stack', [[a.id, e.id], [b.id]]],
      [undefined, [[d.id, c.id]]]
    ])
    expect((await groupsOf(page)).order).toEqual([a.id, e.id, b.id, d.id, c.id])
    expect((await groupsOf(page)).groups[1]!.root.id).toBe(splitRoot)
    // Ungroup all: tab members plain, the split member a split.
    expect(await invoke<GroupsReply>(page, 'groups.dissolve', { groupId: gid })).toMatchObject({ ok: true })
    expect(await shape(page)).toEqual([
      [undefined, [[a.id, e.id]]],
      [undefined, [[d.id, c.id]]]
    ])
  })

  test('a browser view on a pane of a split member streams that member; a pane closed elsewhere and Ungroup split move it', async ({ cockpit }) => {
    test.setTimeout(150_000)
    const { page } = cockpit
    const a = await newTaggedShell(cockpit, 'pa')
    const b = await newTaggedShell(cockpit, 'pb')
    const c = await newTaggedShell(cockpit, 'pc')
    const x = await newTaggedShell(cockpit, 'px')
    await stackOf(page, [a.id, b.id, c.id])
    expect(await invoke<GroupsReply>(page, 'groups.place', { tabId: x.id, at: b.id, edge: 'right' })).toMatchObject({ ok: true })
    const { browser, web } = await joinBrowser(cockpit)
    try {
      await expect.poll(async () => (await groupsOf(web)).groups.length).toBe(1)
      // What the view joined on opening stays joined until it goes (view-terminals.ts): the check is on what is added.
      await expect.poll(async () => Object.values(await follows(cockpit))[0]?.selected ?? null).not.toBeNull()
      const before = new Set(Object.values(await follows(cockpit))[0]!.followed)
      // The view's selection as its page reports it: x, a pane of the split member [b, x].
      await invoke(web, 'tabs.selected', { tabId: x.id })
      await expect.poll(async () => Object.values(await follows(cockpit))[0]?.selected).toBe(x.id)
      // Both panes of the member stream (joined one at a time), never the group's other members.
      const added = async (): Promise<string[]> => Object.values(await follows(cockpit))[0]!.followed.filter((t) => !before.has(t)).sort()
      await expect.poll(added).toEqual([b.id, x.id].filter((t) => !before.has(t)).sort())
      expect(Object.values(await follows(cockpit))[0]!.followed).toEqual(expect.arrayContaining([b.id, x.id]))
      await cockpit.page.waitForTimeout(300)
      expect(await added()).toEqual([b.id, x.id].filter((t) => !before.has(t)).sort())
      // x closed on the desktop: the view goes to b, which took its space.
      await invoke(page, 'tabs.close', { tabId: x.id })
      await expect.poll(async () => Object.values(await follows(cockpit))[0]?.selected).toBe(b.id)
      // A new split member [b, y]; Ungroup split on the desktop: the view goes to the next member, c.
      const y = await newTaggedShell(cockpit, 'py')
      expect(await invoke<GroupsReply>(page, 'groups.place', { tabId: y.id, at: b.id, edge: 'down' })).toMatchObject({ ok: true })
      expect(await invoke<GroupsReply>(page, 'groups.remove', { member: await splitMemberId(page, b.id) })).toMatchObject({ ok: true })
      await expect.poll(async () => Object.values(await follows(cockpit))[0]?.selected).toBe(c.id)
      await expect.poll(async () => Object.values(await follows(cockpit))[0]!.followed).toContain(c.id)
    } finally {
      await browser.close()
    }
  })
})
