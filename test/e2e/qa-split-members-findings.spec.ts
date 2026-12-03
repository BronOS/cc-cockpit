// QA: split members of a tab group, one test per thing the first pass over them turned up.

import type { Locator, Page } from '@playwright/test'
import { expect, test, type Cockpit } from './fixtures'
import { domFocusInTerminal, groupOfShells, groupOfTab, groupTabMenu, groupsOf, invoke, leaves, MOD, openMembers, paneOf, place, plainTab, roomyDesktop, typeInPane, waitPaneText } from './split-fixtures'
import { expectKeysIn, order, shells, stack } from './qa-tab-groups-fixtures'

const alert = (page: Page, gid: string) => page.locator(`[data-group-caret="${gid}"] [data-group-alert]`)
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
async function claude(c: Cockpit, name: string): Promise<string> {
  const had = new Set(await order(c.page))
  await c.newTab('claude')
  await expect.poll(async () => (await order(c.page)).length).toBe(had.size + 1)
  const id = (await order(c.page)).find((x) => !had.has(x))!
  await waitPaneText(paneOf(c.page, id), 'hook SessionStart')
  await invoke(c.page, 'tabs.rename', { tabId: id, name })
  return id
}

test('a non-active group that shows a split raises ! for its pane that needs permission', async ({ cockpit }) => {
  const { page } = cockpit
  await roomyDesktop(cockpit)
  const one = await claude(cockpit, 'one')
  const two = await claude(cockpit, 'two')
  expect((await place(page, two, one, 'right')).ok).toBe(true)
  const [c, p] = await shells(cockpit, ['pc', 'pp'])
  expect(await invoke(page, 'groups.stack', { group: groupOfTab(await groupsOf(page), one)!.id, with: c })).toMatchObject({ ok: true })
  const gid = groupOfTab(await groupsOf(page), c!)!.id
  await pickSplit(page, gid)
  await typeInPane(page, paneOf(page, two), '/prompt x')
  await typeInPane(page, paneOf(page, two), '/later 1500 /permission')
  await plainTab(page, p!).click()
  await expect(alert(page, gid)).toHaveText('!')
})

test('at 16 tabs Split ▸ New tab on a member is refused: disabled in the menu, and the chord opens nothing', async ({ cockpit }) => {
  test.setTimeout(150_000)
  const { page } = cockpit
  const { c, gid } = await fixture(cockpit)
  const more: string[] = []
  for (let i = 0; i < 13; i++) {
    const had = new Set(await order(page))
    await cockpit.newTab('shell')
    await expect.poll(async () => (await order(page)).length).toBe(had.size + 1)
    more.push((await order(page)).find((x) => !had.has(x))!)
  }
  for (const id of more) expect(await stack(page, { tabId: id, into: gid })).toMatchObject({ ok: true })
  expect(leaves(groupOfTab(await groupsOf(page), c)!.root)).toHaveLength(16)
  await pickTab(page, gid, c)
  await focusPane(page, c)
  await groupTabMenu(page, gid).then((m) => m.getByRole('menuitem', { name: 'Split ▸', exact: true }).click())
  await expect.soft(page.getByRole('menu', { name: 'Split' }).getByRole('menuitem', { name: 'New tab to the right' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await focusPane(page, c)
  const n = (await order(page)).length
  await page.keyboard.press(`${MOD}+Shift+D`)
  const kind = page.getByRole('menu', { name: /New pane/ })
  await page.waitForTimeout(800)
  if (await kind.count()) await kind.getByRole('menuitem', { name: /Shell/ }).click()
  await page.waitForTimeout(1500)
  expect(await order(page), 'no tab opened').toHaveLength(n)
  await expectShown(page, [c])
})

test('Split ▸ on a tab member offers the panes of a sibling split member', async ({ cockpit }) => {
  const { page } = cockpit
  await roomyDesktop(cockpit)
  const a = await claude(cockpit, 'PANE-A')
  const b = await claude(cockpit, 'PANE-B')
  const c = await claude(cockpit, 'LEAF-C')
  await claude(cockpit, 'PLAIN-D')
  expect((await place(page, b, a, 'right')).ok).toBe(true)
  expect(await invoke(page, 'groups.stack', { group: groupOfTab(await groupsOf(page), a)!.id, with: c })).toMatchObject({ ok: true })
  const gid = groupOfTab(await groupsOf(page), c)!.id
  await pickTab(page, gid, c)
  await groupTabMenu(page, gid).then((m) => m.getByRole('menuitem', { name: 'Split ▸', exact: true }).click())
  const sub = page.getByRole('menu', { name: 'Split' })
  await expect(sub.getByRole('menuitem', { name: 'PLAIN-D to the right' })).toBeVisible()
  await expect(sub.getByRole('menuitem', { name: 'PANE-A to the right' })).toBeVisible()
})

test('closing the only other member leaves the split alone in the strip, keys on its last used pane', async ({ cockpit }) => {
  const { page } = cockpit
  const { a, b, c, gid } = await fixture(cockpit)
  await pickSplit(page, gid)
  await focusPane(page, b)
  await pickTab(page, gid, c)
  await focusPane(page, c)
  await typeInPane(page, paneOf(page, c), 'exit')
  await expect.poll(async () => (await order(page)).includes(c)).toBe(false)
  await expectShown(page, [a, b])
  await expectKeysIn(page, b, 'landed')
})
