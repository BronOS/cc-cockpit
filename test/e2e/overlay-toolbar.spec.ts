// design-next §3: the overlay toolbar, end to end. A fixture plugin (overlay-toolbar) opens html
// overlays: one with `ready: 'manual'` (the loader stays until the page calls ccPanel.ready()),
// one with opener buttons and no type (setButtons relabels them; no Discuss), one of the type
// `e2e-thing` with an onDiscuss handler. A second plugin (overlay-type-buttons) adds type buttons
// to that type. Discuss with Claude is checked against the fake `claude`: delivered to a waiting
// tab, queued for a working one, and as a New session (the new tab is selected).
// The url and "…" menu parts of the toolbar are in overlays.spec.ts; the reviewer's Edit button in
// reviewer-annotate.spec.ts.
import { join } from 'node:path'
import type { HostStatus } from '../../src/main/plugins/host-manager'
import type { OverlayInfo } from '../../src/shared/ipc'
import { expect, test, type Cockpit } from './fixtures'

const TOOLBAR = 'test.overlaytoolbar'
const TYPEBUTTONS = 'test.typebuttons'
const plugin = (name: string): string => join(__dirname, '..', 'fixtures', 'plugins', name)

const stack = (c: Cockpit): Promise<OverlayInfo[]> => c.hook<OverlayInfo[]>('overlays', c.projectDir)
const notes = (c: Cockpit): Promise<string[]> => c.hook<string[]>('notifications')
const run = (c: Cockpit, command: string): Promise<unknown> => c.hook('runPluginCommand', c.projectDir, `${TOOLBAR}/${command}`)

async function enable(c: Cockpit, ...fixtures: Array<[id: string, dir: string]>): Promise<void> {
  for (const [id, dir] of fixtures) {
    await c.hook('linkPlugin', plugin(dir))
    await c.hook('enablePlugin', c.projectDir, id)
  }
  await expect
    .poll(async () => (await c.hook<HostStatus>('hostStatus', c.projectDir)).plugins.map((p) => `${p.id}:${p.state}`).sort(), { timeout: 15_000 })
    .toEqual(fixtures.map(([id]) => `${id}:active`).sort())
}

test('a manual-ready page keeps the loader until ccPanel.ready(); then the page shows', async ({ cockpit }) => {
  const { page } = cockpit
  await enable(cockpit, [TOOLBAR, 'overlay-toolbar'])
  await run(cockpit, 'manual')

  const overlay = page.locator('.overlay[data-kind="html"]')
  await expect(overlay.locator('.overlay-title')).toHaveText('Manual page')
  // The page has loaded (its host-side port is up) but never said it is ready: the loader stays.
  await expect(overlay.locator('.overlay-loader')).toBeVisible()
  await expect.poll(async () => (await stack(cockpit))[0]?.loading).toBe(true)
  await page.waitForTimeout(500)
  await expect(overlay.locator('.overlay-loader')).toBeVisible()

  await run(cockpit, 'release')
  await expect(overlay.locator('.overlay-loader')).toHaveCount(0)
  await expect.poll(async () => (await stack(cockpit))[0]?.loading ?? false).toBe(false)
  await expect(overlay.frameLocator('iframe').locator('#hello')).toHaveText('overlay page')

  // The close button works throughout.
  await overlay.getByRole('button', { name: 'Close overlay' }).click()
  await expect.poll(() => notes(cockpit)).toContain(`manual ${JSON.stringify({ kind: 'dismissed' })}`)
})

test('opener buttons: a click reaches the opener, setButtons relabels them; a bare overlay has no Discuss', async ({ cockpit }) => {
  const { page } = cockpit
  await enable(cockpit, [TOOLBAR, 'overlay-toolbar'])
  await run(cockpit, 'opener')

  const toolbar = page.locator('.overlay[data-kind="html"] .overlay-header')
  const opener = toolbar.locator('[data-source="opener"]')
  await expect(opener).toHaveText(['Ping', 'Rename'], { timeout: 15_000 })
  // No type and no onDiscuss handler: no Discuss; no type buttons either.
  await expect(toolbar.locator('.overlay-discuss')).toHaveCount(0)
  await expect(toolbar.locator('[data-source="type"]')).toHaveCount(0)

  await toolbar.getByRole('button', { name: 'Ping' }).click()
  await expect.poll(() => notes(cockpit)).toContain('ping clicked')

  await toolbar.getByRole('button', { name: 'Rename' }).click()
  await expect(opener).toHaveText(['Pong', 'Renamed'])
  await expect(toolbar.getByRole('button', { name: 'Renamed' })).toBeDisabled()
  await expect(toolbar.getByRole('button', { name: 'Pong' })).toHaveClass(/cc-primary/)

  // A terminal overlay with nothing but a title is bare too.
  const terminal = await cockpit.hook<number>('openOverlay', cockpit.projectDir, { kind: 'terminal', argv: ['cat'], cwd: cockpit.projectDir })
  const terminalToolbar = page.locator('.overlay[data-kind="terminal"] .overlay-header')
  await expect(terminalToolbar).toBeVisible()
  await expect(terminalToolbar.locator('.overlay-discuss')).toHaveCount(0)
  expect(terminal).toBeGreaterThan(0)
})

test('type buttons from another plugin: busy, then refreshed; close: true dismisses', async ({ cockpit }) => {
  const { page } = cockpit
  await enable(cockpit, [TOOLBAR, 'overlay-toolbar'], [TYPEBUTTONS, 'overlay-type-buttons'])
  await run(cockpit, 'thing')

  const toolbar = page.locator('.overlay[data-kind="html"] .overlay-header')
  const typeButtons = toolbar.locator('[data-source="type"]')
  await expect(typeButtons).toHaveText(['Mark', 'Alpha', 'Beta', 'Close it'], { timeout: 15_000 })
  // The opener has no buttons of its own; Discuss is there (typed overlay).
  await expect(toolbar.locator('[data-source="opener"]')).toHaveCount(0)
  await expect(toolbar.locator('.overlay-discuss')).toHaveCount(1)

  await toolbar.getByRole('button', { name: 'Mark' }).click()
  await expect(toolbar.locator('[data-button-id="mark"]')).toHaveAttribute('aria-busy', 'true')
  await expect(typeButtons).toHaveText(['Unmark', 'Alpha', 'Beta', 'Close it'])
  await expect.poll(() => notes(cockpit)).toContain('ran mark on {"id":"t1"} from test.overlaytoolbar')

  await toolbar.getByRole('button', { name: 'Close it' }).click()
  await expect(page.locator('.overlay')).toHaveCount(0)
  await expect.poll(() => notes(cockpit)).toContain(`thing ${JSON.stringify({ kind: 'dismissed' })}`)
})

/** The header's children in DOM order, as tokens: a button group lists its button ids. */
const headerParts = (header: ReturnType<Cockpit['page']['locator']>): Promise<string[]> =>
  header.evaluate((h) =>
    [...h.children].map((e) => {
      const el = e as HTMLElement
      if (el.classList.contains('overlay-buttons')) {
        const ids = [...el.querySelectorAll('[data-button-id]')].map((b) => (b as HTMLElement).dataset.buttonId)
        return `${el.dataset.group}:${ids.join(',')}`
      }
      if (el.classList.contains('overlay-divider')) return `divider:${el.dataset.before ?? ''}`
      return el.className.split(' ')[0]!
    })
  )

test('header slots: start after the title, Discuss, labelled, a divider, icons icon-only, close; both close sides', async ({ cockpit }) => {
  const { page } = cockpit
  await enable(cockpit, [TOOLBAR, 'overlay-toolbar'], [TYPEBUTTONS, 'overlay-type-buttons'])
  await run(cockpit, 'slots')

  const header = page.locator('.overlay[data-kind="html"] .overlay-header')
  await expect(header.locator('[data-button-id="read"]')).toBeVisible({ timeout: 15_000 })
  // The opener's labelled Ask before the type plugin's Done; in the icons the type button first, the opener's last.
  expect(await headerParts(header)).toEqual([
    'overlay-title',
    'start:mail',
    'overlay-spacer',
    'overlay-discuss',
    'labelled:ask,done',
    'divider:icons',
    'icons:read,open,more',
    'divider:close',
    'overlay-close'
  ])
  // Drawn in that order too, and the start button sits by the title, Discuss far from it.
  const x = async (sel: string): Promise<number> => (await header.locator(sel).first().boundingBox())!.x
  expect(await x('.overlay-title')).toBeLessThan(await x('[data-button-id="mail"]'))
  expect(await x('[data-button-id="mail"]')).toBeLessThan(await x('.overlay-discuss'))
  expect(await x('.overlay-discuss')).toBeLessThan(await x('[data-button-id="ask"]'))
  expect(await x('[data-button-id="done"]')).toBeLessThan(await x('[data-button-id="read"]'))
  expect(await x('[data-button-id="more"]')).toBeLessThan(await x('.overlay-close'))

  // A title with no titleStyle stays bold.
  await expect(header.locator('.overlay-title')).not.toHaveAttribute('data-title-style')
  expect(await header.locator('.overlay-title').evaluate((e) => getComputedStyle(e).fontWeight)).toBe('600')
  // Icon only: the label is the tooltip and the accessible name, no visible text.
  const read = header.getByRole('button', { name: 'Mark read' })
  await expect(read).toHaveAttribute('title', 'Mark read')
  await expect(read).toHaveText('')
  await expect(header.getByRole('button', { name: 'Open in browser' })).toHaveText('')
  // An icon that cannot draw (the .svg is missing) shows its label instead of an empty square.
  await expect(header.locator('[data-button-id="more"]')).toHaveText('More actions')
  // Labelled ones show their text.
  await expect(header.locator('[data-button-id="mail"]')).toHaveText('The mail')
  await expect(header.locator('[data-button-id="ask"]')).toHaveText('Ask')

  // Clicks reach the opener and the type plugin wherever the button sits.
  await read.click()
  await header.getByRole('button', { name: 'Open in browser' }).click()
  await header.getByRole('button', { name: 'The mail' }).click()
  await expect.poll(() => notes(cockpit)).toEqual(expect.arrayContaining(['slot read clicked', 'slot open clicked', 'slot mail clicked']))

  // The close side on the left: ✕ first, the rest in the same order, no divider before an absent ✕.
  // (Settings' own channel, as its combobox sends it; the dialog over the overlay is tab-close-side.spec.ts's.)
  await page.evaluate(() =>
    (window as unknown as { cockpit: { invoke: (c: string, p: unknown) => Promise<unknown> } }).cockpit.invoke('settings.tabCloseSideSet', { value: 'left' })
  )
  await expect
    .poll(() => headerParts(header))
    .toEqual([
      'overlay-close',
      'overlay-title',
      'start:mail',
      'overlay-spacer',
      'overlay-discuss',
      'labelled:ask,done',
      'divider:icons',
      'icons:read,open,more'
    ])
})

test('toggles and the switch: pressed state, one segmented control, Discuss the accent; the header is 45 px', async ({ cockpit }) => {
  const { page } = cockpit
  await enable(cockpit, [TOOLBAR, 'overlay-toolbar'], [TYPEBUTTONS, 'overlay-type-buttons'])
  await run(cockpit, 'switch')

  const header = page.locator('.overlay[data-kind="html"] .overlay-header')
  await expect(header.locator('[data-button-id="mail"]')).toBeVisible({ timeout: 15_000 })
  // The opener's pressed start toggle and the type plugin's start toggle: one group, in that order, both by the title.
  const segment = header.locator('.overlay-segment')
  await expect(segment).toHaveCount(1)
  await expect(segment).toHaveAttribute('role', 'group')
  // Named by its halves: a nameless group reads as a bare "group".
  await expect(segment).toHaveAttribute('aria-label', 'Issue WEB-1 or The mail')
  await expect(segment.locator('[data-button-id]')).toHaveText(['Issue WEB-1', 'The mail'])
  await expect(header.locator('[data-button-id="issue"]')).toHaveAttribute('aria-pressed', 'true')
  await expect(header.locator('[data-button-id="mail"]')).toHaveAttribute('aria-pressed', 'false')
  expect(await headerParts(header)).toEqual([
    'overlay-title',
    'start:issue,mail',
    'overlay-spacer',
    'overlay-discuss',
    'labelled:ask',
    'divider:close',
    'overlay-close'
  ])
  // The title names the source (titleStyle 'source'): small and subtle, not the bold of an item's title.
  const title = header.locator('.overlay-title')
  await expect(title).toHaveText('◆ Jira')
  await expect(title).toHaveAttribute('data-title-style', 'source')
  expect(await title.evaluate((e) => [getComputedStyle(e).fontSize, getComputedStyle(e).fontWeight])).toEqual(['12px', '400'])
  expect(
    await title.evaluate((e) => {
      const probe = document.createElement('span')
      probe.style.color = 'var(--cc-fg-subtle)'
      e.append(probe)
      const subtle = getComputedStyle(probe).color
      probe.remove()
      return getComputedStyle(e).color === subtle
    })
  ).toBe(true)
  // Pressed reads in the text colour too (the accent), not only a faint fill.
  const color = (sel: string): Promise<string> => header.locator(sel).evaluate((e) => getComputedStyle(e).color)
  const accent = await header.locator('.overlay-discuss-main').evaluate((e) => getComputedStyle(e).backgroundColor)
  expect(await color('[data-button-id="issue"]')).toBe(accent)
  expect(await color('[data-button-id="mail"]')).not.toBe(accent)
  // Hovered, the pressed half stays pressed.
  await header.locator('[data-button-id="issue"]').hover()
  expect(await color('[data-button-id="issue"]')).toBe(accent)

  // The labelled toggle: the opener flips it with setButtons, and the header follows.
  const ask = header.getByRole('button', { name: 'Ask' })
  await expect(ask).toHaveAttribute('aria-pressed', 'false')
  await ask.click()
  await expect(ask).toHaveAttribute('aria-pressed', 'true')
  expect(await color('[data-button-id="ask"]')).toBe(accent)
  await expect.poll(() => notes(cockpit)).toContain('ask pressed true')
  await header.getByRole('button', { name: 'The mail' }).click()
  await expect.poll(() => notes(cockpit)).toContain('switch mail clicked')
  // Its run's { notice } shows here as a toast (a status, not an error), and goes by itself.
  const toast = page.locator('.overlay-notice')
  await expect(toast).toHaveText('Marked unread')
  await expect(toast).toHaveAttribute('role', 'status')
  await expect(toast).not.toHaveAttribute('data-error')
  // QA: the toast is on top of the open overlay, so it can be read. pointer-events is switched on only to ask.
  expect(
    await toast.evaluate((el: HTMLElement) => {
      el.style.pointerEvents = 'auto'
      const r = el.getBoundingClientRect()
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + 4)
      el.style.pointerEvents = ''
      return hit === el ? 'the toast' : `covered by .${hit?.className}`
    }),
  ).toBe('the toast')
  // A thrown refusal shows the same way, as an error the person can read; the overlay stays.
  await expect(header.locator('[data-button-id="mail"]')).not.toHaveAttribute('aria-busy', 'true')
  await header.getByRole('button', { name: 'The mail' }).click()
  await expect(toast).toHaveText('Only the owner can switch to the mail')
  await expect(toast).toHaveAttribute('role', 'alert')
  await expect(toast).toHaveAttribute('data-error', 'true')
  await expect(header).toBeVisible()
  await expect(toast).toHaveCount(0, { timeout: 10_000 })

  // Discuss: the accent, "→ Discuss with Claude"; "→ Discuss" in a narrow header.
  const discussMain = header.locator('.overlay-discuss-main')
  await expect(discussMain).toHaveClass(/cc-primary/)
  await expect(header.locator('.overlay-discuss-more')).toHaveClass(/cc-primary/)
  await expect(discussMain).toHaveText('→Discuss with Claude')
  await expect(discussMain.locator('.overlay-discuss-long')).toBeVisible()
  // The mock-up's bar: 28 px controls in a 45 px row.
  expect((await header.boundingBox())!.height).toBe(45)
  expect((await ask.boundingBox())!.height).toBe(28)
  expect((await discussMain.boundingBox())!.height).toBe(28)
  await header.evaluate((h) => {
    h.style.width = '600px'
  })
  await expect(discussMain.locator('.overlay-discuss-long')).toBeHidden()
  await expect(discussMain).toBeVisible()
})

const mainPart = (c: Cockpit) => c.page.locator('.overlay .overlay-discuss').getByRole('button', { name: 'Discuss in a new Claude session' })
const menuPart = (c: Cockpit) => c.page.locator('.overlay .overlay-discuss').getByRole('button', { name: 'Discuss in an existing session' })
const menu = (c: Cockpit) => c.page.getByRole('dialog', { name: 'Discuss in an existing session' })

/** Opens the ▾ menu of the top overlay, picks nothing (the preselection stays) and sends. */
async function discuss(c: Cockpit): Promise<void> {
  await menuPart(c).click()
  const popover = menu(c)
  await expect(popover).toBeVisible()
  await expect(popover.getByRole('option', { name: 'New session' })).toHaveCount(0)
  await expect(popover.getByLabel('Note (optional)')).toHaveCount(0)
  await popover.getByRole('button', { name: 'Send' }).click()
}

const claudeTab = async (c: Cockpit): Promise<string> => {
  const [first] = await c.hook<Array<{ tabId: string }>>('sessions', c.projectDir)
  if (!first) throw new Error('no Claude tab')
  return first.tabId
}

test('Discuss to an existing tab: delivered to a waiting tab, queued for a working one', async ({ cockpit }) => {
  const { page } = cockpit
  await enable(cockpit, [TOOLBAR, 'overlay-toolbar'])
  await cockpit.newTab('claude')
  await expect
    .poll(async () => (await cockpit.hook<Array<{ status: string }>>('sessions', cockpit.projectDir))[0]?.status, { timeout: 15_000 })
    .toBe('waiting')
  await cockpit.typeLine('/prompt first')
  await cockpit.typeLine('/stop')
  // The Stop hook ran: the status was "waiting" before the prompt too, so the poll alone could pass
  // before the fake read the two lines and catch the tab working (the Discuss then queued).
  await cockpit.waitForTerminalText('FAKE-CLAUDE hook Stop')
  await expect
    .poll(async () => (await cockpit.hook<Array<{ status: string }>>('sessions', cockpit.projectDir))[0]?.status)
    .toBe('waiting')
  const tabId = await claudeTab(cockpit)

  // Waiting: the text goes straight in as one paste, with the About: head, the opener's context.
  await run(cockpit, 'thing')
  await discuss(cockpit)
  await expect(page.locator('.overlay')).toHaveCount(0)
  await expect.poll(() => notes(cockpit)).toContain(`thing ${JSON.stringify({ kind: 'discussed', tabId, queued: false })}`)
  await expect.poll(() => cockpit.pastes().length).toBe(1)
  const [pasted] = cockpit.pastes()
  expect(pasted).toContain('About: Thing')
  expect(pasted).toContain('e2e-thing: id=t1')
  expect(pasted).toContain('context from the opener')

  // The fake submitted it, so the tab is working: the next one is queued and goes in on Stop.
  await expect
    .poll(async () => (await cockpit.hook<Array<{ status: string }>>('sessions', cockpit.projectDir))[0]?.status)
    .toBe('working')
  await run(cockpit, 'thing')
  await menuPart(cockpit).click()
  await expect(menu(cockpit).getByRole('option').first()).toContainText('queued — sent when it is free')
  await menuPart(cockpit).click()
  await expect(menu(cockpit)).toHaveCount(0)
  await discuss(cockpit)
  await expect(page.locator('.overlay')).toHaveCount(0)
  await expect.poll(() => notes(cockpit)).toContain(`thing ${JSON.stringify({ kind: 'discussed', tabId, queued: true })}`)
  expect(cockpit.pastes()).toHaveLength(1)
  await cockpit.typeLine('/stop')
  await expect.poll(() => cockpit.pastes().length).toBe(2)
  expect(cockpit.pastes()[1]).toContain('About: Thing')
})

test('Discuss main part opens a new Claude tab with the text as its prompt and selects it, no popover', async ({ cockpit }) => {
  const { page } = cockpit
  await enable(cockpit, [TOOLBAR, 'overlay-toolbar'])
  // A shell tab is selected, so the new Claude tab being selected afterwards is a change.
  await cockpit.newTab('shell')
  await cockpit.waitForTerminalText('FAKE-SHELL ready')
  expect(cockpit.claudeRuns()).toEqual([])

  await run(cockpit, 'thing')
  // No Claude tab: the ▾ part is disabled and says why.
  await expect(menuPart(cockpit)).toBeDisabled()
  await expect(menuPart(cockpit)).toHaveAttribute('title', /No Claude session/)
  await mainPart(cockpit).click()
  await expect(page.locator('.overlay')).toHaveCount(0)
  await expect(menu(cockpit)).toHaveCount(0)
  await expect.poll(() => cockpit.claudeRuns().length, { timeout: 15_000 }).toBe(1)
  const argv = cockpit.claudeRuns()[0]!
  const prompt = argv[argv.indexOf('--') + 1]
  expect(prompt).toContain('About: Thing')
  expect(prompt).toContain('context from the opener')

  await expect.poll(() => notes(cockpit)).toContainEqual(expect.stringMatching(/^thing \{"kind":"discussed","tabId":"[^"]+","queued":false\}$/))
  const tabs = page.getByRole('tab')
  await expect(tabs).toHaveCount(2)
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')
  await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'false')
})

test('Discuss menu keys: Alt+ArrowDown opens it, Esc closes it and gives focus back; Enter in the list sends', async ({ cockpit }) => {
  const { page } = cockpit
  await enable(cockpit, [TOOLBAR, 'overlay-toolbar'])
  await cockpit.newTab('claude')
  await expect
    .poll(async () => (await cockpit.hook<Array<{ status: string }>>('sessions', cockpit.projectDir))[0]?.status, { timeout: 15_000 })
    .toBe('waiting')
  await cockpit.typeLine('/prompt first')
  await cockpit.typeLine('/stop')
  // The Stop hook ran: the status was "waiting" before the prompt too, so the poll alone could pass
  // before the fake read the two lines and catch the tab working (the Discuss then queued).
  await cockpit.waitForTerminalText('FAKE-CLAUDE hook Stop')
  await expect
    .poll(async () => (await cockpit.hook<Array<{ status: string }>>('sessions', cockpit.projectDir))[0]?.status)
    .toBe('waiting')
  const tabId = await claudeTab(cockpit)
  await run(cockpit, 'thing')
  const popover = menu(cockpit)
  await mainPart(cockpit).focus()
  await page.keyboard.press('Alt+ArrowDown')
  await expect(popover).toBeVisible()
  // The window's selected Claude tab is preselected and has the focus.
  await expect(popover.getByRole('option')).toHaveCount(1)
  await expect(popover.getByRole('option').first()).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(popover).toHaveCount(0)
  await expect(page.locator('.overlay')).toHaveCount(1)
  await expect(menuPart(cockpit)).toBeFocused()
  expect(cockpit.pastes()).toHaveLength(0)

  await menuPart(cockpit).click()
  await expect(popover.getByRole('option').first()).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.locator('.overlay')).toHaveCount(0)
  await expect.poll(() => notes(cockpit)).toContain(`thing ${JSON.stringify({ kind: 'discussed', tabId, queued: false })}`)
  await expect.poll(() => cockpit.pastes().length).toBe(1)
  expect(cockpit.claudeRuns()).toHaveLength(1)
})

test('Discuss prompt: a global one ends both messages, a project override of "" switches it off', async ({ cockpit }) => {
  const { page } = cockpit
  await enable(cockpit, [TOOLBAR, 'overlay-toolbar'])
  const set = (channel: 'settings.discussPromptSet' | 'settings.projectDiscussPromptSet', value: string | null): Promise<void> =>
    page.evaluate(
      ([c, v]) => (window as unknown as { cockpit: { invoke(c: string, p: unknown): Promise<void> } }).cockpit.invoke(c as string, { value: v }),
      [channel, value] as const
    )
  await set('settings.discussPromptSet', 'Answer first; change nothing.')

  // New session: the prompt is the last thing of the first prompt.
  await run(cockpit, 'thing')
  await mainPart(cockpit).click()
  await expect.poll(() => cockpit.claudeRuns().length, { timeout: 15_000 }).toBe(1)
  const argv = cockpit.claudeRuns()[0]!
  expect(argv[argv.indexOf('--') + 1]).toMatch(/context from the opener\n\nAnswer first; change nothing\.$/)

  // Existing tab: the same text through the gate, once the tab waits for input.
  await expect
    .poll(async () => (await cockpit.hook<Array<{ status: string }>>('sessions', cockpit.projectDir))[0]?.status, { timeout: 15_000 })
    .toBe('waiting')
  await cockpit.typeLine('/prompt first')
  await cockpit.typeLine('/stop')
  // The Stop hook ran: the status was "waiting" before the prompt too, so the poll alone could pass
  // before the fake read the two lines and catch the tab working (the Discuss then queued).
  await cockpit.waitForTerminalText('FAKE-CLAUDE hook Stop')
  await expect
    .poll(async () => (await cockpit.hook<Array<{ status: string }>>('sessions', cockpit.projectDir))[0]?.status)
    .toBe('waiting')
  await run(cockpit, 'thing')
  await discuss(cockpit)
  await expect.poll(() => cockpit.pastes().length).toBe(1)
  expect(cockpit.pastes()[0]).toContain('context from the opener\n\nAnswer first; change nothing.')

  // The project's own empty prompt switches it off for this project.
  await set('settings.projectDiscussPromptSet', '')
  await expect
    .poll(async () => (await cockpit.hook<Array<{ status: string }>>('sessions', cockpit.projectDir))[0]?.status)
    .toBe('working')
  await cockpit.typeLine('/stop')
  await expect.poll(() => cockpit.pastes().length).toBeGreaterThanOrEqual(1)
  await run(cockpit, 'thing')
  await mainPart(cockpit).click()
  await expect.poll(() => cockpit.claudeRuns().length, { timeout: 15_000 }).toBe(2)
  const second = cockpit.claudeRuns()[1]!
  const text = second[second.indexOf('--') + 1]!
  expect(text.endsWith('context from the opener')).toBe(true)
})
