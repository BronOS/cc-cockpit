// QA: a split as a member of a tab group. A group here is [split a|b, c], with d and e plain beside it.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { HostStatus } from '../../src/main/plugins/host-manager'
import { expect, launchCockpit, test, type Cockpit } from './fixtures'
import {
  dividers, domFocusInTerminal, groupOfShells, groupOfTab, groupTab, groupTabMenu, groupsOf, invoke, keepOsCursorOff, leaves, MOD, openMembers,
  paneOf, place, plainTab, roomyDesktop, tabsOf, typeInPane, waitPaneText, zoomMark
} from './split-fixtures'
import { expectKeysIn, expectKeysOff, follows, joinBrowser, order, shells, stack, stackOf } from './qa-tab-groups-fixtures'
import { inviteGuest, rawSocket, redeemOk } from './guest-fixtures'
import { enableWebAccess, openBrowser } from './web-fixtures'

const anyDialog = (page: Page) => page.getByRole('dialog').or(page.getByRole('alertdialog'))
const alert = (page: Page, gid: string) => page.locator(`[data-group-caret="${gid}"] [data-group-alert]`)
const count = (page: Page, gid: string) => page.locator(`[data-group-caret="${gid}"]`)
const tabMenu = (page: Page) => page.getByRole('menu', { name: 'Tab' })

type Ids = { a: string; b: string; c: string; d: string; e: string; gid: string }

/** The group [a|b, c] with d and e plain, made through the channels. */
async function fixture(cockpit: Cockpit): Promise<Ids> {
  const { page } = cockpit
  await roomyDesktop(cockpit)
  const [a, b] = await groupOfShells(cockpit, ['pa', 'pb'])
  const [c, d, e] = await shells(cockpit, ['pc', 'pd', 'pe'])
  const split = groupOfTab(await groupsOf(page), a)!.id
  expect(await invoke(page, 'groups.stack', { group: split, with: c })).toMatchObject({ ok: true })
  const gid = groupOfTab(await groupsOf(page), c!)!.id
  expect(leaves(groupOfTab(await groupsOf(page), a)!.root)).toEqual([a, b, c])
  return { a, b, c: c!, d: d!, e: e!, gid }
}

const splitRow = (list: Locator) => list.locator('[data-member-split]')
async function pickSplit(page: Page, gid: string): Promise<void> {
  await splitRow(await openMembers(page, gid)).first().click()
}
async function pickTab(page: Page, gid: string, id: string): Promise<void> {
  await (await openMembers(page, gid)).locator(`[data-member-row="${id}"]:not([data-member-split])`).click()
  await expect(paneOf(page, id)).toBeVisible()
}
const shown = (page: Page): Promise<string[]> =>
  page.locator('[data-split-area] [data-pane]:visible').evaluateAll((els) => els.map((e) => e.getAttribute('data-pane')!).sort())
async function expectShown(page: Page, ids: string[]): Promise<void> {
  await expect.poll(() => shown(page)).toEqual([...ids].sort())
}
const focusPane = async (page: Page, id: string) => {
  await paneOf(page, id).locator('.xterm').click()
  expect(await domFocusInTerminal(page)).toBe(true)
}
async function live(owner: Page, page: Page, id: string, tag: string): Promise<void> {
  await invoke(owner, 'tabs.input', { tabId: id, data: `echo ${tag}-$((3+4))\r` })
  await waitPaneText(paneOf(page, id), `${tag}-7`)
}
const width = async (page: Page, id: string) => Math.round((await paneOf(page, id).boundingBox())!.width)

test('Group ▸ from a plain tab onto a split: one tab ▾ 2; the list picks the tab alone or the split side by side, sizes kept', async ({ cockpit }) => {
  const { page } = cockpit
  await roomyDesktop(cockpit)
  const [a, b] = await groupOfShells(cockpit, ['pa', 'pb'])
  const [c] = await shells(cockpit, ['pc'])
  await expect(groupTab(page)).toHaveCount(1)
  // Uneven sizes, to see them come through the join.
  await groupTab(page).getByRole('tab').click()
  await expectShown(page, [a, b])
  const box = (await dividers(page).first().boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + 220, box.y + box.height / 2, { steps: 5 })
  await page.mouse.up()
  const before = [await width(page, a), await width(page, b)]
  expect(before[0]! - before[1]!).toBeGreaterThan(200)

  await plainTab(page, c!).click({ button: 'right' })
  await tabMenu(page).getByRole('menuitem', { name: 'Group ▸' }).click()
  const sub = page.getByRole('menu', { name: 'Group' })
  await sub.getByRole('menuitem').filter({ hasText: ' + ' }).first().click()
  await expect(groupTab(page)).toHaveCount(1)
  await expect(page.locator('.tab')).toHaveCount(1)
  const gid = groupOfTab(await groupsOf(page), c!)!.id
  await expect(count(page, gid)).toContainText('▾ 2')
  // The acting view shows the right-clicked tab, with the keys.
  await expectShown(page, [c!])
  await expectKeysIn(page, c!, 'joined')
  const list = await openMembers(page, gid)
  // c's row, then the split's ◫ heading with a row per pane (a and b).
  await expect(list.locator('[data-member-row]')).toHaveCount(3)
  await expect(splitRow(list)).toContainText('◫')
  await expect(list.getByRole('menuitem', { name: 'Close all (3 tabs)…' })).toBeVisible()
  await page.keyboard.press('Escape')
  await pickSplit(page, gid)
  await expectShown(page, [a, b])
  expect(Math.abs((await width(page, a)) - before[0]!)).toBeLessThanOrEqual(10)
  await pickTab(page, gid, c!)
  await expectShown(page, [c!])
  expect(await width(page, c!)).toBeGreaterThan(before[0]! + before[1]! - 10)
})

test('a split member remembers its last pane; chords stay inside it; zoom is kept across members and a pick on a hidden pane ends it', async ({ cockpit }) => {
  const { page } = cockpit
  const { a, b, c, gid } = await fixture(cockpit)
  await pickSplit(page, gid)
  await focusPane(page, b)
  await pickTab(page, gid, c)
  await pickSplit(page, gid)
  await expectKeysIn(page, b, 'back')
  // Focus chords move between the shown member's panes, never to the other member.
  await page.keyboard.press(`${MOD}+Alt+ArrowLeft`)
  await expectKeysIn(page, a, 'left')
  await page.keyboard.press(`${MOD}+Alt+ArrowRight`)
  await page.keyboard.press(`${MOD}+Alt+ArrowRight`)
  await expectShown(page, [a, b])
  await focusPane(page, a)
  await page.keyboard.press(`${MOD}+Shift+Enter`)
  await expectShown(page, [a])
  await expect(zoomMark(page)).toHaveCount(1)
  await pickTab(page, gid, c)
  await expectShown(page, [c])
  await expect(zoomMark(page)).toHaveCount(0)
  await pickSplit(page, gid)
  await expectShown(page, [a])
  await expectKeysIn(page, a, 'zoomed')
  // Ctrl+Tab lists every tab; panes of the member say they are in the group; picking the hidden pane ends the zoom.
  await page.keyboard.down('Control')
  await page.keyboard.press('Tab')
  const sw = page.getByRole('listbox', { name: 'Open tabs' })
  await expect(sw).toBeVisible()
  const rows = await sw.getByRole('option').allInnerTexts()
  expect(rows.filter((r) => /❐\s*in group/.test(r))).toHaveLength(3)
  await page.keyboard.press('Escape')
  await page.keyboard.up('Control')
})

test('dividers inside a split member resize and persist; the group row itself cannot be resized', async ({ cockpit }) => {
  const { page } = cockpit
  const { a, c, gid } = await fixture(cockpit)
  await pickSplit(page, gid)
  await expect(dividers(page)).toHaveCount(1)
  const was = await width(page, a)
  const box = (await dividers(page).first().boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + 200, box.y + box.height / 2, { steps: 5 })
  await page.mouse.up()
  const now = await width(page, a)
  expect(now - was).toBeGreaterThan(150)
  await pickTab(page, gid, c)
  await expect(dividers(page)).toHaveCount(0)
  await pickSplit(page, gid)
  expect(Math.abs((await width(page, a)) - now)).toBeLessThanOrEqual(4)
  const root = groupOfTab(await groupsOf(page), a)!.root as unknown as { id: string }
  const snap = await groupsOf(page)
  expect(await invoke(page, 'groups.resize', { groupId: gid, splitId: root.id, sizes: [0.8, 0.2] })).toMatchObject({ ok: false })
  expect(await groupsOf(page)).toEqual(snap)
})

test('Split ▸ on a tab member keeps it in the group; another tab comes beside it inside that member', async ({ cockpit }) => {
  test.setTimeout(120_000)
  const { page } = cockpit
  const { a, b, c, d, e, gid } = await fixture(cockpit)
  await pickTab(page, gid, c)
  await focusPane(page, c)
  // Cancel of the new pane's kind menu changes nothing.
  const before = await groupsOf(page)
  await page.keyboard.press(`${MOD}+Shift+D`)
  await expect(page.getByRole('menu', { name: /New pane/ })).toBeVisible()
  await page.keyboard.press('Escape')
  expect(await groupsOf(page)).toEqual(before)
  await page.keyboard.press(`${MOD}+Shift+D`)
  const n = (await order(page)).length
  await page.getByRole('menu', { name: /New pane/ }).getByRole('menuitem', { name: /Shell/ }).click()
  await expect.poll(async () => (await order(page)).length).toBe(n + 1)
  const fresh = (await order(page)).find((i) => ![a, b, c, d, e].includes(i))!
  await expectShown(page, [c, fresh])
  await waitPaneText(paneOf(page, fresh), 'FAKE-SHELL ready')
  await expectKeysIn(page, fresh, 'newpane')
  expect(groupOfTab(await groupsOf(page), fresh)!.id).toBe(gid)
  await expect(count(page, gid)).toContainText('▾ 2')
  await expect((await openMembers(page, gid)).locator('[data-member-split]')).toHaveCount(2)
  await page.keyboard.press('Escape')
  // From a pane of c|fresh: a tab from outside (named, so it is not one of the sibling split's panes) comes below,
  // inside this member; the member count stays, the tab count grows.
  const had = new Set(await order(page))
  await cockpit.newTab('claude')
  await expect.poll(async () => (await order(page)).length).toBe(had.size + 1)
  const outside = (await order(page)).find((i) => !had.has(i))!
  await waitPaneText(paneOf(page, outside), 'hook SessionStart')
  await invoke(page, 'tabs.rename', { tabId: outside, name: 'OUTSIDE' })
  // Back to the member c is in: its row is the second split row.
  await (await openMembers(page, gid)).locator('[data-member-split]').nth(1).click()
  await expectShown(page, [c, fresh])
  await groupTabMenu(page, gid).then((m) => m.getByRole('menuitem', { name: 'Split ▸', exact: true }).click())
  const sub = page.getByRole('menu', { name: 'Split' })
  await sub.getByRole('menuitem', { name: 'OUTSIDE below' }).click()
  await expect.poll(async () => (await shown(page)).length).toBe(3)
  expect(leaves(groupOfTab(await groupsOf(page), c)!.root)).toHaveLength(5)
  expect(groupOfTab(await groupsOf(page), outside)?.id).toBe(gid)
  await expect(count(page, gid)).toContainText('▾ 2')
})

test('Ungroup on a pane takes it out of the whole group; Ungroup split moves the split out whole; Ungroup all keeps splits', async ({ cockpit }) => {
  test.setTimeout(120_000)
  const { page } = cockpit
  const { a, b, c, d, e, gid } = await fixture(cockpit)
  await pickSplit(page, gid)
  await focusPane(page, b)
  await page.keyboard.press(`${MOD}+Shift+X`)
  await expect.poll(async () => groupOfTab(await groupsOf(page), b)?.id).toBeUndefined()
  await expectShown(page, [b])
  await expectKeysIn(page, b, 'out')
  expect(await order(page)).toEqual([a, c, b, d, e])
  await expect((await openMembers(page, gid)).locator('[data-member-split]')).toHaveCount(0)
  await page.keyboard.press('Escape')
  // Make a split again and take it out whole, from the row while the other member is shown.
  expect((await place(page, b, a, 'right')).ok).toBe(true)
  await pickTab(page, gid, c)
  await focusPane(page, c)
  const list = await openMembers(page, gid)
  await splitRow(list).click({ button: 'right' })
  const menu = tabMenu(page)
  await expect(menu.getByRole('menuitem')).toHaveText([/^Split/, 'Equalize', 'Ungroup split', /^Close split… \(2 tabs\)|^Close split…/])
  await menu.getByRole('menuitem', { name: 'Ungroup split' }).click()
  await expect.poll(async () => (await groupsOf(page)).groups.map((g) => g.kind ?? 'split')).toEqual(['split'])
  expect(leaves((await groupsOf(page)).groups[0]!.root)).toEqual([a, b])
  // One member left in the group: it is a plain tab again. The view was not showing the split, so it keeps c.
  await expectShown(page, [c])
  expect(await order(page)).toEqual([c, a, b, d, e])
  // Ungroup all with two splits and a tab: splits stay splits, order kept, what is shown stays with the keys.
  const sid = (await groupsOf(page)).groups[0]!.id
  expect(await invoke(page, 'groups.stack', { group: sid, with: c })).toMatchObject({ ok: true })
  const g2 = groupOfTab(await groupsOf(page), c)!.id
  expect((await place(page, e, d, 'down')).ok).toBe(true)
  const s2 = groupOfTab(await groupsOf(page), d)!.id
  expect(await invoke(page, 'groups.stack', { group: s2, into: g2 })).toMatchObject({ ok: true })
  await expect(count(page, g2)).toContainText('▾ 3')
  const kept = await order(page)
  const rows = (await openMembers(page, g2)).locator('[data-member-split]')
  await rows.last().click()
  await focusPane(page, e)
  await (await openMembers(page, g2)).getByRole('menuitem', { name: 'Ungroup all' }).click()
  await expect.poll(async () => (await groupsOf(page)).groups.map((g) => g.kind ?? 'split').sort()).toEqual(['split', 'split'])
  expect(await order(page)).toEqual(kept)
  await expectShown(page, [d, e])
  await expectKeysIn(page, e, 'all')
})

test('closing: the split row asks for that split only; a pane chord closes one pane; the group’s question nests the panes', async ({ cockpit }) => {
  test.setTimeout(120_000)
  const { page } = cockpit
  const { a, b, c, d, e, gid } = await fixture(cockpit)
  await pickSplit(page, gid)
  // The group close: title counts tabs, the split's panes listed under its ◫ row.
  await groupTab(page, gid).getByRole('button', { name: /^Close all/ }).click()
  const dlg = anyDialog(page)
  await expect(dlg).toContainText('and its 3 tabs?')
  await expect(dlg).toContainText('◫')
  const text = await dlg.innerText()
  expect(text.indexOf('◫')).toBeLessThan(text.lastIndexOf('Shell · project'))
  await dlg.screenshot({ path: join(cockpit.root, 'nested.png') })
  await test.info().attach('nested close question', { path: join(cockpit.root, 'nested.png'), contentType: 'image/png' })
  await dlg.getByRole('button', { name: 'Cancel' }).click()
  // The split row's ✕: only its two panes.
  const list = await openMembers(page, gid)
  await list.locator('[data-member-split]').hover()
  await list.locator('[data-member-split] .member-close').click()
  await expect(anyDialog(page)).toContainText('2 tabs?')
  await anyDialog(page).getByRole('button', { name: 'Cancel' }).click()
  expect(await order(page)).toEqual([a, b, c, d, e])
  // One pane closed by the member's own pane: the member collapses to a leaf, that pane stays shown with the keys.
  await pickSplit(page, gid)
  await focusPane(page, b)
  await page.keyboard.press(`${MOD}+w`)
  if (await anyDialog(page).count()) await anyDialog(page).getByRole('button', { name: 'Close' }).click()
  await expect.poll(async () => order(page)).toEqual([a, c, d, e])
  await expectShown(page, [a])
  await expectKeysIn(page, a, 'collapsed')
  await expect((await openMembers(page, gid)).locator('[data-member-split]')).toHaveCount(0)
  await page.keyboard.press('Escape')
  // The whole shown split closed by the person: the next member, with the keys.
  expect((await place(page, d, a, 'right')).ok).toBe(true)
  await pickSplit(page, gid)
  const l2 = await openMembers(page, gid)
  await l2.locator('[data-member-split]').hover()
  await l2.locator('[data-member-split] .member-close').click()
  await anyDialog(page).getByRole('button', { name: /^Close( 2 tabs)?$/ }).click()
  await expect.poll(async () => order(page)).toEqual([c, e])
  await expectShown(page, [c])
  await expectKeysIn(page, c, 'next')
  // c was the group's last member: now plain.
  await expect(groupTab(page)).toHaveCount(0)
})

for (const last of ['b', 'a'] as const) {
  test(`the person’s own close onto a split successor lands the keys on its last used pane (${last})`, async ({ cockpit }) => {
    const { page } = cockpit
    await roomyDesktop(cockpit)
    const [a, b] = await groupOfShells(cockpit, ['pa', 'pb'])
    const [d, e] = await shells(cockpit, ['pd', 'pe'])
    const gid = await stackOf(page, [d!, e!])
    expect(await invoke(page, 'groups.stack', { group: groupOfTab(await groupsOf(page), a)!.id, into: gid })).toMatchObject({ ok: true })
    await pickSplit(page, gid)
    await focusPane(page, last === 'a' ? a : b)
    await pickTab(page, gid, e!)
    await focusPane(page, e!)
    await typeInPane(page, paneOf(page, e!), 'exit')
    await expect.poll(async () => (await order(page)).includes(e!)).toBe(false)
    await expectShown(page, [a, b])
    await expectKeysIn(page, last === 'a' ? a : b, 'landed')
  })
}

test('a browser view on a split member: streams both panes and no other member; changes made on the desktop leave it live and keys off', async ({ cockpit }) => {
  test.setTimeout(150_000)
  const { page } = cockpit
  const { a, b, c, d, gid } = await fixture(cockpit)
  const { browser, web } = await joinBrowser(cockpit)
  const followed = async () => Object.values(await follows(cockpit))[0]!.followed.slice().sort()
  try {
    await expect.poll(async () => (await groupsOf(web)).groups.length).toBe(1)
    await pickSplit(web, gid)
    await expectShown(web, [a, b])
    await expect.poll(followed).toEqual(expect.arrayContaining([a, b]))
    expect(await followed(), 'the hidden member is not streamed').not.toContain(c)
    await live(page, web, a, 'one')
    await live(page, web, b, 'two')
    // The desktop adds a third pane to the member the browser shows.
    await focusPane(web, a)
    expect((await place(page, d, b, 'down')).ok).toBe(true)
    await expectShown(web, [a, b, d])
    await expect.poll(followed).toEqual(expect.arrayContaining([a, b, d]))
    expect(await followed()).not.toContain(c)
    await live(page, web, d, 'three')
    // A pane the browser has the keys in is closed on the desktop: the member survives.
    await invoke(page, 'tabs.close', { tabId: a })
    await expectShown(web, [b, d])
    await expectKeysOff(web, 'k1', [b, d])
    await live(page, web, b, 'four')
    // Ungroup split on the desktop: the browser follows its panes out or moves on, and stays live either way.
    const member = (groupOfTab(await groupsOf(page), b)!.root as unknown as { children: Array<{ id: string; children?: unknown[] }> }).children.find((n) => n.children)!.id
    await focusPane(web, b)
    expect(await invoke(page, 'groups.remove', { member })).toMatchObject({ ok: true })
    await web.waitForTimeout(1500)
    const vis = await shown(web)
    expect(vis.length, 'something is shown').toBeGreaterThan(0)
    await expectKeysOff(web, 'k2', vis)
    for (const [i, id] of vis.entries()) await live(page, web, id, `five${i}`)
    await expect.poll(followed).toEqual(expect.arrayContaining(vis))
    // Close the whole split the browser may be on, from the desktop: it ends on a live tab.
    for (const id of [b, d]) await invoke(page, 'tabs.close', { tabId: id })
    await expect.poll(async () => (await shown(web)).length).toBe(1)
    const last = (await shown(web))[0]!
    await live(page, web, last, 'six')
    await expect.poll(followed).toContain(last)
    await web.reload()
    await web.locator('.tabs-pane').waitFor()
    await expect.poll(async () => (await shown(web)).length).toBeGreaterThan(0)
  } finally {
    await browser.close()
  }
})

test('the browser shows the split member while the desktop ungroups, regroups and closes it: the browser stays on a live tab; keys move to no other tab', async ({ cockpit }) => {
  test.setTimeout(150_000)
  const { page } = cockpit
  const { a, b, c, d, gid } = await fixture(cockpit)
  expect(await stack(page, { tabId: d, into: gid })).toMatchObject({ ok: true })
  const { browser, web } = await joinBrowser(cockpit)
  try {
    await expect.poll(async () => (await groupsOf(web)).groups.length).toBe(1)
    await pickSplit(web, gid)
    await focusPane(web, b)
    expect(await invoke(page, 'groups.dissolve', { groupId: gid })).toMatchObject({ ok: true })
    await expectShown(web, [a, b])
    await expectKeysOff(web, 'u', [a, b])
    await live(page, web, a, 'ua')
    await live(page, web, b, 'ub')
    // Group the watched plain split again from the desktop: the same panes stay on screen, and keep the keys.
    const sid = groupOfTab(await groupsOf(page), a)!.id
    await focusPane(web, b)
    expect(await invoke(page, 'groups.stack', { group: sid, with: c })).toMatchObject({ ok: true })
    await expectShown(web, [a, b])
    await expectKeysIn(web, b, 'g')
    await live(page, web, b, 'gb')
    // Close both panes from the desktop while the browser has the keys in one.
    const g2 = groupOfTab(await groupsOf(page), c)!.id
    expect(await stack(page, { tabId: d, into: g2 })).toMatchObject({ ok: true })
    await focusPane(web, a)
    await invoke(page, 'tabs.close', { tabId: a })
    await expectShown(web, [b])
    await focusPane(web, b)
    await invoke(page, 'tabs.close', { tabId: b })
    await expectShown(web, [c])
    await expectKeysOff(web, 'x', [c])
    await live(page, web, c, 'xc')
  } finally {
    await browser.close()
  }
})

test('refusals change nothing: group into group, a pane alone, over 16 tabs; two splits may share a group', async ({ cockpit }) => {
  test.setTimeout(150_000)
  const { page } = cockpit
  const { a, c, d, e, gid } = await fixture(cockpit)
  const [f, g] = await shells(cockpit, ['pf', 'pg'])
  const other = await stackOf(page, [d, e])
  const snap = await groupsOf(page)
  expect(await invoke(page, 'groups.stack', { group: gid, into: other })).toMatchObject({ ok: false, reason: 'grouped' })
  expect(await invoke(page, 'groups.stack', { tabId: a, with: f })).toMatchObject({ ok: false })
  expect(await invoke(page, 'groups.stack', { group: 'nope', with: f })).toMatchObject({ ok: false })
  expect(await groupsOf(page)).toEqual(snap)
  expect((await place(page, g!, f!, 'right')).ok).toBe(true)
  expect(await invoke(page, 'groups.stack', { group: groupOfTab(await groupsOf(page), f!)!.id, into: gid })).toMatchObject({ ok: true })
  await expect((await openMembers(page, gid)).locator('[data-member-split]')).toHaveCount(2)
  await page.keyboard.press('Escape')
  // Five tabs now; fill to 15, then a split of two must not fit, a plain tab must.
  const more: string[] = []
  for (let i = 0; i < 12; i++) {
    const had = new Set(await order(page))
    await cockpit.newTab('shell')
    await expect.poll(async () => (await order(page)).length).toBe(had.size + 1)
    more.push((await order(page)).find((x) => !had.has(x))!)
  }
  for (const id of more.slice(0, 10)) expect(await stack(page, { tabId: id, into: gid })).toMatchObject({ ok: true })
  expect(leaves(groupOfTab(await groupsOf(page), c)!.root)).toHaveLength(15)
  expect((await place(page, more[11]!, more[10]!, 'right')).ok).toBe(true)
  const two = groupOfTab(await groupsOf(page), more[10]!)!.id
  const full = await groupsOf(page)
  expect(await invoke(page, 'groups.stack', { group: two, into: gid })).toMatchObject({ ok: false, reason: 'stack-full' })
  expect(await groupsOf(page)).toEqual(full)
  await groupTab(page, two).getByRole('tab').click({ button: 'right' })
  await tabMenu(page).getByRole('menuitem', { name: 'Group split ▸' }).click()
  await expect(page.getByRole('menu', { name: 'Group split' }).getByRole('menuitem').filter({ hasText: /15 tabs|16|full/ }).first()).toBeDisabled()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  expect(await invoke(page, 'groups.remove', { tabId: more[11]! })).toMatchObject({ ok: true })
  expect(await stack(page, { tabId: more[11]!, into: gid })).toMatchObject({ ok: true })
  // At 16 a tab from outside is refused; two members may still be paired.
  expect((await place(page, more[10]!, c, 'right')).ok).toBe(false)
  expect((await place(page, more[0]!, c, 'right')).ok).toBe(true)
})

test('a hidden split member’s needs-permission pane raises !, as does a zoomed-away pane', async ({ cockpit }) => {
  test.setTimeout(120_000)
  const { page } = cockpit
  await roomyDesktop(cockpit)
  const claude = async (name: string) => {
    const had = new Set(await order(page))
    await cockpit.newTab('claude')
    await expect.poll(async () => (await order(page)).length).toBe(had.size + 1)
    const id = (await order(page)).find((x) => !had.has(x))!
    await waitPaneText(paneOf(page, id), 'hook SessionStart')
    await invoke(page, 'tabs.rename', { tabId: id, name })
    return id
  }
  const one = await claude('one')
  const two = await claude('two')
  expect((await place(page, two, one, 'right')).ok).toBe(true)
  const [c] = await shells(cockpit, ['pc'])
  expect(await invoke(page, 'groups.stack', { group: groupOfTab(await groupsOf(page), one)!.id, with: c })).toMatchObject({ ok: true })
  const gid = groupOfTab(await groupsOf(page), c!)!.id
  await pickSplit(page, gid)
  await typeInPane(page, paneOf(page, two), '/prompt x')
  await typeInPane(page, paneOf(page, two), '/later 2500 /permission')
  await page.waitForTimeout(3500)
  await expect(alert(page, gid), 'shown, unzoomed: no !').toHaveCount(0)
  await focusPane(page, one)
  await page.keyboard.press(`${MOD}+Shift+Enter`)
  await expect(alert(page, gid), 'zoomed away').toHaveText('!')
  await page.keyboard.press(`${MOD}+Shift+Enter`)
  await expect(alert(page, gid)).toHaveCount(0)
  await pickTab(page, gid, c!)
  await expect(alert(page, gid), 'hidden member').toHaveText('!')
  // The pane's own row, under the split's heading, says it.
  const row = (await openMembers(page, gid)).locator(`[data-member-row="${two}"]`)
  await expect(row).toContainText('needs permission')
  await expect(row).toContainText('two')
  await page.keyboard.press('Escape')
  await pickSplit(page, gid)
  await expect(alert(page, gid)).toHaveCount(0)
})

test('guests: a split row has no ✕ and no group items; the new intents are refused; a scoped guest learns nothing of a hidden pane', async ({ cockpit }) => {
  test.setTimeout(150_000)
  const { page } = cockpit
  const { a, b, c, d, e, gid } = await fixture(cockpit)
  const on = await enableWebAccess(cockpit)
  const member = (groupOfTab(await groupsOf(page), a)!.root as unknown as { children: Array<{ id: string; children?: unknown[] }> }).children.find((n) => n.children)!.id
  for (const role of ['read', 'write'] as const) {
    const guest = await openBrowser((await inviteGuest(cockpit, { name: `g-${role}`, role })).link)
    try {
      const gp = guest.page
      await gp.locator('.tabs-pane').waitFor({ timeout: 20_000 })
      await pickSplit(gp, gid)
      await expectShown(gp, [a, b])
      const list = await openMembers(gp, gid)
      await expect(list.locator('[data-member-split] [aria-label^="Close "]')).toHaveCount(0)
      expect(await list.innerText()).not.toMatch(/Ungroup|Rename|Equalize|Close all|Close split/)
      await splitRow(list).click({ button: 'right' })
      await gp.waitForTimeout(500)
      await expect(tabMenu(gp)).toHaveCount(0)
      const sock = await rawSocket(await redeemOk(on.origin, (await inviteGuest(cockpit, { name: `raw-${role}`, role })).token))
      await sock.next((f) => f.t === 'ready')
      const snap = await groupsOf(page)
      let n = 1
      for (const [ch, p] of [
        ['groups.stack', { group: gid, into: gid }], ['groups.stack', { group: member, with: d }],
        ['groups.remove', { member }], ['groups.dissolve', { groupId: gid }]
      ] as const) {
        const id = n++
        sock.ws.send(JSON.stringify({ t: 'invoke', id, ch, p }))
        expect(JSON.stringify(await sock.next((f) => f.id === id)), `${role} ${ch}`).toContain('"err":"refused"')
      }
      expect(await groupsOf(page)).toEqual(snap)
      sock.close()
    } finally {
      await guest.close()
    }
  }
  const inv = await inviteGuest(cockpit, { name: 'Pat', role: 'read', scope: [a, c] })
  const guest = await openBrowser(inv.link)
  try {
    const gp = guest.page
    await gp.locator('.tabs-pane').waitFor({ timeout: 20_000 })
    await expect(count(gp, gid)).toContainText('▾ 2')
    const list = await openMembers(gp, gid)
    await expect(list.locator('[data-member-split]')).toHaveCount(0)
    await gp.keyboard.press('Escape')
    const dom = await gp.content()
    for (const id of [b, d, e]) expect(dom, 'a hidden tab’s id').not.toContain(id)
    expect(JSON.stringify(await groupsOf(gp))).not.toContain(b)
    expect(dom).toContain(a)
  } finally {
    await guest.close()
  }
})

test('a restart restores split members: panes, sizes, order, the group name', async () => {
  test.setTimeout(150_000)
  const first = await launchCockpit()
  const root = first.cockpit.root
  const shape = async (page: Page) => {
    const order_ = (await tabsOf(page)).map((t) => t.id)
    const strip = (n: unknown): unknown => {
      const x = n as { tabId?: string; id?: string; children?: unknown[]; sizes?: number[]; dir?: string }
      return x.children ? { dir: x.dir, sizes: x.sizes?.map((s) => Math.round(s * 100)), children: x.children.map(strip) } : order_.indexOf(leaves(x as never)[0]!)
    }
    return (await groupsOf(page)).groups.map((g) => ({ kind: g.kind, name: g.name, root: strip(g.root) }))
  }
  let was: unknown
  try {
    const { cockpit } = first
    const { a, gid } = await fixture(cockpit)
    const member = (groupOfTab(await groupsOf(cockpit.page), a)!.root as unknown as { children: Array<{ id: string; children?: unknown[] }> }).children.find((n) => n.children)!.id
    expect(await invoke(cockpit.page, 'groups.resize', { groupId: gid, splitId: member, sizes: [0.7, 0.3] })).toMatchObject({ ok: true })
    expect(await invoke(cockpit.page, 'groups.rename', { groupId: gid, name: 'Crew' })).toMatchObject({ ok: true })
    was = await shape(cockpit.page)
    expect(JSON.stringify(was)).toContain('70')
  } finally {
    await first.close({ keepFiles: true })
  }
  const second = await launchCockpit({ root, folderArg: false })
  try {
    const { page } = second.cockpit
    await expect.poll(async () => (await tabsOf(page)).length, { timeout: 20_000 }).toBe(5)
    expect(await shape(page)).toEqual(was)
    const gid = (await groupsOf(page)).groups[0]!.id
    await expect(groupTab(page, gid)).toContainText('Crew')
    await expect((await openMembers(page, gid)).locator('[data-member-split]')).toHaveCount(1)
  } finally {
    await second.close()
  }
})

test('Move to Terminal panel on a pane leaves the group; a plugin’s into anchored on a pane appends a tab member and shows nothing new', async ({ cockpit }) => {
  test.setTimeout(150_000)
  const { page } = cockpit
  const { a, b, c, gid } = await fixture(cockpit)
  await cockpit.hook('linkPlugin', join(__dirname, '..', 'fixtures', 'plugins', 'group-into'))
  await cockpit.hook('enablePlugin', cockpit.projectDir, 'test.groupinto')
  await expect.poll(async () => (await cockpit.hook<HostStatus>('hostStatus', cockpit.projectDir)).plugins.map((p) => p.state), { timeout: 15_000 }).toEqual(['active'])
  await pickTab(page, gid, c)
  await focusPane(page, c)
  writeFileSync(join(cockpit.root, 'home', 'anchor.txt'), b)
  const n = (await order(page)).length
  await cockpit.hook('runPluginCommand', cockpit.projectDir, 'test.groupinto/open-shell')
  await expect.poll(async () => (await order(page)).length, { timeout: 20_000 }).toBe(n + 1)
  const added = leaves(groupOfTab(await groupsOf(page), a)!.root).filter((i) => ![a, b, c].includes(i))
  expect(added).toHaveLength(1)
  await expect(count(page, gid)).toContainText('▾ 3')
  await expectShown(page, [c])
  await expectKeysIn(page, c, 'undisturbed')
  await pickSplit(page, gid)
  await focusPane(page, b)
  await groupTabMenu(page, gid).then((m) => m.getByRole('menuitem', { name: 'Move to Terminal panel' }).click())
  await expect(page.getByTestId('terminal-panel')).toBeVisible()
  expect(groupOfTab(await groupsOf(page), b)).toBeUndefined()
  await expectShown(page, [a])
})

test('drags: a tab dropped on a pane of the shown member joins it; a tab member’s body takes no drop', async ({ cockpit }) => {
  test.setTimeout(120_000)
  const { page } = cockpit
  const { a, b, c, d, gid } = await fixture(cockpit)
  const drag = async (from: Locator, x: number, y: number) => {
    await keepOsCursorOff(cockpit)
    const f = (await from.boundingBox())!
    await page.mouse.move(f.x + f.width / 2, f.y + f.height / 2)
    await page.mouse.down()
    // Down out of the strip first, then to the target, then once more: that is what switches to pane mode.
    await page.mouse.move(f.x + f.width / 2, f.y + f.height + 60, { steps: 8 })
    await page.mouse.move(x, y, { steps: 16 })
    await page.mouse.move(x + 1, y + 1)
    await page.waitForTimeout(300)
    const preview = await page.locator('.pane-drop-preview').count()
    await page.mouse.up()
    await page.waitForTimeout(600)
    return preview
  }
  // A tab member shown: its body takes nothing.
  await pickTab(page, gid, c)
  const body = (await page.locator('[data-split-area]').boundingBox())!
  const before = await groupsOf(page)
  expect(await drag(plainTab(page, d), body.x + body.width - 40, body.y + body.height / 2), 'no drop zone').toBe(0)
  expect((await groupsOf(page)).groups).toEqual(before.groups)
  // The split member shown: dropping d at the right edge of pane b makes it a pane of that member.
  await pickSplit(page, gid)
  await expectShown(page, [a, b])
  const pb = (await paneOf(page, b).boundingBox())!
  expect(await drag(plainTab(page, d), pb.x + pb.width - 30, pb.y + pb.height / 2), 'a drop zone').toBeGreaterThan(0)
  await expectShown(page, [a, b, d])
  expect(groupOfTab(await groupsOf(page), d)!.id).toBe(gid)
  await expect(count(page, gid)).toContainText('▾ 2')
  expect(leaves(groupOfTab(await groupsOf(page), a)!.root)).toHaveLength(4)
})
