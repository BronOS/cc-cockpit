// The bundled Annotate plugin (plugins/annotate) end to end, through core's terminal button (design.md §3 "Plugin
// terminal buttons"): a Claude tab with a session, its transcript under $CLAUDE_CONFIG_DIR, the button shown on hover
// over the terminal, a click opening Claude's last reply (two text blocks with a tool call between) in the overlay (kit
// 0.2.0: the mail window's layout), a note on a passage through the selection menu's note box (highlighted in the
// reply), the header's Notes opening the drawer, the note for Claude at the foot of Notes, the selection's Discuss (the
// note box first, then core's popover with the reply's tab preselected), and the header's main part sending straight to
// the reply's tab (`discuss: { tabId, main: 'tab' }`): one paste starting `About:` with both quotes, both notes and the
// note for Claude. Also: "Fit to this screen" keeps
// its corner below the button, never over it.
//
// The e2e harness skips bundled plugins; this spec launches with them (CC_COCKPIT_NO_BUNDLED empty) and its own
// CLAUDE_CONFIG_DIR (a temp dir: nothing reads the real ~/.claude), which main passes to the plugin hosts.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FrameLocator, Page } from '@playwright/test'
import type { HostStatus } from '../../src/main/plugins/host-manager'
import { expect, launchCockpit, test, type Cockpit } from './fixtures'
import { enableWebAccess, openBrowser } from './web-fixtures'

const ID = 'cockpit.annotate'
const SHOTS = process.env.ANNOTATE_SHOTS_DIR
const FIRST = 'The parser reads the header first and keeps the offsets.'
const SECOND = 'Then the checksum is compared against the stored value.'
const NOTE = 'Say which header fields count.'
const FOR_CLAUDE = 'Please also cover the empty file case.'
const ABOUT = 'the checksum is compared'
const ABOUT_NOTE = 'Which checksum?'

/** One line per content block, as Claude Code 2.1.3xx writes them (plugins/annotate/test/fixtures.js). */
function transcriptLines(): string {
  let n = 0
  const uuid = (): string => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`
  const block = (b: unknown): unknown => ({ type: 'assistant', uuid: uuid(), isSidechain: false, message: { id: 'msg_1', role: 'assistant', content: [b] } })
  const lines = [
    { type: 'user', uuid: uuid(), isSidechain: false, origin: { kind: 'human' }, message: { role: 'user', content: 'How does the reader work?' } },
    block({ type: 'text', text: FIRST }),
    block({ type: 'tool_use', id: 'toolu_1', name: 'Read', input: {} }),
    { type: 'user', uuid: uuid(), isSidechain: false, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }] } },
    block({ type: 'text', text: SECOND })
  ]
  return lines.map((l) => JSON.stringify(l)).join('\n') + '\n'
}

async function sessions(c: Cockpit): Promise<Array<{ tabId: string; status: string; sessionId?: string }>> {
  return c.hook('sessions', c.projectDir)
}

/** Select `phrase` in the frame's document and let the kit's selection menu see it (as qa-overlay-round2 does). */
async function selectIn(frame: FrameLocator, phrase: string): Promise<void> {
  await frame.locator('body').evaluate((body, t) => {
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const at = (n.textContent ?? '').indexOf(t)
      if (at < 0) continue
      const range = document.createRange()
      range.setStart(n, at)
      range.setEnd(n, at + t.length)
      window.getSelection()!.removeAllRanges()
      window.getSelection()!.addRange(range)
      const r = range.getBoundingClientRect()
      n.parentElement!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: r.right, clientY: r.bottom }))
      document.dispatchEvent(new Event('selectionchange'))
      return
    }
    throw new Error(`no "${t}" in the document`)
  }, phrase)
}

const shot = async (page: Page, name: string): Promise<void> => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, name) })
}

test('the terminal button opens the last reply; a note, a note for Claude and Discuss reach the tab', async () => {
  test.setTimeout(120_000)
  const config = mkdtempSync(join(tmpdir(), 'cc-annotate-e2e-'))
  const { cockpit: c, close } = await launchCockpit({ env: { CC_COCKPIT_NO_BUNDLED: '', CLAUDE_CONFIG_DIR: config } })
  try {
    const { page } = c
    await expect
      .poll(async () => (await c.hook<HostStatus>('hostStatus', c.projectDir)).plugins.some((p) => p.id === ID && p.state === 'active'), { timeout: 20_000 })
      .toBe(true)

    // A Claude tab that had a turn: its session id is known (SessionStart) and it waits for input.
    await c.newTab('claude')
    await expect.poll(async () => (await sessions(c))[0]?.status, { timeout: 15_000 }).toBe('waiting')
    await c.typeLine('/prompt first')
    await c.typeLine('/stop')
    await c.waitForTerminalText('FAKE-CLAUDE hook Stop')
    await expect.poll(async () => (await sessions(c))[0]?.status).toBe('waiting')
    const [tab] = await sessions(c)
    expect(tab?.sessionId).toMatch(/^fake-session-\d+$/)
    const dir = join(config, 'projects', '-work-alpha')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `${tab!.sessionId}.jsonl`), transcriptLines())

    // The button shows on hover over the terminal.
    const view = page.locator('.terminal-view:not([hidden])')
    const row = view.locator('.terminal-buttons')
    const button = row.getByRole('button', { name: 'Annotate last reply' })
    await expect(button).toHaveCount(1)
    await expect(button).toHaveAttribute('title', 'Annotate last reply (Annotate)')
    await view.locator('.terminal-host').hover()
    await expect(row).toHaveAttribute('data-shown', '')
    await expect(row).toHaveCSS('opacity', '1')
    await shot(page, 'annotate-hover.png')

    // A click opens the reply: both blocks, the second marked as after a tool call.
    await button.click()
    const overlay = page.getByRole('dialog', { name: /Claude's last reply/ })
    await expect(overlay).toBeVisible({ timeout: 20_000 })
    const frame = overlay.frameLocator('iframe')
    await expect(frame.locator('#main')).toContainText(FIRST, { timeout: 20_000 })
    await expect(frame.locator('#main')).toContainText(SECOND)
    await expect(frame.locator('#main')).toContainText('after a tool call')

    // Core's header: the accent Discuss, and the opener's Notes and Ask (toggles, not pressed: the drawer is shut).
    // The main part goes to the reply's tab (`discuss: { tabId, main: 'tab' }`), named after it.
    const mainPart = overlay.locator('.overlay-discuss-main')
    await expect(mainPart).toHaveAttribute('aria-label', /^Discuss in (?!a new Claude session)/)
    await expect(overlay.getByRole('button', { name: 'Discuss in a new Claude session' })).toHaveCount(0)
    const notesButton = overlay.getByRole('button', { name: /^Notes/ })
    await expect(notesButton).toHaveAttribute('aria-pressed', 'false')
    await expect(overlay.getByRole('button', { name: 'Ask', exact: true })).toHaveAttribute('aria-pressed', 'false')
    await expect(frame.locator('.cc-kit-drawer')).toBeHidden()

    // A note on a passage, through the selection menu's note box; the passage is highlighted in the reply.
    await selectIn(frame, 'keeps the offsets')
    await frame.getByRole('toolbar', { name: 'Selection' }).getByRole('button', { name: 'Note', exact: true }).click()
    const box = frame.getByRole('dialog', { name: 'Note on the selection' })
    await box.getByRole('textbox', { name: 'Note' }).fill(NOTE)
    await box.getByRole('button', { name: 'Add note' }).click()
    await expect(box).toBeHidden()
    await expect
      .poll(() => frame.locator('body').evaluate(() => [...((CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get('cc-kit-note') ?? [])].map((r) => r.toString())))
      .toEqual(['keeps the offsets'])

    // The header's Notes opens the drawer on Notes (drawn pressed); the note for Claude is the field at its foot.
    await notesButton.click()
    const drawer = frame.locator('.cc-kit-drawer')
    await expect(drawer).toBeVisible()
    await expect(notesButton).toHaveAttribute('aria-pressed', 'true')
    await expect(drawer).toContainText(NOTE)
    await drawer.getByRole('textbox', { name: 'New note' }).fill(FOR_CLAUDE)
    await drawer.getByRole('button', { name: 'Add note' }).click()
    await expect(drawer).toContainText(FOR_CLAUDE)
    await expect(drawer.getByRole('tab', { name: 'Notes 2' })).toBeVisible()
    await expect(overlay.getByRole('button', { name: 'Notes 2' })).toBeVisible()
    await shot(page, 'annotate-overlay.png')

    // The header's Discuss ▾ lists the Claude tabs with the reply's tab preselected (`discuss: { tabId }`); a second
    // press closes it unsent.
    const more = overlay.getByRole('button', { name: 'Discuss in an existing session' })
    await more.click()
    const menu = page.locator('.discuss-popover[data-mode="menu"]')
    await expect(menu).toBeVisible()
    await expect(menu.locator(`[data-target="${tab!.tabId}"]`)).toHaveAttribute('aria-selected', 'true')
    await more.click()
    await expect(menu).toBeHidden()

    // The selection's Discuss on a passage not noted yet: the note box first (no empty note), then core's popover
    // with this tab preselected once the note is added. Cancelled here: the header's main part sends.
    await selectIn(frame, ABOUT)
    await frame.getByRole('toolbar', { name: 'Selection' }).getByRole('button', { name: 'Discuss', exact: true }).click()
    const popover = page.locator('.discuss-popover[data-mode="page"]')
    await expect(box).toBeVisible()
    await expect(popover).toBeHidden()
    await box.getByRole('textbox', { name: 'Note' }).fill(ABOUT_NOTE)
    await box.getByRole('button', { name: 'Add note' }).click()
    await expect(popover).toBeVisible()
    await expect(popover.locator(`[data-target="${tab!.tabId}"]`)).toHaveAttribute('aria-selected', 'true')
    await expect(drawer.getByRole('tab', { name: 'Notes 3' })).toBeVisible()
    await expect(drawer).not.toContainText('(no text)')
    // Armed after about a second of the popover seen.
    await expect(popover.getByRole('button', { name: 'Send' })).toBeEnabled({ timeout: 5_000 })
    await shot(page, 'annotate-discuss.png')
    await popover.getByRole('button', { name: 'Cancel' }).click()
    await expect(popover).toBeHidden()

    // The header's main part: straight to the reply's tab, no picker.
    const before = c.pastes().length
    await mainPart.click()
    await expect.poll(() => c.pastes().length, { timeout: 15_000 }).toBe(before + 1)
    await expect(overlay).toBeHidden()
    // The paste log holds the raw bracketed paste: the text is what lies between the markers.
    const raw = c.pastes().at(-1)!
    const pasted = raw.slice(raw.indexOf('\x1b[200~') + 6, raw.lastIndexOf('\x1b[201~'))
    expect(pasted.startsWith('About:'), pasted).toBe(true)
    expect(pasted).toContain('keeps the offsets')
    expect(pasted).toContain(ABOUT)
    expect(pasted).toContain(ABOUT_NOTE)
    expect(pasted).toContain(NOTE)
    expect(pasted).toContain(FOR_CLAUDE)
  } finally {
    await close()
    rmSync(config, { recursive: true, force: true })
  }
})

test('"Fit to this screen" sits below the terminal button, never over it', async () => {
  test.setTimeout(90_000)
  const { cockpit: c, close } = await launchCockpit({ env: { CC_COCKPIT_NO_BUNDLED: '' } })
  try {
    const { page } = c
    await expect
      .poll(async () => (await c.hook<HostStatus>('hostStatus', c.projectDir)).plugins.some((p) => p.id === ID && p.state === 'active'), { timeout: 20_000 })
      .toBe(true)
    await c.newTab('claude')
    await c.waitForTerminalText('FAKE-CLAUDE banner')
    const view = page.locator('.terminal-view:not([hidden])')
    await expect(view.locator('.terminal-button')).toHaveCount(1)
    // A smaller browser view takes the terminal's size with a press in it: the desktop then has another view's size
    // and offers "Fit to this screen".
    const web = await enableWebAccess(c)
    const browser = await openBrowser(web.link)
    try {
      await browser.page.setViewportSize({ width: 640, height: 420 })
      await browser.page.getByRole('list', { name: 'Open projects' }).getByRole('link').click()
      const remoteHost = browser.page.locator('.terminal-view:not([hidden]) .terminal-host')
      await expect(remoteHost).toHaveCount(1, { timeout: 15_000 })
      await remoteHost.click()
      await browser.page.keyboard.type('x')
    } finally {
      await browser.close()
    }
    const fit = view.locator('.terminal-fit')
    await expect(fit).toBeVisible({ timeout: 10_000 })
    await view.locator('.terminal-host').hover()
    await expect(view.locator('.terminal-buttons')).toHaveAttribute('data-shown', '')
    const f = (await fit.boundingBox())!
    const b = (await view.locator('.terminal-button').boundingBox())!
    // In its own corner below the row (the row is 4 terminal rows up), never overlapping it.
    expect(f.y).toBeGreaterThanOrEqual(b.y + b.height)
  } finally {
    await close()
  }
})
