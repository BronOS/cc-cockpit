// Plugin tab toggles (design.md §3 "Plugin tab toggles"): the shared rules, the strip's model, main's three channels, the
// reply sink and the restore plan. The person's switch is main's to check; these pin what a check refuses.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerToggleHandlers, type ToggleHandlerDeps } from '../../src/main/ipc/toggle-handlers'
import type { CallView, IpcRouter } from '../../src/main/ipc/router'
import { createReplySink } from '../../src/main/sessions/reply-sink'
import { buildRestorePlan, tabRecordsOf } from '../../src/main/restore'
import type { TabInfo } from '../../src/shared/ipc'
import {
  MAX_REPLY_BYTES,
  capUtf8,
  checkUnavailableReason,
  replyOfStop,
  dropSavedPluginToggles,
  sameTabToggles,
  savedTabToggles,
  splitTabToggleKey,
  tabToggleKey,
  tabToggleRecordFields,
  type TabToggleCatalog,
  type TabToggleOn
} from '../../src/shared/tab-toggles'
import { markerWords, toggleMarkers, toggleMenuSections } from '../../src/renderer/tabs/tab-toggles'

const A = 'aaaaaaaaaaaaaaaa'
const RLO = String.fromCharCode(0x202e)

describe('keys', () => {
  it('joins and splits at the last slash, with a checked toggle id', () => {
    expect(tabToggleKey('bronos.speak', 'read')).toBe('bronos.speak/read')
    expect(splitTabToggleKey('bronos.speak/read')).toEqual({ pluginId: 'bronos.speak', toggleId: 'read' })
    for (const bad of ['', 'read', '/read', 'a.b/', 'a.b/Read', 'a/b/read', 'a.b/' + 'r'.repeat(33), 7, null, 'x'.repeat(130) + '/read-it-now']) {
      expect(splitTabToggleKey(bad), JSON.stringify(bad)).toBeUndefined()
    }
  })
})

describe('the saved record', () => {
  it('round-trips keys with their replies bit, and reads a hand-edited one leniently', () => {
    const on: TabToggleOn[] = [
      { key: 'a.one/read', replies: true },
      { key: 'a.two/mark', replies: false }
    ]
    const fields = tabToggleRecordFields(on)
    expect(fields).toEqual({ pluginToggles: ['a.one/read', 'a.two/mark'], pluginToggleReplies: ['a.one/read'] })
    expect(savedTabToggles(fields.pluginToggles, fields.pluginToggleReplies)).toEqual(on)
    expect(tabToggleRecordFields([])).toEqual({})
    // Junk, a duplicate and a reply bit for a key that is not on: dropped, never a thrown restore.
    expect(savedTabToggles(['a.one/read', 3, 'bad', 'a.one/read'], ['a.zzz/read', 'a.one/read'])).toEqual([{ key: 'a.one/read', replies: true }])
    expect(savedTabToggles('a.one/read', [])).toEqual([])
    expect(savedTabToggles(Array.from({ length: 50 }, (_, i) => `p${i}.x/t`), []).length).toBe(32)
  })

  it('compares switch lists by key and bit, in order', () => {
    expect(sameTabToggles([{ key: 'a/b', replies: true }], [{ key: 'a/b', replies: true }])).toBe(true)
    expect(sameTabToggles([{ key: 'a/b', replies: true }], [{ key: 'a/b', replies: false }])).toBe(false)
    expect(sameTabToggles(undefined, [])).toBe(true)
  })
})

describe('an uninstall in a saved record', () => {
  it("takes only that plugin's keys out of both fields, and the fields when they empty", () => {
    const record: Record<string, unknown> = { kind: 'claude', pluginToggles: ['a.one/read', 'b.two/mark', 7], pluginToggleReplies: ['a.one/read'] }
    expect(dropSavedPluginToggles(record, 'a.one')).toBe(true)
    expect(record).toEqual({ kind: 'claude', pluginToggles: ['b.two/mark', 7] })
    expect(dropSavedPluginToggles(record, 'a.one')).toBe(false)
    expect(dropSavedPluginToggles(record, 'b.two')).toBe(true)
    expect(record).toEqual({ kind: 'claude', pluginToggles: [7] })
    expect(dropSavedPluginToggles({ kind: 'shell' }, 'a.one')).toBe(false)
  })
})

describe('the reply text', () => {
  it('reads last_assistant_message, nothing for a missing, empty or non-string one', () => {
    expect(replyOfStop({ last_assistant_message: 'Done.' })).toEqual({ text: 'Done.', truncated: false })
    for (const p of [null, 'x', [], {}, { last_assistant_message: '   \n' }, { last_assistant_message: 3 }]) {
      expect(replyOfStop(p), JSON.stringify(p)).toBeUndefined()
    }
  })

  it('caps at 64 KiB of UTF-8, cut on a character boundary, never inside one', () => {
    const ascii = 'a'.repeat(MAX_REPLY_BYTES + 5)
    expect(replyOfStop({ last_assistant_message: ascii })).toEqual({ text: 'a'.repeat(MAX_REPLY_BYTES), truncated: true })
    // A 4-byte emoji straddling the cap: the whole emoji goes, no replacement character is left.
    const emoji = String.fromCodePoint(0x1f600)
    const cut = capUtf8('ab' + emoji, 4)
    expect(cut).toEqual({ text: 'ab', truncated: true })
    const two = capUtf8('é'.repeat(10), 7)
    expect(two).toEqual({ text: 'ééé', truncated: true })
    expect(new TextEncoder().encode(two.text).length).toBeLessThanOrEqual(7)
    expect(capUtf8('ok', 10)).toEqual({ text: 'ok', truncated: false })
  })
})

describe('the unavailable reason', () => {
  it('is plain, trimmed, 1-120 characters, or null to clear', () => {
    expect(checkUnavailableReason(null)).toEqual({ ok: true, value: null })
    expect(checkUnavailableReason('  No voice installed ')).toEqual({ ok: true, value: 'No voice installed' })
    for (const bad of ['', '   ', 'x'.repeat(121), 'two' + RLO, 'a\nb', 3, undefined]) {
      expect(checkUnavailableReason(bad).ok, JSON.stringify(bad)).toBe(false)
    }
  })
})

const claudeTab = (over: Partial<TabInfo> = {}): TabInfo => ({ id: 't1', kind: 'claude', cwd: '/p', gen: 1, ...over }) as TabInfo
const catalog = (over: Partial<TabToggleCatalog> = {}): TabToggleCatalog => ({
  items: [
    { key: 'a.speak/read', pluginName: 'Speak', title: 'Read aloud', icon: 'speaker', replies: true },
    { key: 'a.speak/mark', pluginName: 'Speak', title: 'Mark', icon: 'dot', replies: false, unavailable: 'Install a voice' },
    { key: 'b.other/x', pluginName: 'Other', title: 'X', icon: 'dot', replies: false }
  ],
  busy: [],
  ...over
})

describe("the strip's model", () => {
  it('a section per plugin, checked only when the stored bit matches, greyed only while off', () => {
    const tab = claudeTab({ pluginToggles: [{ key: 'a.speak/read', replies: true }, { key: 'a.speak/mark', replies: false }] })
    expect(toggleMenuSections(tab, catalog())).toEqual([
      {
        pluginId: 'a.speak',
        caption: 'Speak',
        items: [
          { key: 'a.speak/read', label: 'Read aloud', checked: true, replies: true, defaultOn: false },
          // On already: it can always be switched off, so not disabled; greyed with the reason.
          { key: 'a.speak/mark', label: 'Mark', checked: true, replies: false, defaultOn: false, unavailableReason: 'Install a voice' }
        ]
      },
      { pluginId: 'b.other', caption: 'Other', items: [{ key: 'b.other/x', label: 'X', checked: false, replies: false, defaultOn: false }] }
    ])
    const off = toggleMenuSections(claudeTab(), catalog())
    expect(off[0]!.items[1]).toEqual({ key: 'a.speak/mark', label: 'Mark', checked: false, replies: false, defaultOn: false, disabledReason: 'Install a voice' })
  })

  it('a switch that is on while its toggle is unavailable stays checked and enabled, greyed with the reason', () => {
    const tab = claudeTab({ pluginToggles: [{ key: 'a.speak/mark', replies: false }] })
    const mark = toggleMenuSections(tab, catalog())[0]!.items[1]!
    expect(mark).toEqual({ key: 'a.speak/mark', label: 'Mark', checked: true, replies: false, defaultOn: false, unavailableReason: 'Install a voice' })
  })

  it('"Turn on in new tabs" is ticked only for a default under the bit the toggle declares now, and never touches the switch', () => {
    const cat = catalog({ defaults: [{ key: 'a.speak/read', replies: true }, { key: 'b.other/x', replies: true }, { key: 'gone.x/y', replies: false }] })
    const items = toggleMenuSections(claudeTab(), cat).flatMap((s) => s.items)
    expect(items.map((i) => [i.key, i.defaultOn, i.checked])).toEqual([
      ['a.speak/read', true, false],
      ['a.speak/mark', false, false],
      // Ticked under replies: true, the toggle now declares false: not a default as it stands.
      ['b.other/x', false, false]
    ])
  })

  it('a switch stored under another replies bit shows off, with no marker', () => {
    const tab = claudeTab({ pluginToggles: [{ key: 'a.speak/read', replies: false }] })
    expect(toggleMenuSections(tab, catalog())[0]!.items[0]!.checked).toBe(false)
    expect(toggleMarkers(tab, catalog())).toEqual([])
  })

  it('markers for the switches that are on, busy from the catalogue; none for a shell tab or with no catalogue', () => {
    const tab = claudeTab({ pluginToggles: [{ key: 'a.speak/read', replies: true }, { key: 'gone.plugin/read', replies: true }] })
    const markers = toggleMarkers(tab, catalog({ busy: [{ tabId: 't1', key: 'a.speak/read' }] }))
    expect(markers.map((m) => [m.key, m.icon, m.busy])).toEqual([['a.speak/read', 'speaker', true]])
    expect(markerWords(markers)).toBe('Read aloud on, working')
    expect(toggleMarkers(tab, null)).toEqual([])
    expect(toggleMenuSections(tab, null)).toEqual([])
    expect(toggleMenuSections(claudeTab({ kind: 'shell' }), catalog())).toEqual([])
  })
})

describe('main\'s channels', () => {
  type Fn = (ctx: { projectId: string }, payload: unknown, view: CallView) => unknown
  let handlers: Map<string, Fn>
  let deps: ToggleHandlerDeps & { stored: TabToggleOn[] }
  const owner = { viewId: 'desktop', who: 'owner', remote: false } as unknown as CallView
  const call = (channel: string, payload: unknown, view: CallView = owner): unknown => handlers.get(channel)!({ projectId: A }, payload, view)

  const setup = (server = false): void => {
    handlers = new Map()
    const router = { handleProject: (channel: string, fn: Fn) => void handlers.set(channel, fn) } as unknown as IpcRouter
    const stored: TabToggleOn[] = []
    deps = {
      stored,
      server,
      catalog: () => catalog(),
      togglesOf: () => stored.map((t) => ({ ...t })),
      setToggle: vi.fn((_p: string, _t: string, key: string, on: boolean, replies: boolean) => {
        const at = stored.findIndex((t) => t.key === key)
        if (at >= 0) stored.splice(at, 1)
        if (on) stored.push({ key, replies })
        return on
      }),
      markerClick: vi.fn(() => true),
      setDefault: vi.fn((key: string, on: boolean, replies: boolean) => {
        const at = defaults.findIndex((t) => t.key === key)
        if (at >= 0) defaults.splice(at, 1)
        if (on) defaults.push({ key, replies })
        return on
      })
    }
    registerToggleHandlers(router, deps)
  }
  const defaults: TabToggleOn[] = []
  beforeEach(() => void defaults.splice(0))

  it("stores main's replies bit, and refuses a switch-on whose shown bit is stale or missing", () => {
    setup()
    // The plugin updated to read replies after the menu was drawn without: the person never saw that switch.
    expect(() => call('tabs.pluginToggle', { tabId: 't1', key: 'a.speak/read', on: true, replies: false })).toThrow(/changed since the menu showed it/)
    expect(() => call('tabs.pluginToggle', { tabId: 't1', key: 'a.speak/read', on: true })).toThrow(/replies must be/)
    expect(deps.setToggle).not.toHaveBeenCalled()
    expect(call('tabs.pluginToggle', { tabId: 't1', key: 'a.speak/read', on: true, replies: true })).toBe(true)
    expect(deps.stored).toEqual([{ key: 'a.speak/read', replies: true }])
    // Off needs no bit: it always works.
    expect(call('tabs.pluginToggle', { tabId: 't1', key: 'a.speak/read', on: false })).toBe(false)
  })

  it('refuses switching on an unavailable or unknown toggle; switching off always works', () => {
    setup()
    expect(() => call('tabs.pluginToggle', { tabId: 't1', key: 'a.speak/mark', on: true })).toThrow(/Install a voice/)
    expect(() => call('tabs.pluginToggle', { tabId: 't1', key: 'gone.plugin/read', on: true })).toThrow(/not available/)
    expect(call('tabs.pluginToggle', { tabId: 't1', key: 'gone.plugin/read', on: false })).toBe(false)
    expect(() => call('tabs.pluginToggle', { tabId: 't1', key: 'bad key', on: true })).toThrow(/key must be/)
    expect(() => call('tabs.pluginToggle', { tabId: 't1', key: 'a.speak/read', on: 'yes' })).toThrow(/on must be/)
  })

  it('a marker click reaches the plugin only for a switch drawn on (same replies bit)', () => {
    setup()
    expect(call('tabToggles.click', { tabId: 't1', key: 'a.speak/read' })).toBe(false)
    deps.stored.push({ key: 'a.speak/read', replies: false })
    expect(call('tabToggles.click', { tabId: 't1', key: 'a.speak/read' })).toBe(false)
    deps.stored.splice(0, 1, { key: 'a.speak/read', replies: true })
    expect(call('tabToggles.click', { tabId: 't1', key: 'a.speak/read' })).toBe(true)
    expect(deps.markerClick).toHaveBeenCalledTimes(1)
  })

  it('refuses a browser view, a guest and server mode on every channel', () => {
    const remote = { viewId: 'v1', who: 'owner', remote: true } as unknown as CallView
    const guest = { viewId: 'v2', who: { guest: 'g' }, remote: true } as unknown as CallView
    // A desktop-bound view that is somehow not the owner's (fail closed: `who` decides, never `remote` alone).
    const notOwner = { viewId: 'desktop', who: { guest: 'g' }, remote: false } as unknown as CallView
    setup()
    for (const view of [remote, guest, notOwner]) {
      expect(() => call('tabToggles.list', undefined, view)).toThrow(/only the desktop window/)
      expect(() => call('tabs.pluginToggle', { tabId: 't1', key: 'a.speak/read', on: true }, view)).toThrow(/only the desktop window/)
      expect(() => call('tabToggles.click', { tabId: 't1', key: 'a.speak/read' }, view)).toThrow(/only the desktop window/)
      expect(() => call('tabToggles.setDefault', { key: 'a.speak/read', on: true, replies: true }, view)).toThrow(/only the desktop window/)
      expect(() => call('tabToggles.setDefault', { key: 'a.speak/read', on: false }, view)).toThrow(/only the desktop window/)
    }
    setup(true)
    expect(() => call('tabToggles.list', undefined)).toThrow(/only the desktop window/)
    expect(() => call('tabs.pluginToggle', { tabId: 't1', key: 'a.speak/read', on: false })).toThrow(/only the desktop window/)
    expect(() => call('tabToggles.setDefault', { key: 'a.speak/read', on: true, replies: true })).toThrow(/only the desktop window/)
    expect(deps.setToggle).not.toHaveBeenCalled()
    expect(deps.setDefault).not.toHaveBeenCalled()
  })

  it("records a default with main's bit, refuses an unknown key or a stale or missing bit, and never touches a tab", () => {
    setup()
    expect(() => call('tabToggles.setDefault', { key: 'a.speak/read', on: true, replies: false })).toThrow(/changed since the menu showed it/)
    expect(() => call('tabToggles.setDefault', { key: 'a.speak/read', on: true })).toThrow(/replies must be/)
    expect(() => call('tabToggles.setDefault', { key: 'gone.plugin/read', on: true, replies: false })).toThrow(/not available/)
    expect(() => call('tabToggles.setDefault', { key: 'bad key', on: true, replies: false })).toThrow(/key must be/)
    expect(() => call('tabToggles.setDefault', { key: 'a.speak/read', on: 'yes', replies: true })).toThrow(/on must be/)
    expect(deps.setDefault).not.toHaveBeenCalled()
    expect(call('tabToggles.setDefault', { key: 'a.speak/read', on: true, replies: true })).toBe(true)
    // Unavailable is the plugin's passing state: the default is recorded, and each new tab's gate skips it meanwhile.
    expect(call('tabToggles.setDefault', { key: 'a.speak/mark', on: true, replies: false })).toBe(true)
    expect(defaults).toEqual([
      { key: 'a.speak/read', replies: true },
      { key: 'a.speak/mark', replies: false }
    ])
    // Removing needs only the key, the plugin gone included.
    expect(call('tabToggles.setDefault', { key: 'gone.plugin/read', on: false })).toBe(false)
    expect(call('tabToggles.setDefault', { key: 'a.speak/read', on: false })).toBe(false)
    expect(defaults).toEqual([{ key: 'a.speak/mark', replies: false }])
    expect(deps.setToggle).not.toHaveBeenCalled()
  })
})

describe('the reply sink', () => {
  const entry = (toggles: TabToggleOn[], status = 'waiting') => ({ projectId: A, status, sessionId: 's-1', toggles })

  it('one delivery per switch that is on with replies; a marker-only switch carries no text', () => {
    const deliver = vi.fn(() => true)
    const sink = createReplySink({
      entry: () => entry([{ key: 'a.one/read', replies: true }, { key: 'a.two/mark', replies: false }, { key: 'a.three/read', replies: true }]),
      deliver
    })
    sink('t1', { last_assistant_message: 'hi' })
    expect(deliver.mock.calls).toEqual([
      [A, 't1', 'a.one/read', { sessionId: 's-1', text: 'hi', truncated: false }],
      [A, 't1', 'a.three/read', { sessionId: 's-1', text: 'hi', truncated: false }]
    ])
  })

  it('nothing for no switch, an unknown tab or no text; a throwing delivery does not stop the next or reach the hook', () => {
    const deliver = vi.fn(() => true)
    createReplySink({ entry: () => entry([]), deliver })('t1', { last_assistant_message: 'hi' })
    createReplySink({ entry: () => undefined, deliver })('t1', { last_assistant_message: 'hi' })
    createReplySink({ entry: () => entry([{ key: 'a.one/read', replies: true }]), deliver })('t1', null)
    expect(deliver).not.toHaveBeenCalled()
    const log = vi.fn()
    const flaky = vi.fn().mockImplementationOnce(() => {
      throw new Error('host gone')
    })
    const sink = createReplySink({ entry: () => entry([{ key: 'a.one/read', replies: true }, { key: 'a.two/read', replies: true }]), deliver: flaky, log })
    expect(() => sink('t1', { last_assistant_message: 'hi' })).not.toThrow()
    expect(flaky).toHaveBeenCalledTimes(2)
    expect(log.mock.calls[0]![0]).toMatch(/a.one\/read failed: host gone/)
  })
})

describe('the reply sink and a dead process', () => {
  it('a late Stop of a process that already exited delivers nothing', () => {
    const deliver = vi.fn(() => true)
    const sink = createReplySink({ entry: () => ({ projectId: A, status: 'ended', toggles: [{ key: 'a.one/read', replies: true }] }), deliver })
    sink('t1', { last_assistant_message: 'from the old process' })
    expect(deliver).not.toHaveBeenCalled()
  })
})

describe('restore', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ccc-toggles-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it("saves a Claude tab's switches and brings back only the installed plugins' ones, with their bits", () => {
    const info = claudeTab({ cwd: dir, pluginToggles: [{ key: 'a.one/read', replies: true }, { key: 'gone.x/read', replies: false }] })
    const records = tabRecordsOf([info])
    expect(records[0]).toMatchObject({ pluginToggles: ['a.one/read', 'gone.x/read'], pluginToggleReplies: ['a.one/read'] })
    const plan = buildRestorePlan({ path: dir, tabs: records } as never, (id) => id === 'a.one')
    expect(plan[0]!.toggles).toEqual([{ key: 'a.one/read', replies: true }])
    // A shell record that somehow carries keys gets none (only a Claude tab has switches).
    const shell = buildRestorePlan({ path: dir, tabs: [{ kind: 'shell', pluginToggles: ['a.one/read'] }] } as never, () => true)
    expect(shell[0]!.toggles).toBeUndefined()
  })
})
