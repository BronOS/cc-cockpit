// ctx.tabToggles, ctx.sessions.onReply, SessionInfo.toggles and ctx.serverMode as a plugin sees them, against a fake
// main (design.md §3 "Plugin tab toggles"). Plugins share a host process: each must hear only its own.
import { describe, expect, it, vi } from 'vitest'
import { HostContexts } from '../../src/host/ctx'
import { parsePluginSpecs } from '../../src/host/loader'
import { hostSpec } from '../fakes/host-spec'

function setup() {
  const calls: [string, unknown][] = []
  const logs: [string, string, string][] = []
  const contexts = new HostContexts({
    log: (id, level, text) => void logs.push([id, level, text]),
    call: (method, params) => {
      calls.push([method, params])
      return method === 'sessions.list' ? Promise.resolve([{ tabId: 't1', status: 'waiting', toggles: ['read'] }]) : Promise.resolve(null)
    }
  })
  const one = contexts.create(hostSpec({ id: 'a.one', dir: '/d1', main: 'm.js', tabToggles: ['read', 'mark'] }))
  const two = contexts.create(hostSpec({ id: 'a.two', dir: '/d2', main: 'm.js', tabToggles: ['read'], serverMode: true }))
  return { contexts, one, two, calls, logs }
}

describe('ctx.tabToggles', () => {
  it('sends busy and unavailable for a declared toggle, with its own plugin id', async () => {
    const { one, calls } = setup()
    one.tabToggles!.setBusy('t1', 'read', true)
    one.tabToggles!.setUnavailable('mark', '  No voice yet ')
    one.tabToggles!.setUnavailable('mark', null)
    expect(calls).toEqual([
      ['tabToggles.setBusy', { pluginId: 'a.one', tabId: 't1', toggleId: 'read', busy: true }],
      ['tabToggles.setUnavailable', { pluginId: 'a.one', toggleId: 'mark', reason: 'No voice yet' }],
      ['tabToggles.setUnavailable', { pluginId: 'a.one', toggleId: 'mark', reason: null }]
    ])
  })

  it('throws at once for an undeclared toggle, a bad busy and a bad reason', () => {
    const { two } = setup()
    expect(() => two.tabToggles!.setBusy('t1', 'mark', true)).toThrow(/not one of this plugin's/)
    expect(() => two.tabToggles!.setBusy('', 'read', true)).toThrow(/tab id/)
    expect(() => two.tabToggles!.setBusy('t1', 'read', 'yes' as never)).toThrow(/busy must be/)
    expect(() => two.tabToggles!.setUnavailable('read', 'x'.repeat(121))).toThrow()
  })

  it("a marker click reaches only the named plugin's listeners; a throwing one is logged", () => {
    const { contexts, one, two, logs } = setup()
    const heardOne = vi.fn(() => {
      throw new Error('boom')
    })
    const heardTwo = vi.fn()
    one.tabToggles!.onMarkerClick(heardOne)
    const off = two.tabToggles!.onMarkerClick(heardTwo)
    contexts.handleEvent('tabToggles.click', { pluginId: 'a.one', tabId: 't1', toggleId: 'read' })
    expect(heardOne).toHaveBeenCalledWith({ tabId: 't1', toggleId: 'read' })
    expect(heardTwo).not.toHaveBeenCalled()
    expect(logs.some(([id, , text]) => id === 'a.one' && /onMarkerClick listener threw: boom/.test(text))).toBe(true)
    off()
    contexts.handleEvent('tabToggles.click', { pluginId: 'a.two', tabId: 't1', toggleId: 'read' })
    expect(heardTwo).not.toHaveBeenCalled()
  })
})

describe('ctx.sessions.onReply', () => {
  it("delivers a reply to the named plugin only, and nothing after its dispose", () => {
    const { contexts, one, two } = setup()
    const a = vi.fn()
    const b = vi.fn()
    one.sessions.onReply!(a)
    two.sessions.onReply!(b)
    contexts.handleEvent('sessions.reply', { pluginId: 'a.one', tabId: 't1', sessionId: 's', toggle: 'read', text: 'hi', truncated: false })
    expect(a).toHaveBeenCalledWith({ tabId: 't1', sessionId: 's', toggle: 'read', text: 'hi', truncated: false })
    expect(b).not.toHaveBeenCalled()
    // Malformed (main never sends it): dropped.
    contexts.handleEvent('sessions.reply', { pluginId: 'a.one', tabId: 't1', toggle: 'read', text: 3, truncated: false })
    expect(a).toHaveBeenCalledTimes(1)
    contexts.dispose('a.one')
    contexts.handleEvent('sessions.reply', { pluginId: 'a.one', tabId: 't1', toggle: 'read', text: 'again', truncated: false })
    expect(a).toHaveBeenCalledTimes(1)
  })
})

describe('SessionInfo.toggles', () => {
  it("each plugin's onChange sees its own switch ids only, never the by-plugin map", () => {
    const { contexts, one, two } = setup()
    const a = vi.fn()
    const b = vi.fn()
    one.sessions.onChange(a)
    two.sessions.onChange(b)
    contexts.handleEvent('sessions', {
      sessions: [
        { tabId: 't1', status: 'waiting', togglesByPlugin: { 'a.one': ['read', 'mark'], 'a.two': ['read'], 'a.three': ['x'] } },
        { tabId: 't2', status: 'working' }
      ]
    })
    expect(a.mock.calls[0]![0]).toEqual([{ tabId: 't1', status: 'waiting', toggles: ['read', 'mark'] }, { tabId: 't2', status: 'working' }])
    expect(b.mock.calls[0]![0]).toEqual([{ tabId: 't1', status: 'waiting', toggles: ['read'] }, { tabId: 't2', status: 'working' }])
    expect(JSON.stringify(a.mock.calls)).not.toContain('a.three')
  })
})

describe('ctx.serverMode', () => {
  it("is main's flag, false when absent", () => {
    const { one, two } = setup()
    expect(one.serverMode).toBe(false)
    expect(two.serverMode).toBe(true)
  })

  it("the loader takes main's tabToggles and serverMode, and refuses malformed ones", () => {
    const base = { id: 'a.one', dir: '/d', main: 'm.js', projectDir: '/p', dataDir: '/x', appDataDir: '/y', storageFile: '/x/s', commands: [], settings: { project: {}, app: {} } }
    const [spec] = parsePluginSpecs({ plugins: [{ ...base, tabToggles: ['read'], serverMode: true }] })
    expect(spec).toMatchObject({ tabToggles: ['read'], serverMode: true })
    const [plain] = parsePluginSpecs({ plugins: [base] })
    expect('serverMode' in plain!).toBe(false)
    expect(() => parsePluginSpecs({ plugins: [{ ...base, tabToggles: [3] }] })).toThrow(/tabToggles/)
    expect(() => parsePluginSpecs({ plugins: [{ ...base, serverMode: 'yes' }] })).toThrow(/serverMode/)
  })
})
