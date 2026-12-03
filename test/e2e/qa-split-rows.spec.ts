// QA: the ▾ list of a group with a split member (a "◫ Split" heading and one row per pane), dragging a pane by its
// header to rearrange a split, and a plugin naming the group its open makes.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { HostStatus } from '../../src/main/plugins/host-manager'
import { expect, test, type Cockpit } from './fixtures'
import {
  domFocusInTerminal, groupOfShells, groupOfTab, groupTab, groupsOf, invoke, keepOsCursorOff, leaves, openMembers, paneOf,
  place, plainTab, roomyDesktop, tabsOf, waitPaneText
} from './split-fixtures'
import { expectKeysIn, expectKeysOff, follows, joinBrowser, order, shells } from './qa-tab-groups-fixtures'
import { inviteGuest } from './guest-fixtures'
import { enableWebAccess, openBrowser } from './web-fixtures'

const anyDialog = (page: Page) => page.getByRole('dialog').or(page.getByRole('alertdialog'))
const tabMenu = (page: Page) => page.getByRole('menu', { name: 'Tab' })
const heading = (list: Locator) => list.locator('[data-member-split]')
const row = (list: Locator, id: string) => list.locator(`[data-member-row="${id}"]`)
const rowClose = (list: Locator, id: string) => list.locator(`[data-member-row="${id}"] .member-close`)

/** The group [a|b, c]. */
async function fixture(cockpit: Cockpit): Promise<{ a: string; b: string; c: string; gid: string }> {
  const { page } = cockpit
  await roomyDesktop(cockpit)
  const [a, b] = await groupOfShells(cockpit, ['pa', 'pb'])
  const [c] = await shells(cockpit, ['pc'])
  expect(await invoke(page, 'groups.stack', { group: groupOfTab(await groupsOf(page), a)!.id, with: c })).toMatchObject({ ok: true })
  return { a, b, c: c!, gid: groupOfTab(await groupsOf(page), c!)!.id }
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
const box = async (l: Locator) => (await l.boundingBox())!
/** Where the panes sit, left to right then top to bottom. */
const places = async (page: Page, ids: Record<string, string>): Promise<string> => {
  const all = await Promise.all(Object.entries(ids).map(async ([k, id]) => ({ k, b: await box(paneOf(page, id)) })))
  const xs = [...new Set(all.map((p) => Math.round(p.b.x / 20)))].sort((m, n) => m - n)
  return xs.map((x) => all.filter((p) => Math.round(p.b.x / 20) === x).sort((m, n) => m.b.y - n.b.y).map((p) => p.k).join('/')).join(' ')
}

type Edge = 'left' | 'right' | 'bottom' | 'middle'
/** A real mouse drag of `from`'s header to a place on `to`; returns how many drop previews showed before the release. */
async function dragHeader(page: Page, from: string, to: string, edge: Edge, opts: { escape?: boolean } = {}): Promise<number> {
  const h = await box(paneOf(page, from).locator('[data-pane-header]'))
  const t = await box(paneOf(page, to))
  const x = edge === 'left' ? t.x + 30 : edge === 'right' ? t.x + t.width - 30 : t.x + t.width / 2
  const y = edge === 'bottom' ? t.y + t.height - 30 : t.y + t.height / 2
  await page.mouse.move(h.x + 60, h.y + h.height / 2)
  await page.mouse.down()
  await page.mouse.move(h.x + 60, h.y + 60, { steps: 6 })
  await page.mouse.move(x, y, { steps: 14 })
  await page.mouse.move(x + 1, y + 1)
  await page.waitForTimeout(300)
  const previews = await page.locator('.pane-drop-preview').count()
  if (opts.escape) await page.keyboard.press('Escape')
  await page.mouse.up()
  await page.waitForTimeout(600)
  return previews
}

test('the ▾ list: a ◫ Split heading and indented pane rows; clicks, focus marks, ▾ n, keyboard walk', async ({ cockpit }) => {
  const { page } = cockpit
  const { a, b, c, gid } = await fixture(cockpit)
  await expect(page.locator(`[data-group-caret="${gid}"]`)).toContainText('▾ 2')
  let list = await openMembers(page, gid)
  await expect(heading(list)).toHaveCount(1)
  await expect(heading(list)).toContainText(/◫\s*Split/)
  await expect(list.locator('[data-member-row]')).toHaveCount(3)
  expect(await list.locator('[data-member-row], [data-member-split]').evaluateAll((els) => els.map((e) => e.getAttribute('data-member-row') ?? 'split'))).toEqual(['split', a, b, c])
  const indent = async (l: Locator) => l.evaluate((e) => e.firstElementChild!.getBoundingClientRect().x)
  expect(await indent(row(list, a))).toBeGreaterThan(await indent(heading(list)))
  // A pane row: the split with that pane focused and the keys in it.
  await row(list, b).click()
  await expectShown(page, [a, b])
  await expectKeysIn(page, b, 'rowb')
  list = await openMembers(page, gid)
  // The focused pane's row is marked (aria-current) and says "focused" in its name only; no row shows the word.
  await expect(row(list, b)).toHaveAttribute('aria-current', 'true')
  await expect(row(list, b)).toHaveAttribute('aria-label', /focused/)
  await expect(row(list, a)).not.toHaveAttribute('aria-current', 'true')
  await expect(row(list, c)).not.toContainText(/focused|shown/)
  await expect(list.locator('[data-member-row]').filter({ hasText: 'focused' })).toHaveCount(0)
  await row(list, a).click()
  await expectKeysIn(page, a, 'rowa')
  // The heading: the split with its last focused pane.
  await (await openMembers(page, gid)).locator(`[data-member-row="${c}"]`).click()
  await expectShown(page, [c])
  await heading(await openMembers(page, gid)).click()
  await expectShown(page, [a, b])
  await expectKeysIn(page, a, 'head')
  // Keyboard: down walks heading, panes, tab member; Enter on a pane row focuses it.
  await page.locator(`[data-group-caret="${gid}"]`).focus()
  await page.keyboard.press('Enter')
  list = page.locator(`[role=menu][data-member-list="${gid}"]`)
  await expect(list).toBeVisible()
  const at = () => page.evaluate(() => document.activeElement?.getAttribute('data-member-row') ?? (document.activeElement?.hasAttribute('data-member-split') ? 'split' : document.activeElement?.textContent?.trim().slice(0, 20)))
  await page.keyboard.press('Home')
  const walk = [await at()]
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('ArrowDown')
    walk.push(await at())
  }
  expect(walk).toEqual(['split', a, b, c])
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Enter')
  await expectShown(page, [a, b])
  await expectKeysIn(page, b, 'enter')
})

test('the ▾ list: a pane row’s menu is that tab’s and the list stays; the heading’s menu is the split’s; their ✕', async ({ cockpit }) => {
  const { page } = cockpit
  const { a, b, c, gid } = await fixture(cockpit)
  await (await openMembers(page, gid)).locator(`[data-member-row="${c}"]`).click()
  let list = await openMembers(page, gid)
  await row(list, b).click({ button: 'right' })
  await expect(tabMenu(page)).toBeVisible()
  await expect(list).toBeVisible()
  for (const name of ['Ungroup', 'Close']) await expect(tabMenu(page).getByRole('menuitem', { name, exact: true })).toHaveCount(1)
  await expect(tabMenu(page).locator('[data-group-item]')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(tabMenu(page)).toHaveCount(0)
  await expect(list).toBeVisible()
  await expect(row(list, b)).toBeFocused()
  // The menu acts on the row's tab, not the shown one.
  await row(list, b).click({ button: 'right' })
  await page.getByRole('menuitemradio', { name: 'Flag Red' }).click()
  await expect.poll(async () => (await tabsOf(page)).filter((t) => (t as { flag?: unknown }).flag).map((t) => t.id)).toEqual([b])
  await expect(list).toBeVisible()
  await expectShown(page, [c])
  await heading(list).click({ button: 'right' })
  await expect(tabMenu(page).getByRole('menuitem')).toHaveText([/^Split/, 'Equalize', 'Ungroup split', /^Close split…/])
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(list).toHaveCount(0)
  // The heading's ✕ asks for the split; a pane row's ✕ closes that tab only.
  list = await openMembers(page, gid)
  await heading(list).hover()
  await heading(list).locator('.member-close').click()
  await expect(anyDialog(page)).toContainText('2 tabs?')
  await anyDialog(page).getByRole('button', { name: 'Cancel' }).click()
  expect(await order(page)).toEqual([a, b, c])
  list = await openMembers(page, gid)
  await row(list, a).hover()
  await rowClose(list, a).click()
  if (await anyDialog(page).count()) {
    await expect(anyDialog(page)).not.toContainText('2 tabs')
    await anyDialog(page).getByRole('button', { name: 'Close', exact: true }).click()
  }
  await expect.poll(() => order(page)).toEqual([b, c])
  await expectShown(page, [c])
  list = await openMembers(page, gid)
  await expect(heading(list)).toHaveCount(0)
  await expect(list.locator('[data-member-row]')).toHaveCount(2)
})

test('the ▾ list and the pane headers for guests', async ({ cockpit }) => {
  test.setTimeout(150_000)
  const { page } = cockpit
  const { a, b, gid } = await fixture(cockpit)
  await enableWebAccess(cockpit)
  for (const role of ['read', 'write'] as const) {
    const guest = await openBrowser((await inviteGuest(cockpit, { name: `rows-${role}`, role })).link)
    try {
      const gp = guest.page
      await gp.locator('.tabs-pane').waitFor({ timeout: 20_000 })
      let list = await openMembers(gp, gid)
      await expect(list.locator('[data-member-row]')).toHaveCount(3)
      await expect(heading(list).locator('.member-close')).toHaveCount(0)
      await expect(list.locator('[data-member-row] .member-close:not([aria-hidden])')).toHaveCount(role === 'read' ? 0 : 3)
      await heading(list).click({ button: 'right' })
      await gp.waitForTimeout(400)
      await expect(tabMenu(gp), `${role}: no heading menu`).toHaveCount(0)
      list = await openMembers(gp, gid)
      await row(list, b).click({ button: 'right' })
      await gp.waitForTimeout(400)
      if (role === 'read') await expect(tabMenu(gp)).toHaveCount(0)
      else {
        await expect(tabMenu(gp).getByRole('menuitem')).toHaveText(['Close'])
        await gp.keyboard.press('Escape')
      }
      await row(await openMembers(gp, gid), b).click()
      await expectShown(gp, [a, b])
      // No header drag for a guest.
      const was = await groupsOf(page)
      expect(await dragHeader(gp, a, b, 'bottom'), `${role}: no drop zones`).toBe(0)
      expect(await groupsOf(page)).toEqual(was)
    } finally {
      await guest.close()
    }
  }
})

for (const where of ['plain split', 'split in a group'] as const) {
  test(`header drag in a ${where}: rearranges; a click moves nothing; Esc and the middle cancel`, async ({ cockpit }) => {
    test.setTimeout(120_000)
    const { page } = cockpit
    await roomyDesktop(cockpit)
    const [a, b] = await groupOfShells(cockpit, ['pa', 'pb'])
    const [c] = await shells(cockpit, ['pc'])
    if (where === 'split in a group') expect(await invoke(page, 'groups.stack', { group: groupOfTab(await groupsOf(page), a)!.id, with: c })).toMatchObject({ ok: true })
    const gid = groupOfTab(await groupsOf(page), a)!.id
    if (where === 'plain split') await groupTab(page, gid).getByRole('tab').click()
    else await heading(await openMembers(page, gid)).click()
    await expectShown(page, [a, b])
    const ids = { a, b }
    expect(await places(page, ids)).toBe('a b')
    await keepOsCursorOff(cockpit)
    // A click on the header, and a wobble of two pixels, focus the pane and move nothing.
    await focusPane(page, b)
    await paneOf(page, a).locator('[data-pane-header]').click()
    await expect(paneOf(page, a)).toHaveAttribute('data-focused-pane', a!)
    expect(await places(page, ids)).toBe('a b')
    const h = await box(paneOf(page, b).locator('[data-pane-header]'))
    await page.mouse.move(h.x + 60, h.y + 8)
    await page.mouse.down()
    await page.mouse.move(h.x + 62, h.y + 9)
    await page.mouse.up()
    await expect(paneOf(page, b)).toHaveAttribute('data-focused-pane', b!)
    expect(await places(page, ids)).toBe('a b')
    const was = await groupsOf(page)
    expect(await dragHeader(page, a, b, 'bottom', { escape: true }), 'a preview showed').toBe(1)
    expect(await groupsOf(page)).toEqual(was)
    await focusPane(page, b)
    await dragHeader(page, a, b, 'middle')
    expect(await groupsOf(page)).toEqual(was)
    expect(await dragHeader(page, a, b, 'right')).toBe(1)
    await expect.poll(() => places(page, ids)).toBe('b a')
    expect(await dragHeader(page, b, a, 'bottom')).toBe(1)
    await expect.poll(() => places(page, ids)).toBe('a/b')
    expect(groupOfTab(await groupsOf(page), a)!.id).toBe(gid)
    expect(leaves(groupOfTab(await groupsOf(page), a)!.root).slice(0, 2)).toEqual([a, b])
    if (where === 'split in a group') expect(leaves(groupOfTab(await groupsOf(page), c!)!.root)).toEqual([a, b, c])
    expect(await order(page)).toEqual([a, b, c])
    // No terminal text was selected by dragging.
    expect(await page.evaluate(() => window.getSelection()?.toString() ?? '')).toBe('')
    // A drop onto the strip or outside any pane changes nothing.
    const still = await groupsOf(page)
    const sh = await box(paneOf(page, a).locator('[data-pane-header]'))
    await page.mouse.move(sh.x + 60, sh.y + 8)
    await page.mouse.down()
    await page.mouse.move(sh.x + 200, 20, { steps: 12 })
    await page.mouse.up()
    await page.waitForTimeout(500)
    expect(await groupsOf(page)).toEqual(still)
  })
}

test('header drag in a browser view moves the split for everyone, takes no keys from the desktop, and a keys-off view stays so', async ({ cockpit }) => {
  test.setTimeout(150_000)
  const { page } = cockpit
  const { a, b, c, gid } = await fixture(cockpit)
  await heading(await openMembers(page, gid)).click()
  const { browser, web } = await joinBrowser(cockpit)
  try {
    await expect.poll(async () => (await groupsOf(web)).groups.length).toBe(1)
    await heading(await openMembers(web, gid)).click()
    await expectShown(web, [a, b])
    await waitPaneText(paneOf(web, b), 'pb-2')
    await focusPane(page, a)
    await focusPane(web, b)
    expect(await dragHeader(web, b, a, 'left')).toBe(1)
    await expect.poll(() => places(web, { a, b })).toBe('b a')
    await expect.poll(() => places(page, { a, b })).toBe('b a')
    await expectKeysIn(page, a, 'deskkeys')
    expect(Object.values(await follows(cockpit))[0]!.followed).toEqual(expect.arrayContaining([a, b]))
    // The browser goes keys-off (the desktop closes the pane's neighbour after adding a third), then drags.
    expect((await place(page, c, a, 'down')).ok).toBe(true)
    await expectShown(web, [a, b, c])
    await focusPane(web, c)
    await invoke(page, 'tabs.close', { tabId: c })
    await expectShown(web, [a, b])
    await expectKeysOff(web, 'off', [a, b])
    await dragHeader(web, a, b, 'bottom')
    await expect.poll(() => places(web, { a, b })).toBe('b/a')
    await expectKeysOff(web, 'stilloff', [a, b])
  } finally {
    await browser.close()
  }
})

test('dragging the pane that has the keys by its header keeps them in it', async ({ cockpit }) => {
  const { page } = cockpit
  await roomyDesktop(cockpit)
  const [a, b] = await groupOfShells(cockpit, ['pa', 'pb'])
  await groupTab(page).getByRole('tab').click()
  await keepOsCursorOff(cockpit)
  await focusPane(page, b)
  expect(await dragHeader(page, b, a, 'left')).toBe(1)
  await expect.poll(() => places(page, { a, b })).toBe('b a')
  await expectKeysIn(page, b, 'mine')
})

test('dragging another pane by its header leaves the keys where they are', async ({ cockpit }) => {
  const { page } = cockpit
  await roomyDesktop(cockpit)
  const [a, b] = await groupOfShells(cockpit, ['pa', 'pb'])
  await groupTab(page).getByRole('tab').click()
  await keepOsCursorOff(cockpit)
  await focusPane(page, b)
  expect(await dragHeader(page, a, b, 'right')).toBe(1)
  await expect.poll(() => places(page, { a, b })).toBe('b a')
  await expectKeysIn(page, b, 'other')
})

test('a pane header can be dragged again and again: no text gets selected', async ({ cockpit }) => {
  const { page } = cockpit
  await roomyDesktop(cockpit)
  const [a, b] = await groupOfShells(cockpit, ['pa', 'pb'])
  await groupTab(page).getByRole('tab').click()
  await keepOsCursorOff(cockpit)
  const selected = () => page.evaluate(() => window.getSelection()?.toString() ?? '')
  for (const [from, to, edge, want] of [[a, b, 'right', 'b a'], [b, a, 'bottom', 'a/b'], [a, b, 'left', 'a b'], [a, b, 'right', 'b a']] as const) {
    expect(await dragHeader(page, from!, to!, edge), `drop zone shown (${want})`).toBe(1)
    await expect.poll(() => places(page, { a, b })).toBe(want)
    expect(await selected()).toBe('')
  }
})

test('a plugin’s into names the group only when it makes it', async ({ cockpit }) => {
  test.setTimeout(150_000)
  const { page } = cockpit
  await roomyDesktop(cockpit)
  await cockpit.hook('linkPlugin', join(__dirname, '..', 'fixtures', 'plugins', 'qa-group-name'))
  await cockpit.hook('enablePlugin', cockpit.projectDir, 'test.qagroupname')
  await expect.poll(async () => (await cockpit.hook<HostStatus>('hostStatus', cockpit.projectDir)).plugins.map((p) => p.state), { timeout: 15_000 }).toEqual(['active'])
  const [a, d, e, f] = await shells(cockpit, ['pa', 'pd', 'pe', 'pf'])
  const logPath = join(cockpit.root, 'home', 'into.log')
  const logged = () => (existsSync(logPath) ? readFileSync(logPath, 'utf8').split('\n').filter(Boolean) : []).map((l) => JSON.parse(l) as { result?: { tabId: string; placed?: boolean }; error?: string })
  const open = async (options: Record<string, unknown>) => {
    const n = logged().length
    writeFileSync(join(cockpit.root, 'home', 'into.json'), JSON.stringify(options))
    await cockpit.hook('runPluginCommand', cockpit.projectDir, 'test.qagroupname/open')
    await expect.poll(() => logged().length, { timeout: 20_000 }).toBe(n + 1)
    return logged()[n]!
  }
  const nameOf = async (id: string) => groupOfTab(await groupsOf(page), id)?.name
  // A wrong type and a name without into are errors that open nothing.
  const tabs = (await order(page)).length
  expect((await open({ into: a, groupName: 7 })).error).toBeTruthy()
  expect((await open({ groupName: 'Lonely' })).error).toBeTruthy()
  expect(await order(page)).toHaveLength(tabs)
  // It makes the group: trimmed name, shown on the strip tab; the person's view is not moved.
  await plainTab(page, a!).click()
  await focusPane(page, a!)
  expect((await open({ into: a, groupName: '  Checkout redesign  ', focus: true })).result?.placed).toBe(true)
  expect(await nameOf(a!)).toBe('Checkout redesign')
  await expect(groupTab(page, groupOfTab(await groupsOf(page), a!)!.id)).toContainText('Checkout redesign')
  await expectKeysIn(page, a!, 'unmoved')
  // The group exists: not renamed.
  expect((await open({ into: a, groupName: 'Other' })).result?.placed).toBe(true)
  expect(await nameOf(a!)).toBe('Checkout redesign')
  // Blank and over-long names are refused, as Rename group… refuses them, and open nothing.
  const before = (await order(page)).length
  const blank = await open({ into: d, groupName: '   ' })
  expect(blank.error).toContain('groupName')
  expect(await nameOf(d!)).toBeUndefined()
  expect((await open({ into: e, groupName: 'n'.repeat(61) })).error).toContain('groupName')
  expect(await order(page)).toHaveLength(before)
  expect((await open({ into: e, groupName: 'n'.repeat(60) })).result?.placed).toBe(true)
  expect(await nameOf(e!)).toBe('n'.repeat(60))
  // Not placed (a docked anchor): no group, no name, no error.
  await invoke(page, 'tabs.dock', { tabId: f, dock: 'panel' })
  const none = await open({ into: f, groupName: 'Nowhere' })
  expect(none.error).toBeUndefined()
  expect(none.result?.placed).toBe(false)
  expect((await groupsOf(page)).groups.map((g) => g.name)).not.toContain('Nowhere')
})
