// QA: changes made in another view while this one shows a member: a dock, a whole group leaving at once, and a
// two-member group's shown tab pulled into a split.
import type { Page } from '@playwright/test'
import { expect, test, type Cockpit } from './fixtures'
import { domFocusInTerminal, groupOfTab, groupsOf, invoke, openMembers, paneOf, place, roomyDesktop, tabsOf, visiblePanes, waitPaneText } from './split-fixtures'
import { expectKeysIn, expectKeysOff, follows, pickMember, shells, stackOf } from './qa-tab-groups-fixtures'
import { enableWebAccess, openBrowser, openProjectInBrowser, type WebBrowser } from './web-fixtures'

async function browsers(cockpit: Cockpit, n: number): Promise<WebBrowser[]> {
  const on = await enableWebAccess(cockpit)
  const all: WebBrowser[] = []
  for (let i = 0; i < n; i++) {
    const b = await openBrowser(on.link)
    await b.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1900, 1000))
    await openProjectInBrowser(b, on.origin, on.projectId)
    await expect.poll(async () => (await groupsOf(b.page)).groups.length).toBeGreaterThan(0)
    all.push(b)
  }
  await roomyDesktop(cockpit)
  return all
}

/** What the owner makes `id` print arrives on `page`: the pane is a live stream, not an old picture. */
async function live(owner: Page, page: Page, id: string, tag: string): Promise<void> {
  await invoke(owner, 'tabs.input', { tabId: id, data: `echo ${tag}-$((3+4))\r` })
  await waitPaneText(paneOf(page, id), `${tag}-7`)
}

const focusPane = async (page: Page, id: string) => {
  await paneOf(page, id).locator('.xterm').click()
  expect(await domFocusInTerminal(page)).toBe(true)
}

test('a browser docks the member the desktop shows: the desktop shows the next one, keys off', async ({ cockpit }) => {
  const { page } = cockpit
  const [a, b, c] = await shells(cockpit, ['pa', 'pb', 'pc'])
  const gid = await stackOf(page, [a!, b!, c!])
  await pickMember(page, gid, b!)
  const [w] = await browsers(cockpit, 1)
  try {
    await focusPane(page, b!)
    await invoke(w!.page, 'tabs.dock', { tabId: b, dock: 'panel' })
    await expect(page.locator(`[data-split-area] [data-pane="${c}"]`)).toBeVisible()
    await expectKeysOff(page, 'dk', [c!])
    await expect(page.locator(`.tab[data-group-id="${gid}"]`)).toHaveAttribute('data-tab-id', c!)
  } finally {
    await w!.close()
  }
})

test('Ungroup all from the desktop while two browsers show different members: each keeps its own, live, keys off', async ({ cockpit }) => {
  test.setTimeout(120_000)
  const { page } = cockpit
  const [a, b, c, d] = await shells(cockpit, ['pa', 'pb', 'pc', 'pd'])
  const gid = await stackOf(page, [a!, b!, c!, d!])
  const [one, two] = await browsers(cockpit, 2)
  try {
    await pickMember(one!.page, gid, b!)
    await pickMember(two!.page, gid, c!)
    await waitPaneText(paneOf(one!.page, b!), 'pb-2')
    await waitPaneText(paneOf(two!.page, c!), 'pc-2')
    await focusPane(one!.page, b!)
    await focusPane(two!.page, c!)
    expect((await invoke<{ ok: boolean }>(page, 'groups.dissolve', { groupId: gid })).ok).toBe(true)
    for (const [view, id, tag] of [[one!, b!, 'u1'], [two!, c!, 'u2']] as const) {
      await expect.poll(async () => (await groupsOf(view.page)).groups.length).toBe(0)
      await expect(paneOf(view.page, id)).toBeVisible()
      await expect(visiblePanes(view.page)).toHaveCount(1)
      await expectKeysOff(view.page, `k${tag}`, [id])
      await live(page, view.page, id, tag)
    }
    expect(Object.values(await follows(cockpit)).map((f) => f.selected).sort()).toEqual([b, c].sort())
  } finally {
    await one!.close()
    await two!.close()
  }
})

test('Close all from a browser while the desktop and another browser show members: both move to a live tab, keys off', async ({ cockpit }) => {
  test.setTimeout(120_000)
  const { page } = cockpit
  const [a, b, c, d] = await shells(cockpit, ['pa', 'pb', 'pc', 'pd'])
  const gid = await stackOf(page, [a!, b!, c!])
  const [one, two] = await browsers(cockpit, 2)
  try {
    await pickMember(page, gid, b!)
    await pickMember(two!.page, gid, c!)
    await focusPane(page, b!)
    await focusPane(two!.page, c!)
    await (await openMembers(one!.page, gid)).getByRole('menuitem', { name: /^Close all/ }).click()
    await one!.page.getByRole('dialog').or(one!.page.getByRole('alertdialog')).getByRole('button', { name: 'Close 3 tabs' }).click()
    await expect.poll(async () => (await tabsOf(page)).map((t) => t.id)).toEqual([d])
    for (const view of [page, two!.page]) {
      await expect(paneOf(view, d!)).toBeVisible()
      await expectKeysOff(view, 'kc', [d!])
    }
    await live(page, two!.page, d!, 'after')
    await expect.poll(async () => Object.values(await follows(cockpit)).every((f) => f.followed.includes(d!))).toBe(true)
  } finally {
    await one!.close()
    await two!.close()
  }
})

test('Close all of the last group in the strip from a browser: the watching views move left to a live tab, keys off', async ({ cockpit }) => {
  test.setTimeout(120_000)
  const { page } = cockpit
  const [d, a, b, c] = await shells(cockpit, ['pd', 'pa', 'pb', 'pc'])
  const gid = await stackOf(page, [a!, b!, c!])
  const [one, two] = await browsers(cockpit, 2)
  try {
    await pickMember(page, gid, b!)
    await pickMember(two!.page, gid, c!)
    await focusPane(page, b!)
    await focusPane(two!.page, c!)
    await (await openMembers(one!.page, gid)).getByRole('menuitem', { name: /^Close all/ }).click()
    await one!.page.getByRole('dialog').or(one!.page.getByRole('alertdialog')).getByRole('button', { name: 'Close 3 tabs' }).click()
    await expect.poll(async () => (await tabsOf(page)).map((t) => t.id)).toEqual([d])
    for (const view of [page, two!.page]) {
      await expect(paneOf(view, d!)).toBeVisible()
      await expectKeysOff(view, 'kc', [d!])
    }
    await live(page, two!.page, d!, 'after')
    await expect.poll(async () => Object.values(await follows(cockpit)).every((f) => f.followed.includes(d!))).toBe(true)
  } finally {
    await one!.close()
    await two!.close()
  }
})

test('a two-member group’s shown tab split from another view: it stays in its group as a split, the watching view keeps it and its keys', async ({ cockpit }) => {
  test.setTimeout(120_000)
  const { page } = cockpit
  const [a, b, c, d, e, f] = await shells(cockpit, ['pa', 'pb', 'pc', 'pd', 'pe', 'pf'])
  const gid = await stackOf(page, [a!, b!])
  const [w] = await browsers(cockpit, 1)
  const web = w!.page
  try {
    // The browser watches a; the desktop splits it with c.
    await pickMember(web, gid, a!)
    await waitPaneText(paneOf(web, a!), 'pa-2')
    await focusPane(web, a!)
    expect((await place(page, c!, a!, 'right')).ok).toBe(true)
    await expect(paneOf(web, a!)).toBeVisible()
    await expect(paneOf(web, c!)).toBeVisible()
    await expect(visiblePanes(web)).toHaveCount(2)
    await expectKeysIn(web, a!, 'kw')
    expect(groupOfTab(await groupsOf(page), c!)?.id, 'the split sits inside the group').toBe(gid)
    expect(groupOfTab(await groupsOf(page), b!)?.id).toBe(gid)
    await live(page, web, a!, 'sa')
    await waitPaneText(paneOf(web, c!), 'pc-2')
    await live(page, web, c!, 'sc')
    // The desktop watches a member of a new two-member group; the browser splits it.
    const g2 = await stackOf(page, [e!, d!])
    await pickMember(page, g2, d!)
    await focusPane(page, d!)
    expect((await place(web, f!, d!, 'down')).ok).toBe(true)
    await expect(paneOf(page, d!)).toBeVisible()
    await expect(paneOf(page, f!)).toBeVisible()
    await expect(visiblePanes(page)).toHaveCount(2)
    await expectKeysIn(page, d!, 'kd')
    expect(groupOfTab(await groupsOf(page), f!)?.id).toBe(g2)
  } finally {
    await w!.close()
  }
})
