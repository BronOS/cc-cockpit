// The person's own edits on a tab group's split member, from its ▾ row: what the acting view keeps showing, and the keys.
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { groupOfShells, groupOfTab, groupsOf, invoke, leaves, openMembers, paneOf, visiblePanes } from './split-fixtures'
import { expectKeysIn, pickMember, shells } from './qa-tab-groups-fixtures'

const tabMenu = (page: Page) => page.getByRole('menu', { name: 'Tab' })

test('Ungroup split from its row while the group shows its other member: that member stays shown, with the keys', async ({ cockpit }) => {
  const { page } = cockpit
  // [a, ◫ b|c]: a tab member and a split member.
  const [b, c] = await groupOfShells(cockpit, ['pb', 'pc'])
  const [a] = await shells(cockpit, ['pa'])
  const split = groupOfTab(await groupsOf(page), b)!.id
  expect(await invoke(page, 'groups.stack', { group: split, with: a })).toMatchObject({ ok: true })
  const gid = groupOfTab(await groupsOf(page), a!)!.id
  await pickMember(page, gid, a!)
  await paneOf(page, a!).locator('.xterm').click()
  await (await openMembers(page, gid)).locator('[data-member-split]').click({ button: 'right' })
  await tabMenu(page).getByRole('menuitem', { name: 'Ungroup split' }).click()
  // The group had one other member: it is gone, a is a plain tab again and b|c a split of its own.
  await expect.poll(async () => (await groupsOf(page)).groups.map((g) => [g.kind ?? 'split', leaves(g.root)])).toEqual([['split', [b, c]]])
  await expect(visiblePanes(page)).toHaveCount(1)
  await expectKeysIn(page, a!, 'own')
})
