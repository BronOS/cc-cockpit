// QA: tab groups with a second actor (a browser view), guests, a server with browsers only, and a restart.
// The owner's screen is watched while the other actor acts: its keys never move because of another view.
import type { Page } from '@playwright/test'
import { expect, launchCockpit, test } from './fixtures'
import {
  domFocusInTerminal, groupTab, groupsOf, invoke, leaves, newTaggedShell, openMembers,
  paneOf, place, plainTab, roomyDesktop, tabsOf, typeInPane, waitPaneText
} from './split-fixtures'
import { expectKeysIn, expectKeysOff, follows, joinBrowser, members, order, pickMember, shells, stack, stackOf } from './qa-tab-groups-fixtures'
import { inviteGuest, rawSocket, redeemOk } from './guest-fixtures'
import { expectMainAlive, launchServer } from './server-fixtures'
import { enableWebAccess, openBrowser, openProjectInBrowser, type WebBrowser } from './web-fixtures'

const anyDialog = (page: Page) => page.getByRole('dialog').or(page.getByRole('alertdialog'))
const one = async (c: Parameters<typeof follows>[0]) => Object.values(await follows(c))[0]!

test('each view shows its own member; a close, an Ungroup all and a two-member Ungroup elsewhere never give the owner’s keys away', async ({ cockpit }) => {
  test.setTimeout(150_000)
  const { page } = cockpit
  const [a, b, c, d] = await shells(cockpit, ['pa', 'pb', 'pc', 'pd'])
  const gid = await stackOf(page, [a!, b!, c!, d!])
  const { browser, web } = await joinBrowser(cockpit)
  try {
    await expect.poll(async () => (await groupsOf(web)).groups.length).toBe(1)
    await pickMember(page, gid, b!)
    await pickMember(web, gid, c!)
    await waitPaneText(paneOf(web, c!), 'pc-2')
    // Each types into its own.
    await expectKeysIn(page, b!, 'deskb')
    await typeInPane(web, paneOf(web, c!), 'echo webc-$((1+1))')
    await waitPaneText(paneOf(web, c!), 'webc-2')
    await expect(groupTab(page, gid)).toHaveAttribute('data-tab-id', b!)
    await expect(groupTab(web, gid)).toHaveAttribute('data-tab-id', c!)
    // Positive control: the desktop has the keys now.
    await paneOf(page, b!).locator('.xterm').click()
    expect(await domFocusInTerminal(page)).toBe(true)
    // The browser closes the member the desktop is typing in, from its ▾ row ✕.
    await openMembers(web, gid)
    await web.locator(`[role=menu][data-member-list="${gid}"] [aria-label^="Close "]:not([role=menuitem]):not(:has-text("Close all"))`).nth(1).click()
    await expect.poll(async () => (await order(page)).includes(b!)).toBe(false)
    await expect(groupTab(page, gid)).toHaveAttribute('data-tab-id', c!)
    await expectKeysOff(page, 'stray1', [c!])
    await expect(groupTab(web, gid)).toHaveAttribute('data-tab-id', c!)
    // A click gives the keys back.
    await paneOf(page, c!).locator('.xterm').click()
    await expectKeysIn(page, c!, 'clickc')
    // The browser Ungroups the member the desktop shows (c): the stack stays, successor d, keys off.
    await (await openMembers(web, gid)).getByRole('menuitem', { name: /^Ungroup (?!all)/ }).click()
    await expect.poll(async () => (await members(page, a!)).includes(c!)).toBe(false)
    await expect(groupTab(page, gid)).toHaveAttribute('data-tab-id', d!)
    await expectKeysOff(page, 'stray2', [c!, d!])
    // Two members left [a, d]; the desktop shows d; the browser Ungroups all: d stays shown, keys off.
    await paneOf(page, d!).locator('.xterm').click()
    expect(await domFocusInTerminal(page)).toBe(true)
    await (await openMembers(web, gid)).getByRole('menuitem', { name: 'Ungroup all' }).click()
    await expect.poll(async () => (await groupsOf(page)).groups.length).toBe(0)
    await expect(paneOf(page, d!)).toBeVisible()
    await expectKeysOff(page, 'stray3', [a!, d!])
    // Two-member group; the browser ungroups the one the desktop shows: it stays shown, keys off.
    const g2 = await stackOf(page, [a!, d!])
    await pickMember(page, g2, a!)
    await paneOf(page, a!).locator('.xterm').click()
    await invoke(web, 'groups.remove', { tabId: a })
    await expect.poll(async () => (await groupsOf(page)).groups.length).toBe(0)
    await expect(paneOf(page, a!)).toBeVisible()
    await expectKeysOff(page, 'stray4', [a!, d!])
  } finally {
    await browser.close()
  }
})

test('the browser watching: the owner’s close and dock of the browser’s shown member give it the successor, joined, keys off; an untyped exit too; the owner’s Split ▸ leaves it where it is', async ({ cockpit }) => {
  test.setTimeout(150_000)
  const { page } = cockpit
  await roomyDesktop(cockpit)
  const [a, b, c, d, e, f] = await shells(cockpit, ['pa', 'pb', 'pc', 'pd', 'pe', 'pf'])
  const gid = await stackOf(page, [a!, b!, c!, d!, e!, f!])
  const { browser, web } = await joinBrowser(cockpit)
  try {
    await expect.poll(async () => (await groupsOf(web)).groups.length).toBe(1)
    await pickMember(web, gid, b!)
    await expect.poll(async () => (await one(cockpit)).selected).toBe(b)
    let followed = (await one(cockpit)).followed
    expect(followed).toContain(b)
    expect(followed).not.toContain(c)
    expect(followed).not.toContain(d)
    const step = async (gone: string, next: string, tag: string, act: () => Promise<unknown>) => {
      await paneOf(web, gone).locator('.xterm').click()
      expect(await domFocusInTerminal(web)).toBe(true)
      await act()
      await expect(groupTab(web, gid)).toHaveAttribute('data-tab-id', next)
      await waitPaneText(paneOf(web, next), `${tag}-2`)
      await expect.poll(async () => (await one(cockpit)).followed).toContain(next)
      await expectKeysOff(web, `s${tag}`, [next])
      // Live, not a stale picture: what the owner makes it print arrives.
      await invoke(page, 'tabs.input', { tabId: next, data: `echo live${tag}-$((2+3))\r` })
      await waitPaneText(paneOf(web, next), `live${tag}-5`)
    }
    await step(b!, c!, 'pc', () => invoke(page, 'tabs.close', { tabId: b }))
    await step(c!, d!, 'pd', () => invoke(page, 'tabs.dock', { tabId: c, dock: 'panel' }))
    // The owner's Split ▸ on d keeps d in the group, as a split member: the browser keeps d and its keys.
    const loose = await newTaggedShell(cockpit, 'px')
    await expect(web.locator(`.tab[data-tab-id="${loose.id}"]`)).toHaveCount(1)
    await paneOf(web, d!).locator('.xterm').click()
    expect((await place(page, loose.id, d!, 'right')).ok).toBe(true)
    await expect(paneOf(web, loose.id)).toBeVisible()
    await expectKeysIn(web, d!, 'kept')
    await expect.poll(async () => (await one(cockpit)).followed).toEqual(expect.arrayContaining([d, loose.id]))
    await pickMember(web, gid, e!)
    await step(e!, f!, 'pf', () => invoke(page, 'tabs.input', { tabId: e, data: 'exit\r' }))
    followed = (await one(cockpit)).followed
    expect(followed).toContain(f)
  } finally {
    await browser.close()
  }
})

test('a browser reload: groups come back, each on its first member (no selection survives a reload, plain tabs neither)', async ({ cockpit }) => {
  const { page } = cockpit
  const [a, b, c] = await shells(cockpit, ['pa', 'pb', 'pc'])
  const gid = await stackOf(page, [a!, b!, c!])
  const { browser, web } = await joinBrowser(cockpit)
  try {
    await expect.poll(async () => (await groupsOf(web)).groups.length).toBe(1)
    await pickMember(web, gid, b!)
    await web.reload()
    await web.locator('.tabs-pane').waitFor()
    await expect(groupTab(web, gid)).toHaveAttribute('data-tab-id', a!)
    await waitPaneText(paneOf(web, a!), 'pa-2')
    await pickMember(web, gid, c!)
    await waitPaneText(paneOf(web, c!), 'pc-2')
  } finally {
    await browser.close()
  }
})

test('guests: both roles switch members for themselves and see no group items; groups.* are refused; ✕ rules', async ({ cockpit }) => {
  test.setTimeout(150_000)
  const { page } = cockpit
  await roomyDesktop(cockpit)
  const [a, b, c, d, e] = await shells(cockpit, ['pa', 'pb', 'pc', 'pd', 'pe'])
  const gid = await stackOf(page, [a!, b!, c!])
  expect((await place(page, e!, d!, 'right')).ok).toBe(true)
  await pickMember(page, gid, a!)
  const web = await enableWebAccess(cockpit)
  for (const role of ['read', 'write'] as const) {
    let guest: WebBrowser | undefined
    try {
      const inv = await inviteGuest(cockpit, { name: role === 'read' ? 'Rita' : 'Wes', role })
      guest = await openBrowser(inv.link)
      const gp = guest.page
      await gp.locator('.tabs-pane').waitFor({ timeout: 20_000 })
      await expect(groupTab(gp)).toHaveCount(2)
      await pickMember(gp, gid, b!)
      await waitPaneText(paneOf(gp, b!), 'pb-2')
      await expect(groupTab(page, gid), `${role}: the owner’s shown member`).toHaveAttribute('data-tab-id', a!)
      const list = await openMembers(gp, gid)
      const items = await list.locator('[data-group-item]').count()
      const text = await list.innerText()
      expect(text).not.toMatch(/Ungroup|Rename|Equalize|Close all/)
      expect(items).toBe(0)
      const rowX = await list.locator('[aria-label^="Close "]:not([role=menuitem])').count()
      expect(rowX, `${role}: row ✕`).toBe(role === 'read' ? 0 : 3)
      await gp.keyboard.press('Escape')
      await expect(groupTab(gp, gid).getByRole('button', { name: /^Close/ }), `${role}: no group ✕`).toHaveCount(0)
      await groupTab(gp, gid).getByRole('tab').click({ button: 'right' })
      const menu = gp.getByRole('menu', { name: 'Tab' })
      if (await menu.isVisible()) {
        const menuText = await menu.innerText()
        expect(menuText).not.toMatch(/Ungroup|Group ▸|Rename group|Rename split|Equalize|Close all/)
        await gp.keyboard.press('Escape')
      }
      const s = await rawSocket(await redeemOk(web.origin, (await inviteGuest(cockpit, { name: `raw-${role}`, role })).token))
      await s.next((f) => f.t === 'ready')
      const probe = async (id: number, channel: string, payload: unknown) => {
        s.ws.send(JSON.stringify({ t: 'invoke', id, ch: channel, p: payload }))
        const r = await s.next((f) => f.id === id)
        return JSON.stringify({ ...r, id: 0 })
      }
      let n = 1
      const before = await groupsOf(page)
      for (const [ch, p] of [
        ['groups.stack', { tabId: d, into: gid }], ['groups.remove', { tabId: a }], ['groups.dissolve', { groupId: gid }],
        ['groups.rename', { groupId: gid, name: 'pwn' }], ['tabs.reorder', { tabId: a, toIndex: 3, block: true }]
      ] as const) {
        expect(await probe(n++, ch, p), `${role} ${ch}`).toContain('"err":"refused"')
      }
      expect(await groupsOf(page)).toEqual(before)
      s.close()
    } finally {
      await guest?.close()
    }
  }
})

test('a guest who is shown part of a group sees only that: count, label, words and the ! never leak the rest', async ({ cockpit }) => {
  test.setTimeout(120_000)
  const { page } = cockpit
  const [a, b] = await shells(cockpit, ['pa', 'pb'])
  await cockpit.newTab('claude')
  await expect.poll(async () => (await order(page)).length).toBe(3)
  const secret = (await order(page))[2]!
  await waitPaneText(paneOf(page, secret), 'hook SessionStart')
  await invoke(page, 'tabs.rename', { tabId: secret, name: 'SECRETNAME' })
  const gid = await stackOf(page, [secret, a!, b!])
  await pickMember(page, gid, secret)
  await typeInPane(page, paneOf(page, secret), '/later 6000 /permission')
  await pickMember(page, gid, a!)
  await enableWebAccess(cockpit)
  const inv = await inviteGuest(cockpit, { name: 'Pat', role: 'read', scope: [a!, b!] })
  const guest = await openBrowser(inv.link)
  try {
    const gp = guest.page
    const frames: string[] = []
    gp.on('websocket', (ws) => ws.on('framereceived', (f) => frames.push(String(f.payload))))
    await gp.reload()
    await gp.locator('.tabs-pane').waitFor({ timeout: 20_000 })
    await expect(gp.locator(`[data-group-caret="${gid}"]`)).toContainText('▾ 2')
    // Positive control: the owner gets the ! for the hidden permission.
    await expect(page.locator(`[data-group-caret="${gid}"] [data-group-alert]`)).toBeVisible({ timeout: 15_000 })
    await gp.waitForTimeout(1000)
    await expect(gp.locator('[data-group-alert]')).toHaveCount(0)
    await openMembers(gp, gid)
    const html = await gp.content()
    expect(html).not.toContain('SECRETNAME')
    expect(html).not.toContain(secret)
    expect(frames.length).toBeGreaterThan(0)
    expect(frames.filter((f) => f.includes('SECRETNAME') || f.includes(secret))).toEqual([])
    await gp.keyboard.press('Escape')
    // One visible member left: a plain tab.
    await invoke(page, 'groups.remove', { tabId: b })
    await expect(groupTab(gp)).toHaveCount(0)
    await expect(gp.getByRole('tab')).toHaveCount(2)
  } finally {
    await guest.close()
  }
})

test('groups, kind, name and order come back after a quit; each shows its first member but the selected one; splits stay splits', async () => {
  test.setTimeout(150_000)
  const first = await launchCockpit()
  const { root } = first.cockpit
  let before: Awaited<ReturnType<typeof groupsOf>>
  let ids: string[]
  try {
    const c = first.cockpit
    await roomyDesktop(c)
    ids = await shells(c, ['pa', 'pb', 'pc', 'pd', 'pe', 'pf', 'pg'])
    const [a, b, cc, d, e, f, g] = ids
    const g1 = await stackOf(c.page, [a!, b!, cc!])
    const g2 = await stackOf(c.page, [d!, e!])
    expect((await place(c.page, g!, f!, 'down')).ok).toBe(true)
    await invoke(c.page, 'groups.rename', { groupId: g1, name: 'Crew' })
    await pickMember(c.page, g1, b!)
    await pickMember(c.page, g2, e!)
    before = await groupsOf(c.page)
    await c.page.waitForTimeout(1500)
  } finally {
    await first.close({ keepFiles: true })
  }
  const second = await launchCockpit({ root, folderArg: false })
  try {
    const c = second.cockpit
    await roomyDesktop(c)
    await expect(c.page.getByRole('tab')).toHaveCount(3)
    const after = await groupsOf(c.page)
    const live = await tabsOf(c.page)
    expect(after.groups.map((g) => [g.kind ?? 'split', g.name ?? null, leaves(g.root).length])).toEqual(
      before!.groups.map((g) => [g.kind ?? 'split', g.name ?? null, leaves(g.root).length])
    )
    expect(live).toHaveLength(7)
    const stacks = after.groups.filter((g) => g.kind === 'stack')
    const crew = stacks.find((g) => g.name === 'Crew')!
    const other = stacks.find((g) => g.name !== 'Crew')!
    // The shown member is not saved. (No tab's selection comes back after a restart, on the base build neither,
    // so every group shows its first member.)
    for (const g of [crew, other]) await expect(groupTab(c.page, g.id)).toHaveAttribute('data-tab-id', leaves(g.root)[0]!)
  } finally {
    await second.close()
  }
})

test('server mode: group, switch, Ungroup and Close all from a browser; the server stays up; a restart keeps the group', async () => {
  test.setTimeout(150_000)
  const server = await launchServer()
  let browser: WebBrowser | undefined
  const { root } = server.cockpit
  const port = server.port
  try {
    browser = await openBrowser(server.origin)
    await browser.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1600, 900))
    await openProjectInBrowser(browser, server.origin, server.projectId)
    const p = browser.page
    const ids: string[] = []
    for (let i = 0; i < 5; i++) {
      await p.getByRole('button', { name: 'New tab' }).click()
      await p.getByRole('menuitem', { name: 'Shell' }).click()
      await expect.poll(async () => (await tabsOf(p)).length).toBe(i + 1)
      ids.push((await tabsOf(p))[i]!.id)
      await waitPaneText(paneOf(p, ids[i]!), 'FAKE-SHELL ready')
    }
    const [a, , c, d, e] = ids
    await plainTab(p, a!).click({ button: 'right' })
    await p.getByRole('menu', { name: 'Tab' }).getByRole('menuitem', { name: /^Group/ }).click()
    await p.getByRole('menu', { name: 'Group' }).getByRole('menuitem').first().click()
    await expect.poll(async () => (await groupsOf(p)).groups.length).toBe(1)
    const gid = (await groupsOf(p)).groups[0]!.id
    for (const id of [c!]) expect(await stack(p, { tabId: id, into: gid })).toMatchObject({ ok: true })
    await pickMember(p, gid, c!)
    await typeInPane(p, paneOf(p, c!), 'echo srv-$((1+1))')
    await waitPaneText(paneOf(p, c!), 'srv-2')
    await (await openMembers(p, gid)).getByRole('menuitem', { name: /^Ungroup (?!all)/ }).click()
    await expect.poll(async () => (await groupsOf(p)).groups[0]!.root && leaves((await groupsOf(p)).groups[0]!.root).length).toBe(2)
    const g2 = await stackOf(p, [d!, e!])
    await (await openMembers(p, g2)).getByRole('menuitem', { name: /^Close all/ }).click()
    await anyDialog(p).getByRole('button', { name: 'Close 2 tabs' }).click()
    await expect.poll(async () => (await tabsOf(p)).length).toBe(3)
    await expectMainAlive(server)
    await p.waitForTimeout(1500)
  } finally {
    await browser?.close()
    await server.close({ keepFiles: true })
  }
  const again = await launchServer({ root, port })
  let b2: WebBrowser | undefined
  try {
    b2 = await openBrowser(again.origin)
    await openProjectInBrowser(b2, again.origin, again.projectId)
    await expect(groupTab(b2.page)).toHaveCount(1)
    expect((await groupsOf(b2.page)).groups.map((g) => [g.kind, leaves(g.root).length])).toEqual([['stack', 2]])
    await expectMainAlive(again)
  } finally {
    await b2?.close()
    await again.close()
  }
})

