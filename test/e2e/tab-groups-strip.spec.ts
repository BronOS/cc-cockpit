// The strip's group tab and its ▾ list, two cases the tab groups e2e does not cover: a ▾ row's ✕ closes only that
// member (its click must not reach the row, which would show the member first), and a write guest's group or split tab
// has no ✕ (closing a whole group is the owner's; a write guest closes members one by one). Selectors:
// test/e2e/SELECTORS.md ("Tab groups").
import type { Page } from '@playwright/test'
import type { GroupsReply, TabInfo } from '../../src/shared/ipc'
import { expect, launchCockpit, test, type Cockpit } from './fixtures'
import { inviteGuest } from './guest-fixtures'
import { groupOfTab, groupsOf, groupTab, groupTabMenu, invoke, newTaggedShell, openMembers, paneShowing, plainTab, tabsOf } from './split-fixtures'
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

test("a split member is one ▾ row (◫, its panes' names) with its own menu, whose Split ▸ leaves out its own panes", async ({ cockpit }) => {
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
  await expect(list.locator('[data-member-row]')).toHaveCount(3)
  // Close all counts tabs, each pane one.
  await expect(list.getByRole('menuitem', { name: 'Close all (4 tabs)…' })).toBeVisible()
  const splitRow = list.locator('[data-member-split]')
  await expect(splitRow).toHaveCount(1)
  // The row stands for the split's first pane, says ◫ and both panes' names.
  await expect(splitRow).toHaveAttribute('data-member-row', b)
  await expect(splitRow).toContainText('◫')
  await expect(splitRow).toHaveAttribute('aria-label', / \+ /)
  // The flag sits in the flag column, left of the ✕ column, whether the row has a ✕ or keeps its slot empty.
  await expect(splitRow).toHaveAttribute('aria-label', /flagged red on /)
  const swatch = await splitRow.locator('.flag-swatch').boundingBox()
  const closeCol = await list.locator(`[data-member-row="${a}"] .member-close`).boundingBox()
  expect(swatch!.x + swatch!.width).toBeLessThanOrEqual(closeCol!.x)

  // Its menu is the member's: Split ▸ (and, once wired, the split's items), never a tab's rename, group or close.
  await splitRow.click({ button: 'right' })
  const menu = page.getByRole('menu', { name: 'Tab' })
  await expect(menu).toBeVisible()
  await expect(splitRow).toHaveClass(/menu-open/)
  await expect(list).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: 'Split ▸', exact: true })).toBeVisible()
  for (const name of ['Ungroup', 'Group ▸', 'Close', 'Rename', 'Edit note…']) {
    await expect(menu.getByRole('menuitem', { name, exact: true })).toHaveCount(0)
  }
  // Split ▸ beside b: the new tab pair, then a and d (sibling tab members) and e (plain), never c (b's own split).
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
    // The split member's ▾ row: no ✕ and no menu (its items are the owner's arrangement); a tab member's row keeps its ✕.
    const list = await openMembers(page, stackId)
    const splitRow = list.locator('[data-member-split]')
    await expect(splitRow).toHaveCount(1)
    await expect(splitRow.locator('.member-close')).toHaveCount(0)
    await expect(list.locator(`[data-member-row="${s1}"] .member-close`)).toHaveCount(1)
    await splitRow.click({ button: 'right' })
    await expect(page.getByRole('menu', { name: 'Tab' })).toHaveCount(0)
  } finally {
    await guest?.close()
    await close()
  }
})
