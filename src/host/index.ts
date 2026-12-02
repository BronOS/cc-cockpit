// Plugin host entry: runs inside an Electron utilityProcess, one per project window
// (src/main/plugins/host-process.ts spawns it, host-manager.ts drives it).
//
// It is plain Node with one extra: `process.parentPort`, the channel to main. It imports nothing
// from `electron`, so plugins get no Electron main APIs through it; the plugins are trusted code
// the user installed, but everything app-level they do goes through `ctx` and main's checks.
//
// Methods main may call (src/host/rpc.ts):
//   activate   { plugins: HostPluginSpec[], serviceProviders? } -> PluginRunState[]  load and activate them
//   deactivate {}                           -> null               every plugin's deactivate()
//   command.run { pluginId, id, view? }      -> null               run a command the plugin registered
//   plugin.reload { plugin: HostPluginSpec } -> PluginRunState     deactivate, forget its modules,
//                                                                  activate again (linked dev plugin)
//   plugin.unload { pluginId }              -> null               deactivate one plugin, keep the rest
//   cli.run    { pluginId, name, argv, stdin, cwd, tabId?, callId } -> { stdout, stderr, code }
//                                                                  run a ctx.cli.register handler (`ccc <name>`)
//   files.open { pluginId, path, tabId?, view?, requestedBy? } -> boolean  a Sessions panel file click (or a
//                                                                  ctx.files.open main routed here) for
//                                                                  ctx.files.onOpen (true: taken);
//                                                                  `requestedBy`: the plugins whose
//                                                                  ctx.files.open or sessions.openFile
//                                                                  it is, outermost first, the caller
//                                                                  last (main's word, a string[])
//   overlay.buttons { key, info }           -> { buttons, partial } the type buttons for a typed overlay, partial
//                                                                  when a provider was skipped (ctx.overlay.buttons,
//                                                                  host/overlay-buttons.ts)
//   overlay.buttonClick { source, ..., view?, from } -> { close } | null  a toolbar click: the opener's onButton
//                                                                  or a type button's run
//   overlay.discuss { pluginId, handle, view?, from } -> { text } | null  Discuss with Claude: the handle's onDiscuss
//   pageTab.discuss { pluginId, id, view? } -> { text } | null    Ask Claude from a page tab: that view's onDiscuss
// Events from main:
//   settings   { pluginId, project, app }     new validated settings (ctx.onSettingsChange)
//   sessions   { sessions: SessionInfo[] }    this project's Claude tabs changed (ctx.sessions.onChange)
//   sessions.rateLimits { rateLimits }        the account's plan usage changed (ctx.sessions.onRateLimits)
//   cli.cancel { callId }                     main gave up on a cli.run (Ctrl+C, timeout): abort its signal
//   overlay.message { pluginId, handle, message, view?, copy?, from }  an html overlay's page posted (ctx.overlay.start)
//   overlay.connect / overlay.disconnect { pluginId, handle, copy, view?, from }  a perView overlay's copy came or went
// `from` { view?, access, person? } is who acted, main's own (docs/design-overlay-views.md §3; host-api.ts says
// how it is read): the plugin's listeners get it with `view: 'desktop'` for the desktop page, as panels do, and
// a missing or malformed one drops a message or a connect and refuses a request (ctx/ui.ts OverlayLinks,
// ctx/views.ts); a disconnect runs with its connect's `from`, never its own.
//   panel.action { pluginId, panelId, actionId, view? }   a click on a panel header action (ctx.panels.onAction)
// A `view` (a remote view main minted) names the browser the click or page message came from: the
// plugin code it reaches runs in it (ctx/origin-view.ts), so what that code opens or focuses shows
// on that screen. A malformed one is refused, never read as the desktop's.
//   slot.close { pluginId, id, view? }        a slot frame this host provides ended (SlotInstance.onClose)
//   settingsPage.close { pluginId, id }       the plugin's settings page ended (SettingsPageInstance.onClose)
//   pageTab.close { pluginId, id, view? }     a page tab's line in one view ended (PageTabInstance.onClose)
//   overlay.ended { key }                     a typed overlay went: its type buttons' runs go
// Requests to main (checked there against this host's own project and plugins):
//   commands.register / commands.unregister { pluginId, id }, notify { pluginId, text, options? } -> { clicked }
//   sessions.list {}, sessions.rateLimits { pluginId } -> RateLimits | null, sessions.send { pluginId, tabId, text }, sessions.open { pluginId, cwd?, prompt? },
//   sessions.openShell { pluginId, cwd?, focus? } -> { tabId } (a plain shell tab; main checks the cwd and budget),
//   sessions.openCommand { pluginId, argv, cwd?, title?, focus? } -> { tabId } (argv with no shell, marked with the plugin),
//   slots.available { pluginId, type } -> boolean (ctx.slots.available), panels.slots { pluginId, panelId, placements },
//   tabs.openPage { pluginId, type, params?, title, icon?, focus? } -> { tabId }, tabs.list { pluginId, type } -> PageTabInfo[],
//   tabs.setTitle { pluginId, tabId, title, icon? } -> null (ctx.tabs, a page tab's setTitle; main checks the type and the tab),
//   badge { pluginId, panelId, value }, panels.header { pluginId, panelId, header }, overlay.open { pluginId, spec, handle } (no timeout; see
//   src/main/plugins/host-api.ts), overlay.post { pluginId, handle, message, copy? }, overlay.close { pluginId, handle },
//   overlay.hide { pluginId, handle, copy } (a perView overlay's copy leaves its own view),
//   overlay.setButtons { pluginId, handle, buttons } (the opener's buttons, checked again in main),
//   overlay.discussable { pluginId, handle, on } (the handle has an onDiscuss handler: Discuss shows),
//   files.open { pluginId, path, tabId? } -> { via } (ctx.files.open; main routes it like a click),
//   openExternal { pluginId, url, view? } -> null (ctx.openExternal; main checks the URL and opens the browser, or
//   only in `view` when named: a `from.view`, 'desktop' (this window's desktop page) or a browser view's id, checked in main)
// Events to main:
//   log        { pluginId, level, text }      a ctx.log line
//   status     { pluginId, error: string|null }  a scheduled job started or stopped failing (the ⚠)
// Next to the RPC, main hands over panel ports (src/main/plugins/panel-ports.ts): a message
// `{ "panelPort": { pluginId, panelId, view?, access } }` with the port in its transfer list (`access`: the
// view's, `owner` or a guest's role, always set; a tag without one is refused, ctx/views.ts). Those never reach the
// RPC endpoint; they are attached to the plugin's ctx.panels (host/ctx/ui.ts). A slot frame the
// plugin provides arrives the same way as `{ "slotOpen": { pluginId, id, type, host, params?, view?, access } }`
// and ends with the `slot.close { pluginId, id, view? }` event or its port closing (host/ctx/slots.ts).
// A plugin's settings page likewise: `{ "settingsPageOpen": { pluginId, id, scope, view? } }`, ended by
// `settingsPage.close { pluginId, id }` or its port closing (host/ctx/settings-page.ts). A page tab's
// frame: `{ "pageTabOpen": { pluginId, id, type, params?, view?, access } }`, ended by `pageTab.close` or its
// port closing (host/ctx/tabs.ts).
import { HostContexts, type LogLevel } from './ctx'
import { carryView } from './ctx/origin-view'
import { settingsPageOpenTag } from './ctx/settings-page'
import { slotOpenTag } from './ctx/slots'
import { pageTabOpenTag } from './ctx/tabs'
import { fromMainPort, panelPortTag, type MainPortLike, type PanelPort } from './ctx/ui'
import { parsePluginSpecs, parseServiceProviders, PluginLoader } from './loader'
import { RpcEndpoint, type RpcCallOptions, type RpcPort } from './rpc'
import { installShutdownHandlers } from './shutdown'

/** A message on the parent port; `ports` holds a transferred panel port. */
interface ParentMessage {
  data: unknown
  ports?: MainPortLike[]
}

/** The slice of Electron's ParentPort used here (typed locally: no `electron` import at all). */
interface ParentPort {
  on(event: 'message', listener: (e: ParentMessage) => void): void
  off(event: 'message', listener: (e: ParentMessage) => void): void
  postMessage(message: unknown): void
}

function start(): void {
  const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort
  if (!parentPort) {
    console.error('plugin host: no parent port (not started as a utilityProcess)')
    process.exit(1)
  }
  /** A panel's port from main: attached to the plugin's panel, or closed when it is not one. */
  const receivePort = (e: ParentMessage): void => {
    const [raw, ...extra] = e.ports ?? []
    for (const p of extra) p.close()
    if (!raw) return
    const slotTag = slotOpenTag(e.data)
    if (slotTag) {
      // A slot frame (this plugin provides the page in it); the close of THIS port ends THIS frame.
      const slotPort: PanelPort = fromMainPort(raw, () => contexts.detachSlotPort(slotTag.pluginId, slotTag.id, slotPort, slotTag.view))
      contexts.attachSlotPort(slotTag, slotPort)
      return
    }
    const tabTag = pageTabOpenTag(e.data)
    if (tabTag) {
      // A page tab's frame in one view; the close of THIS port ends THIS line, never a newer one.
      const tabPort: PanelPort = fromMainPort(raw, () => contexts.detachPageTabPort(tabTag.pluginId, tabTag.id, tabPort, tabTag.view))
      contexts.attachPageTabPort(tabTag, tabPort)
      return
    }
    const pageTag = settingsPageOpenTag(e.data)
    if (pageTag) {
      // The plugin's settings page; the close of THIS port ends THIS page, never a newer one.
      const pagePort: PanelPort = fromMainPort(raw, () => contexts.detachSettingsPagePort(pageTag.pluginId, pageTag.id, pagePort))
      contexts.attachSettingsPagePort(pageTag, pagePort)
      return
    }
    const tag = panelPortTag(e.data)
    if (!tag) {
      raw.close()
      return
    }
    // The detach on close is tied to THIS port: the close of a reloaded page's old port can come
    // after the new port is attached, and must not take the new one down.
    const panelPort: PanelPort = fromMainPort(raw, () => contexts.detachPanelPort(tag.pluginId, tag.panelId, panelPort))
    contexts.attachPanelPort(tag.pluginId, tag.panelId, panelPort, tag.view, tag.access)
  }
  const port: RpcPort = {
    postMessage: (message) => parentPort.postMessage(message),
    onMessage: (listener) => {
      const l = (e: ParentMessage): void => {
        // Port messages are main's own; they are not RPC and the endpoint would drop them.
        if (e.ports && e.ports.length > 0) receivePort(e)
        else listener(e.data)
      }
      parentPort.on('message', l)
      return () => parentPort.off('message', l)
    }
  }
  // The loader's own messages ("plugin x: activate() failed") go to main's console via stderr.
  const contexts = new HostContexts({
    log: (pluginId: string, level: LogLevel, text: string) => rpc.emit('log', { pluginId, level, text }),
    // Every request names the remote view whose page message is being handled, if any
    // (ctx/origin-view.ts), so main can act where the click came from.
    call: carryView((method, params, options?: RpcCallOptions) => rpc.call(method, params, options)),
    emit: (event, params) => rpc.emit(event, params),
    env: process.env,
    services: () => loader.services
  })
  const loader: PluginLoader = new PluginLoader({
    makeContext: (spec) => contexts.create(spec),
    // Dropped emits and throwing event listeners land in the plugin's own log.
    pluginLog: (pluginId, text) => rpc.emit('log', { pluginId, level: 'warn', text }),
    // A failed activate or a finished deactivate: schedules, children and storage are let go.
    release: (spec) => contexts.dispose(spec.id)
  })
  const rpc: RpcEndpoint = new RpcEndpoint({
    port,
    handlers: {
      activate: (params) => {
        const specs = parsePluginSpecs(params)
        // The project's provider picks come with every activate (main recomputes them on restart).
        loader.services.setChoices(parseServiceProviders(params))
        return loader.activateAll(specs)
      },
      deactivate: async () => {
        // First, before any plugin code: main kills the host 5 s after asking, while the loader
        // may wait up to 10 s for a pending activate and 5 s more for its deactivate(), and
        // contexts.dispose (which also does this) runs only after those. A deactivate() that
        // hangs synchronously would also keep the SIGTERM handler below from ever running.
        contexts.killChildrenAndFlush()
        await loader.deactivateAll()
        // Plugins that were still activating are released by their own deactivate; this catches
        // any context left over.
        contexts.disposeAll()
        return null
      },
      'command.run': (params) => contexts.runCommand(params),
      'cli.run': (params) => contexts.runCli(params),
      'files.open': (params) => contexts.openFile(params),
      'overlay.buttons': (params) => contexts.overlayButtons(params),
      'overlay.buttonClick': (params) => contexts.overlayButtonClick(params),
      'overlay.discuss': (params) => contexts.overlayDiscuss(params),
      // A copy's Ask: the opener's onAsk document (host/ctx/ui.ts OverlayLinks.ask), bounded by main to ASK_CONTEXT_MS.
      'overlay.ask': (params) => contexts.overlayAsk(params),
      'pageTab.discuss': (params) => contexts.pageTabDiscuss(params),
      'plugin.reload': (params) => {
        const [spec] = parsePluginSpecs({ plugins: [(params as { plugin?: unknown } | null)?.plugin] })
        if (!spec) throw new Error('plugin.reload: no plugin')
        return loader.reload(spec)
      },
      'plugin.unload': async (params) => {
        const pluginId = (params as { pluginId?: unknown } | null)?.pluginId
        if (typeof pluginId !== 'string') throw new Error('plugin.unload: pluginId must be a string')
        await loader.unload(pluginId)
        return null
      }
    },
    onEvent: (event, params) => contexts.handleEvent(event, params)
  })
  // A forgotten `await` in one plugin must not take every plugin of the window down with it (Node
  // exits on an unhandled rejection by default). An uncaught synchronous exception still crashes
  // the host: its state is unknown, and main restarts it with backoff.
  process.on('unhandledRejection', (reason) => {
    console.error('plugin host: unhandled rejection', reason)
  })
  // App quit and a deactivate past its grace kill the host without a finished deactivate, and a
  // crash exits on its own: the plugins' detached children and pending storage writes must not
  // be left behind either way (src/host/shutdown.ts).
  installShutdownHandlers(process, () => contexts.killChildrenAndFlush())
}

start()
