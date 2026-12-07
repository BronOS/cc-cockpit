// Plugin terminal buttons (design.md §3 "Plugin terminal buttons"): the shared rules, the pane's model and main's two
// channels. The click is the person's gesture handed to one plugin; these pin what main's check refuses.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { registerTerminalButtonHandlers, type TerminalButtonHandlerDeps } from '../../src/main/ipc/terminal-button-handlers'
import type { CallView, IpcRouter } from '../../src/main/ipc/router'
import {
  splitTerminalButtonKey,
  terminalButtonClickCheck,
  terminalButtonKey,
  terminalButtonOrder,
  terminalButtonTitleProblem,
  type TerminalButtonCatalog
} from '../../src/shared/terminal-buttons'
import { buttonsAt, buttonsBottom, terminalButtonsFor } from '../../src/renderer/tabs/terminal-buttons'

const A = 'aaaaaaaaaaaaaaaa'
const note = { id: 'note', title: 'Annotate last reply', icon: 'annotate' as const, kinds: ['claude' as const] }
const ask = { id: 'ask', title: 'Ask', icon: 'chat' as const, kinds: ['claude' as const] }

const catalog = (): TerminalButtonCatalog => ({
  items: [
    { key: 'a.alpha/ask', pluginName: 'Alpha', title: 'Ask', icon: 'chat', position: 'bottom-right' },
    { key: 'cockpit.annotate/note', pluginName: 'Annotate', title: 'Annotate last reply', icon: 'annotate', position: 'top-right' }
  ]
})

describe('keys and titles', () => {
  it('joins and splits at the last slash, with a checked button id', () => {
    expect(terminalButtonKey('cockpit.annotate', 'note')).toBe('cockpit.annotate/note')
    expect(splitTerminalButtonKey('cockpit.annotate/note')).toEqual({ pluginId: 'cockpit.annotate', buttonId: 'note' })
    for (const bad of ['note', '/note', 'a/b/note', 'a.b/Note', 'a.b/', 42, null, `a.b/${'x'.repeat(200)}`]) {
      expect(splitTerminalButtonKey(bad), String(bad)).toBeUndefined()
    }
  })

  it('a title is plain text and not blank', () => {
    expect(terminalButtonTitleProblem('Annotate last reply')).toBeNull()
    expect(terminalButtonTitleProblem('  ')).toMatch(/blank/)
    expect(terminalButtonTitleProblem('Note' + String.fromCharCode(0x202e))).toMatch(/plain text/)
    expect(terminalButtonTitleProblem('a\u0007')).toMatch(/plain text/)
  })
})

describe('the catalogue order', () => {
  it('by plugin name (case aside, then id), each plugin in manifest order', () => {
    const items = terminalButtonOrder([
      { id: 'z.zeta', name: 'Zeta', buttons: [note] },
      { id: 'b.two', name: 'alpha', buttons: [note] },
      { id: 'a.one', name: 'Alpha', buttons: [note, ask] }
    ])
    expect(items.map((i) => i.key)).toEqual(['a.one/note', 'a.one/ask', 'b.two/note', 'z.zeta/note'])
    expect(items[0]).toEqual({ key: 'a.one/note', pluginName: 'Alpha', title: 'Annotate last reply', icon: 'annotate', position: 'bottom-right' })
  })

  it("keeps the plugin's corner, bottom-right when it names none", () => {
    const items = terminalButtonOrder([{ id: 'a.one', name: 'One', buttons: [note, { ...ask, position: 'top-right' }] }])
    expect(items.map((i) => i.position)).toEqual(['bottom-right', 'top-right'])
  })
})

describe('the click check', () => {
  it('only a key in the live catalogue, on a Claude tab of the window', () => {
    expect(terminalButtonClickCheck(catalog(), 'cockpit.annotate/note', 'claude')).toEqual({ ok: true, pluginId: 'cockpit.annotate', buttonId: 'note' })
    expect(terminalButtonClickCheck(catalog(), 'cockpit.annotate/other', 'claude')).toEqual({ ok: false, why: 'gone' })
    expect(terminalButtonClickCheck(catalog(), 'evil.plugin/note', 'claude')).toEqual({ ok: false, why: 'gone' })
    expect(terminalButtonClickCheck(catalog(), 'not a key', 'claude')).toEqual({ ok: false, why: 'gone' })
    for (const kind of ['shell', 'command', 'page', undefined]) {
      expect(terminalButtonClickCheck(catalog(), 'cockpit.annotate/note', kind)).toEqual({ ok: false, why: 'not-claude' })
    }
  })
})

describe("the pane's model", () => {
  it('a Claude tab draws the catalogue in order; any other kind, or no catalogue, draws none', () => {
    expect(terminalButtonsFor('claude', catalog())).toEqual([
      { key: 'a.alpha/ask', icon: 'chat', position: 'bottom-right', name: 'Ask', tooltip: 'Ask (Alpha)' },
      { key: 'cockpit.annotate/note', icon: 'annotate', position: 'top-right', name: 'Annotate last reply', tooltip: 'Annotate last reply (Annotate)' }
    ])
    // Split by corner, each in catalogue order.
    const drawn = terminalButtonsFor('claude', catalog())
    expect(buttonsAt(drawn, 'bottom-right').map((b) => b.key)).toEqual(['a.alpha/ask'])
    expect(buttonsAt(drawn, 'top-right').map((b) => b.key)).toEqual(['cockpit.annotate/note'])
    expect(terminalButtonsFor('claude', null)).toEqual([])
    expect(terminalButtonsFor('claude', { items: [] })).toEqual([])
    for (const kind of ['shell', 'command', 'page'] as const) expect(terminalButtonsFor(kind, catalog())).toEqual([])
  })

  it('sits 4 rows plus 12 px up, above Claude Code\'s prompt box', () => {
    expect(buttonsBottom()).toBe('calc(4 * var(--cc-term-row, 17px) + 12px)')
  })
})

describe("main's channels", () => {
  type Fn = (ctx: { projectId: string }, payload: unknown, view: CallView) => unknown
  let handlers: Map<string, Fn>
  let deps: TerminalButtonHandlerDeps
  const owner = { viewId: 'desktop', who: 'owner', remote: false } as unknown as CallView
  const call = (channel: string, payload: unknown, view: CallView = owner): unknown => handlers.get(channel)!({ projectId: A }, payload, view)
  const kinds = new Map<string, string>([
    ['t1', 'claude'],
    ['s1', 'shell']
  ])

  const setup = (server = false): void => {
    handlers = new Map()
    const router = { handleProject: (channel: string, fn: Fn) => void handlers.set(channel, fn) } as unknown as IpcRouter
    deps = {
      server,
      catalog: () => catalog(),
      // Another project's tab answers as unknown (TabManager.kindOf looks in the caller's project only).
      kindOf: (_projectId, tabId) => kinds.get(tabId),
      terminalButtonClick: vi.fn(() => true)
    }
    registerTerminalButtonHandlers(router, deps)
  }
  beforeEach(() => setup())

  it("lists the window's catalogue", () => {
    expect(call('terminalButtons.list', undefined)).toEqual(catalog())
  })

  it('hands a click on a drawn key over a Claude tab to the host manager', () => {
    expect(call('terminalButtons.click', { tabId: 't1', key: 'cockpit.annotate/note' })).toBe(true)
    expect(deps.terminalButtonClick).toHaveBeenCalledWith(A, 't1', 'cockpit.annotate/note')
  })

  it('a foreign, unknown or made-up key, a shell tab or an unknown tab does nothing', () => {
    expect(call('terminalButtons.click', { tabId: 't1', key: 'evil.plugin/note' })).toBe(false)
    expect(call('terminalButtons.click', { tabId: 't1', key: 'cockpit.annotate/gone' })).toBe(false)
    expect(call('terminalButtons.click', { tabId: 't1', key: 'not a key' })).toBe(false)
    expect(call('terminalButtons.click', { tabId: 's1', key: 'cockpit.annotate/note' })).toBe(false)
    expect(call('terminalButtons.click', { tabId: 'other-project-tab', key: 'cockpit.annotate/note' })).toBe(false)
    expect(() => call('terminalButtons.click', { tabId: 't1', key: 42 })).toThrow(/key must be/)
    expect(() => call('terminalButtons.click', { key: 'cockpit.annotate/note' })).toThrow()
    expect(deps.terminalButtonClick).not.toHaveBeenCalled()
  })

  it('refuses a browser view, a guest and server mode on both channels', () => {
    const remote = { viewId: 'v1', who: 'owner', remote: true } as unknown as CallView
    const guest = { viewId: 'v2', who: { guest: 'g' }, remote: true } as unknown as CallView
    // A desktop-bound view that is somehow not the owner's (fail closed: `who` decides, never `remote` alone).
    const notOwner = { viewId: 'desktop', who: { guest: 'g' }, remote: false } as unknown as CallView
    for (const view of [remote, guest, notOwner]) {
      expect(() => call('terminalButtons.list', undefined, view)).toThrow(/only the desktop window/)
      expect(() => call('terminalButtons.click', { tabId: 't1', key: 'cockpit.annotate/note' }, view)).toThrow(/only the desktop window/)
    }
    setup(true)
    expect(() => call('terminalButtons.list', undefined)).toThrow(/only the desktop window/)
    expect(() => call('terminalButtons.click', { tabId: 't1', key: 'cockpit.annotate/note' })).toThrow(/only the desktop window/)
    expect(deps.terminalButtonClick).not.toHaveBeenCalled()
  })
})
