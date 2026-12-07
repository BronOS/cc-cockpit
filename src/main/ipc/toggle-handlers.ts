// The tab menu's plugin switches (design.md §3 "Plugin tab toggles", shared/tab-toggles.ts): the person's switch, the
// person's "Turn on in new tabs" default, the menu's catalogue and the marker's click, from a project window's shell page. Apart from router.ts like the room
// strip's channels; wired in index.ts and nowhere else. host-api, hooks and the socket have no path here
// (no-plugin-tab-toggle.test.ts): a switch a plugin could flip would let it read the replies of any tab.
//
// All four are REMOTE_CLASS `no` (the router refuses a browser view, so a guest, before this runs) and refused again
// here for anyone but the owner's desktop page, and in server mode, where nothing is ever delivered (the sound would
// play on the server). The key the menu sends is what it showed; main checks it again against its own catalogue
// (the plugin runs in this window's host and declares the toggle), so a request that waited while the plugin went
// switches nothing on.
import type { TabToggleCatalog, TabToggleOn } from '../../shared/tab-toggles'
import { splitTabToggleKey, switchOnCheck } from '../../shared/tab-toggles'
import { fields, isOwner, tabIdOf, type CallView, type IpcRouter } from './router'

export interface ToggleHandlerDeps {
  /** Server mode: every channel here is refused. */
  server: boolean
  /** The window's live catalogue (HostManager.tabToggleCatalog). */
  catalog(projectId: string): TabToggleCatalog
  /** The switches on in a tab of `projectId` (TabManager.pluginTogglesOf; empty for a foreign or unknown tab). */
  togglesOf(projectId: string, tabId: string): TabToggleOn[]
  /** TabManager.setPluginToggle (throws for a tab of another project and for a kind but Claude). */
  setToggle(projectId: string, tabId: string, key: string, on: boolean, replies: boolean): boolean
  /** HostManager.markerClick: the click to the switch's plugin. */
  markerClick(projectId: string, tabId: string, key: string): boolean
  /**
   * TabToggleDefaults.setTabToggleDefault: record (`on`) or remove the app-wide "Turn on in new tabs" default for `key`
   * with main's `replies` bit, then send every project window its catalogue again (the defaults are app-wide).
   */
  setDefault(key: string, on: boolean, replies: boolean): boolean
}

export function registerToggleHandlers(router: IpcRouter, deps: ToggleHandlerDeps): void {
  router.handleProject('tabs.pluginToggle', (ctx, payload, view) => {
    desktopOnly(deps.server, 'tabs.pluginToggle', view)
    const on = fields('tabs.pluginToggle', payload).on
    if (typeof on !== 'boolean') throw new Error('tabs.pluginToggle: on must be true or false')
    const tabId = tabIdOf('tabs.pluginToggle', payload)
    const key = keyOf('tabs.pluginToggle', payload)
    // Off always works, the plugin gone, off or unavailable included: a switch the person cannot turn off would be
    // worse than one they cannot turn on. Its replies bit does not matter any more.
    if (!on) return deps.setToggle(ctx.projectId, tabId, key, false, false)
    // The menu sends the `replies` bit it showed: an update that started (or stopped) reading replies between the
    // menu's draw and the click must not turn on a switch the person never saw (one that reads every reply of the tab).
    // switchOnCheck is the one gate, shared with a default applied to a new tab (tab-toggle-defaults.ts).
    const check = switchOnCheck(deps.catalog(ctx.projectId), key, fields('tabs.pluginToggle', payload).replies)
    if (!check.ok) throw new Error(`tabs.pluginToggle: ${refusalText(check)}`)
    // The replies bit stored is the manifest's as main read it (equal to what the menu showed, checked above).
    return deps.setToggle(ctx.projectId, tabId, key, true, check.item.replies)
  })
  // "Turn on in new tabs": the person's app-wide default for a switch, applied by main when the person opens a Claude
  // tab from the desktop page (index.ts createTab), never to a tab a plugin, Claude, Ask, a guest or a browser opens.
  // It never changes the switch of the tab whose menu it was ticked in. Removing always works (the plugin gone
  // included). Recording needs the toggle in this window's catalogue under the bit the menu showed, like a click, but
  // not that it is available now: unavailable is the plugin's passing state, and the creation gate checks it per tab.
  router.handleProject('tabToggles.setDefault', (ctx, payload, view) => {
    desktopOnly(deps.server, 'tabToggles.setDefault', view)
    const on = fields('tabToggles.setDefault', payload).on
    if (typeof on !== 'boolean') throw new Error('tabToggles.setDefault: on must be true or false')
    const key = keyOf('tabToggles.setDefault', payload)
    if (!on) return deps.setDefault(key, false, false)
    const item = deps.catalog(ctx.projectId).items.find((i) => i.key === key)
    if (item === undefined) throw new Error('tabToggles.setDefault: that plugin switch is not available in this window (stale request)')
    const shown = fields('tabToggles.setDefault', payload).replies
    if (typeof shown !== 'boolean') throw new Error('tabToggles.setDefault: replies must be true or false')
    if (shown !== item.replies) throw new Error('tabToggles.setDefault: that plugin switch changed since the menu showed it (stale request)')
    return deps.setDefault(key, true, item.replies)
  })
  router.handleProject('tabToggles.list', (ctx, _payload, view) => {
    desktopOnly(deps.server, 'tabToggles.list', view)
    return deps.catalog(ctx.projectId)
  })
  router.handleProject('tabToggles.click', (ctx, payload, view) => {
    desktopOnly(deps.server, 'tabToggles.click', view)
    const tabId = tabIdOf('tabToggles.click', payload)
    const key = keyOf('tabToggles.click', payload)
    // Only a marker that is drawn: the switch on in that tab, under the replies bit the plugin declares now.
    const item = deps.catalog(ctx.projectId).items.find((i) => i.key === key)
    const on = deps.togglesOf(ctx.projectId, tabId).some((t) => t.key === key && t.replies === item?.replies)
    if (item === undefined || !on) return false
    return deps.markerClick(ctx.projectId, tabId, key)
  })
}

/** The click's error text for a refused switch-on (the texts it had before switchOnCheck). */
function refusalText(check: Exclude<ReturnType<typeof switchOnCheck>, { ok: true }>): string {
  switch (check.why) {
    case 'gone':
      return 'that plugin switch is not available in this window (stale request)'
    case 'unavailable':
      return check.reason
    case 'no-bit':
      return 'replies must be true or false'
    case 'changed':
      return 'that plugin switch changed since the menu showed it (stale request)'
  }
}

/** A `<pluginId>/<toggleId>` key from a payload; anything else is refused. */
function keyOf(channel: string, payload: unknown): string {
  const key = fields(channel, payload).key
  if (splitTabToggleKey(key) === undefined) throw new Error(`${channel}: key must be <pluginId>/<toggleId>`)
  return key as string
}

/**
 * The owner's desktop page only, never in server mode (the router already refused every remote view). Also the terminal
 * buttons' rule (terminal-button-handlers.ts): one check for every channel drawn on the desktop page alone.
 */
export function desktopOnly(server: boolean, channel: string, view: CallView): void {
  if (server || view.remote || !isOwner(view)) throw new Error(`${channel}: only the desktop window may use ${channel.startsWith('terminalButtons.') ? 'plugin terminal buttons' : 'plugin switches'}`)
}
