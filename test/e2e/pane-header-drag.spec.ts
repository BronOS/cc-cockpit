// A pane dragged by its header bar rearranges the panes shown with it; a click on a header only picks the pane.
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { groupOfShells, groupOfTab, groupTab, groupsOf, invoke, leaves, paneOf } from './split-fixtures'
import { expectKeysIn, expectKeysOff, pickMember, shells } from './qa-tab-groups-fixtures'
import { inviteGuest } from './guest-fixtures'
import { enableWebAccess, openBrowser } from './web-fixtures'

const header = (page: Page, tabId: string) => paneOf(page, tabId).locator('[data-pane-header]')
const preview = (page: Page) => page.locator('.pane-drop-preview')
const split = async (page: Page, tabId: string): Promise<string[]> => leaves(groupOfTab(await groupsOf(page), tabId)!.root)

/** Press `tabId`'s header and move onto `target`'s `side` edge zone (mid height); the caller releases or cancels. */
async function dragHeaderTo(page: Page, tabId: string, target: string, side: 'left' | 'right' = 'right'): Promise<void> {
  const from = (await header(page, tabId).boundingBox())!
  const to = (await paneOf(page, target).boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(side === 'right' ? to.x + to.width - 12 : to.x + 12, to.y + to.height / 2, { steps: 12 })
}

test('a header drag moves its pane; the keys stay where they were; Esc and a release outside the zones change nothing; a click picks', async ({ cockpit }) => {
  const { page } = cockpit
  const [a, b] = await groupOfShells(cockpit, ['pa', 'pb'])
  expect(await split(page, a)).toEqual([a, b])
  // A click on b's header: b is picked, with the keys; nothing moves.
  await header(page, b).click()
  await expectKeysIn(page, b, 'kb')
  expect(await split(page, a)).toEqual([a, b])
  // Esc during the drag: nothing moves, the preview goes.
  await dragHeaderTo(page, a, b)
  await expect(preview(page)).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(preview(page)).toHaveCount(0)
  await page.mouse.up()
  // Released over the strip, outside every zone: nothing moves.
  await dragHeaderTo(page, a, b)
  const strip = (await page.locator('.tab').first().boundingBox())!
  await page.mouse.move(strip.x + strip.width / 2, strip.y + strip.height / 2, { steps: 6 })
  await page.mouse.up()
  await expect(preview(page)).toHaveCount(0)
  await page.waitForTimeout(300)
  expect(await split(page, a)).toEqual([a, b])
  // The drop: a goes to the right of b, and b, which had the keys, keeps them (a's press picked nothing).
  await dragHeaderTo(page, a, b)
  await page.mouse.up()
  await expect.poll(async () => split(page, a)).toEqual([b, a])
  await expectKeysIn(page, b, 'kb2')
})

test('a header drag with the keys off leaves them off', async ({ cockpit }) => {
  const { page } = cockpit
  const [a, b, c] = await groupOfShells(cockpit, ['pa', 'pb', 'pc'])
  await header(page, a).click()
  await expectKeysIn(page, a, 'ka')
  // a closed by another hand than this view's own close: the pane that took its space, keys off.
  await invoke(page, 'tabs.close', { tabId: a })
  await expect.poll(async () => split(page, b)).toEqual([b, c])
  await expectKeysOff(page, 'off1', [b, c])
  await dragHeaderTo(page, c, b, 'left')
  await page.mouse.up()
  await expect.poll(async () => split(page, b)).toEqual([c, b])
  await expectKeysOff(page, 'off2', [b, c])
})

test('a dragged pane that closes mid-drag ends the drag: no preview left, nothing placed', async ({ cockpit }) => {
  const { page } = cockpit
  const [a, b, c] = await groupOfShells(cockpit, ['pa', 'pb', 'pc'])
  await dragHeaderTo(page, a, c)
  await expect(preview(page)).toHaveCount(1)
  await invoke(page, 'tabs.close', { tabId: a })
  await expect(preview(page)).toHaveCount(0)
  await page.mouse.up()
  await page.waitForTimeout(300)
  expect(await split(page, b)).toEqual([b, c])
  // The next header drag works as ever.
  await dragHeaderTo(page, b, c)
  await page.mouse.up()
  await expect.poll(async () => split(page, b)).toEqual([c, b])
})

test('a pane of a tab group’s split member dragged by its header moves within that member; the group stays', async ({ cockpit }) => {
  const { page } = cockpit
  const [a, b] = await groupOfShells(cockpit, ['pa', 'pb'])
  const [c] = await shells(cockpit, ['pc'])
  const sid = groupOfTab(await groupsOf(page), a)!.id
  expect(await invoke(page, 'groups.stack', { group: sid, with: c })).toMatchObject({ ok: true })
  const gid = groupOfTab(await groupsOf(page), c!)!.id
  await pickMember(page, gid, a)
  await dragHeaderTo(page, a, b)
  await page.mouse.up()
  await expect.poll(async () => split(page, c!)).toEqual([b, a, c])
  expect(groupOfTab(await groupsOf(page), a)).toMatchObject({ id: gid, kind: 'stack' })
})

test('a guest’s pane headers do not drag', async ({ cockpit }) => {
  test.setTimeout(120_000)
  const { page } = cockpit
  const [a, b] = await groupOfShells(cockpit, ['pa', 'pb'])
  const sid = groupOfTab(await groupsOf(page), a)!.id
  await enableWebAccess(cockpit)
  for (const role of ['read', 'write'] as const) {
    const guest = await openBrowser((await inviteGuest(cockpit, { name: `g-${role}`, role })).link)
    try {
      const gp = guest.page
      await gp.locator('.tabs-pane').waitFor({ timeout: 20_000 })
      await groupTab(gp, sid).getByRole('tab').click()
      await expect(paneOf(gp, b)).toBeVisible()
      await expect(header(gp, a)).not.toHaveAttribute('style', /grab/)
      await dragHeaderTo(gp, a, b)
      await expect(preview(gp)).toHaveCount(0)
      await gp.mouse.up()
      await gp.waitForTimeout(300)
      expect(await split(page, a)).toEqual([a, b])
    } finally {
      await guest.close()
    }
  }
})
