// ctx.sessions (design §5 › sessions): this project window's Claude tabs. The host only asks; main
// answers from its own session registry, scoped to the project it spawned this host for, and every
// send goes through main's send gate (typed only while the tab waits for input, else queued). See
// src/main/plugins/host-api.ts for the checks on main's side.
//
// onChange: main pushes a `sessions` event with the project's whole list whenever one of its tabs
// changes (throttled there); the hub here fans it out to every plugin's listeners.
//
// Scope `all` (design-next §4.1): summaries of every window's Claude tabs, for a plugin whose
// manifest declares `"access": { "sessions": "all-windows" }`. The check here is the fast error;
// main checks the declaration again for list, and sends `sessions.all` only to a host that runs such
// a plugin. focus reaches any window's tab, close and openFile only this window's (main decides).
//
// machines / onMachinesChange / focusMachine (design-remote-desktop.md §4.1): the servers this app
// has a remote window open on, as counts only, for the strip's machine chips. The same declaration
// as scope `all` (checked here for the fast error and again in main); main sends `sessions.machines`
// only to a host running such a plugin, and only when the list changed.
//
// rateLimits / onRateLimits: the account's plan usage from the Claude tabs' status lines, the same
// for every plugin (main answers `sessions.rateLimits` and pushes the event of that name to every
// host, at most one per 2 s); no declaration needed.
import type { Disposer, MachineInfo, PluginContext, RateLimits, SendResult, SessionInfo, SessionSummary } from '../../sdk/types'
import { errorText } from '../../shared/error-text'
import { checkSessionName } from '../../shared/session-name'
import { checkSessionEnv, checkSessionOptions } from '../../shared/session-options'
import { checkCommandArgv } from '../../shared/tab-commands'
import { callerChainNow } from './ui'

type Listener = (sessions: SessionInfo[]) => void
type AllListener = (sessions: SessionSummary[]) => void
type RateLimitsListener = (rateLimits: RateLimits) => void
type MachinesListener = (machines: MachineInfo[]) => void
export type ReplyListener = (reply: ReplyInfo) => void

/** What ctx.sessions.onReply hands a plugin (main's `sessions.reply` event, checked here). */
export interface ReplyInfo {
  tabId: string
  sessionId?: string
  toggle: string
  text: string
  truncated: boolean
}

export interface SessionsApiDeps {
  pluginId: string
  call(method: string, params: unknown, options?: { timeoutMs?: number }): Promise<unknown>
  /** Throws when the plugin is deactivated. */
  alive(): void
  /** Rejects (instead of throwing) when the plugin is deactivated. */
  guardAsync<T>(body: () => Promise<T>): Promise<T>
  hub: SessionsHub
  /** The manifest declares `access.sessions: 'all-windows'` (scope `all`). */
  sessionsAll?: boolean
  /**
   * The service caller chain at the call site (ServiceRegistry.callers, outermost first): `openFile` sends it as
   * `via`, and main hands the file's taker the chain plus this plugin as `requestedBy` (docs/design-overlay-views.md
   * §4). Absent: none.
   */
  callers?(): string[]
  /** Whether an id is one of this host's plugins (as for overlay sources, ui.ts cleanSources). */
  isHostPlugin?(pluginId: string): boolean
}

/** The `sessions` listeners of every plugin of one host. */
export class SessionsHub {
  private readonly listeners = new Map<string, Set<Listener>>()
  /** Scope `all` listeners (the `sessions.all` event). */
  private readonly allListeners = new Map<string, Set<AllListener>>()
  /** ctx.sessions.onRateLimits listeners (the `sessions.rateLimits` event). */
  private readonly rateLimitListeners = new Map<string, Set<RateLimitsListener>>()
  /** ctx.sessions.onMachinesChange listeners (the `sessions.machines` event). */
  private readonly machineListeners = new Map<string, Set<MachinesListener>>()
  /** ctx.sessions.onReply listeners (the `sessions.reply` event, addressed to one plugin). */
  private readonly replyListeners = new Map<string, Set<ReplyListener>>()

  constructor(private readonly log: (pluginId: string, message: string) => void) {}

  add(pluginId: string, listener: Listener): Disposer {
    return addTo(this.listeners, pluginId, listener)
  }

  addAll(pluginId: string, listener: AllListener): Disposer {
    return addTo(this.allListeners, pluginId, listener)
  }

  addRateLimits(pluginId: string, listener: RateLimitsListener): Disposer {
    const set = this.rateLimitListeners.get(pluginId) ?? new Set<RateLimitsListener>()
    // A wrapper per registration, as in addTo.
    const entry: RateLimitsListener = (r) => listener(r)
    set.add(entry)
    this.rateLimitListeners.set(pluginId, set)
    return () => {
      set.delete(entry)
      if (set.size === 0 && this.rateLimitListeners.get(pluginId) === set) this.rateLimitListeners.delete(pluginId)
    }
  }

  addMachines(pluginId: string, listener: MachinesListener): Disposer {
    return addTo(this.machineListeners, pluginId, listener)
  }

  /** ctx.sessions.onReply: a wrapper per registration, as in addTo. */
  addReply(pluginId: string, listener: ReplyListener): Disposer {
    const set = this.replyListeners.get(pluginId) ?? new Set<ReplyListener>()
    const entry: ReplyListener = (r) => listener(r)
    set.add(entry)
    this.replyListeners.set(pluginId, set)
    return () => {
      set.delete(entry)
      if (set.size === 0 && this.replyListeners.get(pluginId) === set) this.replyListeners.delete(pluginId)
    }
  }

  /**
   * Main's `sessions.reply` event: `{ pluginId, tabId, sessionId?, toggle, text, truncated }`, a Stop's reply for the one
   * plugin whose `replies` switch the person turned on in that tab (main decided; reply-sink.ts). Only that plugin's
   * listeners hear it. A malformed payload is dropped (main never sends one).
   */
  handleReplyEvent(params: unknown): void {
    const p = (params ?? {}) as Record<string, unknown>
    if (typeof p.pluginId !== 'string' || typeof p.tabId !== 'string' || typeof p.toggle !== 'string') return
    if (typeof p.text !== 'string' || typeof p.truncated !== 'boolean') return
    if (p.sessionId !== undefined && typeof p.sessionId !== 'string') return
    const set = this.replyListeners.get(p.pluginId)
    if (!set) return
    const reply: ReplyInfo = {
      tabId: p.tabId,
      ...(typeof p.sessionId === 'string' ? { sessionId: p.sessionId } : {}),
      toggle: p.toggle,
      text: p.text,
      truncated: p.truncated
    }
    for (const listener of [...set]) {
      try {
        listener({ ...reply })
      } catch (err) {
        this.log(p.pluginId, `a sessions.onReply listener threw: ${errorText(err)}`)
      }
    }
  }

  /** The plugin is gone: its listeners hear nothing more. */
  removePlugin(pluginId: string): void {
    this.replyListeners.delete(pluginId)
    this.machineListeners.delete(pluginId)
    this.listeners.delete(pluginId)
    this.allListeners.delete(pluginId)
    this.rateLimitListeners.delete(pluginId)
  }

  /**
   * Main's `sessions.rateLimits` event: `{ rateLimits: RateLimits }`, each listener its own copy. A
   * payload that is not an object with a numeric `updatedAt` is dropped (main never sends one).
   */
  handleRateLimitsEvent(params: unknown): void {
    const rateLimits = (params as { rateLimits?: unknown } | null)?.rateLimits
    if (typeof rateLimits !== 'object' || rateLimits === null || typeof (rateLimits as { updatedAt?: unknown }).updatedAt !== 'number') return
    for (const [pluginId, set] of [...this.rateLimitListeners]) {
      for (const listener of [...set]) {
        try {
          listener(structuredClone(rateLimits) as RateLimits)
        } catch (err) {
          this.log(pluginId, `a sessions.onRateLimits listener threw: ${errorText(err)}`)
        }
      }
    }
  }

  /** Main's `sessions.machines` event: `{ machines: MachineInfo[] }`, to the onMachinesChange listeners. */
  handleMachinesEvent(params: unknown): void {
    const machines = (params as { machines?: unknown } | null)?.machines
    if (!Array.isArray(machines)) return
    fanOut(this.machineListeners, machines, this.log, 'sessions.onMachinesChange')
  }

  /** Main's `sessions.all` event: `{ sessions: SessionSummary[] }`, to the scope `all` listeners. */
  handleAllEvent(params: unknown): void {
    const sessions = (params as { sessions?: unknown } | null)?.sessions
    if (!Array.isArray(sessions)) return
    fanOut(this.allListeners, sessions, this.log)
  }

  /**
   * Main's `sessions` event: `{ sessions: SessionInfo[] }`. Each listener gets its own copy, so a
   * plugin that mutates the array does not change what the next one sees. A throwing listener is
   * logged against its plugin and does not stop the others.
   */
  handleEvent(params: unknown): void {
    const sessions = (params as { sessions?: unknown } | null)?.sessions
    if (!Array.isArray(sessions)) return
    for (const [pluginId, set] of [...this.listeners]) {
      // One list for every plugin of the host, but each sees its own switches only (SessionInfo.toggles).
      const own = ownSessions(sessions, pluginId)
      for (const listener of [...set]) {
        try {
          listener(structuredClone(own) as SessionInfo[])
        } catch (err) {
          this.log(pluginId, `a sessions.onChange listener threw: ${errorText(err)}`)
        }
      }
    }
  }
}

/**
 * The list as one plugin sees it: main's `togglesByPlugin` (every plugin of this host's switches on in the tab) becomes
 * that plugin's own `toggles`, and nobody else's ids are left. A list answer already carries the caller's `toggles`.
 */
export function ownSessions(sessions: readonly unknown[], pluginId: string): unknown[] {
  return sessions.map((s) => {
    if (typeof s !== 'object' || s === null) return s
    const { togglesByPlugin, ...rest } = s as Record<string, unknown>
    if (togglesByPlugin === undefined) return rest
    const mine = (togglesByPlugin as Record<string, unknown> | null)?.[pluginId]
    const toggles = Array.isArray(mine) ? mine.filter((t): t is string => typeof t === 'string') : []
    delete rest.toggles
    return toggles.length > 0 ? { ...rest, toggles } : rest
  })
}

function addTo<L extends (sessions: never[]) => void>(map: Map<string, Set<L>>, pluginId: string, listener: L): Disposer {
  const set = map.get(pluginId) ?? new Set<L>()
  // A wrapper per registration: the same function added twice is two subscriptions, and each
  // disposer removes only its own.
  const entry = ((sessions: never[]) => listener(sessions)) as L
  set.add(entry)
  map.set(pluginId, set)
  return () => {
    set.delete(entry)
    if (set.size === 0 && map.get(pluginId) === set) map.delete(pluginId)
  }
}

/** Each listener gets its own copy; a throwing one is logged against its plugin and does not stop the others. */
function fanOut<L extends (sessions: never[]) => void>(
  map: Map<string, Set<L>>,
  sessions: unknown[],
  log: (pluginId: string, message: string) => void,
  what = 'sessions.onChange'
): void {
  for (const [pluginId, set] of [...map]) {
    for (const listener of [...set]) {
      try {
        listener(structuredClone(sessions) as never[])
      } catch (err) {
        log(pluginId, `a ${what} listener threw: ${errorText(err)}`)
      }
    }
  }
}

/** The scope option of list / onChange: 'window' (the default) or 'all', which needs the declaration. */
function scopeOf(what: string, options: unknown, sessionsAll: boolean): 'window' | 'all' {
  if (options === undefined || options === null) return 'window'
  if (typeof options !== 'object') throw new TypeError(`${what}: options must be an object`)
  const scope = (options as { scope?: unknown }).scope
  if (scope === undefined || scope === 'window') return 'window'
  if (scope !== 'all') throw new TypeError(`${what}: scope must be "window" or "all"`)
  if (!sessionsAll) throw new Error(`${what}: scope "all" needs "access": { "sessions": "all-windows" } in plugin.json`)
  return 'all'
}

/** The machine calls need the declaration (the fast error; main checks again). */
function checkMachinesAccess(what: string, sessionsAll: boolean): void {
  if (!sessionsAll) throw new Error(`${what} needs "access": { "sessions": "all-windows" } in plugin.json`)
}

function checkTabId(what: string, tabId: unknown): asserts tabId is string {
  if (typeof tabId !== 'string' || tabId === '') throw new TypeError(`${what} needs a tab id`)
}

export function createSessionsApi(deps: SessionsApiDeps): PluginContext['sessions'] {
  const { pluginId, call, guardAsync } = deps
  const sessionsAll = deps.sessionsAll === true
  const api = {
    list: (options?: { scope?: 'window' | 'all' }) =>
      guardAsync(async () => {
        if (scopeOf('sessions.list', options, sessionsAll) === 'window') return (await call('sessions.list', { pluginId, scope: 'window' })) as SessionInfo[]
        return (await call('sessions.list', { pluginId, scope: 'all' })) as SessionSummary[]
      }),
    onReply: (listener: ReplyListener): Disposer => {
      deps.alive()
      if (typeof listener !== 'function') throw new TypeError('sessions.onReply needs a function')
      return deps.hub.addReply(pluginId, listener)
    },
    onChange: (listener: Listener | AllListener, options?: { scope?: 'window' | 'all' }): Disposer => {
      deps.alive()
      if (typeof listener !== 'function') throw new TypeError('sessions.onChange needs a function')
      if (scopeOf('sessions.onChange', options, sessionsAll) === 'all') return deps.hub.addAll(pluginId, listener as AllListener)
      return deps.hub.add(pluginId, listener as Listener)
    },
    rateLimits: () => guardAsync(async () => (await call('sessions.rateLimits', { pluginId })) as RateLimits | null),
    onRateLimits: (listener: RateLimitsListener): Disposer => {
      deps.alive()
      if (typeof listener !== 'function') throw new TypeError('sessions.onRateLimits needs a function')
      return deps.hub.addRateLimits(pluginId, listener)
    },
    focus: (tabId: string) =>
      guardAsync(async () => {
        checkTabId('sessions.focus', tabId)
        return (await call('sessions.focus', { pluginId, tabId })) as boolean
      }),
    machines: () =>
      guardAsync(async () => {
        checkMachinesAccess('sessions.machines', sessionsAll)
        return (await call('sessions.machines', { pluginId })) as MachineInfo[]
      }),
    onMachinesChange: (listener: MachinesListener): Disposer => {
      deps.alive()
      if (typeof listener !== 'function') throw new TypeError('sessions.onMachinesChange needs a function')
      checkMachinesAccess('sessions.onMachinesChange', sessionsAll)
      return deps.hub.addMachines(pluginId, listener)
    },
    focusMachine: (id: string) =>
      guardAsync(async () => {
        checkMachinesAccess('sessions.focusMachine', sessionsAll)
        if (typeof id !== 'string' || id === '') throw new TypeError('sessions.focusMachine needs a machine id')
        return (await call('sessions.focusMachine', { pluginId, id })) as boolean
      }),
    close: (tabId: string) =>
      guardAsync(async () => {
        checkTabId('sessions.close', tabId)
        // No RPC timeout: a running tab's dialog waits for the person, and main bounds that wait itself
        // (answering `closed: false` when it gives up), so the call always settles.
        return (await call('sessions.close', { pluginId, tabId }, { timeoutMs: Infinity })) as { closed: boolean }
      }),
    openFile: (tabId: string, path: string) =>
      guardAsync(async () => {
        checkTabId('sessions.openFile', tabId)
        if (typeof path !== 'string' || path === '') throw new TypeError('sessions.openFile needs a path')
        // Read before the first await, while the service call this runs in is live (as ctx.files.open).
        const chain = callerChainNow(deps.callers, deps.isHostPlugin)
        await call('sessions.openFile', { pluginId, tabId, path, ...(chain.length > 0 ? { via: chain } : {}) })
      }),
    rename: (tabId: string, name: string | null) =>
      guardAsync(async () => {
        checkTabId('sessions.rename', tabId)
        // Checked here for the fast error; main checks again (shared/session-name.ts).
        const checked = checkSessionName(name)
        if (!checked.ok) throw new TypeError(`sessions.rename: ${checked.reason}`)
        await call('sessions.rename', { pluginId, tabId, name: checked.value })
      }),
    send: (tabId: string, text: string) =>
      guardAsync(async () => {
        if (typeof tabId !== 'string' || typeof text !== 'string') {
          throw new TypeError('sessions.send needs a tab id and text')
        }
        return (await call('sessions.send', { pluginId, tabId, text })) as SendResult
      }),
    open: (
      options: { cwd?: string; prompt?: string; focus?: boolean; model?: string; effort?: string; env?: Record<string, string> } & BesideOptions = {}
    ) =>
      guardAsync(async () => {
        const { cwd, prompt, focus, model, effort, env } = (options ?? {}) as {
          cwd?: unknown
          prompt?: unknown
          focus?: unknown
          model?: unknown
          effort?: unknown
          env?: unknown
        }
        const beside = besideOf('sessions.open', options)
        if (cwd !== undefined && typeof cwd !== 'string') throw new TypeError('sessions.open: cwd must be a string')
        if (prompt !== undefined && typeof prompt !== 'string') {
          throw new TypeError('sessions.open: prompt must be a string')
        }
        if (focus !== undefined && typeof focus !== 'boolean') throw new TypeError('sessions.open: focus must be a boolean')
        // Fast error naming the field; main checks again (shared/session-options.ts).
        const checked = checkSessionOptions({ model, effort })
        if (!checked.ok) throw new TypeError(`sessions.open: ${checked.reason}`)
        // The env allowlist too (SESSION_ENV), for the fast error naming the variable; main checks again.
        const checkedEnv = checkSessionEnv(env)
        if (!checkedEnv.ok) throw new TypeError(`sessions.open: ${checkedEnv.reason}`)
        // Sent only when asked for: a request without them is the same as before the options existed.
        return (await call('sessions.open', {
          pluginId,
          cwd,
          prompt,
          ...(focus ? { focus: true } : {}),
          ...(checked.model ? { model: checked.model } : {}),
          ...(checked.effort ? { effort: checked.effort } : {}),
          ...(checkedEnv.env !== undefined ? { env: { ...checkedEnv.env } } : {}),
          ...beside
        })) as OpenResult
      }),
    // A plain shell tab (the person's "+" > shell): only a cwd and focus, never a command, argv or
    // env; main checks the cwd and the shared open budget again.
    openShell: (options: { cwd?: string; focus?: boolean } & BesideOptions = {}) =>
      guardAsync(async () => {
        const { cwd, focus } = (options ?? {}) as { cwd?: unknown; focus?: unknown }
        const beside = besideOf('sessions.openShell', options)
        if (cwd !== undefined && typeof cwd !== 'string') throw new TypeError('sessions.openShell: cwd must be a string')
        if (focus !== undefined && typeof focus !== 'boolean') {
          throw new TypeError('sessions.openShell: focus must be a boolean')
        }
        return (await call('sessions.openShell', {
          pluginId,
          ...(cwd !== undefined ? { cwd } : {}),
          ...(focus ? { focus: true } : {}),
          ...beside
        })) as OpenResult
      }),
    // A command tab running `argv` with no shell, marked with this plugin. Only argv, cwd, title and
    // focus are sent (never an env); the argv rule is checked here for the fast error, and main checks
    // everything again (the title too) and spends the shared open budget.
    openCommand: (options: { argv: string[]; cwd?: string; title?: string; focus?: boolean } & BesideOptions) =>
      guardAsync(async () => {
        const { argv, cwd, title, focus } = (options ?? {}) as { argv?: unknown; cwd?: unknown; title?: unknown; focus?: unknown }
        const beside = besideOf('sessions.openCommand', options)
        const checked = checkCommandArgv(argv)
        if (!checked.ok) throw new TypeError(`sessions.openCommand: ${checked.reason}`)
        if (cwd !== undefined && typeof cwd !== 'string') throw new TypeError('sessions.openCommand: cwd must be a string')
        if (title !== undefined && typeof title !== 'string') throw new TypeError('sessions.openCommand: title must be a string')
        if (focus !== undefined && typeof focus !== 'boolean') {
          throw new TypeError('sessions.openCommand: focus must be a boolean')
        }
        return (await call('sessions.openCommand', {
          pluginId,
          argv: checked.value,
          ...(cwd !== undefined ? { cwd } : {}),
          ...(title !== undefined ? { title } : {}),
          ...(focus ? { focus: true } : {}),
          ...beside
        })) as OpenResult
      })
  }
  return Object.freeze(api) as PluginContext['sessions']
}

/**
 * `beside` / `side` of the three opens (split groups): the new tab beside a tab of this window; or `into`: the new
 * tab in the tab group of a tab of this window, with `groupName` for the group when that open makes it.
 */
type BesideOptions = { beside?: string; side?: 'right' | 'down'; into?: string; groupName?: string }
type OpenResult = { tabId: string; placed?: boolean; env?: string[] }

/**
 * The fast error for a bad `beside` / `side` / `into`; main checks again, and looks the tab up in this window
 * (an unknown and another window's tab are the same error). Sent only when asked for: a request
 * without them is the same as before groups existed. `into` goes alone: a tab is in a tab group or in a
 * split, never both, so it never comes with `beside` or `side`. `groupName` goes only with `into` and follows the
 * group name rule (the tab name rule: 1-60 characters after trimming, no control, bidi or invisible characters).
 */
export function besideOf(
  method: string,
  options: unknown
): { beside?: string; side?: 'right' | 'down'; into?: string; groupName?: string } {
  const { beside, side, into, groupName } = (options ?? {}) as { beside?: unknown; side?: unknown; into?: unknown; groupName?: unknown }
  if (into !== undefined) {
    if (beside !== undefined || side !== undefined) throw new TypeError(`${method}: into cannot go with beside or side`)
    if (typeof into !== 'string' || into.length === 0) throw new TypeError(`${method}: into must be a tab id`)
    if (groupName === undefined) return { into }
    // The fast error; main checks the rule again and uses the name only when this open makes the group.
    if (typeof groupName !== 'string') throw new TypeError(`${method}: groupName must be a string`)
    const name = checkSessionName(groupName)
    if (!name.ok || name.value === null) throw new TypeError(`${method}: groupName: ${name.ok ? 'name must not be empty' : name.reason}`)
    return { into, groupName: name.value }
  }
  if (groupName !== undefined) throw new TypeError(`${method}: groupName needs into`)
  if (beside === undefined) {
    if (side !== undefined) throw new TypeError(`${method}: side needs beside`)
    return {}
  }
  if (typeof beside !== 'string' || beside.length === 0) throw new TypeError(`${method}: beside must be a tab id`)
  if (side !== undefined && side !== 'right' && side !== 'down') throw new TypeError(`${method}: side must be 'right' or 'down'`)
  return side === undefined ? { beside } : { beside, side }
}
