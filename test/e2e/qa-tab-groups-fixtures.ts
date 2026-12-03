// Helpers of the QA specs for tab groups (qa-tab-groups-*.spec.ts), written from the design and the decisions.
import type { Page } from '@playwright/test'
import type { GroupsReply } from '../../src/shared/ipc'
import type { StackIntent } from '../../src/shared/tab-groups'
import { expect, type Cockpit } from './fixtures'
import { groupOfTab, groupsOf, invoke, leaves, newTaggedShell, openMembers, paneOf, paneText, roomyDesktop, tabsOf, waitPaneText } from './split-fixtures'
import { enableWebAccess, openBrowser, openProjectInBrowser, type WebBrowser } from './web-fixtures'

export const stack = (page: Page, intent: StackIntent): Promise<GroupsReply> => invoke<GroupsReply>(page, 'groups.stack', intent)

export async function stackOf(page: Page, ids: readonly string[]): Promise<string> {
  expect(await stack(page, { tabId: ids[0]!, with: ids[1]! })).toMatchObject({ ok: true })
  const gid = groupOfTab(await groupsOf(page), ids[0]!)!.id
  for (const id of ids.slice(2)) expect(await stack(page, { tabId: id, into: gid })).toMatchObject({ ok: true })
  return gid
}

export async function shells(cockpit: Cockpit, tags: readonly string[]): Promise<string[]> {
  const ids: string[] = []
  for (const tag of tags) ids.push((await newTaggedShell(cockpit, tag)).id)
  return ids
}

export async function pickMember(page: Page, groupId: string, tabId: string): Promise<void> {
  await (await openMembers(page, groupId)).locator(`[data-member-row="${tabId}"]`).click()
  await expect(paneOf(page, tabId)).toBeVisible()
}

export const members = async (page: Page, tabId: string): Promise<string[]> => {
  const g = groupOfTab(await groupsOf(page), tabId)
  return g ? leaves(g.root) : []
}

export const order = async (page: Page): Promise<string[]> => (await tabsOf(page)).map((t) => t.id)

/** Types `echo <tag>-$((1+1))` wherever the keys are, without clicking anything first. */
export async function typeBlind(page: Page, tag: string): Promise<void> {
  await page.keyboard.type(`echo ${tag}-$((1+1))`)
  await page.keyboard.press('Enter')
}

/** The keys are in `tabId`'s shell: typing with no click shows up there. */
export async function expectKeysIn(page: Page, tabId: string, tag: string): Promise<void> {
  await expect(paneOf(page, tabId)).toBeVisible()
  await expect
    .poll(() => page.evaluate((id) => document.activeElement?.closest(`[data-pane="${id}"]`) != null, tabId), { message: `keys never reached ${tabId}` })
    .toBe(true)
  await typeBlind(page, tag)
  await waitPaneText(paneOf(page, tabId), `${tag}-2`)
}

/** Nothing typed with no click reaches any shell: no xterm has the focus, and `tag` appears in no tab. */
export async function expectKeysOff(page: Page, tag: string, panes: readonly string[]): Promise<void> {
  await page.waitForTimeout(400)
  expect(await page.evaluate(() => document.activeElement?.closest('.xterm') != null), 'a terminal has the keys').toBe(false)
  await typeBlind(page, tag)
  await page.waitForTimeout(600)
  for (const id of panes) {
    if (!(await paneOf(page, id).isVisible())) continue
    expect(await paneText(paneOf(page, id)), `typed text reached ${id}`).not.toContain(tag)
  }
}

export async function joinBrowser(cockpit: Cockpit): Promise<{ browser: WebBrowser; web: Page }> {
  const on = await enableWebAccess(cockpit)
  const browser = await openBrowser(on.link)
  await browser.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1900, 1000))
  await openProjectInBrowser(browser, on.origin, on.projectId)
  await roomyDesktop(cockpit)
  return { browser, web: browser.page }
}

export type Follows = Record<string, { remote: true; selected: string | null; followed: string[] }>
export const follows = (c: Cockpit): Promise<Follows> => c.hook<Follows>('viewFollows', c.projectDir)
