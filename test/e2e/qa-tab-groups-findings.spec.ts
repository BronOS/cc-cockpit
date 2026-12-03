// QA findings on the merged build, one failing test each (members/qa-vera/report.md).
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { HostStatus } from '../../src/main/plugins/host-manager'
import { expect, launchCockpit, test } from './fixtures'
import { groupOfShells, groupOfTab, groupTab, groupsOf, MOD, openMembers, paneOf, tabsOf, visiblePanes } from './split-fixtures'
import { shells, stackOf } from './qa-tab-groups-fixtures'

test('F1: picking a pane hidden by a manual zoom from ▾ moves the zoom to it', async ({ cockpit }) => {
  const { page } = cockpit
  const [a, b] = await groupOfShells(cockpit, ['pa', 'pb'])
  await paneOf(page, a).locator('.xterm').click()
  await page.keyboard.press(`${MOD}+Shift+Enter`)
  await expect(visiblePanes(page)).toHaveCount(1)
  const gid = groupOfTab(await groupsOf(page), a)!.id
  await (await openMembers(page, gid)).locator(`[data-member-row="${b}"]`).click()
  await expect(paneOf(page, b)).toBeVisible()
  await expect(visiblePanes(page), 'still zoomed, now on the picked pane').toHaveCount(1)
})

test('F2: every row of the group close question has a mark, so the names line up', async ({ cockpit }) => {
  const { page } = cockpit
  const [sh] = await shells(cockpit, ['pa'])
  await cockpit.newTab('claude')
  await expect.poll(async () => (await tabsOf(page)).length).toBe(2)
  const claude = (await tabsOf(page))[1]!.id
  await expect(paneOf(page, claude)).toContainText('hook SessionStart')
  const gid = await stackOf(page, [claude, sh!])
  await groupTab(page, gid).getByRole('button', { name: /^Close all/ }).click()
  const rows = page.getByRole('dialog').or(page.getByRole('alertdialog')).getByRole('listitem')
  await expect(rows).toHaveCount(2)
  const nameX = await rows.evaluateAll((els) =>
    els.map((li) => {
      const walk = document.createTreeWalker(li, NodeFilter.SHOW_TEXT)
      let n = walk.nextNode()
      while (n && !n.textContent!.trim()) n = walk.nextNode()
      const r = document.createRange()
      r.selectNodeContents(n!)
      return Math.round(r.getBoundingClientRect().x)
    })
  )
  expect(Math.abs(nameX[0]! - nameX[1]!), `name columns at x=${nameX.join(' and ')}`).toBeLessThanOrEqual(2)
})

test('F3: a ▾ row of a page with unsaved changes says so once in its accessible name', async () => {
  const { cockpit: c, close } = await launchCockpit({
    env: { CC_COCKPIT_NO_BUNDLED: '' },
    settings: { pluginSettings: { 'cockpit.editor': { autosaveIdleSeconds: 0, autosaveOnBlur: false } } }
  })
  try {
    const { page, projectDir } = c
    writeFileSync(join(projectDir, 'u.txt'), 'body\n')
    const [sh] = await shells(c, ['pa'])
    await expect.poll(async () => (await c.hook<HostStatus>('hostStatus', projectDir)).plugins.find((p) => p.id === 'cockpit.files')?.state, { timeout: 15_000 }).toBe('active')
    const section = page.locator('section.panel[aria-label="Files"]')
    if (!(await section.isVisible())) await page.locator('.zone-left').getByRole('button', { name: /^Files/ }).click()
    const row = page.frameLocator('section.panel[aria-label="Files"] iframe').locator('.row', { hasText: 'u.txt' })
    await row.hover()
    await row.getByRole('button', { name: 'Edit' }).click()
    await expect.poll(async () => (await tabsOf(page)).some((t) => t.kind === 'page')).toBe(true)
    const file = (await tabsOf(page)).find((t) => t.kind === 'page')!.id
    const el = page.locator('iframe.page-tab-frame[title="u.txt"]')
    await expect(el).toBeVisible()
    const frame = (await (await el.elementHandle())!.contentFrame())!
    await expect(frame.locator('.cm-content')).toContainText('body')
    const box = (await el.boundingBox())!
    await page.mouse.move(box.x + 40, box.y - 8)
    await frame.locator('.cm-content').click()
    await page.keyboard.type('X ')
    await expect(frame.locator('#state')).toHaveAttribute('data-status', /unsaved/)
    const gid = await stackOf(page, [sh!, file])
    await groupTab(page, gid).getByRole('tab').click()
    const name = await (await openMembers(page, gid)).locator(`[data-member-row="${file}"]`).getAttribute('aria-label')
    expect(name!.match(/unsaved changes/g)?.length, name!).toBe(1)
  } finally {
    await close()
  }
})
