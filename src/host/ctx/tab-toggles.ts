// ctx.tabToggles (design.md §3 "Plugin tab toggles"): the plugin's side of the switches the app draws in a Claude tab's
// menu. The plugin never flips one (the person does, from the tab menu): it only says a marker is busy (it pulses), that
// a toggle cannot work yet (the item is greyed with the reason), and hears a click on its marker. Main checks every call
// again (host-api.ts): the toggle must be declared, the tab this window's, a busy only where the switch is on.
import type { Disposer, PluginContext } from '../../sdk/types'
import { errorText } from '../../shared/error-text'
import { checkUnavailableReason } from '../../shared/tab-toggles'

type ClickListener = (e: { tabId: string; toggleId: string }) => void

/** The marker-click listeners of every plugin of one host (the `tabToggles.click` event names its plugin). */
export class TabTogglesHub {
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

  /** Main's `tabToggles.click` event: `{ pluginId, tabId, toggleId }`, to that plugin's listeners only. */
  handleClick(params: unknown): void {
    const p = (params ?? {}) as Record<string, unknown>
    if (typeof p.pluginId !== 'string' || typeof p.tabId !== 'string' || typeof p.toggleId !== 'string') return
    for (const listener of [...(this.listeners.get(p.pluginId) ?? [])]) {
      try {
        listener({ tabId: p.tabId, toggleId: p.toggleId })
      } catch (err) {
        this.log(p.pluginId, `a tabToggles.onMarkerClick listener threw: ${errorText(err)}`)
      }
    }
  }
}

export interface TabTogglesApiDeps {
  pluginId: string
  /** The ids of the manifest's `contributes.tabToggles` (HostPluginSpec.tabToggles). */
  declared: readonly string[]
  call(method: string, params: unknown): Promise<unknown>
  alive(): void
  hub: TabTogglesHub
  /** A refused call is logged against the plugin, never thrown at it later (the calls return nothing). */
  log(message: string): void
}

export function createTabTogglesApi(deps: TabTogglesApiDeps): PluginContext['tabToggles'] {
  const { pluginId, call } = deps
  const checkToggle = (what: string, toggleId: unknown): void => {
    if (typeof toggleId !== 'string' || !deps.declared.includes(toggleId)) {
      throw new TypeError(`${what}: "${String(toggleId)}" is not one of this plugin's contributes.tabToggles`)
    }
  }
  // Fire and forget, like a badge: what the person sees follows main's answer, and a refusal (the tab went, the switch
  // was turned off meanwhile) is nothing the plugin can act on.
  const send = (method: string, params: unknown): void => {
    call(method, params).catch((err: unknown) => deps.log(`${method} failed: ${errorText(err)}`))
  }
  return Object.freeze({
    setBusy: (tabId: string, toggleId: string, busy: boolean): void => {
      deps.alive()
      if (typeof tabId !== 'string' || tabId === '') throw new TypeError('tabToggles.setBusy needs a tab id')
      checkToggle('tabToggles.setBusy', toggleId)
      if (typeof busy !== 'boolean') throw new TypeError('tabToggles.setBusy: busy must be true or false')
      send('tabToggles.setBusy', { pluginId, tabId, toggleId, busy })
    },
    setUnavailable: (toggleId: string, reason: string | null): void => {
      deps.alive()
      checkToggle('tabToggles.setUnavailable', toggleId)
      const checked = checkUnavailableReason(reason)
      if (!checked.ok) throw new TypeError(`tabToggles.setUnavailable: ${checked.reason}`)
      send('tabToggles.setUnavailable', { pluginId, toggleId, reason: checked.value })
    },
    onMarkerClick: (listener: (e: { tabId: string; toggleId: string }) => void): Disposer => {
      deps.alive()
      if (typeof listener !== 'function') throw new TypeError('tabToggles.onMarkerClick needs a function')
      return deps.hub.add(pluginId, listener)
    }
  })
}
