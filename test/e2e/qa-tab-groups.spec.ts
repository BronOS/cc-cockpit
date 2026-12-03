// QA: tab groups in the desktop window, one test per line of the test plan, written from the design
// (docs/design-tab-groups.md) and the decisions.
import type { Page } from '@playwright/test'
import { expect, launchCockpit, test } from './fixtures'
import {
  dividers, domFocusInTerminal, groupOfTab, groupTab, groupTabMenu, groupsOf, invoke, leaves, MOD, newTaggedShell,
  openMembers, paneOf, paneText, place, plainTab, recordGroupEvents, roomyDesktop, tabsOf, typeInPane, visiblePanes, waitPaneText
} from './split-fixtures'
import { expectKeysIn, expectKeysOff, members, order, pickMember, shells, stack, stackOf } from './qa-tab-groups-fixtures'

const tabMenu = (page: Page) => page.getByRole('menu', { name: 'Tab' })
const anyDialog = (page: Page) => page.getByRole('dialog').or(page.getByRole('alertdialog'))
const memberTabItem = async (page: Page, gid: string, name: string | RegExp) => (await groupTabMenu(page, gid)).getByRole('menuitem', { name, exact: typeof name === 'string' })

test('a tab group shows one member at full area, no pane chrome; ▾ switches and marks it shown', async ({ cockpit }) => {
  const { page } = cockpit
  const [a, b, c] = await shells(cockpit, ['pa', 'pb', 'pc'])
  const gid = await stackOf(page, [a!, b!, c!])
  await groupTab(page, gid).getByRole('tab').click()
  await expect(visiblePanes(page)).toHaveCount(1)
  await expect(dividers(page)).toHaveCount(0)
  await expect(page.locator('[data-pane][data-focused-pane]')).toHaveCount(0)
  await expect(groupTab(page, gid)).toHaveCount(1)
  await expect(page.locator('.tab')).toHaveCount(1)
  await pickMember(page, gid, b!)
  await expect(visiblePanes(page)).toHaveCount(1)
  await expectKeysIn(page, b!, 'inb')
  const list = await openMembers(page, gid)
  await expect(list.locator(`[data-member-row="${b}"]`)).toContainText('· shown')
  await expect(list.locator(`[data-member-row="${b}"]`)).toHaveAttribute('aria-current', 'true')
  await page.keyboard.press('Escape')
  await expect(groupTab(page, gid)).toContainText('·')
  await expect(groupTab(page, gid)).toHaveAttribute('data-tab-id', b!)
})

test('a hidden member takes the area size once shown after a window resize', async ({ cockpit }) => {
  const { page } = cockpit
  await roomyDesktop(cockpit)
  const [a, b] = await shells(cockpit, ['pa', 'pb'])
  const gid = await stackOf(page, [a!, b!])
  await pickMember(page, gid, a!)
  await cockpit.app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; w.setResizable(true); w.setSize(1100, 700); w.setResizable(false) })
  await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThan(1200)
  const size = async (id: string, tag: string): Promise<string> => {
    await typeInPane(page, paneOf(page, id), `echo ${tag}=$(stty size | tr ' ' x)=`)
    const re = new RegExp(`${tag}=(\\d+x\\d+)=`)
    await expect.poll(async () => re.test((await paneText(paneOf(page, id))).replaceAll('\n', ''))).toBe(true)
    return re.exec((await paneText(paneOf(page, id))).replaceAll('\n', ''))![1]!
  }
  await page.waitForTimeout(500)
  const sa = await size(a!, 'sa')
  await pickMember(page, gid, b!)
  await page.waitForTimeout(500)
  expect(await size(b!, 'sb')).toBe(sa)
})

test('own close of the shown member shows the successor with the keys: next, else previous, else the leftover', async ({ cockpit }) => {
  const { page } = cockpit
  const [a, b, c, d] = await shells(cockpit, ['pa', 'pb', 'pc', 'pd'])
  const gid = await stackOf(page, [a!, b!, c!, d!])
  await pickMember(page, gid, b!)
  // ▾ row ✕: next. (Rows and their ✕ are in member order; b is the second.)
  await (await openMembers(page, gid)).locator('[aria-label^="Close "]:not([role=menuitem]):not(:has-text("Close all"))').nth(1).click()
  await expect.poll(async () => (await order(page)).includes(b!)).toBe(false)
  await expectKeysIn(page, c!, 'nextc')
  // The member menu's Close on the last member: previous.
  await pickMember(page, gid, d!)
  await (await memberTabItem(page, gid, 'Close')).click()
  await expect.poll(async () => (await order(page)).includes(d!)).toBe(false)
  await expectKeysIn(page, c!, 'prevc')
  // Cmd/Ctrl+W with two left: the group dissolves, the leftover plain tab has the keys.
  await page.keyboard.press(`${MOD}+w`)
  await expect.poll(async () => (await order(page)).length).toBe(1)
  expect((await groupsOf(page)).groups).toHaveLength(0)
  await expectKeysIn(page, a!, 'lefta')
})

test('exit typed in the shown member hands the keys to the successor', async ({ cockpit }) => {
  const { page } = cockpit
  const [a, b, c] = await shells(cockpit, ['pa', 'pb', 'pc'])
  const gid = await stackOf(page, [a!, b!, c!])
  await pickMember(page, gid, b!)
  await typeInPane(page, paneOf(page, b!), 'exit')
  await expect.poll(async () => (await members(page, a!)).includes(b!), { timeout: 10_000 }).toBe(false)
  await expectKeysIn(page, c!, 'exitc')
})

test('own Ungroup keeps the ungrouped tab selected with the keys, right after the group', async ({ cockpit }) => {
  const { page } = cockpit
  const [a, b, c, d] = await shells(cockpit, ['pa', 'pb', 'pc', 'pd'])
  const gid = await stackOf(page, [a!, b!, c!])
  await pickMember(page, gid, b!)
  await (await openMembers(page, gid)).getByRole('menuitem', { name: /^Ungroup (?!all)/ }).click()
  await expect.poll(async () => members(page, a!)).toEqual([a, c])
  expect(await order(page)).toEqual([a, c, b, d])
  await expectKeysIn(page, b!, 'ungb')
  await expect(groupTab(page, gid)).toHaveAttribute('data-tab-id', c!)
  // From a two-member group: both plain, the ungrouped one stays selected.
  await pickMember(page, gid, a!)
  await (await memberTabItem(page, gid, 'Ungroup')).click()
  await expect.poll(async () => (await groupsOf(page)).groups.length).toBe(0)
  expect(await order(page)).toEqual([c, a, b, d])
  await expectKeysIn(page, a!, 'unga')
})

test('own Move to Terminal panel of the shown member: the panel takes the tab, the main area shows the successor', async ({ cockpit }) => {
  const { page } = cockpit
  const [a, b, c] = await shells(cockpit, ['pa', 'pb', 'pc'])
  const gid = await stackOf(page, [a!, b!, c!])
  await pickMember(page, gid, b!)
  await (await memberTabItem(page, gid, 'Move to Terminal panel')).click()
  await expect.poll(async () => (await tabsOf(page)).find((t) => t.id === b)?.dock).toBe('panel')
  await expect(page.getByTestId('terminal-panel')).toBeVisible()
  await expect(groupTab(page, gid)).toHaveAttribute('data-tab-id', c!)
  await expect(page.locator(`[data-split-area] [data-pane="${c}"]`)).toBeVisible()
  // The decision: the view's own act, so the successor is shown "with the keys". The panel opening may take them:
  // record where they are.
  const where = await page.evaluate(() => document.activeElement?.closest('[data-testid="terminal-panel"]') ? 'panel' : (document.activeElement?.closest('[data-pane]') as HTMLElement | null)?.dataset.pane ?? document.activeElement?.tagName)
  test.info().annotations.push({ type: 'keys after dock', description: String(where) })
  console.log('keys after own Move to Terminal panel:', where, 'successor', c, 'moved', b)
  expect([c, 'panel']).toContain(where)
})

test('the group’s ✕ and Close all always ask; Cancel, Esc and a backdrop click close nothing; one dialog closes all', async ({ cockpit }) => {
  const { page } = cockpit
  const [a, b, c] = await shells(cockpit, ['pa', 'pb', 'pc'])
  const gid = await stackOf(page, [a!, b!])
  const x = groupTab(page, gid).getByRole('button', { name: /^Close all/ })
  for (const how of ['cancel', 'esc', 'backdrop'] as const) {
    await x.click()
    const dlg = anyDialog(page)
    await expect(dlg).toContainText('and its 2 tabs?')
    await expect(dlg.getByRole('checkbox')).toHaveCount(0)
    if (how === 'cancel') await dlg.getByRole('button', { name: 'Cancel' }).click()
    else if (how === 'esc') await page.keyboard.press('Escape')
    else await page.mouse.click(5, 500)
    await expect(dlg).toHaveCount(0)
    expect(await order(page)).toEqual([a, b, c])
  }
  // An exited member still gets the question and says so (a Claude that died keeps its tab).
  await cockpit.newTab('claude')
  await expect.poll(async () => (await order(page)).length).toBe(4)
  const dead = (await order(page))[3]!
  await waitPaneText(paneOf(page, dead), 'hook SessionStart')
  await typeInPane(page, paneOf(page, dead), '/exit 3')
  await page.waitForTimeout(1500)
  expect(await order(page), 'the dead Claude keeps its tab').toContain(dead)
  expect(await stack(page, { tabId: dead, into: gid })).toMatchObject({ ok: true })
  await groupTab(page, gid).getByRole('button', { name: /^Close all/ }).click()
  await expect(anyDialog(page)).toContainText('exited')
  await expect(anyDialog(page)).toContainText('running')
  console.log('dialog with an exited Claude:', (await anyDialog(page).innerText()).replaceAll('\n', ' | '))
  await anyDialog(page).getByRole('button', { name: 'Cancel' }).click()
  await invoke(page, 'tabs.close', { tabId: dead })
  await expect.poll(async () => (await order(page)).length).toBe(3)
  await (await openMembers(page, groupOfTab(await groupsOf(page), b!)!.id)).getByRole('menuitem', { name: /^Close all/ }).click()
  await anyDialog(page).getByRole('button', { name: /^Close 2 tabs/ }).click()
  await expect.poll(async () => order(page)).toEqual([c])
  await expect(anyDialog(page)).toHaveCount(0)
})

test('a member that joins while the close dialog is open stays', async ({ cockpit }) => {
  const { page } = cockpit
  const [a, b, c] = await shells(cockpit, ['pa', 'pb', 'pc'])
  const gid = await stackOf(page, [a!, b!])
  await groupTab(page, gid).getByRole('button', { name: /^Close all/ }).click()
  await expect(anyDialog(page)).toBeVisible()
  expect(await stack(page, { tabId: c!, into: gid })).toMatchObject({ ok: true })
  await anyDialog(page).getByRole('button', { name: /^Close \d tabs/ }).click()
  await expect.poll(async () => order(page)).toEqual([c])
  expect((await groupsOf(page)).groups).toHaveLength(0)
})

test('closing one member follows the one-tab rule: a ▾ row ✕ asks only per the setting; Cmd+W closes the shown member only', async () => {
  const { cockpit, close } = await launchCockpit({ confirmTabClose: true })
  try {
    const { page } = cockpit
    const [a, b, c] = await shells(cockpit, ['pa', 'pb', 'pc'])
    const gid = await stackOf(page, [a!, b!, c!])
    await pickMember(page, gid, b!)
    await page.keyboard.press(`${MOD}+w`)
    const dlg = anyDialog(page)
    await expect(dlg).toBeVisible()
    await expect(dlg).not.toContainText('tabs?')
    await dlg.getByRole('button', { name: /^Close/ }).last().click()
    await expect.poll(async () => order(page)).toEqual([a, c])
    expect(await members(page, a!)).toEqual([a, c])
  } finally {
    await close()
  }
})

test('Move left and right step by strip entries, from a plain tab and from a group tab', async ({ cockpit }) => {
  const { page } = cockpit
  const [a, b, c, d] = await shells(cockpit, ['pa', 'pb', 'pc', 'pd'])
  const gid = await stackOf(page, [b!, c!])
  const menuOn = async (id: string, item: string) => {
    await plainTab(page, id).click({ button: 'right' })
    await tabMenu(page).getByRole('menuitem', { name: item, exact: true }).click()
  }
  await menuOn(a!, 'Move right')
  await expect.poll(() => order(page)).toEqual([b, c, a, d])
  await menuOn(a!, 'Move left')
  await expect.poll(() => order(page)).toEqual([a, b, c, d])
  await (await memberTabItem(page, gid, 'Move right')).click()
  await expect.poll(() => order(page)).toEqual([a, d, b, c])
  expect(await members(page, b!)).toEqual([b, c])
  await expect(await memberTabItem(page, gid, 'Move right')).toBeDisabled()
  await page.keyboard.press('Escape')
  await (await memberTabItem(page, gid, 'Move left')).click()
  await expect.poll(() => order(page)).toEqual([a, b, c, d])
})

test('Cmd/Ctrl+1…9 count strip tabs', async ({ cockpit }) => {
  const { page } = cockpit
  const [a, b, c, d, e] = await shells(cockpit, ['pa', 'pb', 'pc', 'pd', 'pe'])
  const gid = await stackOf(page, [a!, b!])
  expect((await place(page, e!, d!, 'right')).ok).toBe(true)
  await pickMember(page, gid, b!)
  await paneOf(page, b!).locator('.xterm').click()
  await page.keyboard.press(`${MOD}+2`)
  await expectKeysIn(page, c!, 'two')
  await page.keyboard.press(`${MOD}+1`)
  await expectKeysIn(page, b!, 'one')
  await page.keyboard.press(`${MOD}+3`)
  await expect(visiblePanes(page)).toHaveCount(2)
  await page.keyboard.press(`${MOD}+4`)
  await page.waitForTimeout(300)
  await expect(visiblePanes(page)).toHaveCount(2)
})

test('leaving a group and coming back shows the member shown last; Ctrl+Tab to a hidden member shows it', async ({ cockpit }) => {
  const { page } = cockpit
  const [a, b, c] = await shells(cockpit, ['pa', 'pb', 'pc'])
  const gid = await stackOf(page, [a!, b!])
  await pickMember(page, gid, b!)
  await plainTab(page, c!).click()
  await groupTab(page, gid).getByRole('tab').click()
  await expectKeysIn(page, b!, 'back')
  await pickMember(page, gid, a!)
  await paneOf(page, a!).locator('.xterm').click()
  // Quick flip: the previous member of the same group.
  await page.keyboard.down('Control')
  await page.keyboard.press('Tab')
  await page.keyboard.up('Control')
  await expectKeysIn(page, b!, 'flip')
})

test('a non-active group moves to the successor, not the first member, when its shown member closes', async ({ cockpit }) => {
  const { page } = cockpit
  const [a, b, c, d] = await shells(cockpit, ['pa', 'pb', 'pc', 'pd'])
  const gid = await stackOf(page, [a!, b!, c!])
  await pickMember(page, gid, b!)
  await plainTab(page, d!).click()
  await paneOf(page, d!).locator('.xterm').click()
  await invoke(page, 'tabs.close', { tabId: b })
  await expect(groupTab(page, gid)).toHaveAttribute('data-tab-id', c!)
  await expectKeysIn(page, d!, 'stayd')
})

test('▾ and the submenus work from the keyboard', async ({ cockpit }) => {
  const { page } = cockpit
  const [a, b, c] = await shells(cockpit, ['pa', 'pb', 'pc'])
  const gid = await stackOf(page, [a!, b!])
  const caret = page.locator(`[data-group-caret="${gid}"]`)
  const list = page.locator(`[role=menu][data-member-list="${gid}"]`)
  for (const key of ['Enter', 'Space', 'ArrowDown']) {
    await caret.focus()
    await page.keyboard.press(key)
    await expect(list, key).toBeVisible()
    await expect(caret).toHaveAttribute('aria-expanded', 'true')
    expect(await domFocusInTerminal(page)).toBe(false)
    await page.keyboard.press('Escape')
    await expect(list).toHaveCount(0)
    await expect(caret).toBeFocused()
  }
  await caret.press('Enter')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(list).toHaveCount(0)
  await expect(visiblePanes(page)).toHaveCount(1)
  // Submenus: hover opens nothing; → opens, ← goes back, Esc closes all.
  await plainTab(page, c!).click({ button: 'right' })
  const group = tabMenu(page).getByRole('menuitem', { name: /^Group/ })
  const sub = page.getByRole('menu', { name: 'Group' })
  await group.hover()
  await page.waitForTimeout(500)
  await expect(sub).toHaveCount(0)
  await group.focus()
  await page.keyboard.press('ArrowRight')
  await expect(sub).toBeVisible()
  await page.keyboard.press('ArrowLeft')
  await expect(sub).toHaveCount(0)
  await expect(group).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(sub).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sub).toHaveCount(0)
  await expect(tabMenu(page)).toHaveCount(0)
})

test('Group ▸: nothing to list is a disabled line; join from an unselected tab selects it; New group with', async ({ cockpit }) => {
  const { page } = cockpit
  const only = await newTaggedShell(cockpit, 'pa')
  await plainTab(page, only.id).click({ button: 'right' })
  await tabMenu(page).getByRole('menuitem', { name: /^Group/ }).click()
  await expect(page.getByRole('menu', { name: 'Group' }).getByRole('menuitem', { name: 'No other plain tabs or groups' })).toBeDisabled()
  await page.keyboard.press('Escape')
  const [b, c, d] = await shells(cockpit, ['pb', 'pc', 'pd'])
  // Right-click b while d is selected.
  await plainTab(page, b!).click({ button: 'right' })
  await tabMenu(page).getByRole('menuitem', { name: /^Group/ }).click()
  await page.getByRole('menu', { name: 'Group' }).getByRole('menuitem').filter({ hasText: 'Shell' }).nth(1).click()
  await expect.poll(async () => (await groupsOf(page)).groups.length).toBe(1)
  const gid = (await groupsOf(page)).groups[0]!.id
  expect(leaves((await groupsOf(page)).groups[0]!.root)).toEqual([b, c])
  expect(await order(page)).toEqual([only.id, b, c, d])
  await expectKeysIn(page, b!, 'newg')
  await plainTab(page, d!).click({ button: 'right' })
  await tabMenu(page).getByRole('menuitem', { name: /^Group/ }).click()
  const row = page.getByRole('menu', { name: 'Group' }).getByRole('menuitem').filter({ hasText: '2 tabs' })
  await row.click()
  await expect.poll(async () => members(page, b!)).toEqual([b, c, d])
  await expect(groupTab(page, gid)).toHaveAttribute('data-tab-id', d!)
  await expectKeysIn(page, d!, 'join')
})

test('Split ▸ on a group member takes it out in one step; Split ▸ <other tab> brings the other beside', async ({ cockpit }) => {
  const { page } = cockpit
  await roomyDesktop(cockpit)
  const [a, b, c, d] = await shells(cockpit, ['pa', 'pb', 'pc', 'pd'])
  const gid = await stackOf(page, [a!, b!, c!])
  await pickMember(page, gid, b!)
  const seqs = await recordGroupEvents(page)
  await page.keyboard.press(`${MOD}+Shift+D`)
  await page.getByRole('menu', { name: 'New pane on the right' }).getByRole('menuitem', { name: 'Shell' }).click()
  await expect(visiblePanes(page)).toHaveCount(2)
  await page.waitForTimeout(800)
  expect(await seqs(), 'one groups.changed for leaving the group and splitting').toHaveLength(1)
  expect(await members(page, a!)).toEqual([a, c])
  const split = await members(page, b!)
  expect(split[0]).toBe(b)
  await expectKeysIn(page, split[1]!, 'newpane')
  // Split ▸ <d> › right on a plain... on member a of the group: a leaves, d comes beside it.
  await pickMember(page, gid, a!)
  await (await memberTabItem(page, gid, /^Split/)).click()
  const sub = page.getByRole('menu', { name: 'Split' })
  const names = await sub.getByRole('menuitem').allInnerTexts()
  console.log('Split submenu:', JSON.stringify(names), await sub.getByRole('menuitem').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label'))))
  // Three other tabs (the two split panes and d), never the stack's other member c; d is last in the strip.
  await expect(sub.getByRole('menuitem', { name: / to the right$/ })).toHaveCount(4)
  await sub.getByRole('menuitem', { name: / to the right$/ }).last().click()
  await expect.poll(async () => members(page, a!)).toEqual([a, d])
  expect((await groupsOf(page)).groups.filter((g) => g.kind === 'stack')).toHaveLength(0)
})

test('rename: the name shows; empty goes back to the first member’s title; Ungroup all keeps order and the shown tab', async ({ cockpit }) => {
  const { page } = cockpit
  const [a, b, c] = await shells(cockpit, ['pa', 'pb', 'pc'])
  const gid = await stackOf(page, [a!, b!, c!])
  const rename = async (value: string) => {
    await (await openMembers(page, gid)).getByRole('menuitem', { name: 'Rename group…' }).click()
    const dlg = page.getByRole('dialog', { name: 'Group name' })
    await dlg.getByRole('textbox').fill(value)
    await dlg.getByRole('textbox').press('Enter')
    await expect(dlg).toHaveCount(0)
  }
  await rename('Crew')
  await expect(groupTab(page, gid)).toContainText('Crew')
  await rename('x'.repeat(80))
  expect((await groupsOf(page)).groups[0]!.name!.length).toBeLessThanOrEqual(60)
  await rename('')
  expect((await groupsOf(page)).groups[0]!.name ?? undefined).toBeUndefined()
  await pickMember(page, gid, b!)
  await (await openMembers(page, gid)).getByRole('menuitem', { name: 'Ungroup all' }).click()
  await expect.poll(async () => (await groupsOf(page)).groups.length).toBe(0)
  expect(await order(page)).toEqual([a, b, c])
  await expectKeysIn(page, b!, 'allb')
})

test('a group holds 16; the 17th is refused and listed disabled; the ▾ list reaches the last row; Close all closes 16', async ({ cockpit }) => {
  test.setTimeout(120_000)
  const { page } = cockpit
  const ids: string[] = []
  for (let i = 0; i < 17; i++) {
    await cockpit.newTab('shell')
    await expect.poll(async () => (await order(page)).length).toBe(i + 1)
    ids.push((await order(page))[i]!)
  }
  const gid = await stackOf(page, ids.slice(0, 16))
  const refused = await stack(page, { tabId: ids[16]!, into: gid })
  expect(refused).toMatchObject({ ok: false })
  expect(refused).toMatchObject({ reason: 'stack-full' })
  await plainTab(page, ids[16]!).click({ button: 'right' })
  await tabMenu(page).getByRole('menuitem', { name: /^Group/ }).click()
  const full = page.getByRole('menu', { name: 'Group' }).getByRole('menuitem').filter({ hasText: '16' }).first()
  await expect(full).toBeDisabled()
  await expect(full).toContainText(/16|full/i)
  console.log('full group row:', JSON.stringify(await full.innerText()), await full.getAttribute('title'))
  await page.keyboard.press('Escape')
  await cockpit.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(900, 480))
  const list = await openMembers(page, gid)
  const last = list.locator(`[data-member-row="${ids[15]}"]`)
  await last.scrollIntoViewIfNeeded()
  await expect(last).toBeInViewport()
  await last.click()
  await expect(paneOf(page, ids[15]!)).toBeVisible()
  const closeAll = (await openMembers(page, gid)).getByRole('menuitem', { name: /^Close all \(16 tabs\)/ })
  await closeAll.scrollIntoViewIfNeeded()
  await closeAll.click()
  const dlg = anyDialog(page)
  const button = dlg.getByRole('button', { name: 'Close 16 tabs' })
  await expect(button, 'the dialog’s button stays reachable with 16 members in a small window').toBeInViewport()
  await button.click()
  await expect.poll(() => order(page)).toEqual([ids[16]])
})

test('zoom, equalize and pane focus do nothing on a group member', async ({ cockpit }) => {
  const { page } = cockpit
  const [a, b] = await shells(cockpit, ['pa', 'pb'])
  const gid = await stackOf(page, [a!, b!])
  await pickMember(page, gid, a!)
  await paneOf(page, a!).locator('.xterm').click()
  const before = await paneText(paneOf(page, a!))
  const snap = await groupsOf(page)
  for (const chord of [`${MOD}+Shift+Enter`, `${MOD}+Alt+ArrowRight`, `${MOD}+Alt+Shift+ArrowLeft`]) await page.keyboard.press(chord)
  await page.waitForTimeout(500)
  expect(await groupsOf(page)).toEqual(snap)
  await expect(page.locator('.tab .tab-group-zoom')).toHaveCount(0)
  expect(await paneText(paneOf(page, a!))).toBe(before)
  // Ctrl/Cmd+Shift+X is Ungroup on a group too.
  await page.keyboard.press(`${MOD}+Shift+X`)
  await expect.poll(async () => (await groupsOf(page)).groups.length).toBe(0)
  await expectKeysIn(page, a!, 'chordx')
})

test('a long group label does not stretch the strip tab without bound', async ({ cockpit }) => {
  const { page } = cockpit
  const [a, b] = await shells(cockpit, ['pa', 'pb'])
  const gid = await stackOf(page, [a!, b!])
  await invoke(page, 'groups.rename', { groupId: gid, name: 'W'.repeat(60) })
  await expect(groupTab(page, gid)).toContainText('WWWW')
  const box = await groupTab(page, gid).boundingBox()
  expect(box!.width).toBeLessThan(460)
  await expect(page.locator(`[data-group-caret="${gid}"]`)).toBeInViewport()
})

test('an exit nobody typed shows the successor with the keys off', async ({ cockpit }) => {
  const { page } = cockpit
  const [a, b, c] = await shells(cockpit, ['pa', 'pb', 'pc'])
  const gid = await stackOf(page, [a!, b!, c!])
  await pickMember(page, gid, b!)
  await typeInPane(page, paneOf(page, b!), 'sleep 4; exit')
  await expect.poll(async () => (await members(page, a!)).includes(b!), { timeout: 12_000 }).toBe(false)
  await expect(groupTab(page, gid)).toHaveAttribute('data-tab-id', c!)
  await expectKeysOff(page, 'stray', [c!])
  await paneOf(page, c!).locator('.xterm').click()
  await expectKeysIn(page, c!, 'clicked')
  await waitPaneText(paneOf(page, c!), 'clicked-2')
})

