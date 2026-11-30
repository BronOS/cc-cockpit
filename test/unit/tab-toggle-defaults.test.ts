// The person's "Turn on in new tabs" defaults (main/tabs/tab-toggle-defaults.ts, design.md §3 "Plugin tab toggles"):
// the app.json store read leniently and capped, its one writer, the uninstall sweep, and which defaults a new tab gets
// (only the person's desktop Claude tab, outside server mode, through the click's gate).
import { describe, expect, it, vi } from 'vitest'
import { appPageMatcher, IpcRouter, webCaller, type IpcEventLike, type IpcMainLike } from '../../src/main/ipc/router'
import { registerToggleHandlers } from '../../src/main/ipc/toggle-handlers'
import type { SenderContext } from '../../src/main/windows/window-manager'
import { GUEST_CLASS } from '../../src/shared/guest-class'
import { REMOTE_CLASS } from '../../src/shared/ipc'
import { defaultsToApply, readTabToggleDefaults, TabToggleDefaults, type AppDefaultsFile } from '../../src/main/tabs/tab-toggle-defaults'
import { MAX_SAVED_TAB_TOGGLES, type TabToggleCatalog, type TabToggleOn } from '../../src/shared/tab-toggles'

function file(stored?: unknown, readOnly = false): AppDefaultsFile & { writes: number } {
  const data: { tabToggleDefaults?: unknown } = stored === undefined ? {} : { tabToggleDefaults: stored }
  const f = {
    data,
    readOnly,
    writes: 0,
    update(mutate: (a: typeof data) => void) {
      f.writes++
      mutate(data)
    }
  }
  return f
}

const catalog = (over: Partial<TabToggleCatalog> = {}): TabToggleCatalog => ({
  items: [
    { key: 'a.speak/read', pluginName: 'Speak', title: 'Read aloud', icon: 'speaker', replies: true },
    { key: 'a.speak/mark', pluginName: 'Speak', title: 'Mark', icon: 'dot', replies: false, unavailable: 'Install a voice' },
    { key: 'b.other/x', pluginName: 'Other', title: 'X', icon: 'dot', replies: false }
  ],
  busy: [],
  ...over
})

describe('the stored defaults', () => {
  it('read leniently: damaged entries dropped, a key once, capped; anything but an array is none', () => {
    expect(readTabToggleDefaults(undefined)).toEqual([])
    expect(readTabToggleDefaults({ key: 'a.speak/read', replies: true })).toEqual([])
    expect(
      readTabToggleDefaults([
        { key: 'a.speak/read', replies: true },
        'a.speak/mark',
        null,
        { key: 'no slash', replies: false },
        { key: 'a.speak/BAD', replies: false },
        { key: 'a.speak/x' },
        { key: 'a.speak/y', replies: 'yes' },
        { key: 'a.speak/read', replies: false },
        { key: 'b.other/x', replies: false, extra: 1 }
      ])
    ).toEqual([
      { key: 'a.speak/read', replies: true },
      { key: 'b.other/x', replies: false }
    ])
    const many = Array.from({ length: MAX_SAVED_TAB_TOGGLES + 10 }, (_, i) => ({ key: `p${i}.x/t`, replies: false }))
    expect(readTabToggleDefaults(many)).toHaveLength(MAX_SAVED_TAB_TOGGLES)
  })

  it('the writer records and removes one key, keeps the order, and leaves the file when none is left', () => {
    const f = file()
    const store = new TabToggleDefaults(f)
    expect(store.setTabToggleDefault('a.speak/read', true, true)).toBe(true)
    expect(store.setTabToggleDefault('b.other/x', true, false)).toBe(true)
    // Ticked again under another bit: one entry, the new bit.
    expect(store.setTabToggleDefault('a.speak/read', true, false)).toBe(true)
    expect(store.list()).toEqual([
      { key: 'b.other/x', replies: false },
      { key: 'a.speak/read', replies: false }
    ])
    expect(store.setTabToggleDefault('b.other/x', false, false)).toBe(false)
    expect(store.setTabToggleDefault('a.speak/read', false, false)).toBe(false)
    expect(f.data).toEqual({})
    expect(() => store.setTabToggleDefault('not a key', true, false)).toThrow(/not a plugin switch key/)
  })

  it('a damaged stored value is replaced whole by the next write, never merged into', () => {
    const f = file([{ key: 'a.speak/read', replies: true }, 'junk', { key: 'x' }])
    new TabToggleDefaults(f).setTabToggleDefault('b.other/x', true, false)
    expect(f.data.tabToggleDefaults).toEqual([
      { key: 'a.speak/read', replies: true },
      { key: 'b.other/x', replies: false }
    ])
  })

  it('refuses one past the cap and a read-only app.json (a default lost at restart is refused now)', () => {
    const full = Array.from({ length: MAX_SAVED_TAB_TOGGLES }, (_, i) => ({ key: `p${i}.x/t`, replies: false }))
    const store = new TabToggleDefaults(file(full))
    expect(() => store.setTabToggleDefault('a.speak/read', true, true)).toThrow(/too many/)
    // Re-ticking one already there is no growth.
    expect(store.setTabToggleDefault('p0.x/t', true, false)).toBe(true)
    const ro = file(undefined, true)
    expect(() => new TabToggleDefaults(ro).setTabToggleDefault('a.speak/read', true, true)).toThrow(/cannot be saved/)
    expect(ro.writes).toBe(0)
  })

  it("an uninstall drops that plugin's defaults only, and writes nothing when it had none", () => {
    const f = file([
      { key: 'a.speak/read', replies: true },
      { key: 'b.other/x', replies: false },
      { key: 'a.speak/mark', replies: false }
    ])
    const store = new TabToggleDefaults(f)
    expect(store.removePlugin('a.speak')).toBe(true)
    expect(store.list()).toEqual([{ key: 'b.other/x', replies: false }])
    const before = f.writes
    expect(store.removePlugin('c.none')).toBe(false)
    // A plugin id that is a prefix of another's is not that plugin.
    expect(store.removePlugin('b.oth')).toBe(false)
    expect(f.writes).toBe(before)
  })
})

describe("a running host's declarations", () => {
  const decl = (entries: Array<[string, Array<{ id: string; replies: boolean }>]>) => new Map(entries)

  it('v1 ticked, v2 another replies bit, v3 back: the default is gone for good, never back on by itself', () => {
    const f = file()
    const store = new TabToggleDefaults(f)
    store.setTabToggleDefault('a.speak/read', true, false)
    // v1 declares it as ticked: kept.
    expect(store.dropUndeclared(decl([['a.speak', [{ id: 'read', replies: false }]]]))).toBe(false)
    expect(store.list()).toEqual([{ key: 'a.speak/read', replies: false }])
    // v2 makes it read replies: dropped, not merely ignored.
    expect(store.dropUndeclared(decl([['a.speak', [{ id: 'read', replies: true }]]]))).toBe(true)
    expect(store.list()).toEqual([])
    // v3 back to the old bit: nothing was kept, so nothing applies to a new tab.
    store.dropUndeclared(decl([['a.speak', [{ id: 'read', replies: false }]]]))
    expect(store.list()).toEqual([])
    expect(defaultsToApply({ server: false, person: true, kind: 'claude', defaults: store.list(), catalog: catalog() })).toEqual([])
    expect(f.data).toEqual({})
  })

  it('drops a toggle the running plugin no longer declares; keeps plugins the host does not run and an empty map', () => {
    const store = new TabToggleDefaults(
      file([
        { key: 'a.speak/read', replies: true },
        { key: 'a.speak/gone', replies: false },
        { key: 'b.off/x', replies: false }
      ])
    )
    // No running host: nothing is known, nothing is dropped.
    expect(store.dropUndeclared(new Map())).toBe(false)
    // `b.off` is not running there (disabled, another project's): its default stays.
    expect(store.dropUndeclared(decl([['a.speak', [{ id: 'read', replies: true }]]]))).toBe(true)
    expect(store.list()).toEqual([
      { key: 'a.speak/read', replies: true },
      { key: 'b.off/x', replies: false }
    ])
  })

  it('a read-only app.json drops nothing (the creation gate still refuses the stale entry)', () => {
    const ro = file([{ key: 'a.speak/read', replies: false }], true)
    expect(new TabToggleDefaults(ro).dropUndeclared(decl([['a.speak', [{ id: 'read', replies: true }]]]))).toBe(false)
    expect(ro.writes).toBe(0)
  })
})

describe('which defaults a new tab starts with', () => {
  const defaults: TabToggleOn[] = [
    { key: 'a.speak/read', replies: true },
    { key: 'b.other/x', replies: false }
  ]
  const person = { server: false, person: true, kind: 'claude', defaults, catalog: catalog() }

  it("the person's new Claude tab on the desktop: every default that passes the click's gate, with main's bit", () => {
    expect(defaultsToApply(person)).toEqual(defaults)
  })

  it('none for a tab the person did not open on the desktop, a guest, a shell tab, or in server mode', () => {
    // `person: false` is every other open: a plugin's ctx.sessions.open, Discuss, Ask's Continue, the first tab, a
    // browser view's `tabs.create` (the router passes no `from`), restore and restart never reach createTab at all.
    expect(defaultsToApply({ ...person, person: false })).toEqual([])
    expect(defaultsToApply({ ...person, openedByGuest: 'g1' })).toEqual([])
    expect(defaultsToApply({ ...person, kind: 'shell' })).toEqual([])
    expect(defaultsToApply({ ...person, server: true })).toEqual([])
  })

  it('skips, silently, a default whose plugin is not live here, whose toggle is unavailable, or whose bit changed', () => {
    const stale: TabToggleOn[] = [
      { key: 'gone.plugin/read', replies: true },
      { key: 'a.speak/mark', replies: false },
      // Ticked when the toggle did not read replies; it does now: never applied under the old choice.
      { key: 'a.speak/read', replies: false },
      { key: 'b.other/x', replies: false }
    ]
    expect(defaultsToApply({ ...person, defaults: stale })).toEqual([{ key: 'b.other/x', replies: false }])
    // No host running in the window: an empty catalogue, nothing applies.
    expect(defaultsToApply({ ...person, catalog: { items: [], busy: [] } })).toEqual([])
  })
})

const APP_FILE = '/opt/cc-cockpit/out/renderer/index.html'
const APP_PAGE = 'file:///opt/cc-cockpit/out/renderer/index.html'
type Listener = (event: IpcEventLike, ...args: unknown[]) => unknown

class FakeIpcMain implements IpcMainLike {
  readonly handlers = new Map<string, Listener>()
  handle(channel: string, listener: Listener): void {
    this.handlers.set(channel, listener)
  }
  invoke(channel: string, senderId: number, args: unknown[] = [], senderFrame: IpcEventLike['senderFrame'] = { parent: null, url: APP_PAGE }): Promise<unknown> {
    const listener = this.handlers.get(channel)
    if (!listener) return Promise.reject(new Error(`no handler for ${channel}`))
    return Promise.resolve().then(() => listener({ sender: { id: senderId }, senderFrame }, ...args))
  }
}

describe('the channel through the real router', () => {
  const CTX: SenderContext = { kind: 'project', windowId: 1, projectId: 'p1' }
  function setup() {
    const ipc = new FakeIpcMain()
    const router = new IpcRouter(
      ipc,
      (id) => (id === 11 ? CTX : undefined),
      appPageMatcher({ kind: 'file', path: APP_FILE }),
      () => {},
      (windowId, projectId) => windowId === 1 && projectId === 'p1'
    )
    const setDefault = vi.fn(() => true)
    registerToggleHandlers(router, {
      server: false,
      catalog: () => catalog(),
      togglesOf: () => [],
      setToggle: () => false,
      markerClick: () => false,
      setDefault
    })
    return { ipc, router, setDefault }
  }
  const tick = { key: 'a.speak/read', on: true, replies: true }

  it("is `no` for browsers and guests, and takes only the shell page's top frame", async () => {
    expect(REMOTE_CLASS['tabToggles.setDefault']).toBe('no')
    expect(GUEST_CLASS['tabToggles.setDefault']).toEqual({ cls: 'no' })
    const { ipc, router, setDefault } = setup()
    await expect(ipc.invoke('tabToggles.setDefault', 11, [tick], { parent: {}, url: APP_PAGE })).rejects.toThrow(/refused/)
    await expect(ipc.invoke('tabToggles.setDefault', 11, [tick], { parent: null, url: 'cc-plugin://example.plugin/panel.html' })).rejects.toThrow()
    await expect(ipc.invoke('tabToggles.setDefault', 99, [tick])).rejects.toThrow()
    await expect(router.dispatch(webCaller(CTX, 'web:3', 'owner'), 'tabToggles.setDefault', tick)).rejects.toThrow()
    await expect(router.dispatch(webCaller(CTX, 'web:4', { guest: 'g1' }), 'tabToggles.setDefault', tick)).rejects.toThrow()
    expect(setDefault).not.toHaveBeenCalled()
    await expect(ipc.invoke('tabToggles.setDefault', 11, [tick])).resolves.toBe(true)
    expect(setDefault).toHaveBeenCalledWith('a.speak/read', true, true)
  })
})
