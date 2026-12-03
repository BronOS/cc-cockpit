// A pane dragged by its header bar rearranges its split; a click on a header only picks the pane.
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { groupOfShells, groupOfTab, groupsOf, invoke, leaves, paneOf } from './split-fixtures'
import { pickMember, shells } from './qa-tab-groups-fixtures'

const header = (page: Page, tabId: string) => paneOf(page, tabId).locator('[data-pane-header]')
const split = async (page: Page, tabId: string): Promise<string[]> => leaves(groupOfTab(await groupsOf(page), tabId)!.root)

/** Press `tabId`'s header and move onto `target`'s right edge zone (mid height); the caller releases or cancels. */
async function dragHeaderToRightOf(page: Page, tabId: string, target: string): Promise<void> {
  const from = (await header(page, tabId).boundingBox())!
  const to = (await paneOf(page, target).boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x + to.width - 12, to.y + to.height / 2, { steps: 12 })
}

test('a pane dragged by its header onto another pane’s right edge moves there; Esc cancels; a click only picks', async ({ cockpit }) => {
  const { page } = cockpit
  const [a, b] = await groupOfShells(cockpit, ['pa', 'pb'])
  expect(await split(page, a)).toEqual([a, b])
  // A click on b's header: b is picked, nothing moves.
  await header(page, b).click()
  await expect(page.locator(`[data-focused-pane="${b}"]`)).toHaveCount(1)
  expect(await split(page, a)).toEqual([a, b])
  // Esc during the drag: nothing moves.
  await dragHeaderToRightOf(page, a, b)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await page.waitForTimeout(300)
  expect(await split(page, a)).toEqual([a, b])
  // The drop: a goes to the right of b.
  await dragHeaderToRightOf(page, a, b)
  await page.mouse.up()
  await expect.poll(async () => split(page, a)).toEqual([b, a])
  await expect(page.locator(`[data-focused-pane="${a}"]`)).toHaveCount(1)
})

test('a pane of a tab group’s split member dragged by its header moves within that member; the group stays', async ({ cockpit }) => {
  const { page } = cockpit
  const [a, b] = await groupOfShells(cockpit, ['pa', 'pb'])
  const [c] = await shells(cockpit, ['pc'])
  const sid = groupOfTab(await groupsOf(page), a)!.id
  expect(await invoke(page, 'groups.stack', { group: sid, with: c })).toMatchObject({ ok: true })
  const gid = groupOfTab(await groupsOf(page), c!)!.id
  await pickMember(page, gid, a)
  await dragHeaderToRightOf(page, a, b)
  await page.mouse.up()
  await expect.poll(async () => split(page, c!)).toEqual([b, a, c])
  expect(groupOfTab(await groupsOf(page), a)).toMatchObject({ id: gid, kind: 'stack' })
})
