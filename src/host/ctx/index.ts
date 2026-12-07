// The `ctx` each plugin's `activate(ctx)` gets (design §5; type: src/sdk/types.ts).
//
// It holds settings, storage, appStorage, secrets, oauth, schedule, exec, processes, commands, cli, files, services, themes, log, notify, openExternal and notes; sessions, rooms, badge, overlay,
// panel messaging and webview panels (ctx/sessions.ts, ctx/ui.ts, ctx/webview.ts; the panel ports
// themselves arrive from main next to the RPC, see host/index.ts).
//
// Authority: everything here that touches the outside is decided by main and handed over in the
// plugin's `HostPluginSpec` (project folder, data dir, storage file, declared command ids, the
// validated settings). Nothing is built from plugin input, and every request to main (register a
// command, show a notification) is checked there against the host's own project and plugins.
import type { ChildProcess } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import {
  PLUGIN_API_VERSION,
  type CliHandler,
  type Disposer,
  type ExecOptions,
  type ExecResult,
  type JsonValue,
  type OAuthSpec,
  type OpenFileRequest,
  type OAuthTokens,
  type PluginContext,
  type PluginLogger,
  type PluginProcess,
  type ProcessSpawnOptions,
  type PluginSettings,
  type ServiceHandle,
  type ServiceSet,
  type ViewAccess
} from '../../sdk/types'
import { errorText, toError } from '../../shared/error-text'
import { normalizeCliResult, type PluginCliResult } from '../../shared/plugin-cli'
import { capText } from '../../shared/text'
import { MAX_NOTIFY_TEXT, NOTIFY_ACTION_WAIT_MS, notifyOutcomeOf, parseNotifyOptions, type NotifyOutcome } from '../../shared/notify'
import type { HostPluginSpec } from '../loader'
import type { ServiceRegistry } from '../services'
import { killChild, runExec } from './exec'
import { spawnProcess } from './processes'
import { createAppStorageApi } from './app-storage'
import { createFilesApi, parseOpenFile, runOpenListeners } from './files'
import { MAX_PLUGIN_URL_LENGTH } from '../../shared/web-url'
import { createScheduler, type Scheduler } from './schedule'
import { createSessionsApi, SessionsHub } from './sessions'
import { createTabTogglesApi, TabTogglesHub } from './tab-toggles'
import { createTerminalButtonsApi, TerminalButtonsHub } from './terminal-buttons'
import { createRoomsApi } from './rooms'
import { createSlotsApi, SlotHub, type SlotOpenTag } from './slots'
import { SettingsHolder } from './settings'
import { createSettingsPageApi, SettingsPageHub, type SettingsPageOpenTag } from './settings-page'
import { createTabsApi, PageTabHub, type PageTabOpenTag } from './tabs'
import { createStorage, type StorageHandle } from './storage'
import { createThemesApi } from './themes'
import { createUiApi, DESKTOP_VIEW, OverlayLinks, PanelActions, PanelPorts, type PanelPort } from './ui'
import { createNotesApi, NOTES_CHANGED, NotesListeners } from './notes'
import { OverlayAnnouncements } from '../overlay-announce'
import { HOST_OVERLAY_ANNOUNCED, HOST_OVERLAY_UNANNOUNCED } from '../../shared/overlay-envelope'
import { viewIdOf, type ViewId } from '../../shared/views'
import { dispatchInView } from './origin-view'
import { HostViews, type ViewChange } from './views'
import { OverlayButtonRegistry } from '../overlay-buttons'
import { createWebviewApi, WebviewHub } from './webview'

export type LogLevel = 'info' | 'warn' | 'error'

export interface ContextDeps {
  /** Where `ctx.log` goes (the host forwards it to main as a `log` event). */
  log(pluginId: string, level: LogLevel, text: string): void
  /**
   * A request to main (`commands.register`, `notify`, `sessions.*`, `badge`, `overlay.open`,
   * `secrets.*`, `oauth.*`, `appStorage.*`, `themes.set`).
   * Default: rejects (no connection to main). `timeoutMs: Infinity` waits until main answers or the
   * connection closes (an overlay is open as long as the user wants).
   */
  call?(method: string, params: unknown, options?: { timeoutMs?: number }): Promise<unknown>
  /** A one-way event to main (`status`). Default: dropped. */
  emit?(event: string, params: unknown): void
  /** The environment children of `ctx.exec` get (default: this process's). */
  env?: NodeJS.ProcessEnv
  /**
   * The host's service registry (`ctx.services`); a getter because the loader that owns it is
   * built after the contexts. Absent: every `ctx.services` call throws.
   */
  services?: () => ServiceRegistry
  /** Test knobs. */
  scheduleTimeoutMs?: number
  execMaxOutputBytes?: number
  storageDebounceMs?: number
}

const MAX_LOG_LINE = 4000
/**
 * How much longer than main's own bound (NOTIFY_ACTION_WAIT_MS) the host waits for its answer to a
 * notify with an action: main always answers by then, this only covers a main that never does.
 */
const NOTIFY_RPC_MARGIN_MS = 30_000

/** One log line from console-style arguments; capped so one call cannot flood main's log. */
export function formatLogArgs(args: readonly unknown[]): string {
  const text = args
    .map((a) => {
      if (typeof a === 'string') return a
      if (a instanceof Error) return a.stack ?? a.message
      try {
        return JSON.stringify(a) ?? String(a)
      } catch {
        return String(a)
      }
    })
    .join(' ')
  return capText(text, MAX_LOG_LINE)
}

/** What the host keeps per activated plugin. */
interface Runtime {
  spec: HostPluginSpec
  settings: SettingsHolder
  scheduler: Scheduler
  storage: StorageHandle
  commands: Map<string, (from: { view: string; access: ViewAccess }) => unknown>
  /** `ctx.cli.register` handlers by command name. */
  cli: Map<string, CliHandler>
  /** `ctx.files.onOpen` listeners (main's `files.open`). */
  openListeners: Set<(req: OpenFileRequest) => unknown>
  /** This ctx's `ccc <name>` calls still running: aborted (and answered) at dispose. */
  cliCalls: Set<CliRun>
  children: Set<ChildProcess>
  /** ctx.processes children still running (also in `children`): the per-plugin cap's count. */
  processes: Set<ChildProcess>
  /** Settles each of this ctx's ctx.oauth calls still waiting on main (rejected at dispose). */
  oauthCalls: Set<(err: Error) => void>
  /** Settles each of this ctx's ctx.notify calls waiting for a click (`{ clicked: false }` at dispose). */
  notifyCalls: Set<() => void>
  /** This ctx called ctx.webview.navigate: main has views of it to close at dispose. */
  webviewUsed: boolean
  /** This ctx called ctx.panels.header: main has a header of it to clear at dispose. */
  headerUsed: boolean
  /** This ctx called ctx.panels.slots: main has placements of it to clear at dispose. */
  slotsUsed: boolean
  /** This ctx called ctx.overlay.buttons: main shows its buttons on open overlays, to ask again at dispose. */
  typeButtonsUsed: boolean
  dataDirReady: boolean
  appDataDirReady: boolean
  disposed: boolean
}

/** One running `ccc <name>` call: `cancel` aborts the handler's signal and answers main at once. */
interface CliRun {
  cancel(reason: string): void
}

/** The ctx objects of one plugin host, and what has to be cleaned up behind them. */
export class HostContexts {
  private readonly runtimes = new Map<string, Runtime>()
  /** Running `ccc <name>` calls by main's call id, for the `cli.cancel` event. */
  private readonly cliById = new Map<number, CliRun>()
  private readonly sessions: SessionsHub
  private readonly ports: PanelPorts
  private readonly overlays: OverlayLinks
  /** The window's live announcements and every plugin's onAnnounce listeners (host/overlay-announce.ts). */
  private readonly announcements: OverlayAnnouncements
  /** ctx.notes onChange listeners, run by main's `notes.changed` (ctx/notes.ts). */
  private readonly notesListeners: NotesListeners
  private readonly typeButtons: OverlayButtonRegistry
  private readonly actions: PanelActions
  private readonly webviews: WebviewHub
  private readonly slots: SlotHub
  private readonly settingsPages: SettingsPageHub
  private readonly pageTabs: PageTabHub
  /** ctx.views: each plugin's views and their access, from main's port tags (views.ts). */
  private readonly views: HostViews
  /** ctx.tabToggles marker-click listeners (tab-toggles.ts). */
  private readonly tabToggles: TabTogglesHub
  /** ctx.terminalButtons click listeners (terminal-buttons.ts). */
  private readonly terminalButtons: TerminalButtonsHub

  constructor(private readonly deps: ContextDeps) {
    this.sessions = new SessionsHub((pluginId, m) => deps.log(pluginId, 'error', m))
    this.tabToggles = new TabTogglesHub((pluginId, m) => deps.log(pluginId, 'error', m))
    this.terminalButtons = new TerminalButtonsHub((pluginId, m) => deps.log(pluginId, 'error', m))
    this.views = new HostViews((pluginId, m) => deps.log(pluginId, 'error', m))
    this.ports = new PanelPorts((pluginId, m) => deps.log(pluginId, 'warn', m), this.views)
    this.overlays = new OverlayLinks((pluginId, m) => deps.log(pluginId, 'error', m), this.views)
    this.typeButtons = new OverlayButtonRegistry((pluginId, m) => deps.log(pluginId, 'warn', m))
    this.announcements = new OverlayAnnouncements((pluginId, m) => deps.log(pluginId, 'error', m))
    this.notesListeners = new NotesListeners((pluginId, m) => deps.log(pluginId, 'error', m))
    this.actions = new PanelActions((pluginId, m) => deps.log(pluginId, 'error', m), this.views)
    this.webviews = new WebviewHub((pluginId, m) => deps.log(pluginId, 'error', m))
    this.slots = new SlotHub((pluginId, m) => deps.log(pluginId, 'warn', m), this.views)
    this.settingsPages = new SettingsPageHub((pluginId, m) => deps.log(pluginId, 'warn', m))
    this.pageTabs = new PageTabHub(
      (pluginId, m) => deps.log(pluginId, 'warn', m),
      (method, params) => (deps.call ? deps.call(method, params) : Promise.reject(new Error('no connection to the app'))),
      this.views
    )
  }

  /** Build the ctx for one plugin (the loader's `makeContext`). */
  create(spec: HostPluginSpec): PluginContext {
    // A second context for the same id (a plugin reloaded in place, Task 29) replaces the first.
    this.dispose(spec.id)
    const deps = this.deps
    const logAs = (level: LogLevel, text: string): void => deps.log(spec.id, level, text)
    const logger: PluginLogger = {
      info: (...args) => logAs('info', formatLogArgs(args)),
      warn: (...args) => logAs('warn', formatLogArgs(args)),
      error: (...args) => logAs('error', formatLogArgs(args))
    }
    const call = (method: string, params: unknown, options?: { timeoutMs?: number }): Promise<unknown> =>
      deps.call ? deps.call(method, params, options) : Promise.reject(new Error('no connection to the app'))

    const rt: Runtime = {
      spec,
      settings: new SettingsHolder(spec.settings, (m) => logAs('warn', m)),
      scheduler: createScheduler({
        ...(deps.scheduleTimeoutMs !== undefined ? { runTimeoutMs: deps.scheduleTimeoutMs } : {}),
        log: (m) => logAs('error', m),
        // The ⚠ on the plugin's panel icons (main: HostManager 'status' event).
        report: (error) => deps.emit?.('status', { pluginId: spec.id, error: error ?? null })
      }),
      storage: createStorage({
        file: spec.storageFile,
        log: (m) => logAs('warn', m),
        ...(deps.storageDebounceMs !== undefined ? { debounceMs: deps.storageDebounceMs } : {})
      }),
      commands: new Map(),
      cli: new Map(),
      openListeners: new Set(),
      cliCalls: new Set(),
      children: new Set(),
      processes: new Set(),
      oauthCalls: new Set(),
      notifyCalls: new Set(),
      webviewUsed: false,
      headerUsed: false,
      slotsUsed: false,
      typeButtonsUsed: false,
      dataDirReady: false,
      appDataDirReady: false,
      disposed: false
    }
    this.runtimes.set(spec.id, rt)

    /** After deactivate (or a failed activate) a plugin's leftover timers and promises must do nothing. */
    const servicesOf = (): ServiceRegistry => {
      const registry = deps.services?.()
      if (!registry) throw new Error('ctx.services is not available in this host')
      return registry
    }
    const alive = (): void => {
      if (rt.disposed) throw new Error('the plugin is deactivated')
    }
    const guardAsync = <T>(body: () => Promise<T>): Promise<T> => {
      try {
        alive()
        return body()
      } catch (err) {
        return Promise.reject(toError(err))
      }
    }

    const storage = {
      get: <T extends JsonValue = JsonValue>(key: string) => guardAsync(() => rt.storage.storage.get<T>(key)),
      set: (key: string, value: JsonValue) => guardAsync(() => rt.storage.storage.set(key, value)),
      delete: (key: string) => guardAsync(() => rt.storage.storage.delete(key)),
      keys: () => guardAsync(() => rt.storage.storage.keys())
    }

    // An RPC, unlike storage: only main has the keychain (safeStorage). Main checks the key, the
    // value and the plugin id again; `pluginId` is this plugin's own. No timeout: the first
    // keychain access can wait on a macOS "allow access" prompt for as long as the user takes.
    const secretsCall = (method: string, params: Record<string, unknown>): Promise<unknown> =>
      guardAsync(() => call(method, { pluginId: spec.id, ...params }, { timeoutMs: Infinity }))
    const secrets = {
      get: (key: string) => secretsCall('secrets.get', { key }) as Promise<string | null>,
      set: async (key: string, value: string) => {
        await secretsCall('secrets.set', { key, value })
      },
      delete: async (key: string) => {
        await secretsCall('secrets.delete', { key })
      },
      keys: () => secretsCall('secrets.keys', {}) as Promise<string[]>
    }

    // Also an RPC: the browser (Electron's shell) and the loopback server are main's. Main checks
    // the spec, the plugin id and the limits. No timeout for authorize: it waits for the user in the
    // browser (main gives up after 5 minutes). refresh keeps the default: main's token request
    // times out after 15 s, well inside it.
    //
    // Bound to this ctx: dispose (deactivate, unload, reload, a failed or timed-out activate, the
    // host stopping: every way a ctx ends goes through it) rejects the call here at once and tells
    // main, which aborts it (closes the loopback, drops the token request). Tokens main sends
    // after that settle nothing: they never reach the disposed copy's code.
    const oauthCall = (method: string, params: Record<string, unknown>, options?: { timeoutMs?: number }): Promise<OAuthTokens> =>
      guardAsync(
        () =>
          new Promise<OAuthTokens>((resolve, reject) => {
            rt.oauthCalls.add(reject)
            call(method, { pluginId: spec.id, ...params }, options)
              .then((tokens) => resolve(tokens as OAuthTokens), reject)
              .finally(() => rt.oauthCalls.delete(reject))
          })
      )
    const oauth = {
      authorize: (s: OAuthSpec) => oauthCall('oauth.authorize', { spec: s }, { timeoutMs: Infinity }),
      refresh: (s: OAuthSpec, refreshToken: string) => oauthCall('oauth.refresh', { spec: s, refreshToken })
    }

    const exec = (argv: readonly string[], options?: ExecOptions): Promise<ExecResult> =>
      guardAsync(() =>
        runExec(argv, options, {
          projectDir: spec.projectDir,
          env: deps.env ?? process.env,
          children: rt.children,
          alive,
          ...(deps.execMaxOutputBytes !== undefined ? { maxOutputBytes: deps.execMaxOutputBytes } : {})
        })
      )
    // In `children` too, so dispose and killChildrenAndFlush end them with exec's (ctx/processes.ts).
    const processSpawn = (argv: readonly string[], options?: ProcessSpawnOptions): PluginProcess =>
      spawnProcess(argv, options, {
        projectDir: spec.projectDir,
        env: deps.env ?? process.env,
        children: rt.children,
        running: rt.processes,
        alive,
        report: (err) => logAs('error', `a ctx.processes listener threw: ${errorText(err)}`)
      })

    const register = (id: string, run: (from: { view: string; access: ViewAccess }) => unknown): Disposer => {
      alive()
      if (typeof id !== 'string' || typeof run !== 'function') {
        throw new TypeError('commands.register needs an id and a function')
      }
      // The manifest is the contract: main only shows (and binds keys to) declared commands, and
      // refuses a register for any other id too. Failing here gives the plugin author the error at
      // the call site rather than a silent no-op.
      if (!spec.commands.includes(id)) {
        throw new Error(`command "${id}" is not declared in plugin.json contributes.commands`)
      }
      if (rt.commands.has(id)) throw new Error(`command "${id}" is already registered`)
      rt.commands.set(id, run)
      void call('commands.register', { pluginId: spec.id, id }).catch((err: unknown) => {
        logAs('error', `registering command "${id}" with the app failed: ${errorText(err)}`)
      })
      return () => {
        if (rt.commands.get(id) !== run) return
        rt.commands.delete(id)
        void call('commands.unregister', { pluginId: spec.id, id }).catch(() => {})
      }
    }

    // Like commands.register, but local only: main routes `ccc <name>` by the manifest (it owns the
    // name-clash rules), so there is nothing to tell it. A name the manifest does not declare is
    // refused here, at the call site, where the plugin author sees it.
    const registerCli = (name: string, handler: CliHandler): Disposer => {
      alive()
      if (typeof name !== 'string' || typeof handler !== 'function') {
        throw new TypeError('cli.register needs a name and a function')
      }
      if (!(spec.cli ?? []).includes(name)) {
        throw new Error(`cli command "${name}" is not declared in plugin.json contributes.cli`)
      }
      if (rt.cli.has(name)) throw new Error(`cli command "${name}" is already registered`)
      rt.cli.set(name, handler)
      return () => {
        if (rt.cli.get(name) === handler) rt.cli.delete(name)
      }
    }

    // ctx.notify: main shows it (and rings the chime for `sound`). The options are checked here with
    // main's own rule (shared/notify.ts) so a mistake is a TypeError at the call site; main checks
    // them again. Without an action the call resolves once main showed it, as before options
    // existed: an `await ctx.notify(...)` in a command or a `ccc` handler must not start waiting for
    // a click nobody can give. With one it waits for main's answer: a click, or the notification's
    // end (main's bound is NOTIFY_ACTION_WAIT_MS). Bound to this ctx like oauth: dispose resolves it
    // `{ clicked: false }` at once (not a rejection: `void ctx.notify(...)` must not turn into an
    // unhandled rejection when the plugin reloads) and tells main, which closes the notification;
    // a click main reports after that reaches nobody.
    const notify = (text: string, options?: unknown): Promise<NotifyOutcome> =>
      guardAsync(async () => {
        if (typeof text !== 'string' || text === '') throw new TypeError('notify needs some text')
        const checked = parseNotifyOptions(options)
        const params = {
          pluginId: spec.id,
          // Longer text is cut in main too; this saves the round trip.
          text: text.slice(0, MAX_NOTIFY_TEXT),
          ...(options !== undefined ? { options: checked } : {})
        }
        if (!checked.action) {
          await call('notify', params)
          return { clicked: false }
        }
        return new Promise<NotifyOutcome>((resolve, reject) => {
          const gone = (): void => resolve({ clicked: false })
          rt.notifyCalls.add(gone)
          call('notify', params, { timeoutMs: NOTIFY_ACTION_WAIT_MS + NOTIFY_RPC_MARGIN_MS })
            .then((answer) => resolve(notifyOutcomeOf(answer)), reject)
            .finally(() => rt.notifyCalls.delete(gone))
        })
      })

    // ctx.openExternal: a request to main, which opens the system browser (host-api.ts openExternal).
    // The host has no display or D-Bus env (host-manager.ts hostEnv), so `xdg-open` from ctx.exec
    // fails on Linux; main is where links leave the app. Only the shape is checked here, so a
    // mistake rejects at the call site without a round trip; main checks the URL itself again.
    // `options.view` (docs/design-overlay-views.md §3): a `from.view`, `'desktop'` or a browser view's id,
    // sent as its own field (an address main checks strictly, unlike the origin-view hint the RPC carries;
    // main resolves `'desktop'` to this host's own window); absent or undefined sends exactly today's
    // request. Anything else rejects here, never "no view".
    const openExternal = (url: string, options?: { view?: string }): Promise<void> =>
      guardAsync(async () => {
        if (typeof url !== 'string' || url === '') throw new TypeError('openExternal needs a URL string')
        if (url.length > MAX_PLUGIN_URL_LENGTH) throw new TypeError(`openExternal: url is over ${MAX_PLUGIN_URL_LENGTH} characters`)
        if (options !== undefined && (typeof options !== 'object' || options === null)) {
          throw new TypeError('openExternal: options must be an object')
        }
        const view: unknown = options?.view
        if (view !== undefined && view !== DESKTOP_VIEW && viewIdOf(view) === undefined) {
          throw new TypeError("openExternal: view must be a from.view ('desktop' or a browser view's id)")
        }
        await call('openExternal', { pluginId: spec.id, url, ...(view !== undefined ? { view } : {}) })
      })

    // The service caller chain at a call site (docs/design-overlay-views.md §4): an overlay call's `via`, and a
    // main-routed file open's (ctx.files.open, ctx.sessions.openFile), which main hands the taker as `requestedBy`.
    const callers = (): string[] => deps.services?.()?.callers(spec.id) ?? []
    // Sources are this host's plugins only (main keeps only those too): filtered before any bound, never cut.
    // No registry (a test host): no filter, so cleanSources throws past its floor instead.
    const isHostPlugin = deps.services === undefined ? undefined : (id: string) => deps.services?.().knows(id) === true

    const ui = createUiApi({
      pluginId: spec.id,
      panels: spec.panels,
      webviewPanels: spec.webviewPanels ?? [],
      call,
      alive,
      guardAsync,
      ports: this.ports,
      overlays: this.overlays,
      overlaysPerView: spec.overlaysPerView === true,
      actions: this.actions,
      headerUsed: () => {
        rt.headerUsed = true
      },
      panelSlots: spec.panelSlots ?? {},
      slotsUsed: () => {
        rt.slotsUsed = true
      },
      typeButtons: this.typeButtons,
      typeButtonsUsed: () => {
        rt.typeButtonsUsed = true
      },
      // An overlay call's `via` (docs/design-overlay-views.md §4): the chain ctx.services.callers() answers.
      callers,
      isHostPlugin,
      announcements: this.announcements,
      logError: (m) => logAs('error', m)
    })

    return Object.freeze({
      api: PLUGIN_API_VERSION,
      pluginId: spec.id,
      // Main's realpath of the project folder at host start (HostManager.buildSpec); the folder
      // does not move while its window is open. Friction (reviewer): the host ran `pwd -P` for it.
      projectDir: spec.projectDir,
      // Getters: the snapshot is replaced when main pushes new settings, and the data dir is made
      // the first time a plugin asks for it ("created on demand").
      get settings(): PluginSettings {
        return rt.settings.current
      },
      onSettingsChange: (listener: (settings: PluginSettings) => void) => {
        alive()
        return rt.settings.onChange(listener)
      },
      storage: Object.freeze(storage),
      // An RPC like secrets: main owns the app-wide file, the one writer for every window's host.
      appStorage: createAppStorageApi({ pluginId: spec.id, call, guardAsync }),
      secrets: Object.freeze(secrets),
      oauth: Object.freeze(oauth),
      get dataDir(): string {
        alive()
        if (!rt.dataDirReady) {
          mkdirSync(spec.dataDir, { recursive: true, mode: 0o700 })
          rt.dataDirReady = true
        }
        return spec.dataDir
      },
      // The same in every project; made here on first read like dataDir (main makes it too, on
      // the first appStorage write, for its storage.json inside).
      get appDataDir(): string {
        alive()
        if (!rt.appDataDirReady) {
          mkdirSync(spec.appDataDir, { recursive: true, mode: 0o700 })
          rt.appDataDirReady = true
        }
        return spec.appDataDir
      },
      schedule: (seconds: number, fn: () => unknown) => {
        alive()
        return rt.scheduler.schedule(seconds, fn)
      },
      exec,
      processes: Object.freeze({ spawn: processSpawn }),
      panels: ui.panels,
      badge: ui.badge,
      overlay: ui.overlay,
      // Guests (design-guests §6): the views this plugin's pages are open in, from main's port tags (views.ts).
      views: Object.freeze({
        access: (view: string) => (typeof view === 'string' ? this.views.access(spec.id, view) : undefined),
        onChange: (listener: (e: ViewChange) => void): Disposer => {
          if (typeof listener !== 'function') throw new TypeError('views.onChange needs a function')
          return this.views.onChange(spec.id, listener)
        }
      }),
      slots: createSlotsApi({ pluginId: spec.id, types: spec.slotTypes ?? [], call, alive, guardAsync, hub: this.slots }),
      tabs: createTabsApi({ pluginId: spec.id, types: spec.pageTabTypes ?? [], call, alive, guardAsync, hub: this.pageTabs }),
      settingsPage: createSettingsPageApi({ pluginId: spec.id, declared: spec.settingsPage !== undefined, alive, hub: this.settingsPages }),
      webview: createWebviewApi({
        pluginId: spec.id,
        webviewPanels: spec.webviewPanels ?? [],
        call,
        alive,
        guardAsync,
        hub: this.webviews,
        used: () => {
          rt.webviewUsed = true
        }
      }),
      sessions: createSessionsApi({
        pluginId: spec.id,
        call,
        alive,
        guardAsync,
        hub: this.sessions,
        sessionsAll: spec.sessionsAll === true,
        callers,
        isHostPlugin
      }),
      // The tab menu's switches (design.md §3 "Plugin tab toggles"): the person flips them; the plugin says busy or
      // unavailable and hears a marker click. Main checks each call again.
      tabToggles: createTabTogglesApi({
        pluginId: spec.id,
        declared: spec.tabToggles ?? [],
        call,
        alive,
        hub: this.tabToggles,
        log: (m) => logAs('warn', m)
      }),
      // The icon buttons over a Claude tab's terminal (design.md §3 "Plugin terminal buttons"): the plugin only hears
      // the person's click. Every plugin gets it; one that declares no button never hears anything.
      terminalButtons: createTerminalButtonsApi({ pluginId: spec.id, alive, hub: this.terminalButtons }),
      // Main's server flag (fixed for the host's life): a plugin that makes sound starts nothing on a server.
      serverMode: spec.serverMode === true,
      // Plain RPCs: rooms live in main (they span the tabs main owns), nothing is kept in the host.
      rooms: createRoomsApi({ pluginId: spec.id, call, guardAsync }),
      commands: Object.freeze({ register }),
      cli: Object.freeze({ register: registerCli }),
      files: createFilesApi({
        pluginId: spec.id,
        declared: spec.openFile === true,
        alive,
        call,
        guardAsync,
        listeners: rt.openListeners,
        callers,
        isHostPlugin
      }),
      services: Object.freeze({
        provide: (name: string, impl: Record<string, (...args: never[]) => unknown>) => {
          alive()
          servicesOf().provide(spec.id, name, impl)
        },
        use: (name: string) => {
          alive()
          return servicesOf().use(spec.id, name) as ServiceHandle
        },
        useAll: (name: string) => {
          alive()
          return servicesOf().useAll(spec.id, name) as ServiceSet
        },
        emit: (name: string, event: string, data?: unknown) => {
          alive()
          servicesOf().emit(spec.id, name, event, data)
        },
        // The registry answers from the call frame, keyed by the id bound here, so a plugin can only
        // learn who is calling it. No alive() check, unlike the members above: a call already running
        // when the plugin is released finishes on the old copy (see ServiceRegistry.release), and a
        // read with no side effect must not break it.
        caller: () => servicesOf().caller(spec.id),
        callers: () => servicesOf().callers(spec.id),
        // Resolved on every call (never cached): a provider enabled, disabled or re-picked since the
        // last ask is seen at once. A read with no side effect, so no alive() check either.
        available: (name: string) => servicesOf().available(spec.id, name),
        // Same rule and no cache as `available`, but it throws for an undeclared or collected name
        // (ServiceRegistry.provider says why). A read, so no alive() check.
        provider: (name: string) => servicesOf().provider(spec.id, name)
      }),
      // An RPC: main checks the id against the manifest and replaces the theme app-wide (ctx/themes.ts).
      themes: createThemesApi({ pluginId: spec.id, call, guardAsync }),
      log: Object.freeze(logger),
      notify,
      openExternal,
      // An RPC like appStorage: main owns the store (one writer for every window and view; Discuss removes sent notes
      // there), and refuses a plugin its host does not run (ctx/notes.ts).
      notes: createNotesApi({ pluginId: spec.id, call, guardAsync, alive, listeners: this.notesListeners })
    })
  }

  /**
   * The plugin is done (deactivated, or its activate failed): stop its schedules, kill its
   * running children, write its storage, hand its commands back, end its sign-ins. Idempotent.
   */
  dispose(pluginId: string): void {
    const rt = this.runtimes.get(pluginId)
    if (!rt || rt.disposed) return
    rt.disposed = true
    this.runtimes.delete(pluginId)
    if (
      rt.oauthCalls.size > 0 ||
      rt.notifyCalls.size > 0 ||
      rt.webviewUsed ||
      rt.headerUsed ||
      rt.slotsUsed ||
      rt.typeButtonsUsed ||
      (rt.spec.webviewPanels?.length ?? 0) > 0 ||
      this.overlays.has(pluginId)
    ) {
      // Main aborts the plugin's pending authorize and refreshes, closes its web views and
      // dismisses its overlays (HostApi.contextDisposed). Sent before anything else of the id can be: a new copy's
      // create() runs this first, and the port keeps order, so main never takes the new copy's
      // sign-in (or view) for this one. Only when there is something: main has no sign-in of this
      // ctx that the host is not still waiting on (main answers each call only after its entry is
      // gone), and a view only after a navigate; a plugin with webview panels always
      // tells, since its panel reports placements before any navigate and main keeps them. A ctx
      // that set a panel header tells too: main clears it, or its buttons would stay up with no
      // onAction listener behind them (an unload for bad settings keeps the host running). So does a
      // ctx with a notification waiting for a click: main closes it (HostManager, NoticeWaits). And
      // one that added overlay type buttons: main asks the window's typed overlays again, so its
      // buttons leave their toolbars (their runs are gone with it).
      this.deps.emit?.('plugin.disposed', { pluginId })
    }
    if (rt.oauthCalls.size > 0) {
      const gone = new Error('the plugin is deactivated')
      for (const reject of rt.oauthCalls) reject(gone)
      rt.oauthCalls.clear()
    }
    for (const settle of rt.notifyCalls) settle()
    rt.notifyCalls.clear()
    rt.scheduler.dispose()
    rt.settings.clear()
    // A `ccc <name>` still running for this copy answers now (exit 1) and its handler's signal
    // aborts: main frees the call's slot when the answer arrives, and the caller is not left
    // waiting the full 30 s for a plugin that is gone.
    for (const run of [...rt.cliCalls]) run.cancel('the plugin is deactivated')
    rt.cliCalls.clear()
    rt.cli.clear()
    rt.openListeners.clear()
    // First: the lines the hubs end below must not call this plugin's onChange listeners while it goes.
    this.views.removePlugin(pluginId)
    this.sessions.removePlugin(pluginId)
    this.tabToggles.removePlugin(pluginId)
    this.terminalButtons.removePlugin(pluginId)
    this.ports.removePlugin(pluginId)
    this.overlays.removePlugin(pluginId)
    this.announcements.removePlugin(pluginId)
    this.notesListeners.removePlugin(pluginId)
    this.typeButtons.removePlugin(pluginId)
    this.actions.removePlugin(pluginId)
    this.webviews.removePlugin(pluginId)
    this.slots.removePlugin(pluginId)
    this.settingsPages.removePlugin(pluginId)
    this.pageTabs.removePlugin(pluginId)
    for (const child of rt.children) killChild(child)
    rt.children.clear()
    // Before the host is killed (main waits at most 5 s for deactivate): the debounce window must
    // not swallow the plugin's last writes.
    rt.storage.flush()
    for (const id of rt.commands.keys()) {
      void this.deps.call?.('commands.unregister', { pluginId, id })?.catch(() => {})
    }
    rt.commands.clear()
  }

  disposeAll(): void {
    for (const id of [...this.runtimes.keys()]) this.dispose(id)
  }

  /**
   * Kill every plugin's running children and write its pending storage NOW, without disposing
   * anything: the plugins' deactivate() still runs after this and may still use storage.
   *
   * Why not leave it to dispose: dispose runs after a plugin's deactivate(), which the loader
   * caps at 5 s after first awaiting a still-pending activate (up to 10 s), while main kills the
   * host 5 s after asking. Children are `detached` (their own process group), so no kill of the
   * host reaches them, and their timeout timer dies with the host: they would run unbounded, and
   * the last debounce window of storage writes would be lost. Synchronous (process.kill and
   * JsonFile.flush both are), so it also works from a process 'exit' handler.
   */
  killChildrenAndFlush(): void {
    for (const rt of this.runtimes.values()) {
      for (const child of rt.children) killChild(child)
      rt.children.clear()
      rt.storage.flush()
    }
  }

  /**
   * Attach a panel's MessagePort (host/index.ts calls this when main hands the host a port tagged
   * with plugin and panel id, and `view` for a remote view's page). Only for a plugin that runs here and a panel its manifest declares;
   * false (and the port closed) otherwise.
   */
  attachPanelPort(pluginId: string, panelId: string, port: PanelPort, view: ViewId | undefined, access: ViewAccess): boolean {
    const rt = this.runtimes.get(pluginId)
    if (!rt || rt.disposed || !rt.spec.panels.includes(panelId)) {
      port.close()
      return false
    }
    // One port per view (design-web.md §5.3); `view` absent is the desktop window's page.
    this.ports.attach(pluginId, panelId, port, view, access)
    return true
  }

  /** The panel's page went away (closed, reloading): close its port (only `port`, when given). */
  detachPanelPort(pluginId: string, panelId: string, port?: PanelPort): void {
    this.ports.detach(pluginId, panelId, port)
  }

  /**
   * A slot frame's MessagePort (host/index.ts calls this when main hands the host a port tagged
   * `slotOpen`). Only for a plugin that runs here and declares the type in `contributes.slots`;
   * false (and the port closed) otherwise. The frame closes with `slot.close` or its port.
   */
  attachSlotPort(tag: SlotOpenTag, port: PanelPort): boolean {
    const rt = this.runtimes.get(tag.pluginId)
    if (!rt || rt.disposed || !(rt.spec.slotTypes ?? []).includes(tag.type)) {
      port.close()
      return false
    }
    this.slots.open(tag, port)
    return true
  }

  /** The slot page's end of the port closed (reload, unmount): ends only that port's frame. */
  detachSlotPort(pluginId: string, id: string, port: PanelPort, view?: ViewId): void {
    this.slots.close(pluginId, id, view, port)
  }

  /**
   * The plugin's settings page's MessagePort (host/index.ts calls this when main hands the host a
   * port tagged `settingsPageOpen`). Only for a plugin that runs here and declares a page with that
   * scope; false (and the port closed) otherwise. It closes with `settingsPage.close` or its port.
   */
  attachSettingsPagePort(tag: SettingsPageOpenTag, port: PanelPort): boolean {
    const rt = this.runtimes.get(tag.pluginId)
    if (!rt || rt.disposed || !(rt.spec.settingsPage ?? []).includes(tag.scope)) {
      port.close()
      return false
    }
    this.settingsPages.open(tag, port)
    return true
  }

  /**
   * A page tab frame's MessagePort (host/index.ts calls this when main hands the host a port tagged
   * `pageTabOpen`). Only for a plugin that runs here and declares the type in `contributes.tabs`;
   * false (and the port closed) otherwise. The line ends with `pageTab.close` or its port.
   */
  attachPageTabPort(tag: PageTabOpenTag, port: PanelPort): boolean {
    const rt = this.runtimes.get(tag.pluginId)
    if (!rt || rt.disposed || !(rt.spec.pageTabTypes ?? []).includes(tag.type)) {
      port.close()
      return false
    }
    this.pageTabs.open(tag, port)
    return true
  }

  /** The tab page's end of the port closed (frame removed): ends only that port's line. */
  detachPageTabPort(pluginId: string, id: string, port: PanelPort, view?: ViewId): void {
    this.pageTabs.close(pluginId, id, view, port)
  }

  /** main's `pageTab.discuss { pluginId, id, view? }`: that view's instance's onDiscuss answer (ctx/tabs.ts). */
  pageTabDiscuss(params: unknown): Promise<unknown> {
    return this.pageTabs.discuss(params)
  }

  /** The settings page's end of the port closed (reload, unmount): ends only that port's page. */
  detachSettingsPagePort(pluginId: string, id: string, port: PanelPort): void {
    this.settingsPages.close(pluginId, id, port)
  }

  /**
   * One-way events from main: `settings` `{ pluginId, project, app }`, `sessions` `{ sessions }`
   * (this project's tabs changed), `sessions.all` `{ sessions }` (any window's, summaries) and
   * `sessions.rateLimits` `{ rateLimits }` (the account's plan usage changed).
   */
  handleEvent(event: string, params: unknown): void {
    if (event === 'cli.cancel') {
      // Main gave up on the call (Ctrl+C on `ccc`, or its 30 s timeout) and has answered it
      // already; this only tells the handler, through its signal, to stop.
      const callId = (params as { callId?: unknown } | null)?.callId
      if (typeof callId === 'number') this.cliById.get(callId)?.cancel('the call was cancelled')
      return
    }
    if (event === 'sessions') {
      this.sessions.handleEvent(params)
      return
    }
    if (event === 'sessions.reply') {
      // A Stop's reply for the one plugin main found switched on in that tab (reply-sink.ts).
      this.sessions.handleReplyEvent(params)
      return
    }
    if (event === 'tabToggles.click') {
      this.tabToggles.handleClick(params)
      return
    }
    if (event === 'terminalButtons.click') {
      this.terminalButtons.handleClick(params)
      return
    }
    if (event === 'sessions.all') {
      this.sessions.handleAllEvent(params)
      return
    }
    if (event === 'sessions.rateLimits') {
      this.sessions.handleRateLimitsEvent(params)
      return
    }
    if (event === 'sessions.machines') {
      this.sessions.handleMachinesEvent(params)
      return
    }
    if (event === 'overlay.ended') {
      this.typeButtons.ended(params)
      return
    }
    if (event === 'overlay.message') {
      // Keyed by plugin and handle; a handle of a disposed copy was dropped with it.
      this.overlays.handleEvent(params)
      return
    }
    if (event === 'overlay.connect' || event === 'overlay.disconnect') {
      // A perView overlay's copy came or went (ctx/ui.ts OverlayLinks): the same keying.
      this.overlays.handleCopyEvent(event, params)
      return
    }
    if (event === HOST_OVERLAY_ANNOUNCED) {
      // An overlay of this window said what it shows (main's record of it): every plugin's listeners of the kind.
      this.announcements.announced(params)
      return
    }
    if (event === HOST_OVERLAY_UNANNOUNCED) {
      this.announcements.unannounced(params)
      return
    }
    if (event === NOTES_CHANGED) {
      // A key of a plugin that runs here changed: its onChange listeners list again. A disposed copy's are gone.
      const pluginId = (params as { pluginId?: unknown } | null)?.pluginId
      if (typeof pluginId === 'string' && this.runtimes.has(pluginId)) this.notesListeners.handleEvent(params)
      return
    }
    if (event === 'panel.action') {
      // A header click main checked against what this plugin's current copy set. Only a plugin
      // that runs here: a click for a disposed copy finds no listeners anyway.
      const pluginId = (params as { pluginId?: unknown } | null)?.pluginId
      if (typeof pluginId === 'string' && this.runtimes.has(pluginId)) this.actions.handleEvent(params)
      return
    }
    if (event === 'slot.close') {
      const { pluginId, id, view } = (params ?? {}) as Record<string, unknown>
      // `view` names which view's frame of that id ended (a remote one); absent: the desktop's. One
      // that is not a view main mints is dropped, never read as the desktop's frame.
      if (view !== undefined && viewIdOf(view) === undefined) return
      if (typeof pluginId === 'string' && typeof id === 'string') this.slots.close(pluginId, id, viewIdOf(view))
      return
    }
    if (event === 'pageTab.close') {
      const { pluginId, id, view } = (params ?? {}) as Record<string, unknown>
      // As for slot.close: a view main did not mint is dropped, never read as the desktop's line.
      // An id never opened here (the first reconnect after a host restart) finds nothing.
      if (view !== undefined && viewIdOf(view) === undefined) return
      if (typeof pluginId === 'string' && typeof id === 'string') this.pageTabs.close(pluginId, id, viewIdOf(view))
      return
    }
    if (event === 'settingsPage.close') {
      const { pluginId, id } = (params ?? {}) as Record<string, unknown>
      if (typeof pluginId === 'string' && typeof id === 'string') this.settingsPages.close(pluginId, id)
      return
    }
    if (event === 'webview.navigated') {
      // Only a plugin that runs here (a late event for a disposed copy finds no listeners anyway).
      const pluginId = (params as { pluginId?: unknown } | null)?.pluginId
      if (typeof pluginId === 'string' && this.runtimes.has(pluginId)) this.webviews.handleEvent(params)
      return
    }
    if (event !== 'settings') return
    const pluginId = (params as { pluginId?: unknown } | null)?.pluginId
    if (typeof pluginId !== 'string') return
    this.runtimes.get(pluginId)?.settings.update(params)
  }

  /**
   * Main runs `ccc <name> …` (`cli.run { pluginId, name, argv, stdin, cwd, tabId?, callId }`). Resolves
   * with the result, capped (main caps again: it does not trust the host). A handler that throws
   * or rejects is exit 1 with its message on stderr; one that is cancelled (dispose, or main's
   * `cli.cancel`) is exit 1 right away, whatever the handler does after.
   */
  runCli(params: unknown): Promise<PluginCliResult> {
    let call: ReturnType<typeof parseCliRun>
    try {
      call = parseCliRun(params)
    } catch (err) {
      return Promise.reject(toError(err))
    }
    const rt = this.runtimes.get(call.pluginId)
    const handler = rt?.cli.get(call.name)
    if (!rt || rt.disposed || !handler) {
      return Promise.reject(new Error(`${call.name}: the plugin has not registered this command (ctx.cli.register)`))
    }
    const prefix = `ccc ${call.name}: `
    return new Promise<PluginCliResult>((resolve) => {
      const controller = new AbortController()
      let settled = false
      const finish = (result: PluginCliResult): void => {
        if (settled) return
        settled = true
        rt.cliCalls.delete(run)
        if (call.callId !== undefined && this.cliById.get(call.callId) === run) this.cliById.delete(call.callId)
        resolve(result)
      }
      const run: CliRun = {
        cancel: (reason) => {
          controller.abort(new Error(reason))
          finish({ stdout: '', stderr: `${prefix}${reason}\n`, code: 1 })
        }
      }
      rt.cliCalls.add(run)
      if (call.callId !== undefined) this.cliById.set(call.callId, run)
      const callInfo = Object.freeze({
        stdin: call.stdin,
        cwd: call.cwd,
        ...(call.tabId !== undefined ? { tabId: call.tabId } : {}),
        signal: controller.signal
      })
      // Through a resolved promise: a handler that throws synchronously lands in the same catch.
      // So does a result whose normalizing throws (a plugin's `get stdout() { throw … }`): in the
      // fulfilment callback it was an unhandled rejection, and this call hung until main's timeout.
      // The message is read guarded too: an Error's `message` can be a throwing getter as well.
      const failed = (err: unknown): PluginCliResult => {
        let text: string
        try {
          text = errorText(err)
        } catch {
          text = 'the command failed'
        }
        return normalizeCliResult({ stderr: `${prefix}${text}\n`, code: 1 })
      }
      Promise.resolve()
        .then(() => handler([...call.argv], callInfo))
        .then((value) => normalizeCliResult(value))
        .then(finish, (err: unknown) => finish(failed(err)))
    })
  }

  /**
   * Main hands a plugin a click on a changed file, or a ctx.files.open routed to it (`files.open
   * { pluginId, path, tabId? }`): true when one of its `ctx.files.onOpen` listeners took it (files.ts),
   * false when the plugin does not run here, has no listener, or every listener failed. Main opens
   * its built-in viewer on false.
   */
  async openFile(params: unknown): Promise<boolean> {
    // `view` in the request (a remote view's open): the listeners run in it (files.ts).
    const req = parseOpenFile(params)
    const rt = this.runtimes.get(req.pluginId)
    if (!rt || rt.disposed) return false
    return runOpenListeners(rt.openListeners, req, (m) => this.deps.log(req.pluginId, 'error', m))
  }

  /**
   * main's `overlay.buttons { key, info }`: the buttons this host's plugins add to a typed overlay
   * (host/overlay-buttons.ts). Plugins are not filtered here: a disposed copy's providers are gone.
   */
  overlayButtons(params: unknown): Promise<unknown> {
    return this.typeButtons.list(params)
  }

  /**
   * main's `overlay.buttonClick`: `{ source: 'opener', pluginId, handle, buttonId }` runs the opener's
   * `onButton` handlers, `{ source: 'type', key, pluginId, buttonId, info }` a type button's `run`.
   */
  overlayButtonClick(params: unknown): Promise<unknown> {
    const source = (params as { source?: unknown } | null)?.source
    if (source === 'opener') return this.overlays.click(params)
    if (source === 'type') return this.typeButtons.click(params)
    return Promise.reject(new Error('overlay.buttonClick: source must be opener or type'))
  }

  /** main's `overlay.discuss { pluginId, handle }`: that handle's onDiscuss answer (host/ctx/ui.ts). */
  overlayDiscuss(params: unknown): Promise<unknown> {
    return this.overlays.discuss(params)
  }

  /** main's `overlay.ask { pluginId, handle, copy }`: that handle's onAsk answer for that copy (host/ctx/ui.ts). */
  overlayAsk(params: unknown): Promise<unknown> {
    return this.overlays.ask(params)
  }

  /**
   * Main asks to run a command a plugin registered: `{ pluginId, id, view? }`. `view`: the remote view
   * that ran it (the palette of a browser); the command runs in it (origin-view.ts), so what it opens
   * or focuses shows on that screen. One main did not mint is refused, never read as the desktop's.
   */
  async runCommand(params: unknown): Promise<null> {
    const { pluginId, id, view: rawView, access: rawAccess } = (params ?? {}) as { pluginId?: unknown; id?: unknown; view?: unknown; access?: unknown }
    if (typeof pluginId !== 'string' || typeof id !== 'string') throw new Error('command.run: pluginId and id must be strings')
    const view = viewIdOf(rawView)
    if (rawView !== undefined && view === undefined) throw new Error('command.run: view is not a view id')
    const run = this.runtimes.get(pluginId)?.commands.get(id)
    if (!run) throw new Error(`command ${pluginId}/${id} is not registered`)
    // Who ran it (main's word). Absent: the desktop's run is the owner's (an older main, a test hook), a remote view's
    // is read as 'read' (fail closed, as an onAction click from a view the plugin does not know).
    const access: ViewAccess =
      rawAccess === 'owner' || rawAccess === 'write' || rawAccess === 'read' ? rawAccess : view === undefined ? 'owner' : 'read'
    const from = { view: view ?? DESKTOP_VIEW, access }
    // The rejection reaches main through the await; nothing to log here.
    await dispatchInView(view, () => run({ ...from }), () => undefined)
    return null
  }
}

/**
 * The params main sends with `cli.run`, checked. Main built them, but the argv and stdin are a
 * caller's, so the shapes are verified before any reaches plugin code.
 */
function parseCliRun(params: unknown): {
  pluginId: string
  name: string
  argv: string[]
  stdin: string
  cwd: string
  tabId: string | undefined
  callId: number | undefined
} {
  const { pluginId, name, argv, stdin, cwd, tabId, callId } = (params ?? {}) as Record<string, unknown>
  if (typeof pluginId !== 'string' || typeof name !== 'string') throw new Error('cli.run: pluginId and name must be strings')
  if (!Array.isArray(argv) || argv.some((a) => typeof a !== 'string')) throw new Error('cli.run: argv must be an array of strings')
  if (typeof cwd !== 'string') throw new Error('cli.run: cwd must be a string')
  return {
    pluginId,
    name,
    argv: argv as string[],
    stdin: typeof stdin === 'string' ? stdin : '',
    cwd,
    tabId: typeof tabId === 'string' && tabId !== '' ? tabId : undefined,
    callId: typeof callId === 'number' ? callId : undefined
  }
}

/** One ctx on its own (tests). The host process uses `HostContexts` to also route events. */
export function createContext(spec: HostPluginSpec, deps: ContextDeps): PluginContext {
  return new HostContexts(deps).create(spec)
}
