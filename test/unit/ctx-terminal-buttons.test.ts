// ctx.terminalButtons as a plugin sees it, against a fake main (design.md §3 "Plugin terminal buttons"). Plugins share
// a host process: each must hear only its own clicks, and a listener runs as the desktop page's action.
import { describe, expect, it, vi } from 'vitest'
import { HostContexts } from '../../src/host/ctx'
import { currentView, dispatchInView } from '../../src/host/ctx/origin-view'
import { remoteViewId } from '../../src/shared/views'
import { hostSpec } from '../fakes/host-spec'

function setup() {
  const calls: [string, unknown][] = []
  const logs: [string, string, string][] = []
  const contexts = new HostContexts({
    log: (id, level, text) => void logs.push([id, level, text]),
    call: (method, params) => {
      calls.push([method, params])
      return Promise.resolve(null)
    }
  })
  const one = contexts.create(hostSpec({ id: 'a.one', dir: '/d1', main: 'm.js' }))
  const two = contexts.create(hostSpec({ id: 'a.two', dir: '/d2', main: 'm.js' }))
  return { contexts, one, two, calls, logs }
}

describe('ctx.terminalButtons', () => {
  it('is an object with onClick only, and no way to press or change a button', () => {
    const { one, calls } = setup()
    expect(typeof one.terminalButtons).toBe('object')
    expect(Object.keys(one.terminalButtons!)).toEqual(['onClick'])
    expect(() => one.terminalButtons!.onClick('nope' as never)).toThrow(/needs a function/)
    expect(calls).toEqual([])
  })

  it("a click reaches only the named plugin's listeners, as the desktop page's; a throwing one is logged", () => {
    const { contexts, one, two, logs } = setup()
    const views: unknown[] = []
    const heardOne = vi.fn(() => {
      views.push(currentView())
      throw new Error('boom')
    })
    const heardTwo = vi.fn()
    one.terminalButtons!.onClick(heardOne)
    const off = two.terminalButtons!.onClick(heardTwo)
    // Even were the event handled inside a browser's dispatch, the listener runs as the desktop page's.
    dispatchInView(remoteViewId(3), () => contexts.handleEvent('terminalButtons.click', { pluginId: 'a.one', tabId: 't1', buttonId: 'note' }))
    expect(heardOne).toHaveBeenCalledWith({ tabId: 't1', buttonId: 'note' })
    // No remote view: what the listener opens or focuses shows on the desktop window, where the button was drawn.
    expect(views).toEqual([undefined])
    expect(heardTwo).not.toHaveBeenCalled()
    expect(logs.some(([id, , text]) => id === 'a.one' && /onClick listener threw: boom/.test(text))).toBe(true)
    off()
    contexts.handleEvent('terminalButtons.click', { pluginId: 'a.two', tabId: 't1', buttonId: 'note' })
    expect(heardTwo).not.toHaveBeenCalled()
  })

  it("an async listener's rejection is logged against its plugin, never left unhandled", async () => {
    const { contexts, one, logs } = setup()
    one.terminalButtons!.onClick(async () => {
      await Promise.resolve()
      throw new Error('later')
    })
    contexts.handleEvent('terminalButtons.click', { pluginId: 'a.one', tabId: 't1', buttonId: 'note' })
    await new Promise((r) => setTimeout(r, 0))
    expect(logs.some(([id, , text]) => id === 'a.one' && /onClick listener threw: later/.test(text))).toBe(true)
  })

  it('ignores a malformed event and a plugin that stopped', () => {
    const { contexts, one } = setup()
    const heard = vi.fn()
    one.terminalButtons!.onClick(heard)
    for (const bad of [null, {}, { pluginId: 'a.one', tabId: 't1' }, { pluginId: 'a.one', tabId: 1, buttonId: 'note' }]) {
      contexts.handleEvent('terminalButtons.click', bad)
    }
    expect(heard).not.toHaveBeenCalled()
    contexts.dispose('a.one')
    contexts.handleEvent('terminalButtons.click', { pluginId: 'a.one', tabId: 't1', buttonId: 'note' })
    expect(heard).not.toHaveBeenCalled()
  })
})
