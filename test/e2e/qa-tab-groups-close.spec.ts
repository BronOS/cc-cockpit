// QA: closing a group when unsaved text or another person is involved: a page dirty only in a browser view, a
// server whose only views are browsers, and a write guest closing members one by one.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { HostStatus } from '../../src/main/plugins/host-manager'
import { expect, launchCockpit, test } from './fixtures'
import { groupOfTab, groupTab, groupsOf, invoke, openMembers, paneOf, roomyDesktop, tabsOf, waitPaneText } from './split-fixtures'
import { joinBrowser, order, pickMember, shells, stackOf } from './qa-tab-groups-fixtures'
import { inviteGuest } from './guest-fixtures'
import { expectMainAlive, launchServer } from './server-fixtures'
import { enableWebAccess, openBrowser, openProjectInBrowser, type WebBrowser } from './web-fixtures'

const anyDialog = (page: Page) => page.getByRole('dialog').or(page.getByRole('alertdialog'))
const EDITOR = { pluginSettings: { 'cockpit.editor': { autosaveIdleSeconds: 0, autosaveOnBlur: false } } }

async function openFile(page: Page, name: string): Promise<string> {
  const section = page.locator('section.panel[aria-label="Files"]')
  if (!(await section.isVisible())) await page.locator('.zone-left').getByRole('button', { name: /^Files/ }).click()
  const tree = page.frameLocator('section.panel[aria-label="Files"] iframe')
  const row = tree.locator('.row', { has: tree.locator('.name', { hasText: new RegExp(`^${name}$`) }) })
  await row.hover()
  await row.getByRole('button', { name: 'Edit' }).click()
  await expect.poll(async () => (await tabsOf(page)).find((t) => t.kind === 'page' && t.page?.title === name)?.id, { timeout: 15_000 }).toBeTruthy()
  return (await tabsOf(page)).find((t) => t.kind === 'page' && t.page?.title === name)!.id
}

async function dirty(page: Page, name: string): Promise<void> {
  const el = page.locator(`iframe.page-tab-frame[title="${name}"]`)
  await expect(el).toBeVisible()
  const frame = (await (await el.elementHandle())!.contentFrame())!
  await expect(frame.locator('.cm-content')).toContainText('body')
  const box = (await el.boundingBox())!
  await page.mouse.move(box.x + 40, box.y - 8)
  await frame.locator('.cm-content').click()
  await page.keyboard.type('UNSAVED ')
  await expect(frame.locator('#state')).toHaveAttribute('data-status', /unsaved/)
}

test('a member dirty only in a browser view: the desktop’s group close does not discard it silently', async () => {
  test.setTimeout(150_000)
  const { cockpit: c, close } = await launchCockpit({ env: { CC_COCKPIT_NO_BUNDLED: '' }, settings: EDITOR })
  let browser: WebBrowser | undefined
  try {
    const { page, projectDir } = c
    writeFileSync(join(projectDir, 'w.txt'), 'body\n')
    const [a] = await shells(c, ['pa'])
    await expect.poll(async () => (await c.hook<HostStatus>('hostStatus', projectDir)).plugins.find((p) => p.id === 'cockpit.files')?.state, { timeout: 15_000 }).toBe('active')
    const file = await openFile(page, 'w.txt')
    const gid = await stackOf(page, [a!, file])
    await pickMember(page, gid, a!)
    const joined = await joinBrowser(c)
    browser = joined.browser
    const web = joined.web
    await expect.poll(async () => (await groupsOf(web)).groups.length).toBe(1)
    await (await openMembers(web, gid)).locator(`[data-member-row="${file}"]`).click()
    await dirty(web, 'w.txt')
    await groupTab(page, gid).getByRole('button', { name: /^Close all/ }).click()
    const first = anyDialog(page)
    await expect(first).toBeVisible()
    const text = await first.innerText()
    console.log('desktop group close, dirty in browser only, first dialog:', JSON.stringify(text))
    await first.getByRole('button', { name: /close 2 tabs/i }).click()
    await page.waitForTimeout(1500)
    const left = await order(page)
    const second = (await anyDialog(page).count()) ? await anyDialog(page).innerText() : ''
    console.log('after confirming: tabs left', left.length, 'second dialog:', JSON.stringify(second))
    // Either the first dialog named the unsaved text, or main refused that one member and asks about it alone.
    if (!/unsaved/i.test(text)) {
      expect(left, 'the page dirty in the browser is still open').toContain(file)
      expect(second).toMatch(/unsaved/i)
    }
    expect(readFileSync(join(projectDir, 'w.txt'), 'utf8')).toBe('body\n')
  } finally {
    await browser?.close()
    await close()
  }
})

test('server mode: a group with an unsaved page closes from a browser with "Discard and close n tabs"', async () => {
  test.setTimeout(150_000)
  const server = await launchServer({ env: { CC_COCKPIT_NO_BUNDLED: '' }, settings: EDITOR })
  let browser: WebBrowser | undefined
  try {
    writeFileSync(join(server.cockpit.projectDir, 's.txt'), 'body\n')
    browser = await openBrowser(server.origin)
    await browser.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1700, 950))
    await openProjectInBrowser(browser, server.origin, server.projectId)
    const p = browser.page
    await p.getByRole('button', { name: 'New tab' }).click()
    await p.getByRole('menuitem', { name: 'Shell' }).click()
    await expect.poll(async () => (await tabsOf(p)).length).toBe(1)
    const sh = (await tabsOf(p))[0]!.id
    await waitPaneText(paneOf(p, sh), 'FAKE-SHELL ready')
    await expect.poll(async () => (await server.cockpit.hook<HostStatus>('hostStatus', server.cockpit.projectDir)).plugins.find((x) => x.id === 'cockpit.files')?.state, { timeout: 20_000 }).toBe('active')
    const file = await openFile(p, 's.txt')
    await dirty(p, 's.txt')
    const gid = await stackOf(p, [sh, file])
    await groupTab(p, gid).getByRole('button', { name: /^Close all/ }).click()
    const dlg = anyDialog(p)
    await expect(dlg).toContainText('unsaved changes')
    console.log('server dialog:', JSON.stringify(await dlg.innerText()))
    const yes = dlg.getByRole('button', { name: 'Discard and close 2 tabs' })
    await p.waitForTimeout(1500)
    await yes.click()
    await expect.poll(async () => (await tabsOf(p)).length, { timeout: 8000 }).toBe(0)
    expect(readFileSync(join(server.cockpit.projectDir, 's.txt'), 'utf8')).toBe('body\n')
    await expectMainAlive(server)
  } finally {
    await browser?.close()
    await server.close()
  }
})

test('a write guest: a member’s ✕ never closes the group; someone else’s tab asks the owner; the guest sees a member the owner adds', async () => {
  test.setTimeout(150_000)
  const { cockpit: c, close } = await launchCockpit()
  let guest: WebBrowser | undefined
  try {
    const { page } = c
    await roomyDesktop(c)
    const [a, b, d] = await shells(c, ['pa', 'pb', 'pd'])
    const gid = await stackOf(page, [a!, b!])
    await enableWebAccess(c)
    const inv = await inviteGuest(c, { name: 'Wes', role: 'write' })
    guest = await openBrowser(inv.link)
    const gp = guest.page
    await gp.locator('.tabs-pane').waitFor({ timeout: 20_000 })
    await expect(gp.locator(`[data-group-caret="${gid}"]`)).toContainText('▾ 2')
    expect(await invoke(page, 'groups.stack', { tabId: d, into: gid })).toMatchObject({ ok: true })
    await expect(gp.locator(`[data-group-caret="${gid}"]`)).toContainText('▾ 3')
    const list = await openMembers(gp, gid)
    await list.locator('[aria-label^="Close "]:not([role=menuitem])').nth(1).click()
    const confirm = anyDialog(gp)
    if (await confirm.count()) {
      console.log('guest confirm:', JSON.stringify(await confirm.innerText()))
      await confirm.getByRole('button', { name: /close|ask/i }).last().click()
    }
    await expect(anyDialog(page)).toBeVisible({ timeout: 8000 })
    console.log('owner asked:', JSON.stringify(await anyDialog(page).innerText()))
    expect(await order(page)).toEqual([a, b, d])
    expect(groupOfTab(await groupsOf(page), b!)?.id).toBe(gid)
  } finally {
    await guest?.close()
    await close()
  }
})
