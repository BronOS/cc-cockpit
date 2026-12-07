// ctx.terminalButtons (design.md §3 "Plugin terminal buttons"): the plugin's side of the icon buttons core draws over a
// Claude tab's terminal on the desktop page. A button has no state, so the plugin only hears the person's click; it can
// neither press one nor change how one looks. Main checked the click (the key in the window's live catalogue, a Claude
// tab of this window, from the owner's desktop page) before the `terminalButtons.click` event reached this host.
import type { Disposer, PluginContext } from '../../sdk/types'
import { errorText } from '../../shared/error-text'
import { dispatchInView } from './origin-view'

type ClickListener = (e: { tabId: string; buttonId: string }) => unknown

/** The click listeners of every plugin of one host (the `terminalButtons.click` event names its plugin). */
export class TerminalButtonsHub {
  private readonly listeners = new Map<string, Set<ClickListener>>()

  constructor(private readonly log: (pluginId: string, message: string) => void) {}

  add(pluginId: string, listener: ClickListener): Disposer {
    const set = this.listeners.get(pluginId) ?? new Set<ClickListener>()
    // A wrapper per registration: the same function added twice is two subscriptions.
    const entry: ClickListener = (e) => listener(e)
    set.add(entry)
    this.listeners.set(pluginId, set)
    return () => {
      set.delete(entry)
      if (set.size === 0 && this.listeners.get(pluginId) === set) this.listeners.delete(pluginId)
    }
  }

  removePlugin(pluginId: string): void {
    this.listeners.delete(pluginId)
  }

  /**
   * Main's `terminalButtons.click` event: `{ pluginId, tabId, buttonId }`, to that plugin's listeners only. Each runs as
   * the desktop page's (dispatchInView with no view: the click came from the owner's desktop window, the only place a
   * button is drawn), so what it opens or focuses shows there. A throw or an async listener's rejection is logged against
   * the plugin, never left unhandled.
   */
  handleClick(params: unknown): void {
    const p = (params ?? {}) as Record<string, unknown>
    if (typeof p.pluginId !== 'string' || typeof p.tabId !== 'string' || typeof p.buttonId !== 'string') return
    const pluginId = p.pluginId
    const e = { tabId: p.tabId, buttonId: p.buttonId }
    const failed = (err: unknown): void => this.log(pluginId, `a terminalButtons.onClick listener threw: ${errorText(err)}`)
    for (const listener of [...(this.listeners.get(pluginId) ?? [])]) {
      try {
        dispatchInView(undefined, () => listener({ ...e }), failed)
      } catch (err) {
        failed(err)
      }
    }
  }
}

export interface TerminalButtonsApiDeps {
  pluginId: string
  alive(): void
  hub: TerminalButtonsHub
}

export function createTerminalButtonsApi(deps: TerminalButtonsApiDeps): NonNullable<PluginContext['terminalButtons']> {
  const { pluginId } = deps
  return Object.freeze({
    onClick: (listener: (e: { tabId: string; buttonId: string }) => unknown): Disposer => {
      deps.alive()
      if (typeof listener !== 'function') throw new TypeError('terminalButtons.onClick needs a function')
      return deps.hub.add(pluginId, listener)
    }
  })
}
