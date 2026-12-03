// The strip's group tab and its ▾ list, two cases the tab groups e2e does not cover: a ▾ row's ✕ closes only that
// member (its click must not reach the row, which would show the member first), and a write guest's group or split tab
// has no ✕ (closing a whole group is the owner's; a write guest closes members one by one). Selectors:
// test/e2e/SELECTORS.md ("Tab groups").
import type { Page } from '@playwright/test'
import type { GroupsReply, TabInfo } from '../../src/shared/ipc'
import { expect, launchCockpit, test, type Cockpit } from './fixtures'
import { inviteGuest } from './guest-fixtures'
import {
  groupOfTab,
  leaves,
  groupsOf,
  groupTab,
  groupTabMenu,
  invoke,
  newTaggedShell,
  openMembers,
  paneOf,
  paneShowing,
  plainTab,
  roomyDesktop,
  tabsOf
} from './split-fixtures'
import { enableWebAccess, openBrowser, type WebBrowser } from './web-fixtures'

/** A tab group of the given tabs, in that order, through the intent Group ▸ sends; its id. */
async function stackOf(page: Page, ids: readonly string[]): Promise<string> {
  expect(await invoke<GroupsReply>(page, 'groups.stack', { tabId: ids[0]!, with: ids[1]! })).toMatchObject({ ok: true })
  const gid = groupOfTab(await groupsOf(page), ids[0]!)!.id
  for (const id of ids.slice(2)) expect(await invoke<GroupsReply>(page, 'groups.stack', { tabId: id, into: gid })).toMatchObject({ ok: true })
  return gid
}

/** A new shell tab on the owner's desktop, nothing typed into it; its id. */
async function newShell(c: Cockpit): Promise<string> {
  const before = new Set((await tabsOf(c.page)).map((t) => t.id))
  await c.newTab('shell')
  let created: TabInfo | undefined
  await expect
    .poll(async () => {
      created = (await tabsOf(c.page)).find((t) => !before.has(t.id))
      return created !== undefined
    })
    .toBe(true)
  return created!.id
}

test("a ▾ row's ✕ closes that member and leaves the shown one shown", async ({ cockpit }) => {
  test.setTimeout(90_000)
  const { page } = cockpit
  const a = await newTaggedShell(cockpit, 'pa')
  const b = await newTaggedShell(cockpit, 'pb')
  const c = await newTaggedShell(cockpit, 'pc')
  const gid = await stackOf(page, [a.id, b.id, c.id])
  const gtab = groupTab(page, gid)
  const list = await openMembers(page, gid)
  await list.locator(`[data-member-row="${c.id}"]`).click()
  await expect(gtab).toHaveAttribute('data-tab-id', c.id)
  await expect(paneShowing(page, 'pc-2')).toBeVisible()

  // Close a, the first member, from its row: c stays shown (a click reaching the row would show a, then close it).
  const rows = await openMembers(page, gid)
  await rows.locator(`[data-member-row="${a.id}"]`).hover()
  await rows.getByRole('button', { name: /^Close / }).first().click()
  await expect.poll(async () => (await tabsOf(page)).map((t) => t.id)).not.toContain(a.id)
  // The list stays open and the keys go to the next row, not to <body> with the row that went.
  await expect(rows.locator(`[data-member-row="${b.id}"]`)).toBeFocused()
  await expect(gtab).toHaveAttribute('data-tab-id', c.id)
  await expect(paneShowing(page, 'pc-2')).toBeVisible()
  await expect(gtab.getByRole('tab')).toHaveAttribute('aria-label', /^Group .+ · .+, 2 tabs$/)
})

test('a ▾ list whose group is dissolved elsewhere closes, and a new group\'s ▾ opens after it', async ({ cockpit }) => {
  test.setTimeout(90_000)
  const { page } = cockpit
  const a = await newTaggedShell(cockpit, 'pa')
  const b = await newTaggedShell(cockpit, 'pb')
  const gid = await stackOf(page, [a.id, b.id])
  const list = await openMembers(page, gid)
  await expect(list.locator('[data-member-row]:focus')).toHaveCount(1)
  // Ungroup all from somewhere else (the intent the group items send).
  expect(await invoke<GroupsReply>(page, 'groups.dissolve', { groupId: gid })).toMatchObject({ ok: true })
  await expect(list).toHaveCount(0)
  // Where the keys go is the pane's give-back rule (a dissolve from elsewhere leaves this view's keys off, so nowhere);
  // what matters here is that the gone list holds nothing open: a new group's ▾ opens and takes the keys.
  const again = await stackOf(page, [a.id, b.id])
  const next = await openMembers(page, again)
  await expect(next.locator('[data-member-row]:focus')).toHaveCount(1)
})

test("a ▾ row's right-click and Shift+F10 open that member's own menu beside the open list, acting on it", async ({ cockpit }) => {
  test.setTimeout(90_000)
  const { page } = cockpit
  const a = await newTaggedShell(cockpit, 'pa')
  const b = await newTaggedShell(cockpit, 'pb')
  const c = await newTaggedShell(cockpit, 'pc')
  const gid = await stackOf(page, [a.id, b.id, c.id])
  const gtab = groupTab(page, gid)
  await (await openMembers(page, gid)).locator(`[data-member-row="${a.id}"]`).click()
  await expect(gtab).toHaveAttribute('data-tab-id', a.id)
  const menu = page.getByRole('menu', { name: 'Tab' })

  // Keyboard: Shift+F10 on b's row opens its menu; the list stays open with the row marked.
  const list = await openMembers(page, gid)
  const rowB = list.locator(`[data-member-row="${b.id}"]`)
  await rowB.focus()
  await page.keyboard.press('Shift+F10')
  await expect(menu).toBeVisible()
  await expect(list).toBeVisible()
  await expect(rowB).toHaveClass(/menu-open/)
  // The menu overlaps the list's right edge and is drawn above it: the top-most element at the overlap's middle
  // (and at the menu's centre) is the menu's.
  const topIsMenu = (): Promise<boolean> =>
    page.evaluate(() => {
      const m = document.querySelector<HTMLElement>('[role=menu][aria-label="Tab"]')!.getBoundingClientRect()
      const l = document.querySelector<HTMLElement>('[role=menu][data-member-list]')!.getBoundingClientRect()
      const inMenu = (x: number, y: number): boolean => document.elementFromPoint(x, y)?.closest('[role=menu][aria-label="Tab"]') != null
      const overlapX = (Math.max(m.left, l.left) + Math.min(m.right, l.right)) / 2
      const overlapY = (Math.max(m.top, l.top) + Math.min(m.bottom, l.bottom)) / 2
      return m.left < l.right && inMenu(overlapX, overlapY) && inMenu(m.left + m.width / 2, m.top + m.height / 2)
    })
  expect(await topIsMenu()).toBe(true)
  // The row's menu is the member's own: the group section is the list's, beside it, and not repeated here.
  await expect(menu.getByRole('menuitem', { name: 'Ungroup', exact: true })).toBeVisible()
  for (const item of [/^Rename group/, 'Ungroup all', /^Close all/]) await expect(menu.getByRole('menuitem', { name: item })).toHaveCount(0)
  await expect(menu.locator('.group-caption')).toHaveCount(0)
  // Escape closes the menu alone and gives the row the keys back; a second Escape closes the list.
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(list).toBeVisible()
  await expect(rowB).toBeFocused()
  await expect(rowB).not.toHaveClass(/menu-open/)
  await page.keyboard.press('Escape')
  await expect(list).toHaveCount(0)

  // The strip tab's own right-click menu keeps the group section.
  const tabMenu = await groupTabMenu(page, gid)
  await expect(tabMenu.getByRole('menuitem', { name: 'Ungroup all' })).toBeVisible()
  await expect(tabMenu.getByRole('menuitem', { name: /^Close all/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(tabMenu).toHaveCount(0)

  // A click outside the menu (on the list's header) closes the menu alone too.
  const again = await openMembers(page, gid)
  await again.locator(`[data-member-row="${b.id}"]`).click({ button: 'right' })
  await expect(menu).toBeVisible()
  await again.locator('.member-list-header').click()
  await expect(menu).toHaveCount(0)
  await expect(again).toBeVisible()

  // Right-click on c's row, Close: c goes and the list stays open without it; a stays shown.
  await again.locator(`[data-member-row="${c.id}"]`).click({ button: 'right' })
  await expect(menu).toBeVisible()
  await menu.getByRole('menuitem', { name: 'Close', exact: true }).click()
  await expect.poll(async () => (await tabsOf(page)).map((t) => t.id)).not.toContain(c.id)
  await expect(menu).toHaveCount(0)
  await expect(again).toBeVisible()
  await expect(again.locator('[data-member-row]')).toHaveCount(2)
  await expect(gtab).toHaveAttribute('data-tab-id', a.id)

  // Right-click on b's row, Ungroup: b leaves (the group of two goes) and is shown, so the list closes with it.
  await again.locator(`[data-member-row="${b.id}"]`).click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Ungroup', exact: true }).click()
  await expect.poll(async () => groupOfTab(await groupsOf(page), b.id)?.id).toBeUndefined()
  await expect(again).toHaveCount(0)
  await expect(plainTab(page, b.id)).toHaveCount(1)
})

/** A tab group [a, (b | c), d]: c placed to the right of member b makes a split member in place. Ids and group id. */
async function stackWithSplit(page: Page, ids: { a: string; b: string; c: string; d: string }): Promise<string> {
  const gid = await stackOf(page, [ids.a, ids.b, ids.d])
  expect(await invoke<GroupsReply>(page, 'groups.place', { tabId: ids.c, at: ids.b, edge: 'right' })).toMatchObject({ ok: true })
  const g = groupOfTab(await groupsOf(page), ids.c)
  expect(g?.id).toBe(gid)
  return gid
}

test("a split member is a ◫ Split heading with its panes' rows under it; the heading's menu is the split's, whose Split ▸ leaves out its own panes", async ({ cockpit }) => {
  test.setTimeout(120_000)
  const { page } = cockpit
  const [a, b, c, d] = [await newShell(cockpit), await newShell(cockpit), await newShell(cockpit), await newShell(cockpit)]
  await newShell(cockpit) // e, a plain tab
  // c flagged: its mark shows on the split member's row.
  await plainTab(page, c).click({ button: 'right' })
  await page.getByRole('menuitemradio', { name: 'Flag Red' }).click()
  await expect(page.getByRole('menu', { name: 'Tab' })).toHaveCount(0)
  const gid = await stackWithSplit(page, { a, b, c, d })

  // ▾ n counts members: a, the split, d.
  await expect(page.locator(`[data-group-caret="${gid}"]`)).toContainText('▾ 3')
  const list = await openMembers(page, gid)
  // Close all counts tabs, each pane one.
  await expect(list.getByRole('menuitem', { name: 'Close all (4 tabs)…' })).toBeVisible()
  // The split is a "◫ Split" heading, then one indented row per pane: every tab has its own row.
  const heading = list.locator('[data-member-split]')
  await expect(heading).toHaveCount(1)
  await expect(heading).toContainText('◫')
  await expect(heading).toContainText('Split')
  await expect(heading).not.toHaveAttribute('data-member-row')
  await expect(heading).toHaveAttribute('aria-label', /^Split .+ \+ .+/)
  await expect(list.locator('[data-member-row]')).toHaveCount(4)
  await expect(list.locator(`[data-member-row][data-in-split]`)).toHaveCount(2)
  const rowOrder = await list.locator('.member-row').evaluateAll((els) => els.map((el) => el.getAttribute('data-member-row') ?? 'heading'))
  expect(rowOrder).toEqual([a, 'heading', b, c, d])
  // Indented under it: the panes' rows start right of a tab member's row.
  const aBox = (await list.locator(`[data-member-row="${a}"] .member-name`).boundingBox())!
  const cBox = (await list.locator(`[data-member-row="${c}"] .member-name`).boundingBox())!
  expect(cBox.x).toBeGreaterThan(aBox.x + 8)
  // c's flag is its own row's, in the flag column, left of the ✕ column.
  await expect(list.locator(`[data-member-row="${c}"]`)).toHaveAttribute('aria-label', /flagged red/)
  const swatch = await list.locator(`[data-member-row="${c}"] .flag-swatch`).boundingBox()
  const closeCol = await list.locator(`[data-member-row="${a}"] .member-close`).boundingBox()
  expect(swatch!.x + swatch!.width).toBeLessThanOrEqual(closeCol!.x + 1)

  // The keys walk heading and pane rows alike.
  await heading.focus()
  await page.keyboard.press('ArrowDown')
  await expect(list.locator(`[data-member-row="${b}"]`)).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  await expect(list.locator(`[data-member-row="${a}"]`)).toBeFocused()

  // A pane row's menu is that tab's own (Close, Ungroup), the list staying open.
  await list.locator(`[data-member-row="${c}"]`).click({ button: 'right' })
  const menu = page.getByRole('menu', { name: 'Tab' })
  await expect(menu.getByRole('menuitem', { name: 'Close', exact: true })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: 'Ungroup', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(list).toBeVisible()

  // The heading's menu is the split's: Split ▸ and the split's items, never a tab's rename, group or close.
  await heading.click({ button: 'right' })
  await expect(menu).toBeVisible()
  await expect(heading).toHaveClass(/menu-open/)
  await expect(list).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: 'Split ▸', exact: true })).toBeVisible()
  for (const name of ['Ungroup', 'Group ▸', 'Close', 'Rename', 'Edit note…']) {
    await expect(menu.getByRole('menuitem', { name, exact: true })).toHaveCount(0)
  }
  // Split ▸ beside b (the member's first pane): the new tab pair, then a and d (sibling tab members) and e (plain), never c.
  await menu.getByRole('menuitem', { name: 'Split ▸', exact: true }).click()
  const sub = page.getByRole('menu', { name: 'Split' })
  await expect(sub).toBeVisible()
  await expect(sub.getByRole('menuitem')).toHaveCount(2 + 3 * 2)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
})

test('Group ▸ on a plain tab lists a whole split, and a plain split\'s pane menu has Group split ▸', async ({ cockpit }) => {
  test.setTimeout(120_000)
  const { page } = cockpit
  const [p, q, r, a, b] = [await newShell(cockpit), await newShell(cockpit), await newShell(cockpit), await newShell(cockpit), await newShell(cockpit)]
  const gid = await stackOf(page, [a, b])
  expect(await invoke<GroupsReply>(page, 'groups.place', { tabId: r, at: q, edge: 'right' })).toMatchObject({ ok: true })
  const sid = groupOfTab(await groupsOf(page), q)!.id

  // A plain tab's Group ▸: the tab group to join, and under "New group with" the split, whole (◫, its tab count).
  await plainTab(page, p).click({ button: 'right' })
  const menu = page.getByRole('menu', { name: 'Tab' })
  await menu.getByRole('menuitem', { name: 'Group ▸' }).click()
  const group = page.getByRole('menu', { name: 'Group' })
  await expect(group.locator(`[data-group-split="${sid}"]`)).toBeVisible()
  await expect(group.locator(`[data-group-split="${sid}"]`)).toContainText('◫')
  await expect(group.locator(`[data-group-split="${sid}"]`)).toContainText('2 tabs')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)

  // The split's strip tab menu (its pane's own): Ungroup and Group split ▸, which lists the tab group and plain p.
  const tabMenu = await groupTabMenu(page, sid)
  await expect(tabMenu.getByRole('menuitem', { name: 'Ungroup', exact: true })).toBeVisible()
  await expect(tabMenu.getByRole('menuitem', { name: 'Group ▸', exact: true })).toHaveCount(0)
  await tabMenu.getByRole('menuitem', { name: 'Group split ▸' }).click()
  const gsub = page.getByRole('menu', { name: 'Group split' })
  await expect(gsub).toBeVisible()
  await expect(gsub.getByRole('menuitem')).toHaveCount(2)
  await expect(gsub.getByRole('menuitem').first()).toContainText('❐')
  await expect(gsub.getByRole('menuitem').first()).toContainText('2 tabs')
  void gid
})

const anyDialog = (page: Page) => page.getByRole('dialog').or(page.getByRole('alertdialog'))

/** The split member of tab group `gid` holding `tabId`, from main's snapshot. */
async function memberNode(page: Page, gid: string, tabId: string): Promise<{ id: string; sizes: number[] } | undefined> {
  const g = (await groupsOf(page)).groups.find((x) => x.id === gid)
  if (!g || 'tab' in g.root) return undefined
  const m = g.root.children.find((n) => !('tab' in n) && JSON.stringify(n).includes(`"${tabId}"`))
  return m && !('tab' in m) ? { id: m.id, sizes: m.sizes } : undefined
}

test("a split member's row: picked it shows its last pane; Equalize, the foot's and the row's Ungroup split, Group split ▸, Group ▸ › a split and its ✕ act on it", async ({ cockpit }) => {
  test.setTimeout(150_000)
  const { page } = cockpit
  await roomyDesktop(cockpit)
  const [a, b, c, d, e] = [
    (await newTaggedShell(cockpit, 'qa')).id,
    (await newTaggedShell(cockpit, 'qb')).id,
    (await newTaggedShell(cockpit, 'qc')).id,
    (await newTaggedShell(cockpit, 'qd')).id,
    (await newTaggedShell(cockpit, 'qe')).id
  ]
  const gid = await stackWithSplit(page, { a, b, c, d })
  const gtab = groupTab(page, gid)
  const row = async () => (await openMembers(page, gid)).locator('[data-member-split]')

  // Pick the split row, focus c, show a; picking the row again comes back to c, its last focused pane.
  await (await row()).click()
  await expect(paneShowing(page, 'qc-2')).toBeVisible()
  await paneOf(page, c).click()
  await expect(gtab).toHaveAttribute('data-tab-id', c)
  await (await openMembers(page, gid)).locator(`[data-member-row="${a}"]`).click()
  await expect(gtab).toHaveAttribute('data-tab-id', a)
  await (await row()).click()
  await expect(gtab).toHaveAttribute('data-tab-id', c)
  // A pane's own row shows the split focused on that pane: b, from a shown again.
  await (await openMembers(page, gid)).locator(`[data-member-row="${a}"]`).click()
  await expect(gtab).toHaveAttribute('data-tab-id', a)
  await (await openMembers(page, gid)).locator(`[data-member-row="${b}"]`).click()
  await expect(gtab).toHaveAttribute('data-tab-id', b)
  await expect(paneShowing(page, 'qc-2')).toBeVisible()
  await (await row()).click()
  await expect(gtab).toHaveAttribute('data-tab-id', b)

  // Equalize from the row's menu: the member's own split goes back to even shares.
  const node = (await memberNode(page, gid, c))!
  expect(await invoke<GroupsReply>(page, 'groups.resize', { groupId: gid, splitId: node.id, sizes: [0.7, 0.3] })).toMatchObject({ ok: true })
  await expect.poll(async () => (await memberNode(page, gid, c))?.sizes[0]).toBeCloseTo(0.7)
  await (await row()).click({ button: 'right' })
  const menu = page.getByRole('menu', { name: 'Tab' })
  await expect(menu.getByRole('menuitem', { name: 'Close split… (2 tabs)' })).toBeVisible()
  await menu.getByRole('menuitem', { name: 'Equalize', exact: true }).click()
  await expect.poll(async () => (await memberNode(page, gid, c))?.sizes[0]).toBeCloseTo(0.5)

  // The list's foot while the split is shown: Ungroup split. b and c leave as their own split; a and d stay grouped.
  await (await openMembers(page, gid)).getByRole('menuitem', { name: /^Ungroup split / }).click()
  await expect.poll(async () => groupOfTab(await groupsOf(page), c)?.kind).toBeUndefined()
  await expect.poll(async () => groupOfTab(await groupsOf(page), b)?.id).toBe(groupOfTab(await groupsOf(page), c)?.id)
  expect(groupOfTab(await groupsOf(page), a)?.id).toBe(gid)
  const sid = groupOfTab(await groupsOf(page), c)!.id

  // Group split ▸ on the split's strip tab › Add to group: the whole split joins back, one member.
  const tabMenu = await groupTabMenu(page, sid)
  await tabMenu.getByRole('menuitem', { name: 'Group split ▸' }).click()
  await page.getByRole('menu', { name: 'Group split' }).getByRole('menuitem').filter({ hasText: '❐' }).click()
  await expect.poll(async () => groupOfTab(await groupsOf(page), c)?.id).toBe(gid)
  await expect(page.locator(`[data-group-caret="${gid}"]`)).toContainText('▾ 3')

  // The row's own Ungroup split.
  await (await row()).click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Ungroup split', exact: true }).click()
  await expect.poll(async () => groupOfTab(await groupsOf(page), c)?.id).not.toBe(gid)
  const sid2 = groupOfTab(await groupsOf(page), c)!.id

  // Group ▸ › the split, from plain e: a new tab group of the split and e.
  await plainTab(page, e).click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Group ▸' }).click()
  await page.getByRole('menu', { name: 'Group' }).locator(`[data-group-split="${sid2}"]`).click()
  await expect.poll(async () => groupOfTab(await groupsOf(page), e)?.kind).toBe('stack')
  const g2 = groupOfTab(await groupsOf(page), e)!.id
  expect(groupOfTab(await groupsOf(page), b)?.id).toBe(g2)

  // The split row's ✕ asks the split question; its Close closes both panes, nothing else.
  const list2 = await openMembers(page, g2)
  await list2.locator('[data-member-split]').hover()
  await list2.locator('[data-member-split] .member-close').click()
  await anyDialog(page).getByRole('button', { name: /^Close 2 tabs/ }).click()
  await expect.poll(async () => (await tabsOf(page)).map((t) => t.id).sort()).toEqual([a, d, e].sort())
})

test('a ▾ row menu: a click on another row closes it only, Edit note… keeps its keys, it stays inside the window', async ({ cockpit }) => {
  test.setTimeout(120_000)
  const { page } = cockpit
  const [a, b, c] = [(await newTaggedShell(cockpit, 'ra')).id, (await newTaggedShell(cockpit, 'rb')).id, (await newTaggedShell(cockpit, 'rc')).id]
  const gid = await stackOf(page, [a, b])
  const gtab = groupTab(page, gid)
  await expect(gtab).toHaveAttribute('data-tab-id', a)

  // A click on another row while a row's menu is open closes the menu, and picks nothing.
  const list = await openMembers(page, gid)
  await list.locator(`[data-member-row="${a}"]`).click({ button: 'right' })
  const menu = page.getByRole('menu', { name: 'Tab' })
  await expect(menu).toBeVisible()
  await list.locator(`[data-member-row="${b}"]`).click()
  await expect(menu).toHaveCount(0)
  await expect(list).toBeVisible()
  await expect(gtab).toHaveAttribute('data-tab-id', a)
  // So does a click on another row's ✕: b stays open.
  await list.locator(`[data-member-row="${a}"]`).click({ button: 'right' })
  await expect(menu).toBeVisible()
  await list.locator(`[data-member-row="${b}"]`).hover()
  await list.locator(`[data-member-row="${b}"] .member-close`).click()
  await expect(menu).toHaveCount(0)
  await expect(list).toBeVisible()
  expect((await tabsOf(page)).map((t) => t.id)).toContain(b)

  // Edit note… from a row's menu: the note editor keeps the keys (the row does not take them back).
  await list.locator(`[data-member-row="${b}"]`).click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Edit note…' }).click()
  const note = page.getByRole('dialog', { name: 'Flag note' }).getByRole('textbox')
  await expect(note).toBeFocused()
  await page.keyboard.type('later')
  await expect(note).toHaveValue('later')
  await page.keyboard.press('Escape')
  await expect(note).toHaveCount(0)

  // Rename from a Claude member's row menu: its editor keeps the keys too.
  const had = new Set((await tabsOf(page)).map((t) => t.id))
  await cockpit.newTab('claude')
  await expect.poll(async () => (await tabsOf(page)).filter((t) => !had.has(t.id)).length).toBe(1)
  const k = (await tabsOf(page)).find((t) => !had.has(t.id))!.id
  expect(await invoke<GroupsReply>(page, 'groups.stack', { tabId: k, into: gid })).toMatchObject({ ok: true })
  const list2 = await openMembers(page, gid)
  await list2.locator(`[data-member-row="${k}"]`).click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Rename', exact: true }).click()
  const name = page.getByRole('textbox', { name: 'Tab name' })
  await expect(name).toBeFocused()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('lead')
  await expect(name).toHaveValue('lead')
  await page.keyboard.press('Escape')
  await expect(name).toHaveCount(0)

  // The tab menu opened at the window's right edge is moved in, whole.
  await plainTab(page, c).evaluate((el) => {
    const r = el.getBoundingClientRect()
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: window.innerWidth - 3, clientY: r.top + 5 }))
  })
  await expect(menu).toBeVisible()
  const box = (await menu.boundingBox())!
  const width = await page.evaluate(() => document.documentElement.clientWidth)
  expect(box.x + box.width).toBeLessThanOrEqual(width)
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
})

test("a split member's row menu: Split ▸ beside its remembered pane, kept by node id when its first pane closes, gone with the member", async ({ cockpit }) => {
  test.setTimeout(150_000)
  const { page } = cockpit
  await roomyDesktop(cockpit)
  const [a, b, c, d, x] = [
    (await newTaggedShell(cockpit, 'ma')).id,
    (await newTaggedShell(cockpit, 'mb')).id,
    (await newTaggedShell(cockpit, 'mc')).id,
    (await newTaggedShell(cockpit, 'md')).id,
    (await newTaggedShell(cockpit, 'mx')).id
  ]
  const gid = await stackWithSplit(page, { a, b, c, d })
  expect(await invoke<GroupsReply>(page, 'groups.place', { tabId: x, at: c, edge: 'right' })).toMatchObject({ ok: true })
  const node = (await memberNode(page, gid, c))!.id
  const panes = async (): Promise<string[]> => {
    const g = (await groupsOf(page)).groups.find((y) => y.id === gid)
    const m = g && !('tab' in g.root) ? g.root.children.find((n) => !('tab' in n) && n.id === node) : undefined
    return m ? leaves(m) : []
  }
  await expect.poll(panes).toEqual([b, c, x])
  const row = async () => (await openMembers(page, gid)).locator(`[data-member-split="${node}"]`)
  const menu = page.getByRole('menu', { name: 'Tab' })

  // Focus c in the split, show a, then the split row's Split ▸ › New tab: it goes right of c, the pane last used there.
  await (await row()).click()
  await paneOf(page, c).click()
  await expect(groupTab(page, gid)).toHaveAttribute('data-tab-id', c)
  await (await openMembers(page, gid)).locator(`[data-member-row="${a}"]`).click()
  await expect(groupTab(page, gid)).toHaveAttribute('data-tab-id', a)
  await (await row()).click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Split ▸', exact: true }).click()
  await page.getByRole('menu', { name: 'Split' }).getByRole('menuitem', { name: 'New tab to the right' }).click()
  await page.getByRole('menu', { name: /New pane/ }).getByRole('menuitem', { name: 'Shell' }).click()
  await expect.poll(async () => (await panes()).length).toBe(4)
  const made = (await panes()).find((t) => ![b, c, x].includes(t))!
  expect(await panes()).toEqual([b, c, made, x])

  // The menu open while its first pane, b, closes: it stays, for the same member (3 tabs now), marked on its row.
  await (await row()).click({ button: 'right' })
  await expect(menu.getByRole('menuitem', { name: 'Close split… (4 tabs)' })).toBeVisible()
  // b's shell exits (its tab closes, as one closed elsewhere would): no click, which would close the menu itself.
  await invoke(page, 'tabs.input', { tabId: b, data: 'exit\r' })
  await expect.poll(panes).toEqual([c, made, x])
  // Once the page has dropped b's row, the menu is still there.
  await expect(page.locator(`[data-member-row="${b}"]`)).toHaveCount(0)
  await expect(paneOf(page, b)).toHaveCount(0, { timeout: 15_000 })
  await expect(menu.getByRole('menuitem', { name: 'Close split… (3 tabs)' })).toBeVisible()
  await expect(page.locator(`[data-member-split="${node}"]`)).toHaveClass(/menu-open/)

  // The member leaves the group elsewhere: its menu goes with it (never acting on another split).
  expect(await invoke<GroupsReply>(page, 'groups.remove', { member: node })).toMatchObject({ ok: true })
  await expect(menu).toHaveCount(0)
})

test("a split member's pane rows: focused in the name only, Enter, Shift+F10 and Delete, ✕ closes that tab alone, a ▾ click with a row menu open, the heading's keys and ✕", async ({ cockpit }) => {
  test.setTimeout(150_000)
  const { page } = cockpit
  await roomyDesktop(cockpit)
  const [a, b, c, d, x, y] = [
    (await newTaggedShell(cockpit, 'pa')).id,
    (await newTaggedShell(cockpit, 'pb')).id,
    (await newTaggedShell(cockpit, 'pc')).id,
    (await newTaggedShell(cockpit, 'pd')).id,
    (await newTaggedShell(cockpit, 'px')).id,
    (await newTaggedShell(cockpit, 'py')).id
  ]
  const gid = await stackWithSplit(page, { a, b, c, d })
  expect(await invoke<GroupsReply>(page, 'groups.place', { tabId: x, at: c, edge: 'right' })).toMatchObject({ ok: true })
  expect(await invoke<GroupsReply>(page, 'groups.place', { tabId: y, at: x, edge: 'right' })).toMatchObject({ ok: true })
  const node = (await memberNode(page, gid, c))!.id
  const gtab = groupTab(page, gid)
  const rowOf = (list: Awaited<ReturnType<typeof openMembers>>, id: string) => list.locator(`[data-member-row="${id}"]`)
  const menu = page.getByRole('menu', { name: 'Tab' })

  // Enter on a pane row shows the split focused on it and closes the list; the row is then marked, the heading bold
  // and "shown" in its name (no visible word on either), its other panes neither.
  let list = await openMembers(page, gid)
  await rowOf(list, c).focus()
  await page.keyboard.press('Enter')
  await expect(list).toHaveCount(0)
  await expect(gtab).toHaveAttribute('data-tab-id', c)
  list = await openMembers(page, gid)
  // The focused pane's row is marked and says "focused" in its name; it shows no word (the mark says it).
  await expect(rowOf(list, c)).toHaveAttribute('aria-current', 'true')
  await expect(rowOf(list, c)).toHaveAttribute('aria-label', /, focused/)
  await expect(rowOf(list, c).locator('.member-current')).toHaveCount(0)
  await expect(rowOf(list, b).locator('.member-current')).toHaveCount(0)
  const heading = list.locator(`[data-member-split="${node}"]`)
  await expect(heading).toHaveAttribute('aria-label', /, shown$/)
  await expect(heading).not.toContainText('shown')
  expect(await heading.locator('.member-name').evaluate((el) => getComputedStyle(el).fontWeight)).toBe('700')
  expect(await rowOf(list, a).locator('.member-name').evaluate((el) => getComputedStyle(el).fontWeight)).not.toBe('700')

  // Shift+F10 on a pane row: that tab's own menu; Esc gives the keys back to the row.
  await rowOf(list, b).focus()
  await page.keyboard.press('Shift+F10')
  await expect(menu.getByRole('menuitem', { name: 'Close', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(rowOf(list, b)).toBeFocused()
  // On the heading: the split's menu, and back to the heading.
  await heading.focus()
  await page.keyboard.press('Shift+F10')
  await expect(menu.getByRole('menuitem', { name: 'Split ▸', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(heading).toBeFocused()

  // A pane row's menu open: a click on the group's ▾ closes the menu only.
  await rowOf(list, b).click({ button: 'right' })
  await expect(menu).toBeVisible()
  await page.locator(`[data-group-caret="${gid}"]`).click()
  await expect(menu).toHaveCount(0)
  await expect(list).toBeVisible()

  // A pane row's ✕ closes that tab alone: the split keeps its other panes.
  await rowOf(list, y).hover()
  await rowOf(list, y).locator('.member-close').click()
  await expect.poll(async () => (await tabsOf(page)).map((t) => t.id).sort()).toEqual([a, b, c, d, x].sort())
  await expect(anyDialog(page)).toHaveCount(0)
  await expect.poll(async () => leaves((await groupsOf(page)).groups.find((g) => g.id === gid)!.root)).toEqual([a, b, c, x, d])
  // Delete on a pane row: the same, for x.
  list = await openMembers(page, gid)
  await rowOf(list, x).focus()
  await page.keyboard.press('Delete')
  await expect.poll(async () => (await tabsOf(page)).map((t) => t.id).sort()).toEqual([a, b, c, d].sort())
  await expect(anyDialog(page)).toHaveCount(0)

  // Delete on the heading asks the split question; Esc keeps everything.
  list = await openMembers(page, gid)
  await list.locator(`[data-member-split="${node}"]`).focus()
  await page.keyboard.press('Delete')
  await expect(anyDialog(page).getByRole('button', { name: /^Close 2 tabs/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(anyDialog(page)).toHaveCount(0)
  expect((await tabsOf(page)).map((t) => t.id).sort()).toEqual([a, b, c, d].sort())

  // The heading's ✕ asks the split question too (the dialog closes the list on either answer); Close closes both panes.
  list = await openMembers(page, gid)
  await list.locator(`[data-member-split="${node}"]`).hover()
  await list.locator(`[data-member-split="${node}"] .member-close`).click()
  await anyDialog(page).getByRole('button', { name: /^Close 2 tabs/ }).click()
  await expect.poll(async () => (await tabsOf(page)).map((t) => t.id).sort()).toEqual([a, d].sort())
})

test("keys off on a shown split member: its pane row says shown, not focused", async ({ cockpit }) => {
  test.setTimeout(120_000)
  const { page } = cockpit
  await roomyDesktop(cockpit)
  const [a, b, c, d, x] = [
    (await newTaggedShell(cockpit, 'ka')).id,
    (await newTaggedShell(cockpit, 'kb')).id,
    (await newTaggedShell(cockpit, 'kc')).id,
    (await newTaggedShell(cockpit, 'kd')).id,
    (await newTaggedShell(cockpit, 'kx')).id
  ]
  const gid = await stackWithSplit(page, { a, b, c, d })
  expect(await invoke<GroupsReply>(page, 'groups.place', { tabId: x, at: c, edge: 'right' })).toMatchObject({ ok: true })
  // x has the keys, then exits on its own later than the person's own keys could hand them on: keys off.
  let list = await openMembers(page, gid)
  await list.locator(`[data-member-row="${x}"]`).click()
  await expect(groupTab(page, gid)).toHaveAttribute('data-tab-id', x)
  list = await openMembers(page, gid)
  await expect(list.locator(`[data-member-row="${x}"]`)).toHaveAttribute('aria-label', /, focused/)
  await expect(list.locator(`[data-member-row="${x}"] .member-current`)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await invoke(page, 'tabs.input', { tabId: x, data: 'sleep 3; exit\r' })
  await expect.poll(async () => (await tabsOf(page)).some((t) => t.id === x), { timeout: 15_000 }).toBe(false)
  list = await openMembers(page, gid)
  const shown = list.locator('[data-member-row][aria-current="true"]')
  await expect(shown).toHaveCount(1)
  await expect(shown).toHaveAttribute('data-in-split', /.+/)
  await expect(shown).toHaveAttribute('aria-label', /, shown/)
  await expect(shown).not.toHaveAttribute('aria-label', /focused/)
  await expect(shown).not.toContainText('shown')
})

test("a write guest's group and split tabs have no ✕; its plain tab has one", async () => {
  test.setTimeout(120_000)
  const { cockpit: c, close } = await launchCockpit()
  let guest: WebBrowser | undefined
  try {
    const [s1, s2, p1, p2, plain, s3] = [await newShell(c), await newShell(c), await newShell(c), await newShell(c), await newShell(c), await newShell(c)]
    const stackId = await stackOf(c.page, [s1, s2])
    // s3 beside s2: the tab group's second member is a split.
    expect(await invoke<GroupsReply>(c.page, 'groups.place', { tabId: s3, at: s2, edge: 'right' })).toMatchObject({ ok: true })
    expect(await invoke<GroupsReply>(c.page, 'groups.place', { tabId: p2, at: p1, edge: 'right' })).toMatchObject({ ok: true })
    const splitId = groupOfTab(await groupsOf(c.page), p1)!.id
    await enableWebAccess(c)
    const invited = await inviteGuest(c, { name: 'Wren', role: 'write' })
    guest = await openBrowser(invited.link)
    const { page } = guest
    await expect(page.getByTestId('guest-banner')).toHaveAttribute('data-role', 'write', { timeout: 20_000 })
    await expect(groupTab(page, stackId)).toHaveCount(1)
    await expect(groupTab(page, splitId)).toHaveCount(1)
    await expect(groupTab(page, stackId).locator('.tab-close')).toHaveCount(0)
    await expect(groupTab(page, splitId).locator('.tab-close')).toHaveCount(0)
    // The same page draws a plain tab's ✕, so the two counts above are not a selector that matches nothing.
    await expect(plainTab(page, plain)).toHaveCount(1)
    await expect(page.locator(`.tab[data-tab-id="${plain}"]:not([data-group-id]) .tab-close`)).toHaveCount(1)
    // The split member's ▾ heading: no ✕ and no menu (its items are the owner's arrangement); a tab member's row keeps its ✕.
    const list = await openMembers(page, stackId)
    const splitRow = list.locator('[data-member-split]')
    await expect(splitRow).toHaveCount(1)
    await expect(splitRow.locator('.member-close')).toHaveCount(0)
    await expect(list.locator(`[data-member-row="${s1}"] .member-close`)).toHaveCount(1)
    await splitRow.click({ button: 'right' })
    await expect(page.getByRole('menu', { name: 'Tab' })).toHaveCount(0)
    // Its pane rows are member rows like any other: each its own ✕ and its own menu.
    await expect(list.locator(`[data-member-row="${s2}"][data-in-split] .member-close`)).toHaveCount(1)
    await expect(list.locator(`[data-member-row="${s3}"][data-in-split] .member-close`)).toHaveCount(1)
    await list.locator(`[data-member-row="${s3}"]`).click({ button: 'right' })
    await expect(page.getByRole('menu', { name: 'Tab' }).getByRole('menuitem', { name: 'Close', exact: true })).toBeVisible()
  } finally {
    await guest?.close()
    await close()
  }
})
