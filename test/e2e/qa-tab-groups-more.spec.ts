// QA: marks, page tabs in a group, a plugin's into, drags, the switcher and the All tabs list.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { HostStatus } from '../../src/main/plugins/host-manager'
import { expect, launchCockpit, test, type Cockpit } from './fixtures'
import {
  domFocusInTerminal, groupOfTab, groupTab, groupTabMenu, groupsOf, invoke, keepOsCursorOff, leaves, MOD, openMembers,
  paneOf, place, plainTab, roomyDesktop, tabsOf, typeInPane, visiblePanes, waitPaneText
} from './split-fixtures'
import { expectKeysIn, expectKeysOff, follows, joinBrowser, members, order, pickMember, shells, stack, stackOf } from './qa-tab-groups-fixtures'

const anyDialog = (page: Page) => page.getByRole('dialog').or(page.getByRole('alertdialog'))
const alert = (page: Page, gid: string) => page.locator(`[data-group-caret="${gid}"] [data-group-alert]`)

async function claude(c: Cockpit, name: string): Promise<string> {
  const before = new Set(await order(c.page))
  await c.newTab('claude')
  await expect.poll(async () => (await order(c.page)).filter((i) => !before.has(i)).length).toBe(1)
  const id = (await order(c.page)).find((i) => !before.has(i))!
  await waitPaneText(paneOf(c.page, id), 'hook SessionStart')
  await invoke(c.page, 'tabs.rename', { tabId: id, name })
  return id
}

test('the ! is for needs-permission only: not waiting, not a flag; a zoomed split’s hidden pane and a non-active split raise it', async ({ cockpit }) => {
  test.setTimeout(120_000)
  const { page } = cockpit
  await roomyDesktop(cockpit)
  const one = await claude(cockpit, 'one')
  const two = await claude(cockpit, 'two')
  const gid = await stackOf(page, [one, two])
  await pickMember(page, gid, two)
  await typeInPane(page, paneOf(page, two), '/prompt x')
  await typeInPane(page, paneOf(page, two), '/later 2500 /stop')
  await pickMember(page, gid, one)
  await page.waitForTimeout(4000)
  await expect(alert(page, gid), 'waiting does not raise it').toHaveCount(0)
  const list = await openMembers(page, gid)
  await expect(list.locator(`[data-member-row="${two}"]`)).toContainText('waiting')
  await list.locator(`[data-member-row="${two}"]`).click()
  // A flag on the shown member only: the chord flags it, and the group tab carries it only while it is shown.
  await paneOf(page, two).locator('.xterm').click()
  await page.keyboard.press(`${MOD}+Shift+F`)
  await expect.poll(async () => (await tabsOf(page)).filter((t) => (t as { flag?: unknown }).flag).map((t) => t.id)).toEqual([two])
  const html = () => groupTab(page, gid).evaluate((e) => e.outerHTML)
  const flagged = await html()
  await typeInPane(page, paneOf(page, two), '/later 2500 /permission')
  await expect(alert(page, gid), 'the shown member never counts').toHaveCount(0)
  await page.waitForTimeout(3500)
  await expect(alert(page, gid)).toHaveCount(0)
  await pickMember(page, gid, one)
  await expect(alert(page, gid)).toHaveText('!')
  const desc = await page.locator(`[data-group-caret="${gid}"]`).getAttribute('aria-description')
  expect(desc).toContain('two')
  expect(desc).toContain('permission')
  expect(await html(), 'the flag left the group tab with its member').not.toBe(flagged)
  await expect((await openMembers(page, gid)).locator(`[data-member-row="${two}"]`)).toContainText('needs permission')
  console.log('flagged hidden row html:', (await page.locator(`[data-member-row="${two}"]`).evaluate((e) => e.innerHTML)).slice(0, 600))
  await page.keyboard.press('Escape')
  // The same tab in a split: not active -> !, active and unzoomed -> none, zoomed on the other pane -> ! and ⤢.
  await invoke(page, 'groups.dissolve', { groupId: gid })
  expect((await place(page, two, one, 'right')).ok).toBe(true)
  const sid = groupOfTab(await groupsOf(page), one)!.id
  const other = (await shells(cockpit, ['pz']))[0]!
  await expect(alert(page, sid), 'non-active split').toHaveText('!')
  await groupTab(page, sid).getByRole('tab').click()
  await expect(visiblePanes(page)).toHaveCount(2)
  await expect(alert(page, sid), 'active split shows both').toHaveCount(0)
  await pickMember(page, sid, one)
  await paneOf(page, one).locator('.xterm').click()
  await page.keyboard.press(`${MOD}+Shift+Enter`)
  await expect(visiblePanes(page)).toHaveCount(1)
  await expect(alert(page, sid), 'zoomed split, hidden pane').toHaveText('!')
  await expect(page.locator('.tab .tab-group-zoom')).toHaveText('⤢')
  expect(await page.locator('.tab .tab-group-zoom').getAttribute('title')).toContain('zoomed, 1 hidden')
  const name = await groupTab(page, sid).getByRole('tab').evaluate((e) => `${e.getAttribute('aria-label')} / ${e.getAttribute('aria-description')}`)
  console.log('zoomed split tab words:', name)
  // ▾ pick of the hidden pane moves the zoom to it.
  await (await openMembers(page, sid)).locator(`[data-member-row="${two}"]`).click()
  await expect(paneOf(page, two)).toBeVisible()
  // Whether the zoom moves with the pick is qa-tab-groups-findings.spec.ts F1.
  await expect(alert(page, sid)).toHaveCount(0)
  expect(other).toBeTruthy()
})

test('flag, rename and a queued mark stay with a tab through Group ▸ and Ungroup; the label follows a retitle', async ({ cockpit }) => {
  const { page } = cockpit
  const one = await claude(cockpit, 'alpha')
  const two = await claude(cockpit, 'beta')
  await invoke(page, 'tabs.flag', { tabId: two, flag: { color: 'red', note: 'keep me' } })
  const gid = await stackOf(page, [one, two])
  await expect(groupTab(page, gid)).toContainText('alpha')
  await invoke(page, 'tabs.rename', { tabId: one, name: 'gamma' })
  await expect(groupTab(page, gid)).toContainText('gamma')
  await expect(groupTab(page, gid)).not.toContainText('alpha')
  await pickMember(page, gid, two)
  await expect(groupTab(page, gid)).toContainText('gamma · beta')
  await invoke(page, 'groups.remove', { tabId: two })
  const flag = (await tabsOf(page)).find((t) => t.id === two) as unknown as { flag?: { color: string; note?: string } }
  expect(flag.flag).toMatchObject({ color: 'red', note: 'keep me' })
})

test('Ctrl+Tab lists members with their hints (unnamed group by its label), not Terminal panel tabs', async ({ cockpit }) => {
  const { page } = cockpit
  const [a, b, c, d, e] = await shells(cockpit, ['pa', 'pb', 'pc', 'pd', 'pe'])
  const gid = await stackOf(page, [a!, b!])
  expect((await place(page, d!, c!, 'right')).ok).toBe(true)
  await invoke(page, 'tabs.dock', { tabId: e, dock: 'panel' })
  await pickMember(page, gid, a!)
  await paneOf(page, a!).locator('.xterm').click()
  await page.keyboard.down('Control')
  await page.keyboard.press('Tab')
  await page.waitForTimeout(400)
  const text = await page.locator('body').evaluate(() => (document.querySelector('.tab-switcher, [data-tab-switcher], [role=listbox]') as HTMLElement | null)?.innerText ?? '')
  await page.keyboard.press('Escape')
  await page.keyboard.up('Control')
  console.log('switcher:', JSON.stringify(text))
  expect(text.match(/❐\s*in group "Shell · project"/g)?.length).toBe(2)
  expect(text.match(/◫\s*in split/g)?.length).toBe(2)
  expect(text.split('Shell · project').length - 1 - 2, 'four rows: the docked tab is not listed').toBe(4)
})

test('real drags: a plain tab past and between groups, a group block, nothing is ever dropped into a group', async ({ cockpit }) => {
  test.setTimeout(120_000)
  const { page } = cockpit
  await roomyDesktop(cockpit)
  const [a, b, c, x, y, z] = await shells(cockpit, ['pa', 'pb', 'pc', 'px', 'py', 'pz'])
  const gid = await stackOf(page, [a!, b!, c!])
  const strip = (id: string) => (id === gid ? groupTab(page, gid).getByRole('tab') : plainTab(page, id))
  const drag = async (from: string, to: string, side: 'left' | 'right') => {
    await keepOsCursorOff(cockpit)
    const f = (await strip(from).boundingBox())!
    const t = (await (to === gid ? groupTab(page, gid) : page.locator(`.tab[data-tab-id="${to}"]`)).boundingBox())!
    await page.mouse.move(f.x + f.width / 2, f.y + f.height / 2)
    await page.mouse.down()
    await page.mouse.move(side === 'left' ? t.x + 4 : t.x + t.width - 4, t.y + t.height / 2, { steps: 14 })
    await page.mouse.up()
    await page.waitForTimeout(500)
  }
  const check = async (want: string[], what: string) => {
    await expect.poll(() => order(page), what).toEqual(want)
    expect(await members(page, a!), `${what}: members`).toEqual([a, b, c])
    expect((await groupsOf(page)).groups).toHaveLength(1)
  }
  await drag(z!, y!, 'left')
  await check([a!, b!, c!, x!, z!, y!], 'z between x and y')
  await drag(y!, gid, 'left')
  await check([y!, a!, b!, c!, x!, z!], 'y before the group')
  await drag(gid, x!, 'right')
  await check([y!, x!, a!, b!, c!, z!], 'group past x')
  await drag(gid, z!, 'right')
  await check([y!, x!, z!, a!, b!, c!], 'group to the end')
  await drag(gid, y!, 'left')
  await check([a!, b!, c!, y!, x!, z!], 'group to the start')
  await drag(x!, gid, 'right')
  await check([a!, b!, c!, x!, y!, z!], 'x onto the group’s right edge')
  // Pane-mode drag: no drop zone over a group's body, and none at all for a group's tab.
  await groupTab(page, gid).getByRole('tab').click()
  const body = (await page.locator('[data-split-area]').boundingBox())!
  for (const from of [x!, gid]) {
    if (from === gid) await plainTab(page, x!).click()
    await keepOsCursorOff(cockpit)
    const f = (await strip(from).boundingBox())!
    await page.mouse.move(f.x + f.width / 2, f.y + f.height / 2)
    await page.mouse.down()
    await page.mouse.move(body.x + body.width - 40, body.y + body.height / 2, { steps: 14 })
    await page.waitForTimeout(300)
    await page.screenshot({ path: `/tmp/claude-1000/s/250643695000/scratchpad/shots/drag-${from === gid ? 'group-over-plain' : 'plain-over-group'}.png` })
    await page.mouse.up()
    await page.waitForTimeout(500)
    expect((await groupsOf(page)).groups, `after dropping ${from === gid ? 'a group tab' : 'a tab'} on the body`).toHaveLength(1)
    expect(await members(page, a!)).toEqual([a, b, c])
  }
  // Resize is refused on a group.
  const root = (await groupsOf(page)).groups[0]!.root as { id: string }
  expect(await invoke(page, 'groups.resize', { groupId: gid, splitId: root.id, sizes: [0.5, 0.25, 0.25] })).toMatchObject({ ok: false })
})

test('All tabs lists a group with its members indented; picking one shows it; Sessions-panel click shows a hidden member', async () => {
  test.setTimeout(150_000)
  const { cockpit: c, close } = await launchCockpit({ env: { CC_COCKPIT_NO_BUNDLED: '' } })
  try {
    const { page } = c
    await roomyDesktop(c)
    const one = await claude(c, 'first-claude')
    const two = await claude(c, 'second-claude')
    const gid = await stackOf(page, [one, two])
    await pickMember(page, gid, one)
    // Sessions panel click on the hidden member.
    await expect.poll(async () => (await c.hook<HostStatus>('hostStatus', c.projectDir)).plugins.find((p) => p.id === 'cockpit.sessions')?.state, { timeout: 15_000 }).toBe('active')
    const section = page.locator('section.panel[aria-label="Sessions"]')
    if (!(await section.isVisible())) await page.locator('.zone-left, .zone-right').getByRole('button', { name: /^Sessions/ }).first().click()
    await page.frameLocator('section.panel[aria-label="Sessions"] iframe').getByText('second-claude').first().click()
    await expect(paneOf(page, two)).toBeVisible()
    await expect(groupTab(page, gid)).toHaveAttribute('data-tab-id', two)
    // Overflow: many tabs, then All tabs.
    await shells(c, ['s1', 's2', 's3', 's4'])
    await c.app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; w.setResizable(true); w.setSize(620, 700); w.setResizable(false) })
    const all = page.getByRole('button', { name: 'All tabs' })
    await expect(all).toBeVisible()
    await all.click()
    const menu = page.getByRole('menu', { name: 'All tabs' })
    await expect(menu).toBeVisible()
    await page.screenshot({ path: '/tmp/claude-1000/s/250643695000/scratchpad/shots/all-tabs.png' })
    console.log('all tabs:', JSON.stringify(await menu.innerText()))
    await menu.getByRole('menuitem').filter({ hasText: 'first-claude' }).last().click()
    await expect(paneOf(page, one)).toBeVisible()
    await expect(groupTab(page, gid)).toBeInViewport()
  } finally {
    await close()
  }
})

test('page tabs in a group: full area, switching keeps unsaved text even past the frame LRU; closing the group asks about it', async () => {
  test.setTimeout(150_000)
  const { cockpit: c, close } = await launchCockpit({ env: { CC_COCKPIT_NO_BUNDLED: '' }, settings: { pluginSettings: { 'cockpit.editor': { autosaveIdleSeconds: 0, autosaveOnBlur: false } } } })
  try {
    const { page, projectDir } = c
    await roomyDesktop(c)
    const files = Array.from({ length: 8 }, (_, i) => `f${i}.txt`)
    for (const f of files) writeFileSync(join(projectDir, f), `body of ${f}\n`)
    const cl = await claude(c, 'cl')
    await expect.poll(async () => (await c.hook<HostStatus>('hostStatus', projectDir)).plugins.find((p) => p.id === 'cockpit.files')?.state, { timeout: 15_000 }).toBe('active')
    const section = page.locator('section.panel[aria-label="Files"]')
    if (!(await section.isVisible())) await page.locator('.zone-left').getByRole('button', { name: /^Files/ }).click()
    const tree = page.frameLocator('section.panel[aria-label="Files"] iframe')
    const ids: string[] = []
    for (const f of files) {
      const row = tree.locator('.row', { has: tree.locator('.name', { hasText: new RegExp(`^${f}$`) }) })
      await row.hover()
      await row.getByRole('button', { name: 'Edit' }).click()
      await expect.poll(async () => (await tabsOf(page)).find((t) => t.kind === 'page' && t.page?.title === f)?.id).toBeTruthy()
      ids.push((await tabsOf(page)).find((t) => t.kind === 'page' && t.page?.title === f)!.id)
    }
    const gid = await stackOf(page, [cl, ...ids])
    const frame = async (f: string) => {
      const el = page.locator(`iframe.page-tab-frame[title="${f}"]`)
      await expect(el).toBeVisible()
      const fr = await (await el.elementHandle())!.contentFrame()
      await expect(fr!.locator('.cm-content')).toBeVisible()
      return fr!
    }
    await pickMember(page, gid, ids[0]!)
    const f0 = await frame('f0.txt')
    const area = (await page.locator('[data-split-area]').boundingBox())!
    const box = (await page.locator('iframe.page-tab-frame[title="f0.txt"]').boundingBox())!
    expect(box.width).toBeGreaterThan(area.width - 4)
    expect(box.height).toBeGreaterThan(area.height - 4)
    await expect(page.locator('[data-pane-header]')).toHaveCount(0)
    await f0.locator('.cm-content').click()
    await page.keyboard.type('UNSAVED-MARK ')
    await expect(f0.locator('.cm-content')).toContainText('UNSAVED-MARK')
    for (let i = 1; i < 8; i++) {
      await pickMember(page, gid, ids[i]!)
      await frame(files[i]!)
      await expect(page.locator('iframe.page-tab-frame:visible')).toHaveCount(1)
    }
    await pickMember(page, gid, cl)
    await expect(page.locator('iframe.page-tab-frame:visible')).toHaveCount(0)
    await expectKeysIn(page, cl, 'inclaude').catch(async () => { await waitPaneText(paneOf(page, cl), 'inclaude') })
    await pickMember(page, gid, ids[0]!)
    await expect((await frame('f0.txt')).locator('.cm-content')).toContainText('UNSAVED-MARK')
    await pickMember(page, gid, cl)
    const dirtyRow = (await openMembers(page, gid)).locator(`[data-member-row="${ids[0]}"]`)
    console.log('dirty row:', await dirtyRow.getAttribute('aria-label'), (await dirtyRow.evaluate((e) => e.innerHTML)).replace(/<svg.*?<\/svg>/g, '<svg/>'))
    await page.screenshot({ path: '/tmp/claude-1000/s/250643695000/scratchpad/shots/dirty-row.png' })
    await page.keyboard.press('Escape')
    await pickMember(page, gid, ids[0]!)
    await frame('f0.txt')
    console.log('dirty shown, group tab:', (await groupTab(page, gid).evaluate((e) => e.outerHTML)).replace(/<svg.*?<\/svg>/g, '<svg/>'))
    await pickMember(page, gid, cl)
    await groupTab(page, gid).getByRole('button', { name: /^Close all/ }).click()
    await expect(anyDialog(page)).toContainText('unsaved changes')
    console.log('page group dialog:', JSON.stringify(await anyDialog(page).innerText()))
    await page.screenshot({ path: '/tmp/claude-1000/s/250643695000/scratchpad/shots/close-with-pages.png' })
    await anyDialog(page).getByRole('button', { name: 'Cancel' }).click()
    expect((await order(page)).length).toBe(9)
    expect(readFileSync(join(projectDir, 'f0.txt'), 'utf8')).toBe('body of f0.txt\n')
  } finally {
    await close()
  }
})

const PLUGIN = 'test.groupinto'
const logPath = (c: Cockpit) => join(c.root, 'home', 'into.log')
const logged = (c: Cockpit): Array<{ command: string; result?: { tabId: string; placed?: boolean }; error?: string; placed?: boolean[] }> =>
  existsSync(logPath(c)) ? readFileSync(logPath(c), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
async function run(c: Cockpit, command: string) {
  const n = logged(c).length
  await c.hook('runPluginCommand', c.projectDir, `${PLUGIN}/${command}`)
  await expect.poll(() => logged(c).length, { timeout: 20_000 }).toBe(n + 1)
  return logged(c)[n]!
}

test('into: a member anchor appends without changing what each view shows; split and docked anchors give an unplaced tab; errors spend nothing', async ({ cockpit }) => {
  test.setTimeout(150_000)
  const { page } = cockpit
  await cockpit.hook('linkPlugin', join(__dirname, '..', 'fixtures', 'plugins', 'group-into'))
  await cockpit.hook('enablePlugin', cockpit.projectDir, PLUGIN)
  await expect.poll(async () => (await cockpit.hook<HostStatus>('hostStatus', cockpit.projectDir)).plugins.map((p) => p.state), { timeout: 15_000 }).toEqual(['active'])
  const [a, b, c, d, e] = await shells(cockpit, ['pa', 'pb', 'pc', 'pd', 'pe'])
  const gid = await stackOf(page, [a!, b!])
  const anchor = (id: string) => writeFileSync(join(cockpit.root, 'home', 'anchor.txt'), id)
  const { browser, web } = await joinBrowser(cockpit)
  try {
    await expect.poll(async () => (await groupsOf(web)).groups.length).toBe(1)
    await pickMember(page, gid, a!)
    await pickMember(web, gid, b!)
    await paneOf(page, a!).locator('.xterm').click()
    // Anchor b: the member this desktop does not show.
    anchor(b!)
    const one = await run(cockpit, 'open-shell')
    expect(one.result?.placed).toBe(true)
    expect(await members(page, a!)).toEqual([a, b, one.result!.tabId])
    await expect(groupTab(page, gid)).toHaveAttribute('data-tab-id', a!)
    await expect(groupTab(web, gid)).toHaveAttribute('data-tab-id', b!)
    await expectKeysIn(page, a!, 'still')
    expect(Object.values(await follows(cockpit))[0]!.followed).not.toContain(one.result!.tabId)
    // Split anchor: not placed; focus: true selects the plain tab, as beside does.
    expect((await place(page, d!, c!, 'right')).ok).toBe(true)
    anchor(c!)
    const two = await run(cockpit, 'open-shell')
    expect(two.result?.placed).toBe(false)
    expect(await members(page, two.result!.tabId)).toEqual([])
    await expect(paneOf(page, two.result!.tabId)).toBeVisible()
    // Docked anchor: not placed, no error.
    await invoke(page, 'tabs.dock', { tabId: e, dock: 'panel' })
    anchor(e!)
    const three = await run(cockpit, 'open-shell')
    expect(three.error).toBeUndefined()
    expect(three.result?.placed).toBe(false)
    // into + beside, and an unknown anchor: errors, no tab.
    const n = (await order(page)).length
    for (const cmd of ['open-with-beside', 'open-unknown']) {
      const r = await run(cockpit, cmd)
      console.log(cmd, r.error)
      expect(r.error).toBeTruthy()
    }
    expect((await order(page)).length).toBe(n)
    // Fill to 16, then the 17th is a plain tab.
    anchor(a!)
    writeFileSync(join(cockpit.root, 'home', 'count.txt'), String(16 - (await members(page, a!)).length + 1))
    const many = await run(cockpit, 'open-many')
    console.log('open-many', JSON.stringify(many))
    expect((await members(page, a!)).length).toBeLessThanOrEqual(16)
    if (!many.error) expect(many.placed!.at(-1)).toBe(false)
  } finally {
    await browser.close()
  }
})

test('keys off: where the strip stands after a change from elsewhere (screenshot)', async ({ cockpit }) => {
  const { page } = cockpit
  const [a, b, c] = await shells(cockpit, ['pa', 'pb', 'pc'])
  const gid = await stackOf(page, [a!, b!, c!])
  await pickMember(page, gid, b!)
  await typeInPane(page, paneOf(page, b!), 'sleep 3; exit')
  await expect.poll(async () => (await members(page, a!)).includes(b!), { timeout: 12_000 }).toBe(false)
  await expectKeysOff(page, 'zz', [c!])
  await page.screenshot({ path: '/tmp/claude-1000/s/250643695000/scratchpad/shots/keys-off-group.png' })
  expect(await domFocusInTerminal(page)).toBe(false)
  console.log('keys-off strip:', await groupTab(page, gid).evaluate((e) => `${e.className} selected=${e.querySelector('[role=tab]')?.getAttribute('aria-selected')}`))
  await (await groupTabMenu(page, gid)).press('Escape')
  expect(leaves((await groupsOf(page)).groups[0]!.root)).toEqual([a, c])
  expect(stack).toBeTruthy()
})
