// The plugin terminal buttons (design.md §3 "Plugin terminal buttons", shared/terminal-buttons.ts): the window's
// catalogue and the person's click, from a project window's shell page. Apart from router.ts like the tab toggles'
// channels; wired in index.ts and nowhere else. host-api, hooks and the socket have no path here
// (no-plugin-terminal-button.test.ts): a click a plugin could send would let it fake the person's gesture, for itself or
// for another plugin (Annotate's opens an overlay of Claude's last reply).
//
// Both are REMOTE_CLASS `no` (the router refuses a browser view, so a guest, before this runs) and refused again here for
// anyone but the owner's desktop page, and in server mode, whose hidden page is nobody's screen (toggle-handlers.ts
// desktopOnly, one rule for both). The key the button sends is what it drew; main checks it again against its own
// catalogue, so a click that waited while the plugin went does nothing.
import { terminalButtonClickCheck, type TerminalButtonCatalog } from '../../shared/terminal-buttons'
import { fields, tabIdOf, type IpcRouter } from './router'
import { desktopOnly } from './toggle-handlers'

export interface TerminalButtonHandlerDeps {
  /** Server mode: every channel here is refused. */
  server: boolean
  /** The window's live catalogue (HostManager.terminalButtonCatalog). */
  catalog(projectId: string): TerminalButtonCatalog
  /** A tab's kind in `projectId` (TabManager.kindOf): undefined for an unknown tab or another project's. */
  kindOf(projectId: string, tabId: string): string | undefined
  /** HostManager.terminalButtonClick: the click to the button's plugin. */
  terminalButtonClick(projectId: string, tabId: string, key: string): boolean
}

export function registerTerminalButtonHandlers(router: IpcRouter, deps: TerminalButtonHandlerDeps): void {
  router.handleProject('terminalButtons.list', (ctx, _payload, view) => {
    desktopOnly(deps.server, 'terminalButtons.list', view)
    return deps.catalog(ctx.projectId)
  })
  router.handleProject('terminalButtons.click', (ctx, payload, view) => {
    desktopOnly(deps.server, 'terminalButtons.click', view)
    const tabId = tabIdOf('terminalButtons.click', payload)
    const key = fields('terminalButtons.click', payload).key
    if (typeof key !== 'string') throw new Error('terminalButtons.click: key must be <pluginId>/<buttonId>')
    // A key not drawn now (stale, foreign, made up) or a tab that is not a Claude tab of this window: nothing happens.
    // Answered as `false`, not an error: a click racing a plugin's stop is ordinary, and the button just goes away.
    const check = terminalButtonClickCheck(deps.catalog(ctx.projectId), key, deps.kindOf(ctx.projectId, tabId))
    if (!check.ok) return false
    return deps.terminalButtonClick(ctx.projectId, tabId, key)
  })
}
