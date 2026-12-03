// design-next §3.3, host side: the registry of ctx.overlay.buttons providers (host/overlay-buttons.ts)
// and the toolbar requests through HostContexts (ctx.overlay.buttons, the opener's onButton and
// setButtons, a plugin's ctx ending). main is a recording fake `call`.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HostContexts, type ContextDeps, type LogLevel } from '../../src/host/ctx'
import { currentView } from '../../src/host/ctx/origin-view'
import { OverlayButtonRegistry, PROVIDER_TIMEOUT_MS } from '../../src/host/overlay-buttons'
import type { OverlayInfo, OverlayTypeButton, PluginContext } from '../../src/sdk/types'
import { hostSpec } from '../fakes/host-spec'

const info = (data: unknown = { path: 'src/x.ts' }, name = 'file'): unknown => ({
  type: { name, data },
  title: 'src/x.ts',
  opener: 'p.rev'
})

function registry(timeoutMs?: number): { reg: OverlayButtonRegistry; logs: { pluginId: string; text: string }[] } {
  const logs: { pluginId: string; text: string }[] = []
  const reg = new OverlayButtonRegistry((pluginId, text) => logs.push({ pluginId, text }), timeoutMs)
  return { reg, logs }
}

const button = (id: string, run: OverlayTypeButton['run'] = () => {}, extra: Partial<OverlayTypeButton> = {}): OverlayTypeButton => ({
  id,
  label: id.toUpperCase(),
  run,
  ...extra
})

/** main's `from` for a click on the desktop page (the owner's; docs/design-overlay-views.md §3). */
const OWNER = { access: 'owner' } as const

afterEach(() => {
  vi.useRealTimers()
})

describe('OverlayButtonRegistry', () => {
  it('asks every provider of the type with one deep-frozen copy; buttons carry the registering plugin', async () => {
    const { reg } = registry()
    const seen: OverlayInfo[] = []
    reg.register('p.edit', 'file', (o) => {
      seen.push(o)
      // A provider that tries to change what the next one sees.
      expect(() => ((o.type.data as { path: string }).path = '/etc/passwd')).toThrow()
      return [button('edit', () => {}, { icon: 'check', primary: true })]
    })
    // A provider claiming another plugin's id in its answer: the registration decides.
    reg.register('p.mail', 'file', async (o) => {
      seen.push(o)
      return [{ ...button('read'), pluginId: 'p.edit' } as OverlayTypeButton]
    })
    reg.register('p.mail', 'inbox-item', () => [button('never')])
    const answer = await reg.list({ key: 'k1', info: info() })
    expect(answer).toEqual({
      buttons: [
        { pluginId: 'p.edit', id: 'edit', label: 'EDIT', icon: 'check', primary: true },
        { pluginId: 'p.mail', id: 'read', label: 'READ' }
      ],
      partial: false
    })
    expect(seen).toHaveLength(2)
    expect(seen[0]).toEqual({ type: { name: 'file', data: { path: 'src/x.ts' } }, title: 'src/x.ts', opener: 'p.rev' })
    // One copy of main's message, frozen all the way down: shared, since no provider can change it.
    expect(seen[0]).toBe(seen[1])
    expect(Object.isFrozen(seen[1]!.type.data)).toBe(true)
    expect((seen[1]!.type.data as { path: string }).path).toBe('src/x.ts')
  })

  it('skips a slow, throwing or malformed provider (logged in its plugin log); the rest shows, marked partial', async () => {
    vi.useFakeTimers()
    const { reg, logs } = registry()
    reg.register('p.slow', 'file', () => new Promise(() => {}))
    reg.register('p.throw', 'file', () => {
      throw new Error('broken')
    })
    reg.register('p.junk', 'file', () => 'nope' as never)
    reg.register('p.norun', 'file', () => [{ id: 'x', label: 'X' } as never])
    reg.register('p.badid', 'file', () => [button('a b')])
    reg.register('p.ok', 'file', () => [button('ok')])
    const pending = reg.list({ key: 'k1', info: info() })
    await vi.advanceTimersByTimeAsync(PROVIDER_TIMEOUT_MS)
    await expect(pending).resolves.toEqual({ buttons: [{ pluginId: 'p.ok', id: 'ok', label: 'OK' }], partial: true })
    expect(logs.map((l) => l.pluginId).sort()).toEqual(['p.badid', 'p.junk', 'p.norun', 'p.slow', 'p.throw'])
    expect(logs.find((l) => l.pluginId === 'p.slow')?.text).toMatch(/longer than 500 ms/)
    expect(logs.find((l) => l.pluginId === 'p.throw')?.text).toMatch(/broken/)
  })

  it('caps a plugin at 4 buttons across its providers and drops a repeated id', async () => {
    const { reg, logs } = registry()
    reg.register('p.one', 'file', () => [button('a'), button('b'), button('c')])
    reg.register('p.one', 'file', () => [button('a'), button('d'), button('e')])
    const ids = (await reg.list({ key: 'k', info: info() })).buttons.map((b) => b.id)
    expect(ids).toEqual(['a', 'b', 'c', 'd'])
    expect(logs.map((l) => l.text).join('\n')).toMatch(/"a" is used twice[\s\S]*more than 4/)
  })

  it('a click runs the button of the latest answer; { close: true } goes back, a throw is logged and answered as an error', async () => {
    const { reg, logs } = registry()
    const runs: OverlayInfo[] = []
    let state = 'unread'
    reg.register('p.mail', 'inbox-item', () => [
      button(state === 'unread' ? 'read' : 'unread', (o) => {
        runs.push(o)
        state = state === 'unread' ? 'read' : 'unread'
      }),
      button('done', () => ({ close: true })),
      button('fail', () => {
        throw new Error('no network')
      })
    ])
    const item = info({ source: 'p.mail', id: 't1' }, 'inbox-item')
    await reg.list({ key: 'k', info: item, from: OWNER })
    await expect(reg.click({ key: 'k', pluginId: 'p.mail', buttonId: 'read', info: item, from: OWNER })).resolves.toBeNull()
    expect(runs[0]?.type.data).toEqual({ source: 'p.mail', id: 't1' })
    await expect(reg.click({ key: 'k', pluginId: 'p.mail', buttonId: 'done', info: item, from: OWNER })).resolves.toEqual({ close: true })
    await expect(reg.click({ key: 'k', pluginId: 'p.mail', buttonId: 'fail', info: item, from: OWNER })).resolves.toEqual({ error: 'no network' })
    expect(logs.at(-1)).toMatchObject({ pluginId: 'p.mail', text: expect.stringMatching(/"fail" failed: no network/) })
    // Not asked again yet: "unread" is not a button of that overlay.
    await expect(reg.click({ key: 'k', pluginId: 'p.mail', buttonId: 'unread', info: item, from: OWNER })).rejects.toThrow(/no button "unread"/)
    await reg.list({ key: 'k', info: item, from: OWNER })
    await expect(reg.click({ key: 'k', pluginId: 'p.mail', buttonId: 'unread', info: item, from: OWNER })).resolves.toBeNull()
    // Another overlay's key, another plugin's id: nothing to run.
    await expect(reg.click({ key: 'k2', pluginId: 'p.mail', buttonId: 'done', info: item, from: OWNER })).rejects.toThrow(/no button/)
    await expect(reg.click({ key: 'k', pluginId: 'p.other', buttonId: 'done', info: item, from: OWNER })).rejects.toThrow(/no button/)
  })

  it('{ notice } goes back plain, one line and capped, with or without a close; a bad one is logged and dropped', async () => {
    const { reg, logs } = registry()
    // At most 4 a provider: two plugins' buttons.
    reg.register('p.mail', 'inbox-item', () => [
      button('unread', () => ({ notice: 'Marked\x07 unread\n' })),
      button('both', () => ({ close: true, notice: 'Done' })),
      button('long', () => ({ notice: 'y'.repeat(500) })),
      button('blank', () => ({ notice: '  ' }))
    ])
    reg.register('p.cal', 'inbox-item', () => [
      button('odd', () => ({ notice: 42 })),
      button('refuse', async () => {
        throw new Error('Only the owner can switch')
      }),
      button('empty', () => {
        throw new Error('')
      })
    ])
    const item = info({ source: 'p.mail', id: 't1' }, 'inbox-item')
    await reg.list({ key: 'k', info: item, from: OWNER })
    const click = (buttonId: string): Promise<unknown> =>
      reg.click({ key: 'k', pluginId: ['unread', 'both', 'long', 'blank'].includes(buttonId) ? 'p.mail' : 'p.cal', buttonId, info: item, from: OWNER })
    await expect(click('unread')).resolves.toEqual({ notice: 'Marked unread' })
    await expect(click('both')).resolves.toEqual({ close: true, notice: 'Done' })
    const long = (await click('long')) as { notice: string }
    expect(long.notice).toHaveLength(200)
    expect(long.notice.endsWith('…')).toBe(true)
    await expect(click('blank')).resolves.toBeNull()
    await expect(click('odd')).resolves.toBeNull()
    expect(logs.at(-1)).toMatchObject({ pluginId: 'p.cal', text: expect.stringMatching(/"odd": notice must be/) })
    await expect(click('refuse')).resolves.toEqual({ error: 'Only the owner can switch' })
    // An error with no message still says which button failed.
    await expect(click('empty')).resolves.toEqual({ error: expect.stringMatching(/empty/) })
  })

  it('ended drops the runs, also of an answer that comes back after it', async () => {
    const { reg } = registry()
    let release!: () => void
    reg.register('p.one', 'file', () => new Promise<OverlayTypeButton[]>((resolve) => (release = () => resolve([button('a')]))))
    const pending = reg.list({ key: 'k', info: info() })
    await Promise.resolve()
    reg.ended({ key: 'k' })
    release()
    await pending
    await expect(reg.click({ key: 'k', pluginId: 'p.one', buttonId: 'a', info: info(), from: OWNER })).rejects.toThrow(/no button/)
  })

  it('an older answer stores its runs while a newer ask is under way; a newer stored answer is never replaced by an older', async () => {
    const { reg } = registry()
    const releases: Array<() => void> = []
    let n = 0
    reg.register('p.one', 'file', () => {
      const id = `v${++n}`
      return new Promise<OverlayTypeButton[]>((resolve) => releases.push(() => resolve([button(id)])))
    })
    const click = (buttonId: string): Promise<unknown> => reg.click({ key: 'k', pluginId: 'p.one', buttonId, info: info(), from: OWNER })
    const first = reg.list({ key: 'k', info: info() })
    const second = reg.list({ key: 'k', info: info() })
    for (let i = 0; i < 5; i++) await Promise.resolve()
    // Main shows the first answer while the second is under way (it may fail there): its click works.
    releases[0]!()
    await first
    await expect(click('v1')).resolves.toBeNull()
    releases[1]!()
    await second
    await expect(click('v2')).resolves.toBeNull()
    await expect(click('v1')).rejects.toThrow(/no button "v1"/)
    // A third and a fourth: the fourth answers first, and the third's late answer stores nothing.
    const third = reg.list({ key: 'k', info: info() })
    const fourth = reg.list({ key: 'k', info: info() })
    for (let i = 0; i < 5; i++) await Promise.resolve()
    releases[3]!()
    await fourth
    releases[2]!()
    await third
    await expect(click('v4')).resolves.toBeNull()
    await expect(click('v3')).rejects.toThrow(/no button "v3"/)
  })

  it("removePlugin (its ctx ended) takes its providers and runs, also from an ask under way; a disposer removes one", async () => {
    const { reg } = registry()
    let release!: () => void
    reg.register('p.one', 'file', () => new Promise<OverlayTypeButton[]>((resolve) => (release = () => resolve([button('late')]))))
    const off = reg.register('p.two', 'file', () => [button('b')])
    reg.register('p.three', 'file', () => [button('c')])
    const pending = reg.list({ key: 'k', info: info() })
    await Promise.resolve()
    reg.removePlugin('p.one')
    release()
    // Not partial: asking again would not bring an ended ctx's buttons back.
    expect(await pending).toEqual({ buttons: [{ pluginId: 'p.two', id: 'b', label: 'B' }, { pluginId: 'p.three', id: 'c', label: 'C' }], partial: false })
    reg.removePlugin('p.three')
    await expect(reg.click({ key: 'k', pluginId: 'p.three', buttonId: 'c', info: info(), from: OWNER })).rejects.toThrow(/no button/)
    off()
    expect(await reg.list({ key: 'k', info: info() })).toEqual({ buttons: [], partial: false })
  })

  it("a run gets who clicked (from, main's word: a fresh object each time); a one-argument run still works", async () => {
    const { reg } = registry()
    const got: unknown[][] = []
    reg.register('p.mail', 'inbox-item', () => [
      button('done', (o, from) => {
        got.push([o.title, { ...from }])
        // A run cannot change what the next click is told.
        ;(from as { access: string }).access = 'owner'
      }),
      button('old', ((o: OverlayInfo) => void got.push(['old', o.title])) as OverlayTypeButton['run'])
    ])
    const item = info({ source: 'p.mail', id: 't1' }, 'inbox-item')
    await reg.list({ key: 'k', info: item })
    const guest = { view: 'web:3', access: 'write', person: 'Ann' }
    await reg.click({ key: 'k', pluginId: 'p.mail', buttonId: 'done', info: item, view: 'web:3', from: guest })
    await reg.click({ key: 'k', pluginId: 'p.mail', buttonId: 'done', info: item, view: 'web:3', from: guest })
    await reg.click({ key: 'k', pluginId: 'p.mail', buttonId: 'done', info: item, from: OWNER })
    await reg.click({ key: 'k', pluginId: 'p.mail', buttonId: 'old', info: item, from: OWNER })
    expect(got).toEqual([
      ['src/x.ts', { view: 'web:3', access: 'write', person: 'Ann' }],
      ['src/x.ts', { view: 'web:3', access: 'write', person: 'Ann' }],
      // The desktop page is 'desktop', as for panels.
      ['src/x.ts', { view: 'desktop', access: 'owner' }],
      ['old', 'src/x.ts']
    ])
  })

  it('a click with no from, or one that does not fit its view, is refused: it never runs as the owner', async () => {
    const { reg } = registry()
    let runs = 0
    reg.register('p.one', 'file', () => [button('a', () => void runs++)])
    await reg.list({ key: 'k', info: info() })
    const bad: Array<[unknown, unknown]> = [
      [undefined, undefined],
      [undefined, null],
      [undefined, 'owner'],
      [undefined, {}],
      // A guest's role on the desktop page, a person on the owner, a from naming another view.
      [undefined, { access: 'write' }],
      [undefined, { access: 'owner', person: 'Ann' }],
      ['web:3', { access: 'owner' }],
      ['web:3', { view: 'web:4', access: 'owner' }],
      [undefined, { view: 'web:3', access: 'owner' }],
      ['web:3', { view: 'web:3', access: 'admin' }],
      ['web:3', { view: 'web:3', access: 'read', person: '' }],
      ['web:3', { view: 'web:3', access: 'read', person: 'x'.repeat(61) }],
      ['web:3', { view: 'web:3', access: 'read', person: 5 }]
    ]
    for (const [view, from] of bad) {
      await expect(
        reg.click({ key: 'k', pluginId: 'p.one', buttonId: 'a', info: info(), ...(view !== undefined ? { view } : {}), from }),
        JSON.stringify([view, from])
      ).rejects.toThrow(/bad from/)
    }
    expect(runs).toBe(0)
  })

  it('refuses a bad registration and a malformed request', async () => {
    const { reg } = registry()
    expect(() => reg.register('p', 'File', () => [])).toThrow(TypeError)
    expect(() => reg.register('p', 'file', 'x' as never)).toThrow(/provider function/)
    await expect(reg.list({ key: '', info: info() })).rejects.toThrow(/bad key/)
    await expect(reg.list({ key: 'k', info: info({}, 'BAD') })).rejects.toThrow(/type name/)
    await expect(reg.list({ key: 'k', info: { ...(info() as object), title: 5 } })).rejects.toThrow(/title/)
    await expect(reg.click({ key: 'k', pluginId: 5, buttonId: 'a', info: info(), from: OWNER })).rejects.toThrow(/bad button/)
  })
})

describe('through the host (HostContexts)', () => {
  interface Call {
    method: string
    params: unknown
  }

  function setup(answer: (c: Call) => unknown = () => new Promise(() => {})): {
    contexts: HostContexts
    ctx: PluginContext
    calls: Call[]
    events: Call[]
    logs: { pluginId: string; level: LogLevel; text: string }[]
  } {
    const calls: Call[] = []
    const events: Call[] = []
    const logs: { pluginId: string; level: LogLevel; text: string }[] = []
    const deps: ContextDeps = {
      log: (pluginId, level, text) => logs.push({ pluginId, level, text }),
      call: async (method, params) => {
        const c = { method, params }
        calls.push(c)
        return answer(c)
      },
      emit: (method, params) => events.push({ method, params })
    }
    const contexts = new HostContexts(deps)
    const ctx = contexts.create(hostSpec({ id: 'a.one', dir: '/p/one', main: 'h.js', panels: [] }))
    return { contexts, ctx, calls, events, logs }
  }

  it('ctx.overlay.buttons registers for the plugin; main asks and clicks through the host methods', async () => {
    const { contexts, ctx } = setup()
    expect(() => ctx.overlay.buttons('Not A Type', () => [])).toThrow(TypeError)
    let clicked = 0
    ctx.overlay.buttons('file', () => [button('edit', () => void clicked++)])
    await expect(contexts.overlayButtons({ key: 'k', info: info() })).resolves.toEqual({ buttons: [{ pluginId: 'a.one', id: 'edit', label: 'EDIT' }], partial: false })
    await expect(contexts.overlayButtonClick({ source: 'type', key: 'k', pluginId: 'a.one', buttonId: 'edit', info: info(), from: OWNER })).resolves.toBeNull()
    expect(clicked).toBe(1)
    contexts.handleEvent('overlay.ended', { key: 'k' })
    await expect(contexts.overlayButtonClick({ source: 'type', key: 'k', pluginId: 'a.one', buttonId: 'edit', info: info(), from: OWNER })).rejects.toThrow()
    await expect(contexts.overlayButtonClick({ source: 'page', key: 'k' })).rejects.toThrow(/source/)
  })

  it("the opener's onButton runs on main's click; setButtons goes to main for that handle", async () => {
    const { contexts, ctx, calls, logs } = setup()
    const overlay = ctx.overlay.start({ kind: 'url', url: 'https://example.com/', buttons: [{ id: 'star', label: 'Star' }] })
    const handle = (calls[0]?.params as { handle: string }).handle
    const order: string[] = []
    overlay.onButton('star', async () => {
      await Promise.resolve()
      order.push('first')
    })
    overlay.onButton('star', () => {
      throw new Error('second broke')
    })
    overlay.onButton('other', () => order.push('other'))
    await expect(contexts.overlayButtonClick({ source: 'opener', pluginId: 'a.one', handle, buttonId: 'star', from: OWNER })).resolves.toBeNull()
    expect(order).toEqual(['first'])
    expect(logs.some((l) => /second broke/.test(l.text))).toBe(true)
    // Another plugin's id or handle runs nothing.
    await contexts.overlayButtonClick({ source: 'opener', pluginId: 'a.two', handle, buttonId: 'other', from: OWNER })
    await contexts.overlayButtonClick({ source: 'opener', pluginId: 'a.one', handle: 'nope', buttonId: 'other', from: OWNER })
    expect(order).toEqual(['first'])

    overlay.setButtons([{ id: 'unstar', label: 'Unstar', primary: true }])
    await Promise.resolve()
    expect(calls.at(-1)).toEqual({ method: 'overlay.setButtons', params: { pluginId: 'a.one', handle, buttons: [{ id: 'unstar', label: 'Unstar', primary: true }] } })
  })

  it("the opener's onButton gets who clicked (from), each handler its own copy; a click without one runs nothing", async () => {
    const { contexts, ctx, calls } = setup()
    const overlay = ctx.overlay.start({ kind: 'url', url: 'https://example.com/', buttons: [{ id: 'star', label: 'Star' }] })
    const handle = (calls[0]?.params as { handle: string }).handle
    const got: unknown[] = []
    overlay.onButton('star', (from) => {
      got.push({ ...from })
      ;(from as { access: string }).access = 'owner'
    })
    overlay.onButton('star', (from) => void got.push(from))
    await contexts.overlayButtonClick({ source: 'opener', pluginId: 'a.one', handle, buttonId: 'star', view: 'web:2', from: { view: 'web:2', access: 'read', person: 'Bo' } })
    expect(got).toEqual([
      { view: 'web:2', access: 'read', person: 'Bo' },
      { view: 'web:2', access: 'read', person: 'Bo' }
    ])
    await expect(contexts.overlayButtonClick({ source: 'opener', pluginId: 'a.one', handle, buttonId: 'star' })).rejects.toThrow(/bad from/)
    await expect(
      contexts.overlayButtonClick({ source: 'opener', pluginId: 'a.one', handle, buttonId: 'star', view: 'web:2', from: { access: 'read' } })
    ).rejects.toThrow(/bad from/)
    expect(got).toHaveLength(2)
  })

  it("a remote view's click runs the handler in that view (origin-view.ts); a view main never mints is refused", async () => {
    const { contexts, ctx, calls } = setup()
    const views: unknown[] = []
    ctx.overlay.buttons('file', () => [button('edit', () => void views.push(currentView()))])
    await contexts.overlayButtons({ key: 'k', info: info() })
    await contexts.overlayButtonClick({ source: 'type', key: 'k', pluginId: 'a.one', buttonId: 'edit', info: info(), view: 'web:5', from: { view: 'web:5', access: 'owner' } })
    await contexts.overlayButtonClick({ source: 'type', key: 'k', pluginId: 'a.one', buttonId: 'edit', info: info(), from: OWNER })
    await expect(
      contexts.overlayButtonClick({ source: 'type', key: 'k', pluginId: 'a.one', buttonId: 'edit', info: info(), view: 'nope' })
    ).rejects.toThrow(/bad view/)
    const overlay = ctx.overlay.start({ kind: 'url', url: 'https://example.com/', buttons: [{ id: 'star', label: 'Star' }] })
    const handle = (calls.find((c) => c.method === 'overlay.open')?.params as { handle: string }).handle
    overlay.onButton('star', async () => {
      await Promise.resolve()
      views.push(currentView())
    })
    await contexts.overlayButtonClick({ source: 'opener', pluginId: 'a.one', handle, buttonId: 'star', view: 'web:6', from: { view: 'web:6', access: 'write', person: 'Ann' } })
    await contexts.overlayButtonClick({ source: 'opener', pluginId: 'a.one', handle, buttonId: 'star', from: OWNER })
    await expect(contexts.overlayButtonClick({ source: 'opener', pluginId: 'a.one', handle, buttonId: 'star', view: 7 })).rejects.toThrow(/bad view/)
    expect(views).toEqual(['web:5', undefined, 'web:6', undefined])
  })

  it('a ctx that added type buttons tells main when it ends; its providers go with it', async () => {
    const { contexts, ctx, events } = setup()
    ctx.overlay.buttons('file', () => [button('edit')])
    contexts.dispose('a.one')
    expect(events).toContainEqual({ method: 'plugin.disposed', params: { pluginId: 'a.one' } })
    await expect(contexts.overlayButtons({ key: 'k', info: info() })).resolves.toEqual({ buttons: [], partial: false })
  })
})
