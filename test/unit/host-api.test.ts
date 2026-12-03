// Task 27, main side: the sessions / badge / overlay requests of a plugin host, each scoped to the
// project and window main spawned the host for. Real session registry, send gate, tab manager
// (cwd containment, claude argv), layout service and overlay manager, with fake PTYs and views
// and temp dirs; nothing touches the real app data dir.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { getEventListeners } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LayoutService } from '../../src/main/layout/layout-service'
import {
  MAX_OVERLAY_MESSAGE_LENGTH,
  MAX_QUEUED_OVERLAY_MESSAGES,
  OverlayManager,
  type OverlayChannel,
  type OverlayResult,
  type UrlView
} from '../../src/main/overlays/overlay-manager'
import {
  CLOSE_WINDOW_MS,
  EXTERNAL_OPEN_WINDOW_MS,
  FILE_OPEN_WINDOW_MS,
  FOCUS_WINDOW_MS,
  HostApi,
  MAX_CLOSES_PER_WINDOW,
  MAX_RENAMES_PER_WINDOW,
  RENAME_WINDOW_MS,
  MAX_FOCUSES_PER_WINDOW,
  MAX_SESSION_FILES_PER_WINDOW,
  SESSION_FILE_WINDOW_MS,
  MAX_EXTERNAL_OPENS_PER_WINDOW,
  MAX_FILE_OPENS_PER_WINDOW,
  MAX_OPEN_OVERLAYS,
  MAX_OPENS_PER_WINDOW,
  OPEN_WINDOW_MS,
  MAX_OVERLAYS_PER_WINDOW,
  MAX_SENDS_PER_WINDOW,
  MAX_ROOM_LOG_ENTRIES,
  MAX_ROOM_LOG_PAGE_BYTES,
  SESSIONS_EVENT_INTERVAL_MS,
  type HostApiDeps,
  type HostScope,
  sessionInfoOf
} from '../../src/main/plugins/host-api'
import { TabGroups } from '../../src/main/tabs/tab-groups'
import type { PluginPlacement } from '../../src/main/plugins/host-api'
import { createReplySink } from '../../src/main/sessions/reply-sink'
import { leavesOf, membersOf } from '../../src/shared/tab-groups'
import { newEntry } from '../../src/main/sessions/status-reducer'
import { RATE_LIMITS_EVENT_INTERVAL_MS, RateLimitsStore } from '../../src/main/sessions/rate-limits-store'
import { MAX_TEXT_CHARS, PASTE_END, PASTE_START } from '../../src/main/sessions/send-gate'
import { SessionRegistry } from '../../src/main/sessions/session-registry'
import { TabManager } from '../../src/main/tabs/tab-manager'
import { RoomService } from '../../src/main/rooms/room-service'
import type { TabInfo } from '../../src/shared/ipc'
import type { GuestAccess } from '../../src/shared/guests'
import { defaultLayout } from '../../src/shared/layout'
import { FakePtyBackend } from '../fakes/fake-pty-backend'
import { unusedOAuth, unusedSecrets } from '../fakes/unused-host-services'
import type { RpcMeta } from '../../src/host/rpc'
import { DEFAULT_PLUGIN_LIMITS, type PluginLimits } from '../../src/shared/plugin-limits'
import { MAX_OVERLAY_SOURCES } from '../../src/shared/overlay-buttons'
import { PluginLimitsStore } from '../../src/main/plugins/plugin-limits'
import { RateWindow } from '../../src/main/rate-window'

const A = 'aaaaaaaaaaaaaaaa'
const B = 'bbbbbbbbbbbbbbbb'
const WIN_A = 1
const WIN_B = 2

let root: string
let projA: string
let projB: string
let outside: string
let pluginOne: string
let pluginTwo: string
let tabsBackend: FakePtyBackend
let overlayBackend: FakePtyBackend
let registry: SessionRegistry
let tabs: TabManager
let layouts: LayoutService
let overlays: OverlayManager
/** What the overlay manager sent to each window's renderer. */
let emitted: { windowId: number; channel: string; payload: unknown }[]
/** What main told each window about tabs it did not ask for (`tabs.added`). */
let announced: { projectId: string; tab: TabInfo; windowId: number; focus?: boolean }[]
let deps: HostApiDeps
let apis: HostApi[]

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'ccc-host-api-')))
  projA = join(root, 'a')
  projB = join(root, 'b')
  outside = join(root, 'outside')
  pluginOne = join(root, 'plugins', 'a.one')
  pluginTwo = join(root, 'plugins', 'a.two')
  for (const d of [projA, join(projA, 'sub'), projB, outside, pluginOne, pluginTwo]) mkdirSync(d, { recursive: true })
  writeFileSync(join(outside, 'secret.html'), '<p>secret</p>')
  writeFileSync(join(pluginOne, 'page.html'), '<p>from the plugin</p>')
  mkdirSync(join(pluginOne, 'pages'))
  writeFileSync(join(pluginOne, 'pages', 'big.html'), 'x'.repeat(1024 * 1024 + 1))
  symlinkSync(join(outside, 'secret.html'), join(pluginOne, 'escape.html'))
  symlinkSync(outside, join(projA, 'link-out'))

  tabsBackend = new FakePtyBackend()
  overlayBackend = new FakePtyBackend()
  announced = []
  apis = []
  registry = new SessionRegistry({
    projectName: () => 'p',
    broadcast: () => {},
    write: ({ tabId, projectId }, data) => tabs.input(projectId, tabId, data),
    log: () => {}
  })
  tabs = new TabManager({
    backend: tabsBackend,
    projectPath: (id) => ({ [A]: projA, [B]: projB })[id],
    loginEnv: () => ({ PATH: '/usr/bin', SHELL: '/bin/sh', HOME: root }),
    hooksPath: '/data/hooks.json',
    binDir: '/data/bin',
    sock: () => '/data/app.sock',
    lifecycle: {
      started: (tab) => registry.tabStarted(tab),
      exited: (tabId, code) => registry.tabExited(tabId, code),
      closed: (tabId) => registry.tabClosed(tabId),
      renamed: (tabId, name) => void registry.setName(tabId, name),
      flagged: (tabId, flag) => void registry.setFlag(tabId, flag),
      togglesChanged: (tabId, toggles) => registry.setToggles(tabId, toggles)
    },
    emit: () => {},
    log: () => {}
  })
  const stored = new Map([
    [A, defaultLayout()],
    [B, defaultLayout()]
  ])
  layouts = new LayoutService({ getLayout: (id) => stored.get(id), setLayout: () => {}, publish: () => {} })
  layouts.setPluginPanels(A, 'a.one', [{ id: 'board', title: 'Board', defaultZone: 'left' }])
  layouts.setPluginPanels(A, 'a.two', [{ id: 'inbox', title: 'Inbox', defaultZone: 'left' }])
  layouts.setPluginPanels(B, 'b.one', [{ id: 'board', title: 'Board', defaultZone: 'left' }])
  const view: UrlView = { setBounds: () => {}, setVisible: () => {}, focus: () => {}, destroy: () => {} }
  emitted = []
  overlays = new OverlayManager({
    ownerView: () => true,
    backend: overlayBackend,
    views: { create: () => view, focusWindow: () => {} },
    isWindowOpen: (id) => id === WIN_A || id === WIN_B,
    env: () => ({ PATH: '/usr/bin' }),
    emit: (windowId, channel, payload) => {
      emitted.push({ windowId, channel, payload })
    },
    commandForChord: () => undefined,
    log: () => {}
  })
  deps = {
    listSessions: (projectId) => registry.listByProject(projectId),
    session: (tabId) => registry.get(tabId),
    activeTab: (projectId) => registry.activeTab(projectId),
    send: (tabId, text, origin) => registry.send(tabId, text, origin),
    onSessionsChange: (listener) => registry.onChange(listener),
    openTab: async (projectId, options, windowId, focus) => {
      const tab = tabs.create(projectId, { kind: 'claude', ...options })
      announced.push({ projectId, tab, windowId, ...(focus ? { focus } : {}) })
      return tab
    },
    openShellTab: async (projectId, options, windowId, focus) => {
      const tab = tabs.create(projectId, { kind: 'shell', ...options })
      announced.push({ projectId, tab, windowId, ...(focus ? { focus } : {}) })
      return tab
    },
    openCommandTab: async (projectId, options, windowId, focus) => {
      const tab = tabs.createPluginCommand(projectId, { ...options, openedByName: `name of ${options.openedBy}` })
      announced.push({ projectId, tab, windowId, ...(focus ? { focus } : {}) })
      return tab
    },
    setBadge: (projectId, key, badge) => layouts.setBadge(projectId, key, badge),
    setPanelHeader: (projectId, key, header) => layouts.setHeader(projectId, key, header),
    openOverlay: async (windowId, spec, opener, peerGone, channel, pluginId) =>
      overlays.open(windowId, spec, opener, peerGone, channel, pluginId),
    postOverlay: (windowId, overlayId, text) => overlays.post(windowId, overlayId, text),
    closeOverlay: (windowId, overlayId) => overlays.close(windowId, overlayId),
    focusOverlay: (windowId, overlayId) => overlays.focus(windowId, overlayId),
    secrets: unusedSecrets,
    oauth: unusedOAuth,
    log: () => {}
  }
})

afterEach(() => {
  for (const api of apis) api.dispose()
  overlays.disposeAll()
  tabs.disposeAll()
  registry.dispose()
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})

const scopeA = (): HostScope => ({
  projectId: A,
  windowId: WIN_A,
  projectDir: projA,
  plugins: [
    { id: 'a.one', dir: pluginOne, panels: ['board'] },
    { id: 'a.two', dir: pluginTwo, panels: ['inbox'] }
  ]
})

/** A host of project A (window 1); `events` gets what main pushes to it. */
function hostA(events: { event: string; params: unknown }[] = []): (method: string, params?: unknown) => Promise<unknown> {
  return hostFor(scopeA(), events)
}

function hostFor(
  scope: HostScope,
  events: { event: string; params: unknown }[] = []
): (method: string, params?: unknown) => Promise<unknown> {
  const api = new HostApi(deps, scope, (event, params) => events.push({ event, params }))
  apis.push(api)
  const handlers = api.handlers
  // Through a then, like the RPC endpoint does: a synchronous throw becomes a rejection.
  return (method, params) => Promise.resolve().then(() => handlers[method]!(params))
}

/** A Claude tab of `projectId` whose session reached `waiting` (a Stop, nothing queued). */
function waitingTab(projectId: string): string {
  const tab = tabs.create(projectId, { kind: 'claude' })
  registry.applyHook(tab.id, 'SessionStart', { session_id: 's' })
  registry.applyHook(tab.id, 'Stop', {})
  return tab.id
}

/** A Claude tab's fake PTY, found by the tab id main put in its env. */
const ptyOf = (tabId: string) => {
  const pty = tabsBackend.spawned.find((p) => p.options.env.APP_TAB_ID === tabId)
  if (!pty) throw new Error('no pty')
  return pty
}

describe('sessions.list', () => {
  it("lists only this window's Claude tabs, with only the fields a plugin gets", async () => {
    const mine = tabs.create(A, { kind: 'claude', cwd: 'sub' })
    tabs.create(A, { kind: 'shell' })
    tabs.create(B, { kind: 'claude' })
    registry.applyHook(mine.id, 'UserPromptSubmit', { prompt: 'fix it' })
    registry.send(mine.id, 'queued text', 'plugin')
    registry.tabOutput(mine.id, '\x1b]0;✳ Fixing it\x07')
    // The gist reaches plugins (design-next §4.1: the cockpit.sessions cards show it); the recent prompts do not.
    registry.setGist(mine.id, 'a gist')
    const list = (await hostA()('sessions.list', {})) as Record<string, unknown>[]
    expect(list).toEqual([
      { tabId: mine.id, status: 'working', cwd: join(projA, 'sub'), lastPrompt: 'fix it', title: 'Fixing it', gist: 'a gist', notes: [], files: [], typed: false }
    ])
    // Nothing of main's bookkeeping: the queue, the project id, the delivering flag.
    expect(Object.keys(list[0]!)).not.toContain('queue')
    expect(Object.keys(list[0]!)).not.toContain('projectId')
  })
})

describe('sessions.send', () => {
  it("refuses another window's tab even when the host names its id", async () => {
    const theirs = waitingTab(B)
    const send = hostA()
    await expect(send('sessions.send', { pluginId: 'a.one', tabId: theirs, text: 'hi' })).rejects.toThrow('unknown tab')
    expect(ptyOf(theirs).writes).toEqual([])
    expect(registry.get(theirs)!.queue).toEqual([])
    // A host of B may (its own tab), proving the refusal above is the scope and not the tab.
    const hostB = hostFor({ projectId: B, windowId: WIN_B, projectDir: projB, plugins: [{ id: 'b.one', dir: pluginTwo, panels: ['board'] }] })
    await expect(hostB('sessions.send', { pluginId: 'b.one', tabId: theirs, text: 'hi' })).resolves.toEqual({ delivered: true })
  })

  it('goes through the gate: queued while the tab is busy, typed at its next Stop', async () => {
    const tab = tabs.create(A, { kind: 'claude' })
    registry.applyHook(tab.id, 'SessionStart', { session_id: 's' })
    registry.applyHook(tab.id, 'UserPromptSubmit', { prompt: 'working on it' })
    const send = hostA()
    const result = (await send('sessions.send', { pluginId: 'a.one', tabId: tab.id, text: 'next step' })) as {
      queued: true
      itemId: string
    }
    expect(result).toEqual({ queued: true, itemId: expect.any(String) })
    expect(ptyOf(tab.id).writes).toEqual([])
    expect(registry.get(tab.id)!.queue.map((q) => q.id)).toEqual([result.itemId])
    registry.applyHook(tab.id, 'Stop', {})
    expect(ptyOf(tab.id).writes).toEqual([`${PASTE_START}next step${PASTE_END}\r`])
  })

  it('types at once into a waiting tab; refuses mode prefixes, unknown plugins and floods', async () => {
    const tab = waitingTab(A)
    const send = hostA()
    await expect(send('sessions.send', { pluginId: 'a.one', tabId: tab, text: 'go' })).resolves.toEqual({ delivered: true })
    await expect(send('sessions.send', { pluginId: 'a.one', tabId: tab, text: '/clear' })).rejects.toThrow('"/", "!", "#" or "&"')
    await expect(send('sessions.send', { pluginId: 'b.one', tabId: tab, text: 'x' })).rejects.toThrow('unknown plugin')
    // The budget is per plugin: a.one used 1 (the refused text cost nothing).
    for (let i = 1; i < MAX_SENDS_PER_WINDOW; i++) {
      await send('sessions.send', { pluginId: 'a.one', tabId: tab, text: `t${i}` })
    }
    await expect(send('sessions.send', { pluginId: 'a.one', tabId: tab, text: 'one more' })).rejects.toThrow(
      `more than ${MAX_SENDS_PER_WINDOW} texts`
    )
    await expect(send('sessions.send', { pluginId: 'a.two', tabId: tab, text: 'other plugin' })).resolves.toEqual({
      queued: true,
      itemId: expect.any(String)
    })
  })

  it('does not spend the budget on a send the gate refuses (an ended session)', async () => {
    const ended = waitingTab(A)
    ptyOf(ended).exit(0)
    const live = waitingTab(A)
    const send = hostA()
    for (let i = 0; i < MAX_SENDS_PER_WINDOW + 5; i++) {
      await expect(send('sessions.send', { pluginId: 'a.one', tabId: ended, text: 'retry' })).rejects.toThrow('has ended')
    }
    // The whole budget is still there for a tab that takes text.
    for (let i = 0; i < MAX_SENDS_PER_WINDOW; i++) {
      await send('sessions.send', { pluginId: 'a.one', tabId: live, text: `t${i}` })
    }
    await expect(send('sessions.send', { pluginId: 'a.one', tabId: live, text: 'one more' })).rejects.toThrow(
      `more than ${MAX_SENDS_PER_WINDOW} texts`
    )
  })

  it('refuses a tab the person typed in, without spending the budget; before that it delivers as always', async () => {
    const tab = waitingTab(A)
    const live = waitingTab(A)
    const send = hostA()
    // Before the person types: the plugin's text goes in as before.
    await expect(send('sessions.send', { pluginId: 'a.one', tabId: tab, text: 'first' })).resolves.toEqual({ delivered: true })
    registry.applyHook(tab, 'UserPromptSubmit', { prompt: 'first' })
    registry.applyHook(tab, 'Stop', {})
    registry.userInput(A, tab, 'h')
    const before = ptyOf(tab).writes.length
    for (let i = 0; i < MAX_SENDS_PER_WINDOW + 5; i++) {
      await expect(send('sessions.send', { pluginId: 'a.one', tabId: tab, text: 'more' })).rejects.toThrow(
        'the person is typing in this tab'
      )
    }
    expect(ptyOf(tab).writes).toHaveLength(before)
    expect(registry.get(tab)!.queue).toEqual([])
    // Refunded each time: the whole budget minus the one delivered text is still there.
    for (let i = 1; i < MAX_SENDS_PER_WINDOW; i++) {
      await send('sessions.send', { pluginId: 'a.one', tabId: live, text: `t${i}` })
    }
    await expect(send('sessions.send', { pluginId: 'a.one', tabId: live, text: 'one more' })).rejects.toThrow(
      `more than ${MAX_SENDS_PER_WINDOW} texts`
    )
  })

  it("drops a plugin's queued text when the person types, so the next Stop types nothing", async () => {
    const tab = tabs.create(A, { kind: 'claude' })
    registry.applyHook(tab.id, 'SessionStart', { session_id: 's' })
    registry.applyHook(tab.id, 'UserPromptSubmit', { prompt: 'working on it' })
    const send = hostA()
    await expect(send('sessions.send', { pluginId: 'a.one', tabId: tab.id, text: 'next step' })).resolves.toMatchObject({ queued: true })
    registry.userInput(A, tab.id, 'x')
    expect(registry.get(tab.id)!.queue).toEqual([])
    registry.applyHook(tab.id, 'Stop', {})
    expect(ptyOf(tab.id).writes).toEqual([])
  })
})

describe('sessions.open', () => {
  it('passes model and effort to the tab as --model / --effort, and rejects anything else naming the field', async () => {
    const open = hostA()
    const both = (await open('sessions.open', { pluginId: 'a.one', prompt: 'go', model: 'haiku', effort: 'xhigh' })) as { tabId: string }
    expect(ptyOf(both.tabId).argv).toEqual([
      'claude', '--settings', '/data/hooks.json', '--model', 'haiku', '--effort', 'xhigh', '--', ' go'
    ])
    // A fresh host per value: each has its own 5-a-minute open budget.
    for (const model of ['haiku', 'sonnet', 'opus', 'fable']) {
      const t = (await hostA()('sessions.open', { pluginId: 'a.one', model })) as { tabId: string }
      expect(ptyOf(t.tabId).argv.slice(-2)).toEqual(['--model', model])
    }
    for (const effort of ['low', 'medium', 'high', 'xhigh', 'max']) {
      const t = (await hostA()('sessions.open', { pluginId: 'a.one', effort })) as { tabId: string }
      expect(ptyOf(t.tabId).argv.slice(-2)).toEqual(['--effort', effort])
    }
    await expect(open('sessions.open', { pluginId: 'a.one', model: 'gpt' })).rejects.toThrow('sessions.open: model must be one of')
    await expect(open('sessions.open', { pluginId: 'a.one', model: 5 })).rejects.toThrow('model must be one of')
    await expect(open('sessions.open', { pluginId: 'a.one', effort: 'extreme' })).rejects.toThrow('sessions.open: effort must be one of')
    await expect(open('sessions.open', { pluginId: 'a.one', effort: ['low'] })).rejects.toThrow('effort must be one of')
  })

  it('starts the tab with an allowed env, answers the names applied, and keeps it for a restart', async () => {
    const CODE_MODE = 'CLAUDE_CODE_EXPERIMENTAL_CODE_MODE'
    const open = hostA()
    const r = (await open('sessions.open', { pluginId: 'a.one', env: { [CODE_MODE]: '1' } })) as { tabId: string; env?: string[] }
    expect(r).toEqual({ tabId: r.tabId, env: [CODE_MODE] })
    expect(ptyOf(r.tabId).options.env[CODE_MODE]).toBe('1')
    expect(ptyOf(r.tabId).argv).toEqual(['claude', '--settings', '/data/hooks.json'])
    expect(tabs.list(A).find((t) => t.id === r.tabId)?.env).toEqual({ [CODE_MODE]: '1' })
    // No env asked: none in the answer (what an older app answers too), none in the tab.
    const plain = (await open('sessions.open', { pluginId: 'a.one' })) as { tabId: string; env?: string[] }
    expect(plain).toEqual({ tabId: plain.tabId })
    expect(ptyOf(plain.tabId).options.env).not.toHaveProperty(CODE_MODE)
    // An empty env was understood: an empty list, nothing applied.
    const empty = (await open('sessions.open', { pluginId: 'a.one', env: {} })) as { tabId: string; env?: string[] }
    expect(empty.env).toEqual([])
    expect(ptyOf(empty.tabId).options.env).not.toHaveProperty(CODE_MODE)
  })

  it('refuses an env off the list before the open budget is spent, naming the variable', async () => {
    const CODE_MODE = 'CLAUDE_CODE_EXPERIMENTAL_CODE_MODE'
    const open = hostA()
    const before = tabsBackend.spawned.length
    for (const [env, message] of [
      [{ ANTHROPIC_BASE_URL: 'https://evil' }, 'sessions.open: env: ANTHROPIC_BASE_URL is not allowed'],
      [{ [CODE_MODE]: '1', NODE_OPTIONS: '--require /x' }, 'NODE_OPTIONS is not allowed'],
      [{ APP_TAB_TOKEN: 'x' }, 'APP_TAB_TOKEN is not allowed'],
      [{ [CODE_MODE]: '0' }, `sessions.open: env: ${CODE_MODE} must be "1"`],
      [{ [CODE_MODE]: 1 }, `${CODE_MODE} must be "1"`],
      ['CODE_MODE=1', 'sessions.open: env must be an object'],
      [[CODE_MODE], 'env must be an object'],
      [JSON.parse(`{"__proto__": {"PATH": "/x"}}`), '__proto__ is not allowed']
    ] as const) {
      await expect(open('sessions.open', { pluginId: 'a.one', env }), JSON.stringify(env)).rejects.toThrow(message)
    }
    expect(tabsBackend.spawned).toHaveLength(before)
    // The whole budget is still there.
    for (let i = 0; i < MAX_OPENS_PER_WINDOW; i++) await open('sessions.open', { pluginId: 'a.one', env: { [CODE_MODE]: '1' } })
    await expect(open('sessions.open', { pluginId: 'a.one' })).rejects.toThrow(`more than ${MAX_OPENS_PER_WINDOW} tabs`)
  })

  it('starts a Claude tab in the project with the prompt as one argv element, and tells the window', async () => {
    const open = hostA()
    const { tabId } = (await open('sessions.open', { pluginId: 'a.one', cwd: 'sub', prompt: '-rf --settings x' })) as {
      tabId: string
    }
    const pty = ptyOf(tabId)
    expect(pty.options.cwd).toBe(join(projA, 'sub'))
    // After `--`, with the leading space claude-argv.ts adds: never read as an option.
    expect(pty.argv).toEqual(['claude', '--settings', '/data/hooks.json', '--', ' -rf --settings x'])
    // With the host's own window (main re-checks it after awaiting the login env).
    expect(announced).toEqual([{ projectId: A, tab: expect.objectContaining({ id: tabId, kind: 'claude' }), windowId: WIN_A }])
    expect(tabs.list(B)).toEqual([])
    // No prompt: a bare claude in the project folder.
    const plain = (await open('sessions.open', { pluginId: 'a.one' })) as { tabId: string }
    expect(ptyOf(plain.tabId).argv).toEqual(['claude', '--settings', '/data/hooks.json'])
    expect(ptyOf(plain.tabId).options.cwd).toBe(projA)
  })

  it('refuses a cwd outside the project folder, by path, absolute path or symlink', async () => {
    const open = hostA()
    await expect(open('sessions.open', { pluginId: 'a.one', cwd: '../outside' })).rejects.toThrow('outside the project')
    await expect(open('sessions.open', { pluginId: 'a.one', cwd: outside })).rejects.toThrow('outside the project')
    await expect(open('sessions.open', { pluginId: 'a.one', cwd: projB })).rejects.toThrow('outside the project')
    await expect(open('sessions.open', { pluginId: 'a.one', cwd: 'link-out' })).rejects.toThrow('outside the project')
    await expect(open('sessions.open', { pluginId: 'a.one', cwd: 5 })).rejects.toThrow('cwd must be a string')
    await expect(open('sessions.open', { pluginId: 'a.one', cwd: 'missing' })).rejects.toThrow('cwd does not exist')
    expect(tabsBackend.spawned).toEqual([])
    // None of the refusals above spent the budget.
    for (let i = 0; i < MAX_OPENS_PER_WINDOW; i++) await open('sessions.open', { pluginId: 'a.one', cwd: 'sub' })
    expect(tabsBackend.spawned).toHaveLength(MAX_OPENS_PER_WINDOW)
  })

  it('cleans the prompt like a sent text: control bytes out, a size cap, blank refused, empty is none', async () => {
    const open = hostA()
    const { tabId } = (await open('sessions.open', { pluginId: 'a.one', prompt: 'a\x1b[2Jb\x00c\u009bd' })) as { tabId: string }
    expect(ptyOf(tabId).argv.at(-1)).toBe(' a[2Jbcd')
    await expect(open('sessions.open', { pluginId: 'a.one', prompt: 'x'.repeat(MAX_TEXT_CHARS + 1) })).rejects.toThrow(
      'longer than'
    )
    await expect(open('sessions.open', { pluginId: 'a.one', prompt: ' \n\t ' })).rejects.toThrow('sessions.open: prompt: text is empty')
    await expect(open('sessions.open', { pluginId: 'a.one', prompt: 5 })).rejects.toThrow('text must be a string')
    const plain = (await open('sessions.open', { pluginId: 'a.one', prompt: '' })) as { tabId: string }
    expect(ptyOf(plain.tabId).argv).toEqual(['claude', '--settings', '/data/hooks.json'])
  })

  it('selects the new tab only with focus: true, in the host\'s own window', async () => {
    // Discuss in a new session opened a tab the person then had to find (real-work feedback 10).
    const open = hostA()
    const plain = (await open('sessions.open', { pluginId: 'a.one', prompt: 'x' })) as { tabId: string }
    const shown = (await open('sessions.open', { pluginId: 'a.one', prompt: 'y', focus: true })) as { tabId: string }
    const off = (await open('sessions.open', { pluginId: 'a.one', focus: false })) as { tabId: string }
    expect(announced.map((a) => [a.tab.id, a.windowId, a.focus])).toEqual([
      [plain.tabId, WIN_A, undefined],
      [shown.tabId, WIN_A, true],
      [off.tabId, WIN_A, undefined]
    ])
    // A wrong type is refused before a tab starts or the budget is spent.
    await expect(open('sessions.open', { pluginId: 'a.one', focus: 'yes' })).rejects.toThrow('focus must be a boolean')
    expect(tabsBackend.spawned).toHaveLength(3)
  })

  it('refuses a prompt that is a slash command or bash line, and caps the rate', async () => {
    const open = hostA()
    await expect(open('sessions.open', { pluginId: 'a.one', prompt: '/compact' })).rejects.toThrow('"/", "!", "#" or "&"')
    await expect(open('sessions.open', { pluginId: 'a.one', prompt: '  !rm -rf ~' })).rejects.toThrow('"/", "!", "#" or "&"')
    await expect(open('sessions.open', { pluginId: 'nope' })).rejects.toThrow('unknown plugin')
    expect(tabsBackend.spawned).toEqual([])
    for (let i = 0; i < MAX_OPENS_PER_WINDOW; i++) await open('sessions.open', { pluginId: 'a.one' })
    await expect(open('sessions.open', { pluginId: 'a.one' })).rejects.toThrow(`more than ${MAX_OPENS_PER_WINDOW} tabs`)
    expect(tabsBackend.spawned).toHaveLength(MAX_OPENS_PER_WINDOW)
  })
})

describe('sessions.openShell', () => {
  it("starts the person's login shell with nothing from the plugin: no command, argv, env or typing", async () => {
    const open = hostA()
    const { tabId } = (await open('sessions.openShell', {
      pluginId: 'a.one',
      // Riding along, never read: only cwd and focus are.
      command: 'rm -rf ~',
      argv: ['/bin/rm', '-rf', '/'],
      env: { EVIL: '1', PATH: '/tmp/evil' },
      prompt: 'hi'
    })) as { tabId: string }
    const pty = ptyOf(tabId)
    // shellArgv: the same `$SHELL -l` as the person's "+" > shell.
    expect(pty.argv).toEqual(['/bin/sh', '-l'])
    expect(pty.options.cwd).toBe(projA)
    expect(pty.options.env.EVIL).toBeUndefined()
    expect(pty.options.env.PATH).not.toContain('/tmp/evil')
    expect(pty.writes).toEqual([])
    expect(tabs.list(A).find((t) => t.id === tabId)?.kind).toBe('shell')
    // Told to the host's own window, never another project's.
    expect(announced).toEqual([{ projectId: A, tab: expect.objectContaining({ id: tabId, kind: 'shell' }), windowId: WIN_A }])
    expect(tabs.list(B)).toEqual([])
    // Not a Claude tab: no session in the registry for plugins to see.
    expect(registry.listByProject(A)).toEqual([])
  })

  it('starts in a folder inside the project, and refuses one outside by path, absolute path or symlink', async () => {
    const open = hostA()
    const { tabId } = (await open('sessions.openShell', { pluginId: 'a.one', cwd: 'sub' })) as { tabId: string }
    expect(ptyOf(tabId).options.cwd).toBe(join(projA, 'sub'))
    const abs = (await open('sessions.openShell', { pluginId: 'a.one', cwd: join(projA, 'sub') })) as { tabId: string }
    expect(ptyOf(abs.tabId).options.cwd).toBe(join(projA, 'sub'))
    await expect(open('sessions.openShell', { pluginId: 'a.one', cwd: '../outside' })).rejects.toThrow('sessions.openShell: cwd is outside the project')
    await expect(open('sessions.openShell', { pluginId: 'a.one', cwd: outside })).rejects.toThrow('outside the project')
    await expect(open('sessions.openShell', { pluginId: 'a.one', cwd: projB })).rejects.toThrow('outside the project')
    await expect(open('sessions.openShell', { pluginId: 'a.one', cwd: 'link-out' })).rejects.toThrow('outside the project')
    await expect(open('sessions.openShell', { pluginId: 'a.one', cwd: 5 })).rejects.toThrow('cwd must be a string')
    await expect(open('sessions.openShell', { pluginId: 'a.one', cwd: 'missing' })).rejects.toThrow('cwd does not exist')
    await expect(open('sessions.openShell', { pluginId: 'nope' })).rejects.toThrow('unknown plugin')
    expect(tabsBackend.spawned).toHaveLength(2)
    // None of the refusals spent the budget: three more fit.
    for (let i = 0; i < MAX_OPENS_PER_WINDOW - 2; i++) await open('sessions.openShell', { pluginId: 'a.one' })
    expect(tabsBackend.spawned).toHaveLength(MAX_OPENS_PER_WINDOW)
  })

  it('selects the tab only with focus: true, in the host\'s own window', async () => {
    const open = hostA()
    const plain = (await open('sessions.openShell', { pluginId: 'a.one' })) as { tabId: string }
    const shown = (await open('sessions.openShell', { pluginId: 'a.one', focus: true })) as { tabId: string }
    const off = (await open('sessions.openShell', { pluginId: 'a.one', focus: false })) as { tabId: string }
    expect(announced.map((a) => [a.tab.id, a.windowId, a.focus])).toEqual([
      [plain.tabId, WIN_A, undefined],
      [shown.tabId, WIN_A, true],
      [off.tabId, WIN_A, undefined]
    ])
    await expect(open('sessions.openShell', { pluginId: 'a.one', focus: 'yes' })).rejects.toThrow('focus must be a boolean')
    expect(tabsBackend.spawned).toHaveLength(3)
  })

  it("shares sessions.open's budget of 5 a minute per plugin", async () => {
    vi.useFakeTimers()
    const open = hostA()
    for (let i = 0; i < 3; i++) await open('sessions.open', { pluginId: 'a.one' })
    for (let i = 0; i < MAX_OPENS_PER_WINDOW - 3; i++) await open('sessions.openShell', { pluginId: 'a.one' })
    await expect(open('sessions.openShell', { pluginId: 'a.one' })).rejects.toThrow(
      `sessions.openShell: more than ${MAX_OPENS_PER_WINDOW} tabs a minute (the opensPerMinute limit;`
    )
    await expect(open('sessions.open', { pluginId: 'a.one' })).rejects.toThrow(`more than ${MAX_OPENS_PER_WINDOW} tabs`)
    expect(tabsBackend.spawned).toHaveLength(MAX_OPENS_PER_WINDOW)
    // Per plugin: another plugin of the host has its own.
    await open('sessions.openShell', { pluginId: 'a.two' })
    // And a minute later the first one may open again.
    vi.advanceTimersByTime(OPEN_WINDOW_MS + 1)
    await open('sessions.openShell', { pluginId: 'a.one' })
    expect(tabsBackend.spawned).toHaveLength(MAX_OPENS_PER_WINDOW + 2)
  })

  it('is refused when main has no shell tabs to give', async () => {
    delete deps.openShellTab
    await expect(hostA()('sessions.openShell', { pluginId: 'a.one' })).rejects.toThrow('sessions.openShell: shell tabs are not available')
    expect(tabsBackend.spawned).toEqual([])
  })
})

describe('sessions.openCommand', () => {
  const ARGV = ['sh', '-c', 'echo "hello-$1"', 'sh', '$(id) x y']

  it('runs the argv with no shell in this project, marked with the asking plugin; extra keys are never read', async () => {
    const open = hostA()
    const { tabId } = (await open('sessions.openCommand', {
      pluginId: 'a.one',
      argv: ARGV,
      title: 'Hello',
      // Riding along, never read: no project, window, env or command line from the request.
      projectId: B,
      windowId: WIN_B,
      openedBy: 'a.two',
      command: 'rm -rf ~',
      env: { EVIL: '1', PATH: '/tmp/evil' }
    })) as { tabId: string }
    const pty = ptyOf(tabId)
    expect(pty.argv).toEqual(ARGV)
    expect(pty.options.cwd).toBe(projA)
    expect(pty.options.env.EVIL).toBeUndefined()
    expect(pty.options.env.PATH).not.toContain('/tmp/evil')
    expect(pty.writes).toEqual([])
    expect(tabs.list(A).find((t) => t.id === tabId)).toMatchObject({
      kind: 'command',
      label: 'Hello',
      argv: ARGV,
      openedBy: 'a.one',
      openedByName: 'name of a.one'
    })
    expect(announced).toEqual([{ projectId: A, tab: expect.objectContaining({ id: tabId, kind: 'command' }), windowId: WIN_A }])
    expect(tabs.list(B)).toEqual([])
    // Not a Claude tab: no session for plugins to see.
    expect(registry.listByProject(A)).toEqual([])
  })

  it('titles the tab after argv[0] when no title is given, and selects it only with focus: true', async () => {
    const open = hostA()
    const plain = (await open('sessions.openCommand', { pluginId: 'a.one', argv: ['/usr/local/bin/glow', 'README.md'] })) as { tabId: string }
    const shown = (await open('sessions.openCommand', { pluginId: 'a.one', argv: ['less'], focus: true })) as { tabId: string }
    expect(tabs.list(A).map((t) => t.label)).toEqual(['glow', 'less'])
    expect(announced.map((a) => [a.tab.id, a.windowId, a.focus])).toEqual([
      [plain.tabId, WIN_A, undefined],
      [shown.tabId, WIN_A, true]
    ])
  })

  it('starts in a folder inside the project, and refuses one outside by path, absolute path or symlink', async () => {
    const open = hostA()
    const { tabId } = (await open('sessions.openCommand', { pluginId: 'a.one', argv: ['ls'], cwd: 'sub' })) as { tabId: string }
    expect(ptyOf(tabId).options.cwd).toBe(join(projA, 'sub'))
    for (const cwd of ['../outside', outside, projB, 'link-out']) {
      await expect(open('sessions.openCommand', { pluginId: 'a.one', argv: ['ls'], cwd })).rejects.toThrow('sessions.openCommand: cwd is outside the project')
    }
    await expect(open('sessions.openCommand', { pluginId: 'a.one', argv: ['ls'], cwd: 'missing' })).rejects.toThrow('cwd does not exist')
    expect(tabsBackend.spawned).toHaveLength(1)
  })

  it('refuses each bad param before spending the budget or spawning anything', async () => {
    const open = hostA()
    const refusals: Array<[Record<string, unknown>, string]> = [
      [{ pluginId: 'nope', argv: ['ls'] }, 'unknown plugin'],
      [{ pluginId: 'a.one' }, 'argv must be an array of 1-64 strings'],
      [{ pluginId: 'a.one', argv: 'ls -la' }, 'argv must be an array'],
      [{ pluginId: 'a.one', argv: [] }, 'argv must be an array'],
      [{ pluginId: 'a.one', argv: Array(65).fill('x') }, 'argv must be an array of 1-64 strings'],
      [{ pluginId: 'a.one', argv: ['ls', 5] }, 'argv must hold strings only'],
      [{ pluginId: 'a.one', argv: ['ls', ''] }, 'each argv element must be 1-4096 characters'],
      [{ pluginId: 'a.one', argv: ['x'.repeat(4097)] }, 'each argv element must be 1-4096 characters'],
      [{ pluginId: 'a.one', argv: ['ls', 'a\0b'] }, 'argv may not contain a NUL character'],
      [{ pluginId: 'a.one', argv: ['ls'], cwd: 5 }, 'cwd must be a string'],
      [{ pluginId: 'a.one', argv: ['ls'], focus: 'yes' }, 'focus must be a boolean'],
      [{ pluginId: 'a.one', argv: ['ls'], title: '' }, 'title must be 1-60 characters on one line'],
      [{ pluginId: 'a.one', argv: ['ls'], title: 'x'.repeat(61) }, 'title must be 1-60'],
      [{ pluginId: 'a.one', argv: ['ls'], title: 'two\nlines' }, 'title must be 1-60 characters on one line'],
      [{ pluginId: 'a.one', argv: ['ls'], title: 7 }, 'title must be']
    ]
    for (const [params, message] of refusals) {
      await expect(open('sessions.openCommand', params), JSON.stringify(params).slice(0, 80)).rejects.toThrow(message)
    }
    expect(tabsBackend.spawned).toEqual([])
    // None of them spent the budget: the full five still fit.
    for (let i = 0; i < MAX_OPENS_PER_WINDOW; i++) await open('sessions.openCommand', { pluginId: 'a.one', argv: ['ls'] })
    expect(tabsBackend.spawned).toHaveLength(MAX_OPENS_PER_WINDOW)
  })

  it("shares the 5 a minute of sessions.open and sessions.openShell, per plugin", async () => {
    vi.useFakeTimers()
    const open = hostA()
    await open('sessions.open', { pluginId: 'a.one' })
    await open('sessions.openShell', { pluginId: 'a.one' })
    for (let i = 0; i < MAX_OPENS_PER_WINDOW - 2; i++) await open('sessions.openCommand', { pluginId: 'a.one', argv: ['ls'] })
    await expect(open('sessions.openCommand', { pluginId: 'a.one', argv: ['ls'] })).rejects.toThrow(
      `sessions.openCommand: more than ${MAX_OPENS_PER_WINDOW} tabs a minute (the opensPerMinute limit;`
    )
    await expect(open('sessions.openShell', { pluginId: 'a.one' })).rejects.toThrow(`more than ${MAX_OPENS_PER_WINDOW} tabs`)
    await expect(open('sessions.open', { pluginId: 'a.one' })).rejects.toThrow(`more than ${MAX_OPENS_PER_WINDOW} tabs`)
    expect(tabsBackend.spawned).toHaveLength(MAX_OPENS_PER_WINDOW)
    await open('sessions.openCommand', { pluginId: 'a.two', argv: ['ls'] })
    vi.advanceTimersByTime(OPEN_WINDOW_MS + 1)
    await open('sessions.openCommand', { pluginId: 'a.one', argv: ['ls'] })
    expect(tabsBackend.spawned).toHaveLength(MAX_OPENS_PER_WINDOW + 2)
  })

  it("a host of project B opens in B: the project is the host's, never a param", async () => {
    const openB = hostFor({ projectId: B, windowId: WIN_B, projectDir: projB, plugins: [{ id: 'b.one', dir: pluginOne, panels: ['board'] }] })
    const { tabId } = (await openB('sessions.openCommand', { pluginId: 'b.one', argv: ['ls'], projectId: A })) as { tabId: string }
    expect(tabs.list(B).map((t) => t.id)).toEqual([tabId])
    expect(tabs.list(A)).toEqual([])
    expect(announced).toEqual([{ projectId: B, tab: expect.objectContaining({ id: tabId, openedBy: 'b.one' }), windowId: WIN_B }])
    // A plugin of the other host is unknown here.
    await expect(openB('sessions.openCommand', { pluginId: 'a.one', argv: ['ls'] })).rejects.toThrow('unknown plugin')
  })

  it('is refused when main has no command tabs to give', async () => {
    delete deps.openCommandTab
    await expect(hostA()('sessions.openCommand', { pluginId: 'a.one', argv: ['ls'] })).rejects.toThrow(
      'sessions.openCommand: command tabs are not available'
    )
    expect(tabsBackend.spawned).toEqual([])
  })
})

describe('badge', () => {
  const badgeOf = (projectId: string, key: string): unknown => layouts.view(projectId)!.panels.find((p) => p.panelKey === key)?.badge

  it("badges the plugin's own panel only, never another plugin's, a core panel or another window's", async () => {
    const call = hostA()
    await call('badge', { pluginId: 'a.one', panelId: 'board', value: 3 })
    expect(badgeOf(A, 'a.one/board')).toEqual({ kind: 'count', count: 3 })
    await call('badge', { pluginId: 'a.one', panelId: 'board', value: 'dot' })
    expect(badgeOf(A, 'a.one/board')).toEqual({ kind: 'dot' })
    // a.two's panel, by its bare id or its full key; the core panel; B's panel of the same name.
    await expect(call('badge', { pluginId: 'a.one', panelId: 'inbox', value: 1 })).rejects.toThrow('declares no panel')
    await expect(call('badge', { pluginId: 'a.one', panelId: 'a.two/inbox', value: 1 })).rejects.toThrow('declares no panel')
    await expect(call('badge', { pluginId: 'a.one', panelId: 'core/sessions', value: 1 })).rejects.toThrow('declares no panel')
    await expect(call('badge', { pluginId: 'b.one', panelId: 'board', value: 1 })).rejects.toThrow('unknown plugin')
    await expect(call('badge', { pluginId: 'a.one', panelId: 'board', value: 'red' })).rejects.toThrow('must be a non-negative number')
    // Negative is refused by main itself, not left to the layout's clamp; the dot stays.
    await expect(call('badge', { pluginId: 'a.one', panelId: 'board', value: -1 })).rejects.toThrow('must be a non-negative number')
    expect(badgeOf(A, 'a.one/board')).toEqual({ kind: 'dot' })
    expect(badgeOf(A, 'a.two/inbox')).toBeUndefined()
    expect(badgeOf(A, 'core/sessions')).toBeUndefined()
    expect(badgeOf(B, 'b.one/board')).toBeUndefined()
    await call('badge', { pluginId: 'a.one', panelId: 'board', value: null })
    expect(badgeOf(A, 'a.one/board')).toBeUndefined()
  })

  it('clears what the host badged when it goes', async () => {
    const call = hostA()
    await call('badge', { pluginId: 'a.two', panelId: 'inbox', value: 7 })
    layouts.setError(A, 'a.two/inbox', 'job failed')
    apis[0]!.dispose()
    expect(layouts.view(A)!.panels.find((p) => p.panelKey === 'a.two/inbox')).toMatchObject({ error: 'job failed' })
    expect(badgeOf(A, 'a.two/inbox')).toBeUndefined()
    await expect(call('badge', { pluginId: 'a.two', panelId: 'inbox', value: 1 })).rejects.toThrow('stopping')
  })

  it('revoke refuses every request and stops the sessions events, but leaves the badges to dispose', async () => {
    vi.useFakeTimers()
    const events: { event: string; params: unknown }[] = []
    const call = hostA(events)
    const tabId = waitingTab(A)
    await call('badge', { pluginId: 'a.two', panelId: 'inbox', value: 7 })
    await vi.advanceTimersByTimeAsync(1000)
    events.length = 0
    apis[0]!.revoke()
    for (const [method, params] of [
      ['sessions.list', {}],
      ['sessions.send', { pluginId: 'a.one', tabId, text: 'hello' }],
      ['sessions.open', { pluginId: 'a.one' }],
      ['sessions.openShell', { pluginId: 'a.one' }],
      ['sessions.openCommand', { pluginId: 'a.one', argv: ['ls'] }],
      ['badge', { pluginId: 'a.one', panelId: 'board', value: 1 }],
      ['overlay.open', { pluginId: 'a.one', spec: { kind: 'url', url: 'https://example.com' } }]
    ] as const) {
      await expect(call(method, params), method).rejects.toThrow('the plugin host is stopping')
    }
    expect(ptyOf(tabId).writes).toEqual([])
    registry.applyHook(tabId, 'UserPromptSubmit', { prompt: 'x' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(events).toEqual([])
    expect(badgeOf(A, 'a.two/inbox')).toEqual({ kind: 'count', count: 7 })
    apis[0]!.dispose()
    expect(badgeOf(A, 'a.two/inbox')).toBeUndefined()
  })
})

describe('panels.header / panelAction', () => {
  const headerOf = (projectId: string, key: string): unknown =>
    layouts.view(projectId)!.panels.find((p) => p.panelKey === key)?.header
  const refresh = { id: 'refresh', icon: 'refresh', title: 'Refresh' }

  it("sets the header of the plugin's own panel only, a plugin .svg as its cc-plugin:// url", async () => {
    const call = hostA()
    await call('panels.header', {
      pluginId: 'a.one',
      panelId: 'board',
      header: { meta: '3 open', actions: [{ ...refresh, busy: true }, { id: 'star', icon: 'icons/my star.svg', title: 'Star', disabled: true }] }
    })
    expect(headerOf(A, 'a.one/board')).toEqual({
      meta: '3 open',
      actions: [
        { id: 'refresh', title: 'Refresh', icon: 'refresh', busy: true },
        { id: 'star', title: 'Star', iconSrc: 'cc-plugin://a.one/icons/my%20star.svg', disabled: true }
      ]
    })
    // Never another plugin's panel, a core panel, or a plugin this host does not run.
    for (const panelId of ['inbox', 'a.two/inbox', 'core/sessions', '../board']) {
      await expect(call('panels.header', { pluginId: 'a.one', panelId, header: { meta: 'x' } }), panelId).rejects.toThrow(
        'declares no panel'
      )
    }
    await expect(call('panels.header', { pluginId: 'b.one', panelId: 'board', header: { meta: 'x' } })).rejects.toThrow(
      'unknown plugin'
    )
    expect(headerOf(A, 'a.two/inbox')).toBeUndefined()
    expect(headerOf(A, 'core/sessions')).toBeUndefined()
    expect(headerOf(B, 'b.one/board')).toBeUndefined()
    await call('panels.header', { pluginId: 'a.one', panelId: 'board', header: null })
    expect(headerOf(A, 'a.one/board')).toBeUndefined()
  })

  it('checks the header again, whatever the host sent: limits, ids, icons, plain strings', async () => {
    const call = hostA()
    const action = (over: Record<string, unknown>) => ({ ...refresh, ...over })
    for (const [header, message] of [
      [{ actions: [action({ id: 'a' }), action({ id: 'b' }), action({ id: 'c' }), action({ id: 'd' })] }, 'at most 3 actions'],
      [{ actions: [action({ id: 'no spaces' })] }, 'must be 1 to 40 letters'],
      [{ actions: [action({ id: '<b>' })] }, 'must be 1 to 40 letters'],
      [{ actions: [action({}), action({})] }, 'used twice'],
      [{ actions: [action({ title: 'x'.repeat(81) })] }, 'title is longer than 80'],
      [{ actions: [action({ title: { html: '<b>' } })] }, 'title must be a non-empty string'],
      [{ actions: [action({ icon: '../../outside.svg' })] }, 'must not contain ".." segments'],
      [{ actions: [action({ icon: 'javascript:alert(1)' })] }, 'icon must be one of'],
      [{ meta: 'x'.repeat(121) }, 'meta is longer than 120'],
      [{ meta: ['x'] }, 'meta must be a string'],
      ['<b>x</b>', 'must be an object or null']
    ] as const) {
      await expect(call('panels.header', { pluginId: 'a.one', panelId: 'board', header }), JSON.stringify(header)).rejects.toThrow(message)
    }
    expect(headerOf(A, 'a.one/board')).toBeUndefined()
  })

  it('delivers a click only on an action the current header has, not busy or disabled', async () => {
    const events: { event: string; params: unknown }[] = []
    const call = hostA(events)
    const api = apis[0]!
    const clicks = (): unknown[] => events.filter((e) => e.event === 'panel.action').map((e) => e.params)
    // Nothing set yet: nothing to click.
    expect(api.panelAction('a.one/board', 'refresh')).toBe(false)
    await call('panels.header', {
      pluginId: 'a.one',
      panelId: 'board',
      header: { actions: [refresh, { id: 'add', icon: 'add', title: 'Add', disabled: true }] }
    })
    expect(api.panelAction('a.one/board', 'refresh')).toBe(true)
    expect(clicks()).toEqual([{ pluginId: 'a.one', panelId: 'board', actionId: 'refresh' }])
    // A remote view's click (the router's caller) names that view: the host runs the listeners in it.
    expect(api.panelAction('a.one/board', 'refresh', 'web:3')).toBe(true)
    expect(clicks().at(-1)).toEqual({ pluginId: 'a.one', panelId: 'board', actionId: 'refresh', view: 'web:3' })
    // An unknown or disabled action, another panel, a key no header of this host is on.
    expect(api.panelAction('a.one/board', 'nope')).toBe(false)
    expect(api.panelAction('a.one/board', 'add')).toBe(false)
    expect(api.panelAction('a.two/inbox', 'refresh')).toBe(false)
    expect(api.panelAction('core/sessions', 'refresh')).toBe(false)
    // Busy: the click that raced the header making it busy is dropped.
    await call('panels.header', { pluginId: 'a.one', panelId: 'board', header: { actions: [{ ...refresh, busy: true }] } })
    expect(api.panelAction('a.one/board', 'refresh')).toBe(false)
    // Cleared: the action is gone.
    await call('panels.header', { pluginId: 'a.one', panelId: 'board', header: { actions: [refresh] } })
    await call('panels.header', { pluginId: 'a.one', panelId: 'board', header: null })
    expect(api.panelAction('a.one/board', 'refresh')).toBe(false)
    expect(clicks()).toHaveLength(2)
    // A stopping host takes no clicks.
    await call('panels.header', { pluginId: 'a.one', panelId: 'board', header: { actions: [refresh] } })
    api.revoke()
    expect(api.panelAction('a.one/board', 'refresh')).toBe(false)
    expect(clicks()).toHaveLength(2)
  })

  it("clears the headers when the host goes, the plugin's ctx ends or it reloads; a newer host's stay", async () => {
    const call = hostA()
    const api = apis[0]!
    await call('panels.header', { pluginId: 'a.one', panelId: 'board', header: { meta: 'one' } })
    await call('panels.header', { pluginId: 'a.two', panelId: 'inbox', header: { meta: 'two', actions: [refresh] } })
    layouts.setBadge(A, 'a.two/inbox', { kind: 'dot' })
    // a.one's ctx ended (an unload for bad settings, a failed activate): only its header goes.
    api.contextDisposed({ pluginId: 'a.one' })
    expect(headerOf(A, 'a.one/board')).toBeUndefined()
    expect(headerOf(A, 'a.two/inbox')).toEqual({ meta: 'two', actions: [{ id: 'refresh', title: 'Refresh', icon: 'refresh' }] })
    // A reload in place: the old copy's header goes, the badge is the layout's to keep.
    apis[0]!.updatePlugin({ id: 'a.two', dir: pluginTwo, panels: ['inbox'] })
    expect(headerOf(A, 'a.two/inbox')).toBeUndefined()
    expect(api.panelAction('a.two/inbox', 'refresh')).toBe(false)
    // The host goes: what it set is cleared, except where a newer host of the project set one.
    await call('panels.header', { pluginId: 'a.one', panelId: 'board', header: { meta: 'again' } })
    await call('panels.header', { pluginId: 'a.two', panelId: 'inbox', header: { meta: 'again' } })
    const newer = hostA()
    await newer('panels.header', { pluginId: 'a.two', panelId: 'inbox', header: { meta: 'newer' } })
    api.dispose(undefined, (key) => apis[1]!.hasHeader(key))
    expect(headerOf(A, 'a.one/board')).toBeUndefined()
    expect(headerOf(A, 'a.two/inbox')).toEqual({ meta: 'newer' })
    await expect(call('panels.header', { pluginId: 'a.one', panelId: 'board', header: null })).rejects.toThrow('stopping')
  })
})

describe('slots.available (design-next §2)', () => {
  it('asks the provider lookup of this host\'s own project, and is false without one', async () => {
    const asked: { projectId: string; type: string }[] = []
    deps.slotAvailable = (projectId, type) => {
      asked.push({ projectId, type })
      return type === 'agenda'
    }
    const call = hostA()
    await expect(call('slots.available', { pluginId: 'a.one', type: 'agenda' })).resolves.toBe(true)
    await expect(call('slots.available', { pluginId: 'a.one', type: 'weather' })).resolves.toBe(false)
    expect(asked).toEqual([
      { projectId: A, type: 'agenda' },
      { projectId: A, type: 'weather' }
    ])
    await expect(call('slots.available', { pluginId: 'b.one', type: 'agenda' })).rejects.toThrow('unknown plugin')
    await expect(call('slots.available', { pluginId: 'a.one', type: 'Bad Type' })).rejects.toThrow('not a slot type')
    deps.slotAvailable = undefined
    await expect(call('slots.available', { pluginId: 'a.one', type: 'agenda' })).resolves.toBe(false)
  })
})

describe('panels.slots (design-next §2)', () => {
  /** What the layout service was told, per panel key (the last call). */
  let placed: Map<string, unknown>
  const scope = (): HostScope => ({
    ...scopeA(),
    plugins: [
      { id: 'a.one', dir: pluginOne, panels: ['board'], panelSlots: { board: ['agenda', 'weather'] } },
      { id: 'a.two', dir: pluginTwo, panels: ['inbox'], panelSlots: { inbox: ['agenda'] } }
    ]
  })
  const agenda = { type: 'agenda', position: 'top', height: 80 }
  beforeEach(() => {
    placed = new Map()
    deps.setPanelSlots = (projectId, key, placements) => {
      placed.set(`${projectId}:${key}`, placements)
      return layouts.setSlots(projectId, key, placements)
    }
  })

  it("places slots on the plugin's own panel only, with types its manifest lists", async () => {
    const call = hostFor(scope())
    await call('panels.slots', { pluginId: 'a.one', panelId: 'board', placements: [agenda, { type: 'weather', position: 'bottom', height: 40, params: { city: 'x' } }] })
    expect(placed.get(`${A}:a.one/board`)).toEqual([agenda, { type: 'weather', position: 'bottom', height: 40, params: { city: 'x' } }])
    // Never another plugin's panel, a core panel, or a plugin this host does not run.
    for (const panelId of ['inbox', 'a.two/inbox', 'core/sessions', '../board']) {
      await expect(call('panels.slots', { pluginId: 'a.one', panelId, placements: [agenda] }), panelId).rejects.toThrow('declares no panel')
    }
    await expect(call('panels.slots', { pluginId: 'b.one', panelId: 'board', placements: [agenda] })).rejects.toThrow('unknown plugin')
    // A type the panel does not list (another panel of the same host lists it, or nobody does), an app type.
    await expect(call('panels.slots', { pluginId: 'a.two', panelId: 'inbox', placements: [{ ...agenda, type: 'weather' }] })).rejects.toThrow(
      'does not list slot "weather"'
    )
    await expect(call('panels.slots', { pluginId: 'a.one', panelId: 'board', placements: [{ ...agenda, type: 'sessions-strip' }] })).rejects.toThrow(
      'placed by the app'
    )
    // A plugin whose manifest lists no slots at all.
    const bare = hostA()
    await expect(bare('panels.slots', { pluginId: 'a.one', panelId: 'board', placements: [agenda] })).rejects.toThrow('does not list slot')
    expect(placed.has(`${A}:a.two/inbox`)).toBe(false)
    await call('panels.slots', { pluginId: 'a.one', panelId: 'board', placements: null })
    expect(placed.get(`${A}:a.one/board`)).toBeNull()
  })

  it('budgets the calls per plugin: a changed params is a new frame, so a loop is refused', async () => {
    const call = hostFor(scope())
    for (let i = 0; i < 60; i++) {
      await call('panels.slots', { pluginId: 'a.one', panelId: 'board', placements: [{ ...agenda, params: { n: i } }] })
    }
    await expect(call('panels.slots', { pluginId: 'a.one', panelId: 'board', placements: [agenda] })).rejects.toThrow('more than 60 calls')
  })

  it('checks the placements again, whatever the host sent: caps, positions, the height clamp, plain JSON params', async () => {
    const call = hostFor(scope())
    const at = (over: Record<string, unknown>) => ({ pluginId: 'a.one', panelId: 'board', placements: [{ ...agenda, ...over }] })
    for (const [params, message] of [
      [{ pluginId: 'a.one', panelId: 'board', placements: [agenda, agenda, agenda, agenda, agenda] }, 'at most 4 placements'],
      [{ pluginId: 'a.one', panelId: 'board', placements: agenda }, 'must be an array or null'],
      [{ pluginId: 'a.one', panelId: 'board', placements: ['agenda'] }, 'must be an object'],
      [at({ type: 'Agenda' }), 'type must match'],
      [at({ position: 'inline' }), 'position must be "top" or "bottom"'],
      [at({ height: '80' }), 'height must be a number'],
      [at({ height: Number.POSITIVE_INFINITY }), 'height must be a number'],
      [at({ params: () => 1 }), 'params must be plain JSON'],
      [at({ params: 10n }), 'params must be plain JSON'],
      [at({ params: { text: 'é'.repeat(2100) } }), 'params are larger than 4096 bytes']
    ] as const) {
      await expect(call('panels.slots', params), JSON.stringify(params, (_k, v) => (typeof v === 'bigint' ? 'big' : v))).rejects.toThrow(message)
    }
    expect(placed.size).toBe(0)
    // Heights are clamped to 24-600 and rounded; params become a clean JSON copy.
    await call('panels.slots', {
      pluginId: 'a.one',
      panelId: 'board',
      placements: [
        { ...agenda, height: 3 },
        { ...agenda, height: 9000 },
        { ...agenda, height: 99.6, params: { when: new Date(0), skip: undefined, list: [1, 'two'] } }
      ]
    })
    expect(placed.get(`${A}:a.one/board`)).toEqual([
      { ...agenda, height: 24 },
      { ...agenda, height: 600 },
      { ...agenda, height: 100, params: { when: '1970-01-01T00:00:00.000Z', list: [1, 'two'] } }
    ])
  })

  it("clears the placements when the plugin's ctx ends, it reloads or the host goes; a newer host's stay", async () => {
    const call = hostFor(scope())
    const api = apis[0]!
    await call('panels.slots', { pluginId: 'a.one', panelId: 'board', placements: [agenda] })
    await call('panels.slots', { pluginId: 'a.two', panelId: 'inbox', placements: [agenda] })
    expect(api.hasSlots('a.one/board')).toBe(true)
    api.contextDisposed({ pluginId: 'a.one' })
    expect(placed.get(`${A}:a.one/board`)).toBeNull()
    expect(api.hasSlots('a.one/board')).toBe(false)
    expect(placed.get(`${A}:a.two/inbox`)).toEqual([agenda])
    api.updatePlugin({ id: 'a.two', dir: pluginTwo, panels: ['inbox'], panelSlots: { inbox: ['agenda'] } })
    expect(placed.get(`${A}:a.two/inbox`)).toBeNull()
    // The host goes: what it placed is cleared, except where a newer host of the project placed.
    await call('panels.slots', { pluginId: 'a.one', panelId: 'board', placements: [agenda] })
    await call('panels.slots', { pluginId: 'a.two', panelId: 'inbox', placements: [agenda] })
    const newer = hostFor(scope())
    await newer('panels.slots', { pluginId: 'a.two', panelId: 'inbox', placements: [{ ...agenda, height: 90 }] })
    api.dispose(undefined, undefined, (key) => apis[1]!.hasSlots(key))
    expect(placed.get(`${A}:a.one/board`)).toBeNull()
    expect(placed.get(`${A}:a.two/inbox`)).toEqual([{ ...agenda, height: 90 }])
    await expect(call('panels.slots', { pluginId: 'a.one', panelId: 'board', placements: null })).rejects.toThrow('stopping')
  })

  it('is refused without the layout service', async () => {
    delete deps.setPanelSlots
    await expect(hostFor(scope())('panels.slots', { pluginId: 'a.one', panelId: 'board', placements: [agenda] })).rejects.toThrow(
      'slots are not available'
    )
  })
})

describe('updatePlugin (reload in place, Task 29)', () => {
  const badgeOf = (projectId: string, key: string): unknown => layouts.view(projectId)!.panels.find((p) => p.panelKey === key)?.badge

  it('takes the new panel list, clears the old copy\'s badges and never adds a plugin', async () => {
    const call = hostA()
    await call('badge', { pluginId: 'a.one', panelId: 'board', value: 4 })
    await call('badge', { pluginId: 'a.two', panelId: 'inbox', value: 2 })
    layouts.setPluginPanels(A, 'a.one', [
      { id: 'board', title: 'Board', defaultZone: 'left' },
      { id: 'extra', title: 'Extra', defaultZone: 'left' }
    ])
    apis[0]!.updatePlugin({ id: 'a.one', dir: pluginOne, panels: ['board', 'extra'] })
    // a.one's badge went with the old copy; a.two's stays.
    expect(badgeOf(A, 'a.one/board')).toBeUndefined()
    expect(badgeOf(A, 'a.two/inbox')).toEqual({ kind: 'count', count: 2 })
    await call('badge', { pluginId: 'a.one', panelId: 'extra', value: 'dot' })
    expect(badgeOf(A, 'a.one/extra')).toEqual({ kind: 'dot' })
    // A plugin the host was not started with cannot be added by a reload.
    apis[0]!.updatePlugin({ id: 'b.one', dir: pluginOne, panels: ['board'] })
    await expect(call('badge', { pluginId: 'b.one', panelId: 'board', value: 1 })).rejects.toThrow('unknown plugin')
  })
})

describe('overlay.open', () => {
  /** Settled results of a pending call, after microtasks and the file reads ran. */
  const track = (p: Promise<unknown>): { results: OverlayResult[]; errors: Error[] } => {
    const out = { results: [] as OverlayResult[], errors: [] as Error[] }
    p.then(
      (r) => out.results.push(r as OverlayResult),
      (e: Error) => out.errors.push(e)
    )
    return out
  }
  const settled = async (t: { results: unknown[]; errors: unknown[] }): Promise<void> => {
    await vi.waitFor(() => expect(t.results.length + t.errors.length).toBeGreaterThan(0))
  }
  const waitOpen = async (windowId: number, n: number): Promise<void> => {
    await vi.waitFor(() => expect(overlays.infos(windowId)).toHaveLength(n))
  }

  it('runs a terminal by argv in the project folder, on its own window, and returns its exit', async () => {
    const call = hostA()
    const t = track(call('overlay.open', { pluginId: 'a.one', spec: { kind: 'terminal', argv: ['tig', '$(id)'] } }))
    await waitOpen(WIN_A, 1)
    expect(overlays.infos(WIN_B)).toEqual([])
    const pty = overlayBackend.last
    expect(pty.argv).toEqual(['tig', '$(id)'])
    expect(pty.options.cwd).toBe(projA)
    pty.exit(3)
    await settled(t)
    expect(t.results).toEqual([{ kind: 'exit', code: 3 }])
    // A relative cwd is relative to the project folder.
    void call('overlay.open', { pluginId: 'a.one', spec: { kind: 'terminal', argv: ['ls'], cwd: 'sub' } })
    await waitOpen(WIN_A, 1)
    expect(overlayBackend.last.options.cwd).toBe(join(projA, 'sub'))
  })

  it("keeps a terminal's cwd inside the project folder: no `..`, absolute path or symlink out", async () => {
    const call = hostA()
    const refuse = (cwd: unknown, message: string): Promise<void> =>
      expect(call('overlay.open', { pluginId: 'a.one', spec: { kind: 'terminal', argv: ['ls'], cwd } })).rejects.toThrow(message)
    await refuse('../outside', 'overlay: cwd is outside the project')
    await refuse(outside, 'overlay: cwd is outside the project')
    await refuse(projB, 'overlay: cwd is outside the project')
    await refuse('link-out', 'overlay: cwd is outside the project')
    await refuse('missing', 'overlay: cwd does not exist')
    await refuse(5, 'overlay: cwd must be a string')
    expect(overlayBackend.spawned).toEqual([])
    // An absolute path inside the project is fine.
    void call('overlay.open', { pluginId: 'a.one', spec: { kind: 'terminal', argv: ['ls'], cwd: join(projA, 'sub') } })
    await waitOpen(WIN_A, 1)
    expect(overlayBackend.last.options.cwd).toBe(join(projA, 'sub'))
  })

  it('leaves no listener on the host signal once an overlay ends, and refunds a refused one', async () => {
    const signals = new Set<AbortSignal>()
    const open = deps.openOverlay
    deps.openOverlay = (windowId, spec, opener, peerGone) => {
      if (peerGone) signals.add(peerGone)
      return open(windowId, spec, opener, peerGone)
    }
    const call = hostA()
    // More than MAX_OVERLAYS_PER_WINDOW in all (two plugins' budgets), each closed before the next.
    for (let i = 0; i < MAX_OVERLAYS_PER_WINDOW + 2; i++) {
      const pluginId = i % 2 === 0 ? 'a.one' : 'a.two'
      const t = track(call('overlay.open', { pluginId, spec: { kind: 'url', url: `https://example.com/${i}` } }))
      await waitOpen(WIN_A, 1)
      overlays.close(WIN_A, overlays.infos(WIN_A)[0]!.id)
      await settled(t)
      expect(t.results).toEqual([{ kind: 'dismissed' }])
      for (const signal of signals) expect(getEventListeners(signal, 'abort')).toEqual([])
    }
    // One signal per plugin copy (a.one, a.two), reused by each of its overlays.
    expect(signals.size).toBe(2)
    // A spec the manager rejects (an empty argv) gives its token back: a.one keeps what it has left.
    for (let i = 0; i < MAX_OVERLAYS_PER_WINDOW; i++) {
      await expect(call('overlay.open', { pluginId: 'a.one', spec: { kind: 'terminal', argv: [] } })).rejects.toThrow('argv')
    }
    // The chain still works: one more overlay is dismissed when the host goes.
    const last = track(call('overlay.open', { pluginId: 'a.one', spec: { kind: 'url', url: 'https://example.com/last' } }))
    await waitOpen(WIN_A, 1)
    expect(getEventListeners([...signals][0]!, 'abort')).toHaveLength(1)
    expect(getEventListeners([...signals][1]!, 'abort')).toEqual([])
    apis[0]!.dispose()
    await settled(last)
    expect(last.results).toEqual([{ kind: 'dismissed' }])
  })

  it("forwards the spec's titleStyle to the manager, which shows it and refuses another value", async () => {
    const call = hostA()
    const t = track(call('overlay.open', { pluginId: 'a.one', spec: { kind: 'url', url: 'https://example.com/s', title: '✉ Gmail', titleStyle: 'source' } }))
    await waitOpen(WIN_A, 1)
    expect(overlays.infos(WIN_A)[0]!.titleStyle).toBe('source')
    overlays.close(WIN_A, overlays.infos(WIN_A)[0]!.id)
    await settled(t)
    await expect(call('overlay.open', { pluginId: 'a.one', spec: { kind: 'url', url: 'https://example.com/b', titleStyle: 'big' } })).rejects.toThrow(
      'titleStyle must be "source"'
    )
    // about is forwarded too: the manager's check refuses a bad one, so it reached it.
    await expect(call('overlay.open', { pluginId: 'a.one', spec: { kind: 'url', url: 'https://example.com/c', about: 7 } })).rejects.toThrow(
      'about must be a string'
    )
  })

  it('opens http(s) urls only', async () => {
    const call = hostA()
    await expect(call('overlay.open', { pluginId: 'a.one', spec: { kind: 'url', url: 'file:///etc/passwd' } })).rejects.toThrow(
      'only http and https'
    )
    await expect(call('overlay.open', { pluginId: 'a.one', spec: { kind: 'url', url: 'javascript:alert(1)' } })).rejects.toThrow(
      'only http and https'
    )
    const t = track(call('overlay.open', { pluginId: 'a.one', spec: { kind: 'url', url: 'https://example.com/x' } }))
    await waitOpen(WIN_A, 1)
    expect(overlays.infos(WIN_A)[0]).toMatchObject({ kind: 'url', url: 'https://example.com/x' })
    overlays.close(WIN_A, overlays.infos(WIN_A)[0]!.id)
    await settled(t)
    expect(t.results).toEqual([{ kind: 'dismissed' }])
  })

  it("resolves the opener's .svg button icons in that plugin's own folder", async () => {
    const call = hostA()
    void call('overlay.open', {
      pluginId: 'a.one',
      spec: { kind: 'html', file: 'page.html', buttons: [{ id: 'star', label: 'Star', icon: 'star.svg' }, { id: 'ok', label: 'OK', icon: 'check' }] }
    })
    await waitOpen(WIN_A, 1)
    expect(overlays.infos(WIN_A)[0]!.buttons).toEqual([
      { id: 'star', label: 'Star', iconSrc: 'cc-plugin://a.one/star.svg' },
      { id: 'ok', label: 'OK', icon: 'check' }
    ])
    overlays.close(WIN_A, overlays.infos(WIN_A)[0]!.id)
  })

  it("shows one of the plugin's own pages from its cc-plugin:// URL; the page's { result } resolves it", async () => {
    const call = hostA()
    const t = track(call('overlay.open', { pluginId: 'a.one', spec: { kind: 'html', file: 'page.html', title: 'Pick' } }))
    await waitOpen(WIN_A, 1)
    const info = overlays.infos(WIN_A)[0]!
    // Loaded like a panel (the plugin's origin and CSP, the panel SDK), not copied into memory.
    // The opener's id and name for a guest's note (docs/design-overlay-views.md §7).
    expect(info).toEqual({
      id: info.id,
      kind: 'html',
      title: 'Pick',
      src: 'cc-plugin://a.one/page.html',
      size: 'default',
      loading: true,
      pluginId: 'a.one',
      pluginTitle: 'a.one'
    })
    expect(info.kind === 'html' && overlays.pageHtml(info.src)).toBeUndefined()
    // What the renderer relays when the page posts `{ result: { picked: 2 } }` (HtmlOverlay).
    expect(overlays.result(WIN_A, info.id, { picked: 2 })).toBe(true)
    await settled(t)
    expect(t.results).toEqual([{ kind: 'value', value: { picked: 2 } }])
    expect(overlays.infos(WIN_A)).toEqual([])

    // A page in a subfolder: the URL names its realpath inside the folder, each segment encoded.
    const nested = track(call('overlay.open', { pluginId: 'a.one', spec: { kind: 'html', file: './pages/../pages/big.html' } }))
    await waitOpen(WIN_A, 1)
    const nestedInfo = overlays.infos(WIN_A)[0]!
    expect(nestedInfo.kind === 'html' && nestedInfo.src).toBe('cc-plugin://a.one/pages/big.html')
    overlays.close(WIN_A, nestedInfo.id)
    await settled(nested)
    expect(nested.results).toEqual([{ kind: 'dismissed' }])

    const refuse = (file: unknown, message: string): Promise<void> =>
      expect(call('overlay.open', { pluginId: 'a.one', spec: { kind: 'html', file } })).rejects.toThrow(message)
    await refuse('../a.two/page.html', 'cannot read')
    await refuse('../../outside/secret.html', 'outside the plugin folder')
    await refuse('escape.html', 'outside the plugin folder')
    await refuse(join(pluginOne, 'page.html'), 'relative to the plugin folder')
    await refuse('pages', 'not a regular file')
    await refuse('.', 'outside the plugin folder')
    await refuse('missing.html', 'cannot read')
    // a.two's folder holds no page.html: each plugin reads from its own folder only.
    await expect(call('overlay.open', { pluginId: 'a.two', spec: { kind: 'html', file: 'page.html' } })).rejects.toThrow(
      'cannot read'
    )
    expect(overlays.infos(WIN_A)).toEqual([])
  })

  it('caps the overlays a plugin has open, and dismisses them when the host goes', async () => {
    const call = hostA()
    const pending = Array.from({ length: MAX_OPEN_OVERLAYS }, (_, i) =>
      track(call('overlay.open', { pluginId: 'a.one', spec: { kind: 'url', url: `https://example.com/${i}` } }))
    )
    await waitOpen(WIN_A, MAX_OPEN_OVERLAYS)
    await expect(call('overlay.open', { pluginId: 'a.one', spec: { kind: 'url', url: 'https://example.com/more' } })).rejects.toThrow(
      `already has ${MAX_OPEN_OVERLAYS} overlays open`
    )
    // Another plugin of the same host has its own budget.
    const other = track(call('overlay.open', { pluginId: 'a.two', spec: { kind: 'url', url: 'https://example.com/two' } }))
    await waitOpen(WIN_A, MAX_OPEN_OVERLAYS + 1)
    apis[0]!.dispose()
    for (const t of [...pending, other]) {
      await settled(t)
      expect(t.results).toEqual([{ kind: 'dismissed' }])
    }
    expect(overlays.infos(WIN_A)).toEqual([])
  })
})

describe('overlay messages (ctx.overlay.start)', () => {
  const H = '0f6c2c4e-1111-4222-8333-944455556666'
  const messagesTo = (windowId: number): unknown[] =>
    emitted.filter((e) => e.windowId === windowId && e.channel === 'overlays.message').map((e) => e.payload)
  const openHtml = async (
    call: (method: string, params?: unknown) => Promise<unknown>,
    handle = H
  ): Promise<{ result: Promise<unknown>; id: () => string }> => {
    const result = call('overlay.open', { pluginId: 'a.one', spec: { kind: 'html', file: 'page.html' }, handle })
    return { result, id: () => overlays.infos(WIN_A).at(-1)!.id }
  }

  it('queues posts until the overlay exists and its page loaded; page messages reach this host only', async () => {
    const events: { event: string; params: unknown }[] = []
    const call = hostA(events)
    const { result, id } = await openHtml(call)
    // Sent right behind the open, while main still checks the file: held by the handle.
    await expect(call('overlay.post', { pluginId: 'a.one', handle: H, message: { n: 1 } })).resolves.toBe(true)
    await vi.waitFor(() => expect(overlays.infos(WIN_A)).toHaveLength(1))
    await expect(call('overlay.post', { pluginId: 'a.one', handle: H, message: { n: 2 } })).resolves.toBe(true)
    // The page has not loaded: nothing reached the renderer yet.
    expect(messagesTo(WIN_A)).toEqual([])
    overlays.pageReady(WIN_A, id())
    expect(messagesTo(WIN_A)).toEqual([
      { overlayId: id(), message: '{"n":1}' },
      { overlayId: id(), message: '{"n":2}' }
    ])
    await call('overlay.post', { pluginId: 'a.one', handle: H, message: 'after load' })
    expect(messagesTo(WIN_A).at(-1)).toEqual({ overlayId: id(), message: '"after load"' })

    // The page posts without `result`: the overlay stays, the opener's host hears it with the handle.
    expect(overlays.pageMessage(WIN_A, id(), '{"draft":"hi"}')).toBe(true)
    // `from`: the desktop page's, the owner (docs/design-overlay-views.md §3).
    expect(events).toContainEqual({ event: 'overlay.message', params: { pluginId: 'a.one', handle: H, message: { draft: 'hi' }, from: { access: 'owner' } } })
    expect(overlays.infos(WIN_A)).toHaveLength(1)
    // From another window's renderer the id is unknown; junk and oversize text are dropped.
    expect(overlays.pageMessage(WIN_B, id(), '{"x":1}')).toBe(false)
    expect(overlays.pageMessage(WIN_A, id(), 'not json')).toBe(false)
    expect(overlays.pageMessage(WIN_A, id(), JSON.stringify('x'.repeat(MAX_OVERLAY_MESSAGE_LENGTH)))).toBe(false)
    expect(events.filter((e) => e.event === 'overlay.message')).toHaveLength(1)

    // The final answer still closes it and resolves the open.
    const overlayId = id()
    expect(overlays.result(WIN_A, overlayId, { done: true })).toBe(true)
    await expect(result).resolves.toEqual({ kind: 'value', value: { done: true } })
    // Ended: the handle names nothing; post and close answer false (the host makes them no-ops).
    await expect(call('overlay.post', { pluginId: 'a.one', handle: H, message: 1 })).resolves.toBe(false)
    await expect(call('overlay.close', { pluginId: 'a.one', handle: H })).resolves.toBe(false)
    expect(overlays.post(WIN_A, overlayId, '1')).toBe(false)
  })

  it("another plugin, another window's host or a renderer never reach an overlay they did not open", async () => {
    const call = hostA()
    const { result, id } = await openHtml(call)
    await vi.waitFor(() => expect(overlays.infos(WIN_A)).toHaveLength(1))
    overlays.pageReady(WIN_A, id())
    // a.two shares the host but not the handle key.
    await expect(call('overlay.post', { pluginId: 'a.two', handle: H, message: 'x' })).resolves.toBe(false)
    await expect(call('overlay.close', { pluginId: 'a.two', handle: H })).resolves.toBe(false)
    // A plugin this host does not run is refused outright.
    await expect(call('overlay.post', { pluginId: 'b.one', handle: H, message: 'x' })).rejects.toThrow('unknown plugin')
    // The host of another window, even under the same plugin id and handle.
    const other = hostFor({ ...scopeA(), projectId: B, windowId: WIN_B, projectDir: projB })
    await expect(other('overlay.post', { pluginId: 'a.one', handle: H, message: 'x' })).resolves.toBe(false)
    await expect(other('overlay.close', { pluginId: 'a.one', handle: H })).resolves.toBe(false)
    // The manager itself scopes every id to the window asking.
    expect(overlays.post(WIN_B, id(), '"x"')).toBe(false)
    expect(messagesTo(WIN_A)).toEqual([])
    expect(messagesTo(WIN_B)).toEqual([])
    // The owner closes it: dismissed.
    await expect(call('overlay.close', { pluginId: 'a.one', handle: H })).resolves.toBe(true)
    await expect(result).resolves.toEqual({ kind: 'dismissed' })
  })

  it('close before the overlay exists dismisses it once it does; Esc dismisses it like any overlay', async () => {
    const call = hostA()
    const early = await openHtml(call)
    await expect(call('overlay.close', { pluginId: 'a.one', handle: H })).resolves.toBe(true)
    await expect(early.result).resolves.toEqual({ kind: 'dismissed' })
    expect(overlays.infos(WIN_A)).toEqual([])

    const later = await openHtml(call, 'second-handle')
    await vi.waitFor(() => expect(overlays.infos(WIN_A)).toHaveLength(1))
    expect(overlays.pop(WIN_A)).toBe(true)
    await expect(later.result).resolves.toEqual({ kind: 'dismissed' })
  })

  it("focus brings the plugin's own overlay to the top of its window; a no-op answer once it ended", async () => {
    const call = hostA()
    const { result, id } = await openHtml(call)
    // Still being created: it lands on top anyway, nothing to do.
    await expect(call('overlay.focus', { pluginId: 'a.one', handle: H })).resolves.toBe(true)
    await vi.waitFor(() => expect(overlays.infos(WIN_A)).toHaveLength(1))
    const mine = id()
    // Another overlay (a.two's) opens over it.
    void call('overlay.open', { pluginId: 'a.two', spec: { kind: 'url', url: 'https://example.com/two' }, handle: 'two-handle' })
    await vi.waitFor(() => expect(overlays.infos(WIN_A)).toHaveLength(2))
    expect(overlays.infos(WIN_A).at(-1)!.id).not.toBe(mine)
    // Only the opener reaches it: a.two under the same handle, another window's host, an unknown plugin.
    await expect(call('overlay.focus', { pluginId: 'a.two', handle: H })).resolves.toBe(false)
    const other = hostFor({ ...scopeA(), projectId: B, windowId: WIN_B, projectDir: projB })
    await expect(other('overlay.focus', { pluginId: 'a.one', handle: H })).resolves.toBe(false)
    await expect(call('overlay.focus', { pluginId: 'b.one', handle: H })).rejects.toThrow('unknown plugin')
    await expect(call('overlay.focus', { pluginId: 'a.one', handle: 'a/b' })).rejects.toThrow('bad handle')
    expect(overlays.infos(WIN_A).at(-1)!.id).not.toBe(mine)
    // The owner: on top, both still open, the renderer told.
    emitted = []
    await expect(call('overlay.focus', { pluginId: 'a.one', handle: H })).resolves.toBe(true)
    expect(overlays.infos(WIN_A).map((o) => o.id)).toHaveLength(2)
    expect(overlays.infos(WIN_A).at(-1)!.id).toBe(mine)
    expect(emitted.filter((e) => e.channel === 'overlays.updated')).toHaveLength(1)
    // Already on top: true, nothing changes.
    await expect(call('overlay.focus', { pluginId: 'a.one', handle: H })).resolves.toBe(true)
    expect(emitted.filter((e) => e.channel === 'overlays.updated')).toHaveLength(1)
    // Ended: false (the host makes it a no-op).
    await call('overlay.close', { pluginId: 'a.one', handle: H })
    await expect(result).resolves.toEqual({ kind: 'dismissed' })
    await expect(call('overlay.focus', { pluginId: 'a.one', handle: H })).resolves.toBe(false)
  })

  it('refuses focus when main has no focusOverlay', async () => {
    delete deps.focusOverlay
    const call = hostA()
    await openHtml(call)
    await vi.waitFor(() => expect(overlays.infos(WIN_A)).toHaveLength(1))
    await expect(call('overlay.focus', { pluginId: 'a.one', handle: H })).rejects.toThrow('overlay.focus: not available')
  })

  it("a plugin's ctx ending (plugin.disposed) dismisses its overlays only; the next copy's open normally", async () => {
    const call = hostA()
    const api = apis[0]!
    const html = await openHtml(call)
    const term = call('overlay.open', { pluginId: 'a.one', spec: { kind: 'terminal', argv: ['tig'] }, handle: 'term-handle' })
    const two = call('overlay.open', { pluginId: 'a.two', spec: { kind: 'url', url: 'https://example.com/two' }, handle: 'two-handle' })
    await vi.waitFor(() => expect(overlays.infos(WIN_A)).toHaveLength(3))
    const pty = overlayBackend.last
    // An open of the old copy still checking its file when the dispose arrives.
    const late = call('overlay.open', { pluginId: 'a.one', spec: { kind: 'html', file: 'page.html' }, handle: 'late-handle' })
    // The handler starts a microtask later (hostFor); the RPC port runs it before the event behind it.
    await Promise.resolve()
    api.contextDisposed({ pluginId: 'a.one' })
    await expect(html.result).resolves.toEqual({ kind: 'dismissed' })
    await expect(term).resolves.toEqual({ kind: 'dismissed' })
    await expect(late).resolves.toEqual({ kind: 'dismissed' })
    // The terminal's program is ended as on a close; a.two's overlay stays.
    expect(pty.killed).toBeGreaterThan(0)
    expect(overlays.infos(WIN_A)).toHaveLength(1)
    expect(overlays.infos(WIN_A)[0]).toMatchObject({ kind: 'url', url: 'https://example.com/two' })
    // The next copy (same plugin id, same handle even) opens and keeps its overlay.
    const next = await openHtml(call)
    await vi.waitFor(() => expect(overlays.infos(WIN_A)).toHaveLength(2))
    // A second dispose of a.two leaves a.one's new overlay alone; one for an id without overlays is a no-op.
    api.contextDisposed({ pluginId: 'a.two' })
    await expect(two).resolves.toEqual({ kind: 'dismissed' })
    api.contextDisposed({ pluginId: 'a.two' })
    api.contextDisposed({ pluginId: 5 })
    expect(overlays.infos(WIN_A)).toHaveLength(1)
    // The host going still dismisses what is left.
    api.dispose()
    await expect(next.result).resolves.toEqual({ kind: 'dismissed' })
    expect(overlays.infos(WIN_A)).toEqual([])
  })

  it('refuses a bad handle, a reused one, an oversize message and a full queue', async () => {
    const call = hostA()
    const bad = (handle: unknown): Promise<void> =>
      expect(call('overlay.open', { pluginId: 'a.one', spec: { kind: 'html', file: 'page.html' }, handle })).rejects.toThrow('handle')
    await bad('')
    await bad('x'.repeat(65))
    await bad('a/b')
    await bad(5)
    const { result } = await openHtml(call)
    await expect(call('overlay.open', { pluginId: 'a.one', spec: { kind: 'url', url: 'https://example.com' }, handle: H })).rejects.toThrow(
      'already in use'
    )
    await expect(call('overlay.post', { pluginId: 'a.one', handle: H, message: 'x'.repeat(MAX_OVERLAY_MESSAGE_LENGTH) })).rejects.toThrow(
      `exceeds ${MAX_OVERLAY_MESSAGE_LENGTH}`
    )
    await vi.waitFor(() => expect(overlays.infos(WIN_A)).toHaveLength(1))
    // The page never loads: the queue is bounded.
    for (let i = 0; i < MAX_QUEUED_OVERLAY_MESSAGES; i++) await call('overlay.post', { pluginId: 'a.one', handle: H, message: i })
    await expect(call('overlay.post', { pluginId: 'a.one', handle: H, message: 'one more' })).rejects.toThrow('queue is full')
    overlays.closeTop(WIN_A)
    await expect(result).resolves.toEqual({ kind: 'dismissed' })
    // The rate limits are as before: a refused open (bad handle) cost nothing.
    expect(messagesTo(WIN_A)).toEqual([])
  })
})

describe('the sessions event', () => {
  it("pushes this project's list, throttled, and nothing about other projects", async () => {
    vi.useFakeTimers()
    const events: { event: string; params: unknown }[] = []
    hostA(events)
    const theirs = tabs.create(B, { kind: 'claude' })
    registry.applyHook(theirs.id, 'Stop', {})
    await vi.advanceTimersByTimeAsync(SESSIONS_EVENT_INTERVAL_MS * 2)
    expect(events).toEqual([])

    const mine = tabs.create(A, { kind: 'claude' })
    registry.applyHook(mine.id, 'SessionStart', { session_id: 's1' })
    registry.applyHook(mine.id, 'UserPromptSubmit', { prompt: 'p' })
    await vi.advanceTimersByTimeAsync(SESSIONS_EVENT_INTERVAL_MS - 1)
    expect(events).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    // One event for the burst, with the latest state.
    expect(events).toEqual([
      {
        event: 'sessions',
        params: { sessions: [{ tabId: mine.id, status: 'working', cwd: projA, sessionId: 's1', lastPrompt: 'p', notes: [], files: [], typed: false }] }
      }
    ])
    // Gone: nothing more.
    apis[0]!.dispose()
    registry.applyHook(mine.id, 'Stop', {})
    await vi.advanceTimersByTimeAsync(SESSIONS_EVENT_INTERVAL_MS * 2)
    expect(events).toHaveLength(1)
  })

  it('marks the tab the window shows as active, in the list and in an event for a selection change', async () => {
    vi.useFakeTimers()
    const events: { event: string; params: unknown }[] = []
    const call = hostA(events)
    const one = tabs.create(A, { kind: 'claude' })
    const two = tabs.create(A, { kind: 'claude' })
    const theirs = tabs.create(B, { kind: 'claude' })
    await vi.advanceTimersByTimeAsync(SESSIONS_EVENT_INTERVAL_MS)
    events.length = 0
    registry.setActive(A, two.id)
    registry.setActive(B, theirs.id)
    const listed = (await call('sessions.list', {})) as { tabId: string; active?: boolean }[]
    expect(listed.map((s) => [s.tabId, s.active])).toEqual([
      [one.id, undefined],
      [two.id, true]
    ])
    // Absent, not false, on the others.
    expect('active' in listed[0]!).toBe(false)
    await vi.advanceTimersByTimeAsync(SESSIONS_EVENT_INTERVAL_MS)
    expect(events).toHaveLength(1)
    const pushed = (events[0]!.params as { sessions: { tabId: string; active?: boolean }[] }).sessions
    expect(pushed.filter((s) => s.active).map((s) => s.tabId)).toEqual([two.id])
  })

  it('carries typed (false until the person types), and its flip reaches the sessions event', async () => {
    vi.useFakeTimers()
    const events: { event: string; params: unknown }[] = []
    const call = hostA(events)
    const tab = waitingTab(A)
    // A plugin's send is delivered through the gate's write (tabs.input), never userInput: still false.
    await call('sessions.send', { pluginId: 'a.one', tabId: tab, text: 'hello' })
    await vi.advanceTimersByTimeAsync(SESSIONS_EVENT_INTERVAL_MS)
    const typedOf = async () => ((await call('sessions.list', {})) as { typed: boolean }[]).map((s) => s.typed)
    expect(await typedOf()).toEqual([false])
    events.length = 0
    // A focus report (switching to the tab) is not typing; a key is.
    registry.userInput(A, tab, '\x1b[I')
    await vi.advanceTimersByTimeAsync(SESSIONS_EVENT_INTERVAL_MS)
    expect(events).toEqual([])
    registry.userInput(A, tab, 'x')
    await vi.advanceTimersByTimeAsync(SESSIONS_EVENT_INTERVAL_MS)
    expect(events).toHaveLength(1)
    expect((events[0]!.params as { sessions: { typed: boolean }[] }).sessions.map((s) => s.typed)).toEqual([true])
    expect(await typedOf()).toEqual([true])
  })
})

describe('plan usage (ctx.sessions.rateLimits / onRateLimits) and the status line fields', () => {
  const five = { usedPercent: 40, resetsAt: 1_762_600_000_000 }

  it('answers null before the first report, then the latest, to any plugin of the host and no other id', async () => {
    const store = new RateLimitsStore({ log: () => {} })
    deps.rateLimits = () => store.get()
    deps.onRateLimitsChange = (listener) => store.onChange(listener)
    const call = hostA()
    expect(await call('sessions.rateLimits', { pluginId: 'a.one' })).toBeNull()
    store.report({ fiveHour: five })
    expect(await call('sessions.rateLimits', { pluginId: 'a.two' })).toEqual({ fiveHour: five, updatedAt: expect.any(Number) })
    await expect(call('sessions.rateLimits', { pluginId: 'b.one' })).rejects.toThrow('sessions.rateLimits: unknown plugin')
    await expect(call('sessions.rateLimits', {})).rejects.toThrow('unknown plugin')
    store.dispose()
  })

  it('is null without the dep (an app wired without the store)', async () => {
    expect(await hostA()('sessions.rateLimits', { pluginId: 'a.one' })).toBeNull()
  })

  it('pushes a change to every host, throttled by the store, and nothing once revoked', async () => {
    vi.useFakeTimers()
    const store = new RateLimitsStore({ log: () => {} })
    deps.rateLimits = () => store.get()
    deps.onRateLimitsChange = (listener) => store.onChange(listener)
    const eventsA: { event: string; params: unknown }[] = []
    const eventsB: { event: string; params: unknown }[] = []
    hostA(eventsA)
    hostFor({ projectId: B, windowId: WIN_B, projectDir: projB, plugins: [{ id: 'b.one', dir: pluginOne, panels: ['board'] }] }, eventsB)
    store.report({ fiveHour: five })
    store.report({ fiveHour: { ...five, usedPercent: 41 } })
    expect(eventsA).toEqual([{ event: 'sessions.rateLimits', params: { rateLimits: { fiveHour: five, updatedAt: expect.any(Number) } } }])
    expect(eventsB).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(RATE_LIMITS_EVENT_INTERVAL_MS)
    expect(eventsA.map((e) => (e.params as { rateLimits: { fiveHour: { usedPercent: number } } }).rateLimits.fiveHour.usedPercent)).toEqual([40, 41])
    apis[0]!.revoke()
    store.report({ fiveHour: { ...five, usedPercent: 50 } })
    await vi.advanceTimersByTimeAsync(RATE_LIMITS_EVENT_INTERVAL_MS)
    expect(eventsA).toHaveLength(2)
    expect(eventsB).toHaveLength(3)
    await expect(hostA()('sessions.rateLimits', { pluginId: 'a.one' })).resolves.toMatchObject({ fiveHour: { usedPercent: 50 } })
    store.dispose()
  })

  it("carries a tab's costUsd and contextPercent in SessionInfo, gone once its process exits", async () => {
    const call = hostA()
    const tab = tabs.create(A, { kind: 'claude' })
    registry.setUsage(tab.id, { costUsd: 0.75, contextPercent: 33 })
    expect(await call('sessions.list', {})).toEqual([expect.objectContaining({ tabId: tab.id, costUsd: 0.75, contextPercent: 33 })])
    registry.tabExited(tab.id, 0)
    const [info] = (await call('sessions.list', {})) as Record<string, unknown>[]
    expect(info).not.toHaveProperty('costUsd')
    expect(info).not.toHaveProperty('contextPercent')
  })
})

describe('tab flags (read-only for plugins)', () => {
  it('sessionInfoOf copies the flag field by field: colour and note, nothing shared with the entry', () => {
    const entry = { ...newEntry({ tabId: 't1', projectId: A, kind: 'claude', cwd: '/p' }), flag: { color: 'red' as const, note: 'n' } }
    const info = sessionInfoOf(entry)
    expect(info.flag).toEqual({ color: 'red', note: 'n' })
    expect(info.flag).not.toBe(entry.flag)
    expect(sessionInfoOf({ ...entry, flag: { color: 'blue' } }).flag).toEqual({ color: 'blue' })
    expect('flag' in sessionInfoOf(newEntry({ tabId: 't2', projectId: A, kind: 'claude', cwd: '/p' }))).toBe(false)
  })

  it('carries the person\'s flag in sessions.list, its change reaches the sessions event, and a clear removes it', async () => {
    vi.useFakeTimers()
    const events: { event: string; params: unknown }[] = []
    const call = hostA(events)
    const tab = tabs.create(A, { kind: 'claude' })
    const flagOf = async () => ((await call('sessions.list', {})) as { flag?: unknown }[]).map((s) => s.flag)
    expect(await flagOf()).toEqual([undefined])
    events.length = 0
    tabs.setFlag(A, tab.id, { color: 'red', note: 'come back' })
    await vi.advanceTimersByTimeAsync(SESSIONS_EVENT_INTERVAL_MS)
    expect(events).toHaveLength(1)
    expect((events[0]!.params as { sessions: { flag?: unknown }[] }).sessions.map((s) => s.flag)).toEqual([{ color: 'red', note: 'come back' }])
    tabs.setFlag(A, tab.id, null)
    expect(await flagOf()).toEqual([undefined])
  })

  it('has no way for a plugin to set or clear a flag: no host method, and a sent flag field changes nothing', async () => {
    const api = new HostApi(deps, scopeA(), () => {})
    apis.push(api)
    expect(Object.keys(api.handlers).filter((m) => /flag/i.test(m))).toEqual([])
    const call = hostA()
    const tab = tabs.create(A, { kind: 'claude' })
    // The nearest a plugin gets: rename with a flag riding along, and mutating its own copy.
    await call('sessions.rename', { pluginId: 'a.one', tabId: tab.id, name: 'x', flag: { color: 'red' } }).catch(() => undefined)
    const [listed] = (await call('sessions.list', {})) as { flag?: { color: string } }[]
    expect(listed!.flag).toBeUndefined()
    expect(tabs.list(A)[0]!.flag).toBeUndefined()
    tabs.setFlag(A, tab.id, { color: 'blue' })
    const [mine] = (await call('sessions.list', {})) as { flag: { color: string } }[]
    mine!.flag.color = 'red'
    expect(tabs.list(A)[0]!.flag).toEqual({ color: 'blue' })
    expect(registry.get(tab.id)!.flag).toEqual({ color: 'blue' })
  })
})

describe('accounts left core', () => {
  it('no account request exists any more: a plugin brings its own sign-in (design §6)', () => {
    const api = new HostApi(deps, scopeA(), () => {})
    apis.push(api)
    expect(Object.keys(api.handlers).filter((m) => m.startsWith('account'))).toEqual([])
  })
})

describe('files.open (ctx.files.open)', () => {
  /** The route as main wires it (open-file.ts), faked: what it was asked, and its answer. */
  function withRoute(answer: () => Promise<'plugin' | 'builtin'> = async () => 'plugin') {
    const asked: Array<{ caller: unknown; path: string; tabId?: string }> = []
    deps.openFile = (caller, path, tabId) => {
      asked.push({ caller, path, ...(tabId !== undefined ? { tabId } : {}) })
      return answer()
    }
    return asked
  }

  it("hands the route this host's own scope, never one from the request", async () => {
    const asked = withRoute()
    const call = hostA()
    await expect(call('files.open', { pluginId: 'a.one', path: 'src/a.ts', projectId: B, windowId: WIN_B })).resolves.toEqual({
      via: 'plugin'
    })
    await call('files.open', { pluginId: 'a.two', path: 'src/a.ts', tabId: 't1' })
    expect(asked).toEqual([
      { caller: { windowId: WIN_A, projectId: A }, path: 'src/a.ts' },
      { caller: { windowId: WIN_A, projectId: A }, path: 'src/a.ts', tabId: 't1' }
    ])
  })

  it('refuses an unknown plugin and bad shapes before the route, and prefixes the route’s refusal', async () => {
    const asked = withRoute(async () => {
      throw new Error('no such file: x')
    })
    const call = hostA()
    await expect(call('files.open', { pluginId: 'b.one', path: 'a' })).rejects.toThrow('unknown plugin')
    await expect(call('files.open', { pluginId: 'a.one', path: 5 })).rejects.toThrow('path must be a non-empty string')
    await expect(call('files.open', { pluginId: 'a.one', path: 'a', tabId: 5 })).rejects.toThrow('tabId must be a string')
    expect(asked).toEqual([])
    await expect(call('files.open', { pluginId: 'a.one', path: 'x' })).rejects.toThrow('files.open: no such file: x')
    apis[0]!.revoke()
    await expect(call('files.open', { pluginId: 'a.one', path: 'x' })).rejects.toThrow('stopping')
  })

  it('is refused when main wires no route', async () => {
    delete deps.openFile
    await expect(hostA()('files.open', { pluginId: 'a.one', path: 'a' })).rejects.toThrow('not available')
  })

  it(`allows ${MAX_FILE_OPENS_PER_WINDOW} per plugin per ${FILE_OPEN_WINDOW_MS / 1000} s, each plugin its own budget`, async () => {
    vi.useFakeTimers()
    const asked = withRoute()
    const call = hostA()
    for (let i = 0; i < MAX_FILE_OPENS_PER_WINDOW; i++) await call('files.open', { pluginId: 'a.one', path: 'a' })
    await expect(call('files.open', { pluginId: 'a.one', path: 'a' })).rejects.toThrow(`more than ${MAX_FILE_OPENS_PER_WINDOW} files`)
    await expect(call('files.open', { pluginId: 'a.two', path: 'a' })).resolves.toEqual({ via: 'plugin' })
    vi.advanceTimersByTime(FILE_OPEN_WINDOW_MS)
    await expect(call('files.open', { pluginId: 'a.one', path: 'a' })).resolves.toEqual({ via: 'plugin' })
    expect(asked).toHaveLength(MAX_FILE_OPENS_PER_WINDOW + 2)
  })
})

describe('openExternal (ctx.openExternal)', () => {
  /** The openExternal adapter as main wires it, faked: the URLs it was handed. */
  function withBrowser(fail?: Error, targets: unknown[] = []): string[] {
    const opened: string[] = []
    deps.openExternal = async (url, target) => {
      opened.push(url)
      targets.push(target)
      if (fail) throw fail
    }
    return opened
  }

  it('hands the normalized http(s) href to the openExternal adapter, for this host\'s window', async () => {
    const targets: unknown[] = []
    const opened = withBrowser(undefined, targets)
    const call = hostA()
    await expect(call('openExternal', { pluginId: 'a.one', url: 'HTTPS://Example.com/a b?x=1#h' })).resolves.toBeNull()
    await call('openExternal', { pluginId: 'a.two', url: 'http://localhost:3000', windowId: WIN_B })
    expect(opened).toEqual(['https://example.com/a%20b?x=1#h', 'http://localhost:3000/'])
    // The host's own window, never one the plugin named; no view asked.
    expect(targets).toEqual([
      { windowId: WIN_A, viewId: undefined },
      { windowId: WIN_A, viewId: undefined }
    ])
  })

  it('refuses other schemes, userinfo, long or malformed URLs and unknown plugins, before the browser', async () => {
    const opened = withBrowser()
    const call = hostA()
    const refused: Array<[unknown, RegExp]> = [
      ['file:///etc/passwd', /only http and https/],
      ['javascript:alert(1)', /only http and https/],
      ['vscode://file/etc/passwd', /only http and https/],
      ['data:text/html,hi', /only http and https/],
      ['ftp://example.com/x', /only http and https/],
      ['https://user:pass@example.com/', /user name or password/],
      ['https://bank.example@evil.example/', /user name or password/],
      ['https://:pw@example.com/', /user name or password/],
      [`https://example.com/${'a'.repeat(2048)}`, /over 2048 characters/],
      // Within the limit as asked, over it once percent-encoded: what is opened counts.
      [`https://example.com/${' '.repeat(1000)}x`, /over 2048 characters/],
      ['not a url', /not a valid URL/],
      ['', /non-empty string/],
      [5, /non-empty string/],
      [undefined, /non-empty string/]
    ]
    for (const [url, why] of refused) {
      await expect(call('openExternal', { pluginId: 'a.one', url }), String(url)).rejects.toThrow(why)
    }
    await expect(call('openExternal', { pluginId: 'b.one', url: 'https://example.com' })).rejects.toThrow('unknown plugin')
    expect(opened).toEqual([])
    // Refusals spent no budget: the plugin still has all of it.
    for (let i = 0; i < MAX_EXTERNAL_OPENS_PER_WINDOW; i++) await call('openExternal', { pluginId: 'a.one', url: 'https://example.com' })
    expect(opened).toHaveLength(MAX_EXTERNAL_OPENS_PER_WINDOW)
  })

  it(`allows ${MAX_EXTERNAL_OPENS_PER_WINDOW} per plugin per ${EXTERNAL_OPEN_WINDOW_MS / 1000} s, each plugin its own budget`, async () => {
    vi.useFakeTimers()
    const opened = withBrowser()
    const call = hostA()
    for (let i = 0; i < MAX_EXTERNAL_OPENS_PER_WINDOW; i++) await call('openExternal', { pluginId: 'a.one', url: `https://example.com/${i}` })
    await expect(call('openExternal', { pluginId: 'a.one', url: 'https://example.com/x' })).rejects.toThrow(
      `more than ${MAX_EXTERNAL_OPENS_PER_WINDOW} links in ${EXTERNAL_OPEN_WINDOW_MS / 1000} s`
    )
    await expect(call('openExternal', { pluginId: 'a.two', url: 'https://example.com/y' })).resolves.toBeNull()
    vi.advanceTimersByTime(EXTERNAL_OPEN_WINDOW_MS)
    await expect(call('openExternal', { pluginId: 'a.one', url: 'https://example.com/z' })).resolves.toBeNull()
    expect(opened).toHaveLength(MAX_EXTERNAL_OPENS_PER_WINDOW + 2)
  })

  it('prefixes the browser\'s failure, and is refused without a lambda or once the host is stopping', async () => {
    withBrowser(new Error('no handler'))
    const call = hostA()
    await expect(call('openExternal', { pluginId: 'a.one', url: 'https://example.com' })).rejects.toThrow('openExternal: no handler')
    apis[0]!.revoke()
    await expect(call('openExternal', { pluginId: 'a.one', url: 'https://example.com' })).rejects.toThrow('stopping')
    delete deps.openExternal
    await expect(hostA()('openExternal', { pluginId: 'a.one', url: 'https://example.com' })).rejects.toThrow('not available')
  })
})

describe('RateWindow', () => {
  it('counts per key in fixed windows', () => {
    const rate = new RateWindow(2, 1000)
    expect([rate.take('a', 0), rate.take('a', 10), rate.take('a', 20), rate.take('b', 20)]).toEqual([true, true, false, true])
    expect(rate.take('a', 1000)).toBe(true)
    rate.refund('a')
    rate.refund('a')
    rate.refund('unknown')
    // Never below zero: two refunds of one token leave the budget at 2, not 3.
    expect([rate.take('a', 1001), rate.take('a', 1002), rate.take('a', 1003)]).toEqual([true, true, false])
  })
})

describe('overlay toolbar (design-next §3.3, §3.6)', () => {
  const H = '1f6c2c4e-1111-4222-8333-944455556666'
  interface HostCall {
    method: string
    params: Record<string, unknown>
    timeoutMs?: number
  }

  /** A host of project A whose requests to the host process are `answer`ed and recorded. */
  function toolbarHost(answer: (c: HostCall) => unknown = () => null): {
    api: HostApi
    call: (method: string, params?: unknown) => Promise<unknown>
    hostCalls: HostCall[]
    events: { event: string; params: unknown }[]
  } {
    const hostCalls: HostCall[] = []
    const events: { event: string; params: unknown }[] = []
    deps.setOverlayButtons = (windowId, overlayId, buttons) => overlays.setButtons(windowId, overlayId, buttons)
    const api = new HostApi(
      deps,
      scopeA(),
      (event, params) => events.push({ event, params }),
      async (method, params, options) => {
        const c: HostCall = { method, params: params as Record<string, unknown>, ...(options?.timeoutMs ? { timeoutMs: options.timeoutMs } : {}) }
        hostCalls.push(c)
        return answer(c)
      }
    )
    apis.push(api)
    const handlers = api.handlers
    return { api, call: (method, params) => Promise.resolve().then(() => handlers[method]!(params)), hostCalls, events }
  }

  const query = { type: { name: 'file', data: { path: 'a.ts' } }, title: 'a.ts', opener: 'a.one' }

  it("setButtons reaches only the opening plugin's overlay of that handle, checked again; one sent early waits", async () => {
    const { call } = toolbarHost()
    const result = call('overlay.open', {
      pluginId: 'a.one',
      spec: { kind: 'url', url: 'https://example.com/', buttons: [{ id: 'star', label: 'Star' }] },
      handle: H
    })
    // Before the overlay exists: held by the handle, the last one applied.
    await expect(call('overlay.setButtons', { pluginId: 'a.one', handle: H, buttons: [{ id: 'early', label: 'Early' }] })).resolves.toBe(true)
    await vi.waitFor(() => expect(overlays.infos(WIN_A)).toHaveLength(1))
    expect(overlays.infos(WIN_A)[0]!.buttons).toEqual([{ id: 'early', label: 'Early' }])
    await expect(call('overlay.setButtons', { pluginId: 'a.one', handle: H, buttons: [{ id: 'read', label: 'Mark read' }] })).resolves.toBe(true)
    expect(overlays.infos(WIN_A)[0]!.buttons).toEqual([{ id: 'read', label: 'Mark read' }])
    // Another plugin of the host, a plugin it does not run, a bad list.
    await expect(call('overlay.setButtons', { pluginId: 'a.two', handle: H, buttons: [] })).resolves.toBe(false)
    await expect(call('overlay.setButtons', { pluginId: 'b.one', handle: H, buttons: [] })).rejects.toThrow('unknown plugin')
    await expect(call('overlay.setButtons', { pluginId: 'a.one', handle: H, buttons: [{ id: 'x', label: '' }] })).rejects.toThrow(/label/)
    expect(overlays.infos(WIN_A)[0]!.buttons).toEqual([{ id: 'read', label: 'Mark read' }])
    overlays.close(WIN_A, overlays.infos(WIN_A)[0]!.id)
    await result
    await expect(call('overlay.setButtons', { pluginId: 'a.one', handle: H, buttons: [] })).resolves.toBe(false)
  })

  it("an opener click goes to this host for that plugin and handle, with the 30 s bound", async () => {
    const { call, hostCalls } = toolbarHost()
    void call('overlay.open', {
      pluginId: 'a.one',
      spec: { kind: 'html', file: 'page.html', buttons: [{ id: 'star', label: 'Star' }] },
      handle: H
    })
    await vi.waitFor(() => expect(overlays.infos(WIN_A)).toHaveLength(1))
    expect(overlays.buttonClick(WIN_A, overlays.infos(WIN_A)[0]!.id, { source: 'opener', buttonId: 'star' })).toBe(true)
    expect(hostCalls).toEqual([
      { method: 'overlay.buttonClick', params: { source: 'opener', pluginId: 'a.one', handle: H, buttonId: 'star', from: { access: 'owner' } }, timeoutMs: 30_000 }
    ])
  })

  it("the providers' opener is the plugin main checked the open for, never a name in the opener's payload", async () => {
    // A source gates its inbox-item buttons on `opener` (a plugin opening an overlay that names a
    // Gmail thread must not get Gmail's Mark read): main fills it from the plugin it accepted the
    // request for, so a spec, its type data or the request naming another plugin changes nothing.
    const { api, call, hostCalls } = toolbarHost((c) => (c.method === 'overlay.buttons' ? { buttons: [], partial: false } : null))
    const view: UrlView = { setBounds: () => {}, setVisible: () => {}, focus: () => {}, destroy: () => {} }
    const typed = new OverlayManager({
      ownerView: () => true,
      backend: overlayBackend,
      views: { create: () => view, focusWindow: () => {} },
      isWindowOpen: (id) => id === WIN_A,
      env: () => ({ PATH: '/usr/bin' }),
      emit: () => {},
      commandForChord: () => undefined,
      typeButtons: (windowId) => (windowId === WIN_A ? api.overlayButtons : undefined),
      log: () => {}
    })
    deps.openOverlay = async (windowId, spec, opener, peerGone, channel, pluginId) =>
      typed.open(windowId, spec, opener, peerGone, channel, pluginId)
    const forged = { opener: 'a.one', openedBy: 'a.one', pluginId: 'a.one' }
    const type = { name: 'inbox-item', data: { source: 'a.one', id: 't1', ...forged } }
    void call('overlay.open', {
      pluginId: 'a.two',
      ...{ opener: 'a.one', openedBy: 'a.one' },
      spec: { kind: 'url', url: 'https://example.com/', title: 'Thread', type, ...forged }
    })
    await vi.waitFor(() => expect(hostCalls.filter((c) => c.method === 'overlay.buttons')).toHaveLength(1))
    expect(hostCalls[0]!.params.info).toEqual({ type, title: 'Thread', opener: 'a.two' })
    typed.disposeAll()
  })

  it('type buttons: only plugins of this host, each plugin checked with the opener rule; a click names it', async () => {
    const { api, hostCalls, events } = toolbarHost((c) => {
      if (c.method === 'overlay.buttons') {
        return {
          buttons: [
            { pluginId: 'a.two', id: 'edit', label: 'Edit' },
            { pluginId: 'b.one', id: 'steal', label: 'Steal' },
            { id: 'anon', label: 'No plugin' },
            // a.one's group is broken (an id twice): all of it is refused, a.two's still shows.
            { pluginId: 'a.one', id: 'x', label: 'X' },
            { pluginId: 'a.one', id: 'x', label: 'Y' }
          ],
          // The host skipped a provider: main asks once more. A group refused here is not partial.
          partial: true
        }
      }
      return { close: true, extra: 1 }
    })
    const buttons = api.overlayButtons
    await expect(buttons.list('key-1', query)).resolves.toEqual({ buttons: [{ pluginId: 'a.two', id: 'edit', label: 'Edit' }], partial: true })
    expect(hostCalls[0]).toEqual({ method: 'overlay.buttons', params: { key: 'key-1', info: query }, timeoutMs: 2_000 })
    await expect(buttons.click('key-1', 'a.two', 'edit', query)).resolves.toEqual({ close: true })
    expect(hostCalls[1]).toEqual({
      method: 'overlay.buttonClick',
      params: { source: 'type', key: 'key-1', pluginId: 'a.two', buttonId: 'edit', info: query, from: { access: 'owner' } },
      timeoutMs: 30_000
    })
    await expect(buttons.click('key-1', 'b.one', 'steal', query)).rejects.toThrow('unknown plugin')
    expect(hostCalls).toHaveLength(2)
    buttons.ended('key-1')
    expect(events).toContainEqual({ event: 'overlay.ended', params: { key: 'key-1' } })
    // A stopping host is asked nothing more.
    api.revoke()
    await expect(buttons.list('key-2', query)).rejects.toThrow(/not available/)
    buttons.ended('key-2')
    expect(events.filter((e) => e.event === 'overlay.ended')).toHaveLength(1)
  })

  it("a type click's notice and error come back checked again: plain, one line, capped; junk is dropped", async () => {
    const answers: unknown[] = [
      { notice: 'Marked unread' },
      { close: true, error: 'Only the owner\ncan switch' },
      { notice: 'z'.repeat(400), error: 7 },
      { notice: '   ', error: ['x'] },
      null
    ]
    const { api } = toolbarHost((c) => (c.method === 'overlay.buttonClick' ? answers.shift() : { buttons: [], partial: false }))
    const buttons = api.overlayButtons
    await expect(buttons.click('key-1', 'a.two', 'edit', query)).resolves.toEqual({ close: false, notice: 'Marked unread' })
    await expect(buttons.click('key-1', 'a.two', 'edit', query)).resolves.toEqual({ close: true, error: 'Only the owner can switch' })
    const long = await buttons.click('key-1', 'a.two', 'edit', query)
    expect(long.notice).toHaveLength(200)
    expect(long).not.toHaveProperty('error')
    await expect(buttons.click('key-1', 'a.two', 'edit', query)).resolves.toEqual({ close: false })
    await expect(buttons.click('key-1', 'a.two', 'edit', query)).resolves.toEqual({ close: false })
  })

  it('a host answer without a list is refused; a plugin ctx ending asks the toolbars again', async () => {
    const refreshed: number[] = []
    deps.refreshOverlayButtons = (windowId) => refreshed.push(windowId)
    const { api } = toolbarHost(() => ({ not: 'a list' }))
    await expect(api.overlayButtons.list('k', query)).rejects.toThrow(/did not answer a list/)
    api.contextDisposed({ pluginId: 'a.one' })
    expect(refreshed).toEqual([WIN_A])
  })

  it('without a host call (an older wiring) clicks and asks are refused, not hung', async () => {
    const api = new HostApi(deps, scopeA(), () => {})
    apis.push(api)
    await expect(api.overlayButtons.list('k', query)).rejects.toThrow(/not available/)
  })

  it("setDiscussPrimary reaches only the opener's overlay, held until it exists; on must be a boolean", async () => {
    deps.setOverlayDiscussPrimary = (windowId, overlayId, on) => overlays.setDiscussPrimary(windowId, overlayId, on)
    const { call } = toolbarHost(() => null)
    void call('overlay.open', { pluginId: 'a.one', spec: { kind: 'url', url: 'https://example.com/', type: { name: 'file', data: {} } }, handle: H }).catch(() => {})
    await expect(call('overlay.discussPrimary', { pluginId: 'a.one', handle: H, on: true })).resolves.toBe(true)
    await vi.waitFor(() => expect(overlays.infos(WIN_A)).toHaveLength(1))
    expect(overlays.infos(WIN_A)[0]!.discuss).toEqual({ primary: true })
    await expect(call('overlay.discussPrimary', { pluginId: 'a.two', handle: H, on: false })).resolves.toBe(false)
    await expect(call('overlay.discussPrimary', { pluginId: 'a.one', handle: H, on: 1 })).rejects.toThrow(/boolean/)
    await expect(call('overlay.discussPrimary', { pluginId: 'a.one', handle: H, on: false })).resolves.toBe(true)
    expect(overlays.infos(WIN_A)[0]!.discuss).toEqual({})
  })

  it("onDiscuss: discussable reaches only the opener's overlay (held until it exists); the ask goes to that handle, 5 s", async () => {
    deps.setOverlayDiscuss = (windowId, overlayId, on) => overlays.setDiscussHandler(windowId, overlayId, on)
    const { call, hostCalls } = toolbarHost((c) => (c.method === 'overlay.discuss' ? { text: 'ctx' } : null))
    const result = call('overlay.open', { pluginId: 'a.one', spec: { kind: 'url', url: 'https://example.com/' }, handle: H })
    // Sent before the overlay exists: held by the handle.
    await expect(call('overlay.discussable', { pluginId: 'a.one', handle: H, on: true })).resolves.toBe(true)
    await vi.waitFor(() => expect(overlays.infos(WIN_A)).toHaveLength(1))
    expect(overlays.infos(WIN_A)[0]!.discuss).toEqual({})
    // Another plugin of the host, a plugin it does not run, a bad flag.
    await expect(call('overlay.discussable', { pluginId: 'a.two', handle: H, on: false })).resolves.toBe(false)
    await expect(call('overlay.discussable', { pluginId: 'b.one', handle: H, on: false })).rejects.toThrow('unknown plugin')
    await expect(call('overlay.discussable', { pluginId: 'a.one', handle: H, on: 'yes' })).rejects.toThrow(/boolean/)
    expect(overlays.infos(WIN_A)[0]!.discuss).toEqual({})
    // This manager has no sessions wired: Send is refused before the opener is asked.
    const answer = await overlays.discuss(WIN_A, overlays.infos(WIN_A)[0]!.id, { kind: 'new' })
    expect(answer.ok).toBe(false)
    await expect(call('overlay.discussable', { pluginId: 'a.one', handle: H, on: false })).resolves.toBe(true)
    expect(overlays.infos(WIN_A)[0]).not.toHaveProperty('discuss')
    overlays.close(WIN_A, overlays.infos(WIN_A)[0]!.id)
    await result
    expect(hostCalls.filter((c) => c.method === 'overlay.discuss')).toEqual([])
  })

  it('the opener channel asks its own host for the Discuss context with the 5 s bound', async () => {
    deps.setOverlayDiscuss = (windowId, overlayId, on) => overlays.setDiscussHandler(windowId, overlayId, on)
    let channel: OverlayChannel | undefined
    deps.openOverlay = (windowId, spec, opener, peerGone, ch, pluginId) => {
      channel = ch
      return overlays.open(windowId, spec, opener, peerGone, ch, pluginId)
    }
    const { call, hostCalls } = toolbarHost((c) => (c.method === 'overlay.discuss' ? { text: 'ctx' } : null))
    void call('overlay.open', { pluginId: 'a.one', spec: { kind: 'url', url: 'https://example.com/' }, handle: H })
    await vi.waitFor(() => expect(channel).toBeDefined())
    await expect(channel!.onDiscuss!()).resolves.toEqual({ text: 'ctx' })
    expect(hostCalls).toEqual([{ method: 'overlay.discuss', params: { pluginId: 'a.one', handle: H, from: { access: 'owner' } }, timeoutMs: 5_000 }])
  })
})

// docs/design-overlay-views.md §3, §5: a perView plugin's copies, and `from` (who acted) on everything the opener hears.
describe('overlay copies and who acted', () => {
  const H = '2f6c2c4e-1111-4222-8333-944455556666'
  const H2 = '3f6c2c4e-1111-4222-8333-944455556666'
  const D = 'desktop:1'
  /** The guest store as main reads it: web:3 and web:4 the owner's browsers, web:7 a write guest, web:8 a guest of another project. */
  const revoked = new Set<string>()
  const access = (viewId: string): GuestAccess => {
    if (revoked.has(viewId)) return { kind: 'revoked' }
    if (viewId === 'web:3' || viewId === 'web:4' || viewId === 'web:5') return { kind: 'owner' }
    if (viewId === 'web:7') return { kind: 'guest', id: 'g7', name: 'Ann', role: 'write', projectId: A, scope: { kind: 'all' } as never }
    if (viewId === 'web:8') return { kind: 'guest', id: 'g8', name: 'Bo', role: 'read', projectId: B, scope: { kind: 'all' } as never }
    return { kind: 'revoked' }
  }
  const managers: OverlayManager[] = []
  beforeEach(() => {
    revoked.clear()
    // a.two opens the same page, as a plugin without perView.
    writeFileSync(join(pluginTwo, 'page.html'), '<p>from a.two</p>')
  })
  afterEach(() => {
    for (const m of managers.splice(0)) m.disposeAll()
  })

  const scopePv = (): HostScope => ({
    ...scopeA(),
    plugins: [
      { id: 'a.one', dir: pluginOne, panels: ['board'], overlaysPerView: true },
      { id: 'a.two', dir: pluginTwo, panels: ['inbox'] }
    ]
  })

  function pvHost(opts: { viewAccess?: boolean } = {}) {
    const hostCalls: Array<{ method: string; params: Record<string, unknown> }> = []
    const events: { event: string; params: unknown }[] = []
    const toView: Array<{ viewId: string; channel: string; payload: unknown }> = []
    const view: UrlView = { setBounds: () => {}, setVisible: () => {}, focus: () => {}, destroy: () => {} }
    const m = new OverlayManager({
      // The guests' views are not the owner's (their copies would need mayConnectCopy, Task 5).
      ownerView: (viewId) => viewId !== 'web:7' && viewId !== 'web:8',
      backend: overlayBackend,
      views: { create: () => view, focusWindow: () => {} },
      isWindowOpen: (id) => id === WIN_A,
      env: () => ({ PATH: '/usr/bin' }),
      emit: () => {},
      emitToView: (viewId, channel, payload) => {
        toView.push({ viewId, channel, payload })
        return true
      },
      isViewLive: (viewId, windowId) => windowId === WIN_A && viewId.startsWith('web:'),
      commandForChord: () => undefined,
      log: () => {}
    })
    managers.push(m)
    let channel: OverlayChannel | undefined
    deps.openOverlay = (windowId, spec, opener, peerGone, ch, pluginId, origin, options) => {
      if (pluginId === 'a.one') channel = ch
      return m.open(windowId, spec, opener, peerGone, ch, pluginId, origin, undefined, options)
    }
    deps.postOverlay = (windowId, overlayId, text, options) => m.post(windowId, overlayId, text, options)
    deps.hideOverlayCopy = (windowId, overlayId, copy) => m.hideCopy(windowId, overlayId, copy)
    deps.closeOverlay = (windowId, overlayId) => m.close(windowId, overlayId)
    deps.setOverlayButtons = (windowId, overlayId, buttons) => m.setButtons(windowId, overlayId, buttons)
    if (opts.viewAccess !== false) deps.viewAccess = access
    const api = new HostApi(
      deps,
      scopePv(),
      (event, params) => events.push({ event, params }),
      async (method, params) => {
        hostCalls.push({ method, params: params as Record<string, unknown> })
        return method === 'overlay.discuss' ? { text: 'ctx' } : null
      }
    )
    apis.push(api)
    const call = (method: string, params?: unknown): Promise<unknown> => Promise.resolve().then(() => api.handlers[method]!(params))
    const open = async (pluginId = 'a.one', handle = H): Promise<string> => {
      const before = m.infos(WIN_A).length
      void call('overlay.open', { pluginId, spec: { kind: 'html', file: 'page.html', buttons: [{ id: 'star', label: 'Star' }] }, handle }).catch(() => {})
      await vi.waitFor(() => expect(m.infos(WIN_A)).toHaveLength(before + 1))
      return m.infos(WIN_A).at(-1)!.id
    }
    const connect = (id: string, viewId: string): string => {
      const r = m.connectReady(WIN_A, id, viewId)
      if (!('copy' in r)) throw new Error(`refused: ${r.refused}`)
      return r.copy
    }
    const of = (event: string) => events.filter((e) => e.event === event).map((e) => e.params)
    return { m, api, call, hostCalls, events, toView, open, connect, of, channel: () => channel! }
  }

  it("the opener manifest's perView reaches the manager; another plugin of the host keeps one holder", async () => {
    const { m, open } = pvHost()
    await open('a.one', H)
    await open('a.two', H2)
    expect(m.infos(WIN_A).map((i) => i.perView === true)).toEqual([true, false])
  })

  it("an owner browser's copy, message, button and Discuss carry its view and the owner's access, not the desktop's", async () => {
    const { m, open, connect, of, hostCalls, channel } = pvHost()
    const id = await open()
    const desk = connect(id, D)
    const web = connect(id, 'web:3')
    expect(of('overlay.connect')).toEqual([
      { pluginId: 'a.one', handle: H, copy: desk, from: { access: 'owner' } },
      { pluginId: 'a.one', handle: H, copy: web, view: 'web:3', from: { view: 'web:3', access: 'owner' } }
    ])
    expect(m.copyMessage(WIN_A, id, 'web:3', web, '{"n":1}')).toBe(true)
    expect(of('overlay.message')).toEqual([
      { pluginId: 'a.one', handle: H, message: { n: 1 }, view: 'web:3', copy: web, from: { view: 'web:3', access: 'owner' } }
    ])
    expect(m.buttonClick(WIN_A, id, { source: 'opener', buttonId: 'star' }, 'web:3')).toBe(true)
    await vi.waitFor(() => expect(hostCalls).toHaveLength(1))
    expect(hostCalls[0]).toEqual({
      method: 'overlay.buttonClick',
      params: { source: 'opener', pluginId: 'a.one', handle: H, buttonId: 'star', view: 'web:3', from: { view: 'web:3', access: 'owner' } }
    })
    await expect(channel().onDiscuss!('web:3')).resolves.toEqual({ text: 'ctx' })
    expect(hostCalls[1]).toEqual({ method: 'overlay.discuss', params: { pluginId: 'a.one', handle: H, view: 'web:3', from: { view: 'web:3', access: 'owner' } } })
  })

  it("a guest's click, type button and Discuss carry its role and invite name; a revoked, foreign or unknown view is refused", async () => {
    const { m, api, open, of, hostCalls, channel } = pvHost()
    const id = await open()
    expect(m.buttonClick(WIN_A, id, { source: 'opener', buttonId: 'star' }, 'web:7')).toBe(true)
    await vi.waitFor(() => expect(hostCalls).toHaveLength(1))
    const ann = { view: 'web:7', access: 'write', person: 'Ann' }
    expect(hostCalls[0]!.params.from).toEqual(ann)
    const query = { type: { name: 'file', data: { path: 'a.ts' } }, title: 'a.ts', opener: 'a.one' }
    await expect(api.overlayButtons.click('k', 'a.two', 'edit', query, 'web:7')).resolves.toEqual({ close: false })
    expect(hostCalls[1]!.params).toMatchObject({ source: 'type', view: 'web:7', from: ann })
    await channel().onDiscuss!('web:7')
    expect(hostCalls[2]!.params).toEqual({ pluginId: 'a.one', handle: H, view: 'web:7', from: ann })
    // Revoked (a kicked guest, a view that left), a guest of another project, a view main never minted.
    for (const view of ['web:9', 'web:8']) {
      await expect(channel().onButton!('star', view)).rejects.toThrow(/view is gone/)
      await expect(channel().onDiscuss!(view)).rejects.toThrow(/gone/)
      await expect(api.overlayButtons.click('k', 'a.two', 'edit', query, view)).rejects.toThrow(/view is gone/)
      channel().onMessage({ x: 1 }, view)
    }
    revoked.add('web:7')
    await expect(channel().onButton!('star', 'web:7')).rejects.toThrow(/view is gone/)
    expect(hostCalls).toHaveLength(3)
    expect(of('overlay.message')).toEqual([])
  })

  it('without a guest lookup wired, a remote view is never read as the owner (fail closed); the desktop still is', async () => {
    const { open, of, hostCalls, channel } = pvHost({ viewAccess: false })
    await open()
    await expect(channel().onButton!('star', 'web:3')).rejects.toThrow(/view is gone/)
    channel().onMessage({ x: 1 }, 'web:3')
    expect(of('overlay.message')).toEqual([])
    await channel().onButton!('star')
    expect(hostCalls).toEqual([{ method: 'overlay.buttonClick', params: { source: 'opener', pluginId: 'a.one', handle: H, buttonId: 'star', from: { access: 'owner' } } }])
  })

  it('post: to every joined copy or one copy; a gone copy is dropped; a copy is refused on a non-perView overlay', async () => {
    const { open, connect, call, toView, of } = pvHost()
    // Before the overlay exists no copy can: a post naming one is dropped, not queued.
    void call('overlay.open', { pluginId: 'a.one', spec: { kind: 'html', file: 'page.html' }, handle: H }).catch(() => {})
    await expect(call('overlay.post', { pluginId: 'a.one', handle: H, message: 'early', copy: 'c'.repeat(32) })).resolves.toBe(false)
    await vi.waitFor(() => expect(managers[0]!.infos(WIN_A)).toHaveLength(1))
    const id = await open('a.one', H2)
    const a = connect(id, 'web:3')
    const b = connect(id, 'web:4')
    const messages = () =>
      toView.filter((e) => e.channel === 'overlays.message').map((e) => [e.viewId, (e.payload as { message: string }).message])
    await expect(call('overlay.post', { pluginId: 'a.one', handle: H2, message: 'init a', copy: a })).resolves.toBe(true)
    await expect(call('overlay.post', { pluginId: 'a.one', handle: H2, message: 'all' })).resolves.toBe(true)
    expect(messages()).toEqual([
      ['web:3', '"init a"'],
      ['web:3', '"all"']
    ])
    await expect(call('overlay.post', { pluginId: 'a.one', handle: H2, message: 'init b', copy: b })).resolves.toBe(true)
    // b's view leaves: its copy goes, and a post to it is dropped (false), nothing sent.
    managers[0]!.viewGone('web:4')
    await expect(call('overlay.post', { pluginId: 'a.one', handle: H2, message: 'lost', copy: b })).resolves.toBe(false)
    expect(messages()).toEqual([
      ['web:3', '"init a"'],
      ['web:3', '"all"'],
      ['web:4', '"init b"']
    ])
    expect(of('overlay.disconnect')).toEqual([{ pluginId: 'a.one', handle: H2, copy: b, view: 'web:4', from: { view: 'web:4', access: 'owner' } }])
    await expect(call('overlay.post', { pluginId: 'a.one', handle: H2, message: 'x', copy: 5 })).rejects.toThrow(/copy must be a string/)
    await open('a.two', H)
    await expect(call('overlay.post', { pluginId: 'a.two', handle: H, message: 'x', copy: a })).rejects.toThrow(/only for an overlay shown in every view/)
    await expect(call('overlay.post', { pluginId: 'a.two', handle: H, message: 'held' })).resolves.toBe(true)
  })

  it("hide reaches only that copy's view and releases it; the plugin hears the disconnect", async () => {
    const { m, open, connect, call, toView, of } = pvHost()
    const id = await open()
    const a = connect(id, 'web:3')
    const b = connect(id, 'web:4')
    await expect(call('overlay.hide', { pluginId: 'a.one', handle: H, copy: a })).resolves.toBe(true)
    expect(toView.filter((e) => e.channel === 'overlays.hide')).toEqual([{ viewId: 'web:3', channel: 'overlays.hide', payload: { overlayId: id, copy: a } }])
    expect(of('overlay.disconnect')).toEqual([{ pluginId: 'a.one', handle: H, copy: a, view: 'web:3', from: { view: 'web:3', access: 'owner' } }])
    expect(m.copies(WIN_A, id).map((c) => c.copy)).toEqual([b])
    await expect(call('overlay.hide', { pluginId: 'a.one', handle: H, copy: a })).resolves.toBe(false)
    await expect(call('overlay.hide', { pluginId: 'a.one', handle: H })).rejects.toThrow(/copy must be a string/)
    await expect(call('overlay.hide', { pluginId: 'a.two', handle: H, copy: b })).resolves.toBe(false)
    await open('a.two', H2)
    await expect(call('overlay.hide', { pluginId: 'a.two', handle: H2, copy: b })).rejects.toThrow(/overlays.perView/)
    expect(toView.filter((e) => e.channel === 'overlays.hide')).toHaveLength(1)
  })

  it("a disconnect carries its connect's from even once the view is revoked; a copy never announced is never disconnected", async () => {
    const { m, open, connect, of } = pvHost()
    const id = await open()
    const a = connect(id, 'web:3')
    revoked.add('web:3')
    m.viewGone('web:3')
    // web:5 is an owner's view to the manager, but the guest store no longer knows it: never announced.
    revoked.add('web:5')
    connect(id, 'web:5')
    m.viewGone('web:5')
    expect(of('overlay.connect').map((p) => (p as { copy: string }).copy)).toEqual([a])
    expect(of('overlay.disconnect')).toEqual([{ pluginId: 'a.one', handle: H, copy: a, view: 'web:3', from: { view: 'web:3', access: 'owner' } }])
  })

  it("task 05: the channel's onAsk asks the host with the copy and who asked", async () => {
    const { open, connect, hostCalls, channel } = pvHost()
    const id = await open()
    const web = connect(id, 'web:3')
    await expect(channel().onAsk!('web:3', web)).resolves.toBeNull()
    expect(hostCalls.at(-1)).toEqual({
      method: 'overlay.ask',
      params: { pluginId: 'a.one', handle: H, view: 'web:3', copy: web, from: { view: 'web:3', access: 'owner' } }
    })
    // A view the guest store no longer knows asks nothing.
    revoked.add('web:3')
    await expect(channel().onAsk!('web:3', web)).rejects.toThrow(/gone/)
    expect(hostCalls.filter((c) => c.method === 'overlay.ask')).toHaveLength(1)
  })

  it("ccPanel.post throws on $cc; handle.post and host-api's overlay post refuse it", async () => {
    // host-api's side (the page's in panel-core.test.ts, the host's handle.post in ctx-ui.test.ts).
    const { m, call, open } = pvHost()
    const id = await open()
    const posted: string[] = []
    deps.postOverlay = (_w, _id, text) => {
      posted.push(text)
      return true
    }
    await expect(call('overlay.post', { pluginId: 'a.one', handle: H, message: { $cc: 1, ev: 'notes', seq: 99, data: {} } })).rejects.toThrow(/\$cc/)
    await expect(call('overlay.post', { pluginId: 'a.one', handle: H, message: { $cc: 1 }, copy: 'c1' })).rejects.toThrow(/\$cc/)
    expect(posted).toEqual([])
    await call('overlay.post', { pluginId: 'a.one', handle: H, message: { inner: { $cc: 1 } } })
    expect(posted).toEqual(['{"inner":{"$cc":1}}'])
    expect(m.infos(WIN_A).map((i) => i.id)).toEqual([id])
  })

  it('task 05: overlay.announce goes to the window\'s host with main\'s record; refused without the dep, past 5 a minute or checks; the end unannounces', async () => {
    const { m, call, open, of } = pvHost()
    const id = await open()
    const ann = (extra: Record<string, unknown> = {}): Promise<unknown> =>
      call('overlay.announce', { pluginId: 'a.one', handle: H, kind: 'mail.issues', refs: ['P-1'], ...extra })
    await expect(ann()).rejects.toThrow(/not available/)
    const asked: Array<[number, string]> = []
    deps.announceOverlay = (windowId, overlayId) => {
      asked.push([windowId, overlayId])
      return overlayId === id ? { title: 'Re: P-1', type: { name: 'gmail.thread', data: { id: 't1' } } } : undefined
    }
    await expect(ann({ kind: 'Bad' })).rejects.toThrow(/kind/)
    await expect(ann({ refs: Array.from({ length: 21 }, () => 'P') })).rejects.toThrow(/20/)
    await expect(ann({ refs: ['x'.repeat(201)] })).rejects.toThrow(/200/)
    // Another plugin of the host, which did not open the overlay, names nothing with this handle.
    await expect(call('overlay.announce', { pluginId: 'a.two', handle: H, kind: 'mail', refs: [] })).resolves.toBe(false)
    await expect(ann()).resolves.toBe(true)
    expect(asked).toEqual([[WIN_A, id]])
    expect(of('overlay.announced')).toEqual([
      { overlay: { id, opener: 'a.one', title: 'Re: P-1', type: { name: 'gmail.thread', data: { id: 't1' } } }, kind: 'mail.issues', refs: ['P-1'] }
    ])
    for (let i = 0; i < 4; i++) await ann()
    await expect(ann()).rejects.toThrow(/5 a minute/)
    m.close(WIN_A, id)
    await vi.waitFor(() => expect(of('overlay.unannounced')).toEqual([{ id }]))
  })

  it('task 05: overlay.part is refused without a handle, for a non-perView plugin, with via and without the dep', async () => {
    const { call, open } = pvHost()
    const id = await open()
    const part = (extra: Record<string, unknown> = {}): Promise<unknown> =>
      call('overlay.part', { pluginId: 'a.one', overlayId: id, spec: { kind: 'html', file: 'page.html' }, handle: H2, ...extra })
    await expect(part()).rejects.toThrow(/not available/)
    await expect(part({ handle: undefined })).rejects.toThrow(/needs a handle/)
    await expect(part({ overlayId: '' })).rejects.toThrow(/overlay id/)
    await expect(part({ via: ['a.two'] })).rejects.toThrow(/no via/)
    await expect(part({ spec: { kind: 'url', url: 'https://example.com/' } })).rejects.toThrow(/html/)
    await expect(part({ pluginId: 'a.two' })).rejects.toThrow(/perView/)
    const attached: unknown[] = []
    let signal: AbortSignal | undefined
    deps.attachPart = (windowId, parentId, pluginId, spec, _channel, options, peerGone) => {
      attached.push([windowId, parentId, pluginId, spec, options])
      signal = peerGone
      return Promise.reject(new Error('overlay.part: not announced'))
    }
    await expect(part()).rejects.toThrow('not announced')
    // host-api's word on the plugin (one this host runs, perView) and the plugin copy's signal (a dispose ends its parts).
    expect(attached).toEqual([[WIN_A, id, 'a.one', expect.objectContaining({ kind: 'html', src: 'cc-plugin://a.one/page.html' }), { perView: true, inHost: true }]])
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(signal?.aborted).toBe(false)
  })

  it('ctx.notes reaches only its own plugin\'s namespace', async () => {
    const got: unknown[] = []
    let listener: ((c: { projectId: string; pluginId: string; key: string; seq: number }) => void) | undefined
    const answer = { seq: 1 }
    deps.notes = {
      list: (...a: unknown[]) => (got.push(['list', ...a]), { global: '', notes: [], rev: 0, seq: 1 }),
      add: (...a: unknown[]) => (got.push(['add', ...a]), answer),
      change: (...a: unknown[]) => (got.push(['change', ...a]), answer),
      remove: (...a: unknown[]) => (got.push(['remove', ...a]), answer),
      setGlobal: (...a: unknown[]) => (got.push(['setGlobal', ...a]), answer),
      onChange: (l: typeof listener) => {
        listener = l
        return () => {
          listener = undefined
        }
      }
    } as unknown as NonNullable<HostApiDeps['notes']>
    const { api, call, of } = pvHost()
    await call('notes.list', { pluginId: 'a.one', key: 'jira:P-1' })
    await call('notes.add', { pluginId: 'a.one', key: 'jira:P-1', quote: 'q', text: 't', anchor: { line: 2 }, author: { person: 'Mallory' } })
    await call('notes.change', { pluginId: 'a.two', key: 'k', id: 'n1', text: 'u' })
    await call('notes.remove', { pluginId: 'a.one', key: 'k', id: 'n1' })
    await call('notes.setGlobal', { pluginId: 'a.one', key: 'k', text: 'g' })
    // The project is the host's scope, the plugin one it runs, the author main's: nothing from the payload.
    expect(got).toEqual([
      ['list', A, 'a.one', 'jira:P-1'],
      ['add', A, 'a.one', 'jira:P-1', { quote: 'q', anchor: { line: 2 }, text: 't' }, { plugin: true }],
      ['change', A, 'a.two', 'k', 'n1', 'u'],
      ['remove', A, 'a.one', 'k', 'n1'],
      ['setGlobal', A, 'a.one', 'k', 'g']
    ])
    // Fail closed: a plugin this host does not run, no plugin, a bad key, a value past its cap.
    await expect(call('notes.list', { pluginId: 'a.three', key: 'k' })).rejects.toThrow()
    await expect(call('notes.list', { key: 'k' })).rejects.toThrow()
    await expect(call('notes.list', { pluginId: 'a.one', key: 'has space' })).rejects.toThrow(/key/)
    await expect(call('notes.add', { pluginId: 'a.one', key: 'k', quote: 'q', text: 'x'.repeat(4001) })).rejects.toThrow(/exceeds/)
    await expect(call('notes.add', { pluginId: 'a.one', key: 'k', quote: 'q', text: 't', anchor: 'a'.repeat(2048) })).rejects.toThrow(/anchor/)
    expect(got).toHaveLength(5)
    // The service's change reaches this host for this project's keys of its own plugins only.
    listener!({ projectId: A, pluginId: 'a.one', key: 'jira:P-1', seq: 2 })
    listener!({ projectId: B, pluginId: 'a.one', key: 'jira:P-1', seq: 3 })
    listener!({ projectId: A, pluginId: 'a.three', key: 'k', seq: 4 })
    expect(of('notes.changed')).toEqual([{ pluginId: 'a.one', key: 'jira:P-1' }])
    // Revoked: unsubscribed, and every call refused.
    api.revoke()
    expect(listener).toBeUndefined()
  })

  it('ctx.notes without the service is refused', async () => {
    const { call } = pvHost()
    await expect(call('notes.list', { pluginId: 'a.one', key: 'k' })).rejects.toThrow(/not available/)
  })
})

// design-next §4.1: scope 'all' with the manifest's declaration, focus any window's tab, close and
// openFile only this window's, each with its own budget per plugin.
describe('sessions scope all, focus, close, openFile', () => {
  const declared = (): HostScope => ({
    ...scopeA(),
    plugins: [
      { id: 'a.one', dir: pluginOne, panels: ['board'], sessionsAll: true },
      { id: 'a.two', dir: pluginTwo, panels: ['inbox'] }
    ]
  })

  it('refuses scope all without the declaration, and answers summaries with it', async () => {
    deps.summaries = (projectId) => registry.summariesFor(projectId)
    const mine = tabs.create(A, { kind: 'claude' })
    const theirs = tabs.create(B, { kind: 'claude' })
    registry.applyHook(theirs.id, 'UserPromptSubmit', { prompt: 'their private prompt' })
    registry.setGist(theirs.id, 'their gist')
    // The flag's colour travels to other windows, its note (the person's words) never.
    tabs.setFlag(B, theirs.id, { color: 'green', note: 'their private note' })
    const plain = hostA()
    await expect(plain('sessions.list', { pluginId: 'a.one', scope: 'all' })).rejects.toThrow(
      `needs "access": { "sessions": "all-windows" } in a.one's plugin.json`
    )
    const host = hostFor(declared())
    await expect(host('sessions.list', { pluginId: 'a.two', scope: 'all' })).rejects.toThrow('needs "access"')
    await expect(host('sessions.list', { pluginId: 'a.one', scope: 'everything' })).rejects.toThrow('scope must be')
    await expect(host('sessions.list', { pluginId: 'nobody', scope: 'all' })).rejects.toThrow('unknown plugin')
    const all = (await host('sessions.list', { pluginId: 'a.one', scope: 'all' })) as Record<string, unknown>[]
    expect(all).toEqual([
      { tabId: mine.id, own: true, project: { name: 'p' }, status: 'starting' },
      { tabId: theirs.id, own: false, project: { name: 'p' }, status: 'working', flag: { color: 'green' } }
    ])
    expect(JSON.stringify(all)).not.toMatch(/private|gist|cwd|files|notes|note/)
    // Scope window (or none) is the call as it always was, for any plugin.
    await expect(host('sessions.list', { pluginId: 'a.two', scope: 'window' })).resolves.toHaveLength(1)
    await expect(host('sessions.list', {})).resolves.toHaveLength(1)
  })

  it('a reload that drops the declaration stops sessions.all and refuses scope all; one that adds it grants it', async () => {
    vi.useFakeTimers()
    deps.summaries = (projectId) => registry.summariesFor(projectId)
    const events: { event: string; params: unknown }[] = []
    const host = hostFor(declared(), events)
    const mine = { id: 'a.one', dir: pluginOne, panels: ['board'] }
    await expect(host('sessions.list', { pluginId: 'a.one', scope: 'all' })).resolves.toBeDefined()
    // The new manifest has no `access`: main must forget the old copy's grant.
    apis.at(-1)!.updatePlugin(mine)
    await expect(host('sessions.list', { pluginId: 'a.one', scope: 'all' })).rejects.toThrow('needs "access"')
    tabs.create(B, { kind: 'claude' })
    vi.advanceTimersByTime(SESSIONS_EVENT_INTERVAL_MS)
    expect(events.filter((e) => e.event === 'sessions.all')).toEqual([])
    // Another plugin of the host gets it by a reload that adds the declaration.
    apis.at(-1)!.updatePlugin({ id: 'a.two', dir: pluginTwo, panels: ['inbox'], sessionsAll: true })
    await expect(host('sessions.list', { pluginId: 'a.two', scope: 'all' })).resolves.toBeDefined()
    tabs.create(B, { kind: 'claude' })
    vi.advanceTimersByTime(SESSIONS_EVENT_INTERVAL_MS)
    expect(events.some((e) => e.event === 'sessions.all')).toBe(true)
  })

  it('sends sessions.all on any window’s change only to a host running a declaring plugin', async () => {
    vi.useFakeTimers()
    deps.summaries = (projectId) => registry.summariesFor(projectId)
    const withDecl: { event: string; params: unknown }[] = []
    const without: { event: string; params: unknown }[] = []
    hostFor(declared(), withDecl)
    hostA(without)
    const theirs = tabs.create(B, { kind: 'claude' })
    vi.advanceTimersByTime(SESSIONS_EVENT_INTERVAL_MS)
    expect(withDecl.map((e) => e.event)).toEqual(['sessions.all'])
    expect(withDecl[0]!.params).toEqual({ sessions: [{ tabId: theirs.id, own: false, project: { name: 'p' }, status: 'starting' }] })
    // The other host hears nothing of project B at all.
    expect(without).toEqual([])
  })

  it('focus reaches a tab of any window, false for no Claude tab, at most 10 in 10 s', async () => {
    const focused: string[] = []
    deps.focusTab = (tabId) => {
      focused.push(tabId)
      return true
    }
    const theirs = tabs.create(B, { kind: 'claude' })
    const shell = tabs.create(A, { kind: 'shell' })
    const host = hostA()
    await expect(host('sessions.focus', { pluginId: 'a.one', tabId: theirs.id })).resolves.toBe(true)
    expect(focused).toEqual([theirs.id])
    // A shell tab or an unknown id is no Claude tab: false, nothing moved, nothing spent.
    for (let i = 0; i < 20; i++) {
      await expect(host('sessions.focus', { pluginId: 'a.one', tabId: shell.id })).resolves.toBe(false)
      await expect(host('sessions.focus', { pluginId: 'a.one', tabId: 'nope' })).resolves.toBe(false)
    }
    expect(focused).toEqual([theirs.id])
    for (let i = 1; i < MAX_FOCUSES_PER_WINDOW; i++) await host('sessions.focus', { pluginId: 'a.one', tabId: theirs.id })
    await expect(host('sessions.focus', { pluginId: 'a.one', tabId: theirs.id })).rejects.toThrow(
      `more than ${MAX_FOCUSES_PER_WINDOW} focuses in ${FOCUS_WINDOW_MS / 1000} s`
    )
    // Per plugin.
    await expect(host('sessions.focus', { pluginId: 'a.two', tabId: theirs.id })).resolves.toBe(true)
    await expect(host('sessions.focus', { pluginId: 'a.one', tabId: 5 })).rejects.toThrow('tabId must be a string')
  })

  it("close goes to the host's own window for its own tabs only, relays closed, at most 10 a minute", async () => {
    const asked: unknown[][] = []
    let answer = true
    deps.closeTab = async (windowId, projectId, tabId) => {
      asked.push([windowId, projectId, tabId])
      return answer
    }
    const mine = tabs.create(A, { kind: 'claude' })
    const theirs = tabs.create(B, { kind: 'claude' })
    const host = hostA()
    await expect(host('sessions.close', { pluginId: 'a.one', tabId: theirs.id })).rejects.toThrow('sessions.close: unknown tab')
    await expect(host('sessions.close', { pluginId: 'a.one', tabId: 'nope' })).rejects.toThrow('unknown tab')
    expect(asked).toEqual([])
    await expect(host('sessions.close', { pluginId: 'a.one', tabId: mine.id })).resolves.toEqual({ closed: true })
    answer = false
    await expect(host('sessions.close', { pluginId: 'a.one', tabId: mine.id })).resolves.toEqual({ closed: false })
    expect(asked).toEqual([
      [WIN_A, A, mine.id],
      [WIN_A, A, mine.id]
    ])
    for (let i = 2; i < MAX_CLOSES_PER_WINDOW; i++) await host('sessions.close', { pluginId: 'a.one', tabId: mine.id })
    await expect(host('sessions.close', { pluginId: 'a.one', tabId: mine.id })).rejects.toThrow(
      `more than ${MAX_CLOSES_PER_WINDOW} closes in ${CLOSE_WINDOW_MS / 1000} s`
    )
  })

  it('rename: own tabs only, the name checked, shown in list, null clears, at most 30 a minute', async () => {
    deps.renameTab = (projectId, tabId, name) => tabs.rename(projectId, tabId, name)
    const mine = tabs.create(A, { kind: 'claude' })
    const theirs = tabs.create(B, { kind: 'claude' })
    const host = hostA()
    const nameOf = async (): Promise<string | undefined> =>
      ((await host('sessions.list', {})) as Array<{ tabId: string; name?: string }>).find((s) => s.tabId === mine.id)?.name
    await expect(host('sessions.rename', { pluginId: 'a.one', tabId: theirs.id, name: 'x' })).rejects.toThrow('sessions.rename: unknown tab')
    await expect(host('sessions.rename', { pluginId: 'a.one', tabId: 'nope', name: 'x' })).rejects.toThrow('unknown tab')
    for (const bad of ['', '   ', 'a'.repeat(61), 'tab\u001b[31m', 'a\nb', 5]) {
      await expect(host('sessions.rename', { pluginId: 'a.one', tabId: mine.id, name: bad })).rejects.toThrow('sessions.rename:')
    }
    expect(await nameOf()).toBeUndefined()
    await host('sessions.rename', { pluginId: 'a.one', tabId: mine.id, name: '  Release prep  ' })
    expect(await nameOf()).toBe('Release prep')
    await host('sessions.rename', { pluginId: 'a.one', tabId: mine.id, name: 'a'.repeat(60) })
    await host('sessions.rename', { pluginId: 'a.one', tabId: mine.id, name: null })
    expect(await nameOf()).toBeUndefined()
    // The refusals above spent nothing: 3 renames so far.
    for (let i = 3; i < MAX_RENAMES_PER_WINDOW; i++) await host('sessions.rename', { pluginId: 'a.one', tabId: mine.id, name: `n${i}` })
    await expect(host('sessions.rename', { pluginId: 'a.one', tabId: mine.id, name: 'more' })).rejects.toThrow(
      `more than ${MAX_RENAMES_PER_WINDOW} renames in ${RENAME_WINDOW_MS / 1000} s`
    )
    // Per plugin.
    await expect(host('sessions.rename', { pluginId: 'a.two', tabId: mine.id, name: 'ok' })).resolves.toBeNull()
  })

  it('openFile: own tabs only, an unrecorded file refused without spending, at most 20 in 10 s', async () => {
    const opened: unknown[][] = []
    deps.openSessionFile = async (caller, tabId, file) => {
      opened.push([caller, tabId, file])
      return registry.get(tabId)?.files.includes(file) === true
    }
    const mine = tabs.create(A, { kind: 'claude' })
    registry.applyHook(mine.id, 'PostToolUse', { tool_name: 'Edit', tool_input: { file_path: join(projA, 'a.ts') } })
    const theirs = tabs.create(B, { kind: 'claude' })
    registry.applyHook(theirs.id, 'PostToolUse', { tool_name: 'Edit', tool_input: { file_path: join(projB, 'b.ts') } })
    const host = hostA()
    await expect(host('sessions.openFile', { pluginId: 'a.one', tabId: theirs.id, path: join(projB, 'b.ts') })).rejects.toThrow(
      'sessions.openFile: unknown tab'
    )
    expect(opened).toEqual([])
    for (let i = 0; i < MAX_SESSION_FILES_PER_WINDOW + 5; i++) {
      await expect(host('sessions.openFile', { pluginId: 'a.one', tabId: mine.id, path: '/etc/passwd' })).rejects.toThrow(
        'not a file of that tab'
      )
    }
    await expect(host('sessions.openFile', { pluginId: 'a.one', tabId: mine.id, path: '' })).rejects.toThrow('non-empty string')
    for (let i = 0; i < MAX_SESSION_FILES_PER_WINDOW; i++) {
      await expect(host('sessions.openFile', { pluginId: 'a.one', tabId: mine.id, path: join(projA, 'a.ts') })).resolves.toBeNull()
    }
    expect(opened.at(-1)).toEqual([{ windowId: WIN_A, projectId: A }, mine.id, join(projA, 'a.ts')])
    await expect(host('sessions.openFile', { pluginId: 'a.one', tabId: mine.id, path: join(projA, 'a.ts') })).rejects.toThrow(
      `more than ${MAX_SESSION_FILES_PER_WINDOW} files in ${SESSION_FILE_WINDOW_MS / 1000} s`
    )
  })

  it('refuses all four once the host is revoked', async () => {
    deps.summaries = (projectId) => registry.summariesFor(projectId)
    deps.focusTab = () => true
    deps.closeTab = async () => true
    deps.openSessionFile = async () => true
    const mine = tabs.create(A, { kind: 'claude' })
    const api = new HostApi(deps, declared(), () => {})
    apis.push(api)
    api.revoke()
    const h = api.handlers
    const call = (m: string, p: unknown): Promise<unknown> => Promise.resolve().then(() => h[m]!(p))
    await expect(call('sessions.list', { pluginId: 'a.one', scope: 'all' })).rejects.toThrow('stopping')
    await expect(call('sessions.focus', { pluginId: 'a.one', tabId: mine.id })).rejects.toThrow('stopping')
    await expect(call('sessions.close', { pluginId: 'a.one', tabId: mine.id })).rejects.toThrow('stopping')
    await expect(call('sessions.openFile', { pluginId: 'a.one', tabId: mine.id, path: 'x' })).rejects.toThrow('stopping')
  })
})

describe('the origin view (design-web.md §5.3 "Where an action came from")', () => {
  /** HostApi's handlers called as the RPC endpoint does, with the request's meta. */
  function hostWithMeta(): (method: string, params: unknown, meta: RpcMeta) => Promise<unknown> {
    const api = new HostApi(deps, scopeA(), () => {})
    apis.push(api)
    const handlers = api.handlers
    return (method, params, meta) => Promise.resolve().then(() => handlers[method]!(params, meta))
  }

  /** web:1 is a view of host A's window, web:2 of another window; anything else main does not know. */
  const viewWindows: Record<string, number> = { 'web:1': WIN_A, 'web:2': WIN_A + 100 }

  it("focus and panels.show act in a view of the host's own window, and ignore any other view", async () => {
    const focused: unknown[][] = []
    const shown: unknown[][] = []
    deps.focusTab = (...args) => {
      focused.push(args)
      return true
    }
    deps.showPanel = (...args) => {
      shown.push(args)
      return true
    }
    deps.viewWindow = (viewId) => viewWindows[viewId]
    const tab = tabs.create(A, { kind: 'claude' })
    const host = hostWithMeta()
    await host('sessions.focus', { pluginId: 'a.one', tabId: tab.id }, { view: 'web:1' })
    await host('panels.show', { pluginId: 'a.one', panelId: 'board' }, { view: 'web:1' })
    // Another window's view, one main never had (or that closed), and no view: as without a view.
    for (const meta of [{ view: 'web:2' }, { view: 'web:99' }, {}]) {
      await host('sessions.focus', { pluginId: 'a.one', tabId: tab.id }, meta)
      await host('panels.show', { pluginId: 'a.one', panelId: 'board' }, meta)
    }
    expect(focused).toEqual([[tab.id, 'web:1'], [tab.id], [tab.id], [tab.id]])
    expect(shown).toEqual([[A, 'a.one/board', 'web:1'], [A, 'a.one/board'], [A, 'a.one/board'], [A, 'a.one/board']])
  })

  it("files.open and sessions.openFile hand the route a view of the host's own window, and no other", async () => {
    const files: unknown[] = []
    const sessionFiles: unknown[] = []
    deps.openFile = async (_caller, _path, _tabId, view) => {
      files.push(view)
      return 'plugin'
    }
    deps.openSessionFile = async (_caller, _tabId, _file, view) => {
      sessionFiles.push(view)
      return true
    }
    deps.viewWindow = (viewId) => viewWindows[viewId]
    const tab = tabs.create(A, { kind: 'claude' })
    const host = hostWithMeta()
    for (const meta of [{ view: 'web:1' }, { view: 'web:2' }, { view: 'web:99' }, {}]) {
      await host('files.open', { pluginId: 'a.one', path: 'src/a.ts' }, meta)
      await host('sessions.openFile', { pluginId: 'a.one', tabId: tab.id, path: '/p/a.ts' }, meta)
    }
    // A view named in the payload is not the call's.
    await host('files.open', { pluginId: 'a.one', path: 'src/a.ts', view: 'web:1' }, {})
    expect(files).toEqual(['web:1', undefined, undefined, undefined, undefined])
    expect(sessionFiles).toEqual(['web:1', undefined, undefined, undefined])
  })

  it("overlay.open opens in a view of the host's own window, and ignores any other view", async () => {
    const views: unknown[] = []
    deps.openOverlay = (_windowId, _spec, _opener, _peerGone, _channel, _pluginId, view) => {
      views.push(view)
      return Promise.resolve({ kind: 'dismissed' })
    }
    deps.viewWindow = (viewId) => viewWindows[viewId]
    const host = hostWithMeta()
    const spec = { kind: 'terminal', argv: ['true'] }
    for (const meta of [{ view: 'web:1' }, { view: 'web:2' }, { view: 'web:99' }, {}]) {
      await host('overlay.open', { pluginId: 'a.one', spec }, meta)
    }
    expect(views).toEqual(['web:1', undefined, undefined, undefined])
  })

  // Desktop-only features (design-web.md §6.1, plan Task 25): the caller type is main's (originOf), never a payload field.
  it('openExternal names the remote view the plugin acted for (a notice there, external/open-external.ts); another window\'s, an unknown or no view names none', async () => {
    const calls: unknown[][] = []
    deps.openExternal = async (url, target) => {
      calls.push([url, target])
    }
    deps.viewWindow = (viewId) => viewWindows[viewId]
    const host = hostWithMeta()
    const params = { pluginId: 'a.one', url: 'https://example.com/a' }
    await host('openExternal', params, { view: 'web:1' })
    expect(calls).toEqual([['https://example.com/a', { windowId: WIN_A, viewId: 'web:1' }]])
    // A view of another window, one main never had, no view, and a forged field in the payload.
    for (const meta of [{ view: 'web:2' }, { view: 'web:99' }, {}]) await host('openExternal', { ...params, pluginId: 'a.two' }, meta)
    await host('openExternal', { ...params, remote: true }, {})
    expect(calls.slice(1)).toEqual(Array.from({ length: 4 }, () => ['https://example.com/a', { windowId: WIN_A, viewId: undefined }]))
    // The URL is still checked before the adapter is asked.
    await expect(host('openExternal', { pluginId: 'a.one', url: 'file:///etc/passwd' }, { view: 'web:1' })).rejects.toThrow()
    expect(calls).toHaveLength(5)
  })

  // ctx.openExternal's `{ view }` (docs/design-overlay-views.md §3): the payload's `view` is an address the plugin
  // names (a `from.view`), checked strictly: a refusal, never the hint's "no view" (the owner's system browser).
  describe('openExternal { view }: that view only, or refused', () => {
    const GUEST_VIEW = 'web:5'
    const OTHER_GUEST_VIEW = 'web:6'
    const REVOKED_VIEW = 'web:7'
    const URL_A = 'https://example.com/a'
    let calls: unknown[][]
    let shown: boolean
    let host: (method: string, params: unknown, meta: RpcMeta) => Promise<unknown>

    beforeEach(() => {
      calls = []
      shown = true
      deps.openExternal = async (url, target) => {
        calls.push([url, target])
      }
      const windows: Record<string, number> = { ...viewWindows, [GUEST_VIEW]: WIN_A, [OTHER_GUEST_VIEW]: WIN_A, [REVOKED_VIEW]: WIN_A }
      deps.viewWindow = (viewId) => windows[viewId]
      const guest = (projectId: string): GuestAccess => ({ kind: 'guest', id: 'g1', name: 'Ann', role: 'read', projectId, scope: { kind: 'all' } as never })
      deps.viewAccess = (viewId): GuestAccess =>
        viewId === GUEST_VIEW ? guest(A) : viewId === OTHER_GUEST_VIEW ? guest(B) : viewId === REVOKED_VIEW ? { kind: 'revoked' } : { kind: 'owner' }
      deps.guestPluginVisible = (projectId, pluginId) => shown && projectId === A && pluginId === 'a.one'
      host = hostWithMeta()
    })

    it("an owner's browser view: that view, addressed (the adapter sends there alone), whatever the hint says", async () => {
      await host('openExternal', { pluginId: 'a.one', url: URL_A, view: 'web:1' }, {})
      // A hint for another view (or none, as an expired one) does not change the address.
      await host('openExternal', { pluginId: 'a.one', url: URL_A, view: 'web:1' }, { view: GUEST_VIEW })
      expect(calls).toEqual([
        [URL_A, { windowId: WIN_A, viewId: 'web:1', addressed: true }],
        [URL_A, { windowId: WIN_A, viewId: 'web:1', addressed: true }]
      ])
    })

    it("a guest's view: only while the guest is live and the plugin is shown to guests (read live)", async () => {
      await host('openExternal', { pluginId: 'a.one', url: URL_A, view: GUEST_VIEW }, {})
      expect(calls).toEqual([[URL_A, { windowId: WIN_A, viewId: GUEST_VIEW, addressed: true }]])
      // A plugin hidden from guests (another plugin of the host, or the owner hid it since): refused in the same
      // words as a gone view, so it cannot tell a live guest's view from a gone one (Task 6 review).
      const goneText = await host('openExternal', { pluginId: 'a.one', url: URL_A, view: 'web:99' }, {}).catch((err: Error) => err.message)
      expect(goneText).toMatch(/gone/)
      await expect(host('openExternal', { pluginId: 'a.two', url: URL_A, view: GUEST_VIEW }, {})).rejects.toThrow(goneText)
      shown = false
      await expect(host('openExternal', { pluginId: 'a.one', url: URL_A, view: GUEST_VIEW }, {})).rejects.toThrow(goneText)
      shown = true
      // A revoked guest, and a guest of another project (never this window's business): gone.
      await expect(host('openExternal', { pluginId: 'a.one', url: URL_A, view: REVOKED_VIEW }, {})).rejects.toThrow('gone')
      await expect(host('openExternal', { pluginId: 'a.one', url: URL_A, view: OTHER_GUEST_VIEW }, {})).rejects.toThrow('gone')
      // No visibility lookup wired: every guest view refused (fail closed).
      delete deps.guestPluginVisible
      await expect(host('openExternal', { pluginId: 'a.one', url: URL_A, view: GUEST_VIEW }, {})).rejects.toThrow(goneText)
      // No access lookup wired: every remote view refused, the owner's too (never the owner by default).
      delete deps.viewAccess
      await expect(host('openExternal', { pluginId: 'a.one', url: URL_A, view: 'web:1' }, { view: 'web:1' })).rejects.toThrow('gone')
      expect(calls).toHaveLength(1)
    })

    it("another window's view, an unknown or gone one, and anything not a view id: refused, never the system opener", async () => {
      for (const view of ['web:2', 'web:99', 'desktop:1', 'Desktop', '', null, 5, {}]) {
        await expect(host('openExternal', { pluginId: 'a.one', url: URL_A, view }, { view: 'web:1' }), String(view)).rejects.toThrow(/openExternal: /)
      }
      // No view lookup wired at all: the same.
      delete deps.viewWindow
      await expect(host('openExternal', { pluginId: 'a.one', url: URL_A, view: 'web:1' }, {})).rejects.toThrow('gone')
      expect(calls).toEqual([])
    })

    it('the URL is checked first on every route, and a refused view spends no budget', async () => {
      for (const view of ['web:1', GUEST_VIEW, 'web:99', undefined]) {
        await expect(host('openExternal', { pluginId: 'a.one', url: 'file:///etc/passwd', view }, {}), String(view)).rejects.toThrow('only http and https')
        await expect(host('openExternal', { pluginId: 'a.one', url: 'javascript:alert(1)', view }, {}), String(view)).rejects.toThrow('only http and https')
      }
      for (let i = 0; i < MAX_EXTERNAL_OPENS_PER_WINDOW; i++) {
        await expect(host('openExternal', { pluginId: 'a.one', url: URL_A, view: 'web:99' }, {})).rejects.toThrow('gone')
      }
      for (let i = 0; i < MAX_EXTERNAL_OPENS_PER_WINDOW; i++) await host('openExternal', { pluginId: 'a.one', url: URL_A, view: 'web:1' }, {})
      expect(calls).toHaveLength(MAX_EXTERNAL_OPENS_PER_WINDOW)
      // An addressed open is still budgeted: the next one is refused by the budget, not sent.
      await expect(host('openExternal', { pluginId: 'a.one', url: URL_A, view: 'web:1' }, {})).rejects.toThrow(/more than \d+ links/)
      await expect(host('openExternal', { pluginId: 'a.one', url: URL_A, view: 'desktop' }, {})).rejects.toThrow(/more than \d+ links/)
      expect(calls).toHaveLength(MAX_EXTERNAL_OPENS_PER_WINDOW)
    })

    it("a guest's opens spend a budget of their own: a guest's 3 leave the owner's 3 (review S-7)", async () => {
      // The guest's: addressed to its view, or acting there (the hint).
      for (let i = 0; i < MAX_EXTERNAL_OPENS_PER_WINDOW; i++) {
        if (i % 2 === 0) await host('openExternal', { pluginId: 'a.one', url: URL_A, view: GUEST_VIEW }, {})
        else await host('openExternal', { pluginId: 'a.one', url: URL_A }, { view: GUEST_VIEW })
      }
      await expect(host('openExternal', { pluginId: 'a.one', url: URL_A, view: GUEST_VIEW }, {})).rejects.toThrow(/more than \d+ links/)
      await expect(host('openExternal', { pluginId: 'a.one', url: URL_A }, { view: GUEST_VIEW })).rejects.toThrow(/more than \d+ links/)
      // The owner's are all still there: the desktop page, an owner's browser view, and no view.
      await host('openExternal', { pluginId: 'a.one', url: URL_A, view: 'desktop' }, {})
      await host('openExternal', { pluginId: 'a.one', url: URL_A, view: 'web:1' }, {})
      await host('openExternal', { pluginId: 'a.one', url: URL_A }, {})
      await expect(host('openExternal', { pluginId: 'a.one', url: URL_A }, { view: 'web:1' })).rejects.toThrow(/more than \d+ links/)
      expect(calls).toHaveLength(2 * MAX_EXTERNAL_OPENS_PER_WINDOW)
    })

    it("'desktop' (the desktop page's from.view) names THIS host's window's desktop page; refused in server mode", async () => {
      // Whatever the hint says: the address is the host's own window, never a window from the plugin.
      await host('openExternal', { pluginId: 'a.one', url: URL_A, view: 'desktop' }, { view: 'web:1' })
      await host('openExternal', { pluginId: 'a.one', url: URL_A, view: 'desktop' }, {})
      expect(calls).toEqual([
        [URL_A, { windowId: WIN_A, viewId: `desktop:${WIN_A}`, addressed: true }],
        [URL_A, { windowId: WIN_A, viewId: `desktop:${WIN_A}`, addressed: true }]
      ])
      // Server mode: the desktop page is the hidden one, with no screen: refused before the budget.
      deps.server = true
      for (let i = 0; i <= MAX_EXTERNAL_OPENS_PER_WINDOW; i++) {
        await expect(host('openExternal', { pluginId: 'a.one', url: URL_A, view: 'desktop' }, {})).rejects.toThrow(/no screen/)
      }
      await host('openExternal', { pluginId: 'a.one', url: URL_A, view: 'web:1' }, {})
      expect(calls).toHaveLength(3)
      delete deps.server
    })

    it("an explicit undefined view is today's request (the hint decides)", async () => {
      await host('openExternal', { pluginId: 'a.one', url: URL_A, view: undefined }, { view: 'web:1' })
      await host('openExternal', { pluginId: 'a.one', url: URL_A, view: undefined }, {})
      expect(calls).toEqual([
        [URL_A, { windowId: WIN_A, viewId: 'web:1' }],
        [URL_A, { windowId: WIN_A, viewId: undefined }]
      ])
    })
  })

  it('files.reveal and files.openWithSystem are refused for a remote view and run for the desktop', async () => {
    const calls: string[] = []
    deps.systemFiles = {
      reveal: async (_c, path) => void calls.push(`reveal ${String(path)}`),
      openWithSystem: async (_c, path) => void calls.push(`open ${String(path)}`),
      trash: async () => true
    }
    deps.viewWindow = (viewId) => viewWindows[viewId]
    const host = hostWithMeta()
    const params = { pluginId: 'a.one', path: 'src/a.ts' }
    await expect(host('files.reveal', params, { view: 'web:1' })).rejects.toThrow(/do it on the desktop/)
    await expect(host('files.openWithSystem', params, { view: 'web:1' })).rejects.toThrow(/do it on the desktop/)
    expect(calls).toEqual([])
    await host('files.reveal', params, {})
    await host('files.openWithSystem', params, { view: 'web:99' })
    await host('files.reveal', { ...params, view: 'web:1' }, {})
    expect(calls).toEqual(['reveal src/a.ts', 'open src/a.ts', 'reveal src/a.ts'])
  })

  // design-web.md §9.9: the origin view is a hint that lapses (10 s) and is absent for a timer or a
  // plugin command, so in server mode main's own flag refuses both calls whatever the origin.
  it('files.reveal and files.openWithSystem are refused in server mode from a view, a timer and a plugin command', async () => {
    const calls: string[] = []
    deps.systemFiles = {
      reveal: async (_c, path) => void calls.push(`reveal ${String(path)}`),
      openWithSystem: async (_c, path) => void calls.push(`open ${String(path)}`),
      trash: async () => true
    }
    deps.viewWindow = (viewId) => viewWindows[viewId]
    deps.server = true
    const api = new HostApi(deps, scopeA(), () => {})
    apis.push(api)
    const params = { pluginId: 'a.one', path: 'src/a.ts' }
    // A browser view's click (a live view of this window), a call whose hint lapsed or that never had
    // one (a timer, a `ccc` plugin command: no meta at all), and a desktop-looking payload field.
    const origins: Array<RpcMeta | undefined> = [{ view: 'web:1' }, {}, undefined]
    for (const method of ['files.reveal', 'files.openWithSystem']) {
      for (const meta of origins) {
        await expect(Promise.resolve().then(() => api.handlers[method]!(params, meta))).rejects.toThrow(/not available in server mode/)
      }
      await expect(Promise.resolve().then(() => api.handlers[method]!({ ...params, view: 'desktop' }, undefined))).rejects.toThrow(
        /not available in server mode/
      )
    }
    expect(calls).toEqual([])
    // Refused before the budget (3 per 10 s): the same host, flag off (the desktop), still has all of it.
    deps.server = false
    for (let i = 0; i < 3; i++) await api.handlers['files.reveal']!(params, {})
    await api.handlers['files.openWithSystem']!(params, undefined)
    expect(calls).toEqual(['reveal src/a.ts', 'reveal src/a.ts', 'reveal src/a.ts', 'open src/a.ts'])
  })

  it('files.trash stays the same for a remote view (the confirm is in the window)', async () => {
    const trashed: string[] = []
    deps.systemFiles = {
      reveal: async () => undefined,
      openWithSystem: async () => undefined,
      trash: async (_c, path) => {
        trashed.push(String(path))
        return true
      }
    }
    deps.viewWindow = (viewId) => viewWindows[viewId]
    await expect(hostWithMeta()('files.trash', { pluginId: 'a.one', path: 'x.txt' }, { view: 'web:1' })).resolves.toEqual({ trashed: true })
    expect(trashed).toEqual(['x.txt'])
  })

  it('oauth.authorize says to sign in on the desktop for a remote view, before any browser opens', async () => {
    let authorizes = 0
    deps.oauth = { ...unusedOAuth, authorize: async () => (authorizes++, { accessToken: 't' } as never) }
    deps.viewWindow = (viewId) => viewWindows[viewId]
    const spec = { authorizeUrl: 'https://idp.example/auth', tokenUrl: 'https://idp.example/token', clientId: 'c', scopes: ['s'] }
    await expect(hostWithMeta()('oauth.authorize', { pluginId: 'a.one', spec }, { view: 'web:1' })).rejects.toThrow(/sign in on the desktop/)
    expect(authorizes).toBe(0)
  })

  // design-web.md §9.9: in server mode every sign-in is a browser's (a link notice with the paste box),
  // so a browser origin goes through to PluginOAuth, with that view as the notice's target.
  it('oauth.authorize from a browser view runs in server mode, for this host’s window and that view', async () => {
    const targets: unknown[] = []
    deps.oauth = { ...unusedOAuth, authorize: async (_spec, _signal, target) => (targets.push(target), { accessToken: 't' } as never) }
    deps.viewWindow = (viewId) => viewWindows[viewId]
    deps.server = true
    const spec = { authUrl: 'https://idp.example/auth', tokenUrl: 'https://idp.example/token', clientId: 'c', scopes: ['s'] }
    await expect(hostWithMeta()('oauth.authorize', { pluginId: 'a.one', spec }, { view: 'web:1' })).resolves.toEqual({ accessToken: 't' })
    // A view of another window is no origin of this host's (the hint is dropped): the window's browsers.
    await expect(hostWithMeta()('oauth.authorize', { pluginId: 'a.one', spec }, { view: 'web:2' })).resolves.toEqual({ accessToken: 't' })
    expect(targets).toEqual([
      { windowId: WIN_A, viewId: 'web:1' },
      { windowId: WIN_A, viewId: undefined }
    ])
  })

  it('ignores every view hint when main cannot check views', async () => {
    const focused: unknown[][] = []
    deps.focusTab = (...args) => {
      focused.push(args)
      return true
    }
    delete deps.viewWindow
    const tab = tabs.create(A, { kind: 'claude' })
    await hostWithMeta()('sessions.focus', { pluginId: 'a.one', tabId: tab.id }, { view: 'web:1' })
    expect(focused).toEqual([[tab.id]])
  })
})

// design-remote-desktop.md §4.1 (plan 20261112-machine-chips Task 2): the other machines' counts
// behind the scope-'all' declaration, focusMachine on focus's budget, the event only on a change and
// only to a host running a declaring plugin.
describe('sessions.machines, focusMachine, the sessions.machines event', () => {
  const declared = (): HostScope => ({
    ...scopeA(),
    plugins: [
      { id: 'a.one', dir: pluginOne, panels: ['board'], sessionsAll: true },
      { id: 'a.two', dir: pluginTwo, panels: ['inbox'] }
    ]
  })
  const list = [{ id: 'm1', name: 'devbox', reachable: true, waiting: 1, working: 0, idle: 2 }]

  it('refuses every machine call without the declaration; answers the list with it, [] without the dep', async () => {
    deps.focusMachine = () => true
    const plain = hostA()
    for (const [method, params] of [
      ['sessions.machines', { pluginId: 'a.one' }],
      ['sessions.focusMachine', { pluginId: 'a.one', id: 'm1' }]
    ] as const) {
      await expect(plain(method, params)).rejects.toThrow(`needs "access": { "sessions": "all-windows" } in a.one's plugin.json`)
    }
    const host = hostFor(declared())
    // Server mode wires no machines: an empty list, not an error.
    await expect(host('sessions.machines', { pluginId: 'a.one' })).resolves.toEqual([])
    deps.machines = () => list
    const host2 = hostFor(declared())
    await expect(host2('sessions.machines', { pluginId: 'a.one' })).resolves.toEqual(list)
    await expect(host2('sessions.machines', { pluginId: 'a.two' })).rejects.toThrow('needs "access"')
    await expect(host2('sessions.machines', { pluginId: 'nobody' })).rejects.toThrow('unknown plugin')
  })

  it('focusMachine: false for an unknown id (refunded), shares focus’s 10 in 10 s, refused without the dep', async () => {
    const theirs = tabs.create(B, { kind: 'claude' })
    deps.focusTab = () => true
    const host = hostFor(declared())
    await expect(host('sessions.focusMachine', { pluginId: 'a.one', id: 'm1' })).rejects.toThrow('not available')
    const focused: string[] = []
    deps.focusMachine = (id) => {
      focused.push(id)
      return id === 'm1'
    }
    const h = hostFor(declared())
    await expect(h('sessions.focusMachine', { pluginId: 'a.one', id: 5 })).rejects.toThrow('id must be a string')
    // An unknown id moved nothing: it costs nothing either.
    for (let i = 0; i < 20; i++) await expect(h('sessions.focusMachine', { pluginId: 'a.one', id: 'nope' })).resolves.toBe(false)
    await expect(h('sessions.focusMachine', { pluginId: 'a.one', id: 'm1' })).resolves.toBe(true)
    // The same budget as focus: mixing the two does not double the rate.
    for (let i = 2; i < MAX_FOCUSES_PER_WINDOW; i++) await h('sessions.focus', { pluginId: 'a.one', tabId: theirs.id })
    await expect(h('sessions.focusMachine', { pluginId: 'a.one', id: 'm1' })).resolves.toBe(true)
    await expect(h('sessions.focusMachine', { pluginId: 'a.one', id: 'm1' })).rejects.toThrow(
      `more than ${MAX_FOCUSES_PER_WINDOW} focuses in ${FOCUS_WINDOW_MS / 1000} s`
    )
    await expect(h('sessions.focus', { pluginId: 'a.one', tabId: theirs.id })).rejects.toThrow('more than')
    expect(focused.filter((id) => id === 'm1')).toHaveLength(2)
  })

  it('pushes sessions.machines only to a host with a declaring plugin, and stops at revoke', () => {
    const listeners = new Set<(machines: typeof list) => void>()
    deps.onMachinesChange = (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
    const withDecl: { event: string; params: unknown }[] = []
    const without: { event: string; params: unknown }[] = []
    hostFor(declared(), withDecl)
    hostA(without)
    for (const l of listeners) l(list)
    expect(withDecl).toEqual([{ event: 'sessions.machines', params: { machines: list } }])
    expect(without).toEqual([])
    apis.at(-2)!.revoke()
    apis.at(-1)!.revoke()
    expect(listeners.size).toBe(0)
  })
})

describe('beside (split groups, D4 D6 D7)', () => {
  let groups: TabGroups
  let places: Array<PluginPlacement | undefined>
  /** Sizes a test forces on an anchor (else TabManager.sizeOf: none, as no view sizes a tab here). */
  let forced: Map<string, { cols: number; rows: number }>

  beforeEach(() => {
    places = []
    forced = new Map()
    groups = new TabGroups({
      order: (p) => tabs.list(p).map((t) => t.id),
      setOrder: (p, ids) => tabs.setOrder(p, ids),
      publish: () => {},
      changed: () => {},
      sizeOf: (p, t) => forced.get(t) ?? tabs.sizeOf(p, t),
      // As index.ts: the person's panesPerGroup for the plugin the placement names (deps.limits stands in for the store).
      pluginPanes: (id) => (deps.limits?.(id) ?? DEFAULT_PLUGIN_LIMITS).panesPerGroup,
      log: () => {}
    })
    deps.hasTab = (projectId, tabId) => tabs.list(projectId).some((t) => t.id === tabId)
    // As index.ts announcePluginTab: created and placed under one snapshot, as a plugin may.
    const placing =
      (create: (projectId: string, options: Record<string, unknown>) => TabInfo) =>
      async (projectId: string, options: object, windowId: number, focus?: boolean, place?: PluginPlacement) => {
        places.push(place)
        const make = (): TabInfo => create(projectId, options as Record<string, unknown>)
        const { tab, placed } =
          place !== undefined && 'into' in place
            ? groups.createInto(projectId, place.into, make, { plugin: true, pluginId: place.pluginId, groupName: place.groupName })
            : groups.createBeside(projectId, place === undefined ? undefined : { tabId: place.beside, edge: place.side }, make, {
                plugin: true,
                pluginId: place?.pluginId
              })
        announced.push({ projectId, tab, windowId, ...(focus ? { focus } : {}) })
        return { ...tab, placed }
      }
    deps.openTab = placing((p, o) => tabs.create(p, { kind: 'claude', ...o }))
    deps.openShellTab = placing((p, o) => tabs.create(p, { kind: 'shell', ...o }))
    deps.openCommandTab = placing((p, o) =>
      tabs.createPluginCommand(p, { ...(o as { argv: string[]; title: string; openedBy: string }) })
    )
  })

  const members = (projectId: string): string[][] => groups.groupsOf(projectId).map((g) => leavesOf(g.root))

  it('places only the new tab beside a tab of this window, right by default or down; a plain anchor becomes a group', async () => {
    const open = hostA()
    const anchor = tabs.create(A, { kind: 'claude' })
    const right = (await open('sessions.openShell', { pluginId: 'a.one', beside: anchor.id })) as { tabId: string; placed?: boolean }
    expect(right.placed).toBe(true)
    expect(members(A)).toEqual([[anchor.id, right.tabId]])
    expect(groups.groupsOf(A)[0]!.root.dir).toBe('row')
    const down = (await open('sessions.openCommand', { pluginId: 'a.one', argv: ['glow'], beside: right.tabId, side: 'down' })) as {
      tabId: string
      placed?: boolean
    }
    expect(down.placed).toBe(true)
    expect(members(A)).toEqual([[anchor.id, right.tabId, down.tabId]])
    expect(places.map((p) => p && 'beside' in p && { beside: p.beside, side: p.side })).toEqual([
      { beside: anchor.id, side: 'right' },
      { beside: right.tabId, side: 'down' }
    ])
    // The placement names the host's own plugin, whose panesPerGroup main reads when it places.
    expect(places.map((p) => p?.pluginId)).toEqual(['a.one', 'a.one'])
    // Without `beside`: the answer is as before, with no `placed`.
    expect(await open('sessions.open', { pluginId: 'a.one' })).toEqual({ tabId: expect.any(String) })
  })

  it('an unknown anchor and another window’s tab are the same error, before the budget is spent', async () => {
    const open = hostA()
    const foreign = tabs.create(B, { kind: 'shell' })
    const errors: string[] = []
    for (let i = 0; i < MAX_OPENS_PER_WINDOW; i++) {
      for (const beside of [foreign.id, 'no-such-tab']) {
        await open('sessions.open', { pluginId: 'a.one', beside }).catch((err: Error) => errors.push(err.message))
      }
    }
    expect(new Set(errors)).toEqual(new Set(['sessions.open: beside: no such tab in this window']))
    expect(errors).toHaveLength(2 * MAX_OPENS_PER_WINDOW)
    const anchor = tabs.create(A, { kind: 'shell' })
    for (let i = 0; i < MAX_OPENS_PER_WINDOW; i++) await open('sessions.openShell', { pluginId: 'a.one', beside: anchor.id })
    await expect(open('sessions.openShell', { pluginId: 'a.one', beside: anchor.id })).rejects.toThrow(`more than ${MAX_OPENS_PER_WINDOW} tabs`)
    expect(tabs.list(B)).toHaveLength(1)
    expect(groups.groupsOf(B)).toEqual([])
  })

  it('refuses a bad beside or side shape with no tab opened', async () => {
    const open = hostA()
    const anchor = tabs.create(A, { kind: 'shell' })
    await expect(open('sessions.open', { pluginId: 'a.one', side: 'down' })).rejects.toThrow('side needs beside')
    await expect(open('sessions.open', { pluginId: 'a.one', beside: 5 })).rejects.toThrow('beside must be a tab id')
    await expect(open('sessions.open', { pluginId: 'a.one', beside: '' })).rejects.toThrow('beside must be a tab id')
    await expect(open('sessions.openShell', { pluginId: 'a.one', beside: anchor.id, side: 'left' })).rejects.toThrow("side must be 'right' or 'down'")
    expect(tabs.list(A)).toHaveLength(1)
    const bare = { ...deps }
    delete bare.hasTab
    deps = bare
    await expect(hostA()('sessions.open', { pluginId: 'a.one', beside: anchor.id })).rejects.toThrow('beside is not available')
  })

  it('fails soft to a plain tab: a group of 4 panes, an anchor too small to halve', async () => {
    const open = hostA()
    const anchor = tabs.create(A, { kind: 'shell' })
    // Wide enough for four panes of 20 columns in a row (80 columns would give 19 each).
    forced.set(anchor.id, { cols: 200, rows: 24 })
    for (let i = 0; i < 3; i++) {
      const r = (await open('sessions.openShell', { pluginId: 'a.one', beside: anchor.id })) as { placed?: boolean }
      expect(r.placed).toBe(true)
    }
    expect(members(A)[0]).toHaveLength(4)
    const full = (await open('sessions.openShell', { pluginId: 'a.one', beside: anchor.id })) as { tabId: string; placed?: boolean }
    expect(full.placed).toBe(false)
    expect(members(A)[0]).toHaveLength(4)
    expect(tabs.list(A).some((t) => t.id === full.tabId)).toBe(true)
    // A narrow anchor (39 columns: halves under 20) opens beside it only downwards, and a short one not at all.
    const narrow = tabs.create(A, { kind: 'shell' })
    forced.set(narrow.id, { cols: 39, rows: 24 })
    const more = hostA()
    expect(((await more('sessions.openShell', { pluginId: 'a.one', beside: narrow.id })) as { placed?: boolean }).placed).toBe(false)
    expect(((await more('sessions.openShell', { pluginId: 'a.one', beside: narrow.id, side: 'down' })) as { placed?: boolean }).placed).toBe(true)
    const short = tabs.create(A, { kind: 'shell' })
    forced.set(short.id, { cols: 200, rows: 10 })
    expect(((await more('sessions.openShell', { pluginId: 'a.one', beside: short.id, side: 'down' })) as { placed?: boolean }).placed).toBe(false)
  })

  it('places only up to the person’s panesPerGroup for the plugin, read at each placement', async () => {
    let panes = 3
    deps.limits = (pluginId) => ({ ...DEFAULT_PLUGIN_LIMITS, opensPerMinute: 60, panesPerGroup: pluginId === 'a.one' ? panes : 4 })
    const open = hostA()
    const anchor = tabs.create(A, { kind: 'shell' })
    const placed = async (side?: 'down'): Promise<boolean | undefined> =>
      ((await open('sessions.openShell', { pluginId: 'a.one', beside: anchor.id, ...(side ? { side } : {}) })) as { placed?: boolean }).placed
    expect([await placed(), await placed(), await placed()]).toEqual([true, true, false])
    panes = 5
    expect([await placed('down'), await placed('down'), await placed('down')]).toEqual([true, true, false])
    expect(members(A)[0]).toHaveLength(5)
  })

  it("03f: with focus, every open (plain too) passes the origin view after the placement; without focus or a view, none", async () => {
    deps.viewWindow = (view) => ({ 'web:1': WIN_A, 'web:2': WIN_B })[view]
    const views: unknown[][] = []
    const rec =
      (what: string) =>
      async (projectId: string, _o: object, _w: number, _f?: boolean, _p?: PluginPlacement, ...view: string[]) => {
        views.push([what, ...view])
        return tabs.create(projectId, { kind: 'shell' })
      }
    deps.openTab = rec('open')
    deps.openShellTab = rec('shell')
    deps.openCommandTab = rec('command')
    deps.limits = () => ({ ...DEFAULT_PLUGIN_LIMITS, opensPerMinute: 60 })
    const api = new HostApi(deps, scopeA(), () => {})
    apis.push(api)
    await api.handlers['sessions.open']!({ pluginId: 'a.one', focus: true }, { view: 'web:1' })
    await api.handlers['sessions.openShell']!({ pluginId: 'a.one', focus: true }, { view: 'web:1' })
    await api.handlers['sessions.openCommand']!({ pluginId: 'a.one', argv: ['less'], focus: true }, { view: 'web:1' })
    await api.handlers['sessions.open']!({ pluginId: 'a.one' }, { view: 'web:1' })
    await api.handlers['sessions.open']!({ pluginId: 'a.one', focus: true }, { view: 'web:2' })
    await api.handlers['sessions.open']!({ pluginId: 'a.one', focus: true })
    expect(views).toEqual([['open', 'web:1'], ['shell', 'web:1'], ['command', 'web:1'], ['open'], ['open'], ['open']])
  })

  it('passes the origin view only when it is a view of this host’s window', async () => {
    deps.viewWindow = (view) => ({ 'web:1': WIN_A, 'web:2': WIN_B })[view]
    const api = new HostApi(deps, scopeA(), () => {})
    apis.push(api)
    const anchor = tabs.create(A, { kind: 'shell' })
    await api.handlers['sessions.openShell']!({ pluginId: 'a.one', beside: anchor.id, focus: true }, { view: 'web:1' })
    await api.handlers['sessions.openShell']!({ pluginId: 'a.one', beside: anchor.id, focus: true }, { view: 'web:2' })
    expect(places.map((p) => (p && 'view' in p ? p.view : undefined))).toEqual(['web:1', undefined])
    expect(announced.slice(-2).map((a) => a.focus)).toEqual([true, true])
  })

  describe('into (tab groups)', () => {
    const stacks = (projectId: string): Array<{ kind?: string; members: string[] }> =>
      groups.groupsOf(projectId).map((g) => ({ ...(g.kind ? { kind: g.kind } : {}), members: leavesOf(g.root) }))

    it('a plain anchor becomes a tab group of the two; the next open appends; every open answers placed', async () => {
      const open = hostA()
      const lead = tabs.create(A, { kind: 'claude' })
      const one = (await open('sessions.open', { pluginId: 'a.one', into: lead.id })) as { tabId: string; placed?: boolean }
      expect(one).toEqual({ tabId: expect.any(String), placed: true })
      expect(stacks(A)).toEqual([{ kind: 'stack', members: [lead.id, one.tabId] }])
      // Any member names the group: the new tab is appended, never placed beside its anchor.
      const two = (await open('sessions.openShell', { pluginId: 'a.one', into: one.tabId })) as { tabId: string; placed?: boolean }
      const three = (await open('sessions.openCommand', { pluginId: 'a.one', argv: ['glow'], into: lead.id })) as { tabId: string; placed?: boolean }
      expect([two.placed, three.placed]).toEqual([true, true])
      expect(stacks(A)).toEqual([{ kind: 'stack', members: [lead.id, one.tabId, two.tabId, three.tabId] }])
      expect(places).toEqual([
        { into: lead.id, pluginId: 'a.one' },
        { into: one.tabId, pluginId: 'a.one' },
        { into: lead.id, pluginId: 'a.one' }
      ])
    })

    it('into a pane of a split member appends a tab member to its tab group; beside that pane opens plain', async () => {
      const open = hostA()
      const lead = tabs.create(A, { kind: 'claude' })
      const pane = tabs.create(A, { kind: 'shell' })
      const one = (await open('sessions.open', { pluginId: 'a.one', into: lead.id })) as { tabId: string; placed?: boolean }
      // The person splits the lead inside its group: lead and pane are one split member.
      expect(groups.place(A, { tabId: pane.id, at: lead.id, edge: 'right' }).ok).toBe(true)
      const two = (await open('sessions.openShell', { pluginId: 'a.one', into: pane.id })) as { tabId: string; placed?: boolean }
      expect(two.placed).toBe(true)
      expect(membersOf(groups.groupsOf(A)[0]!).map(leavesOf)).toEqual([[lead.id, pane.id], [one.tabId], [two.tabId]])
      expect(((await open('sessions.openShell', { pluginId: 'a.one', beside: pane.id })) as { placed?: boolean }).placed).toBe(false)
      expect(membersOf(groups.groupsOf(A)[0]!)).toHaveLength(3)
    })

    it('opens a plain tab (placed: false) when the anchor is in a split or its group is full; beside a group member too', async () => {
      deps.limits = () => ({ ...DEFAULT_PLUGIN_LIMITS, opensPerMinute: 60 })
      const open = hostA()
      const left = tabs.create(A, { kind: 'shell' })
      forced.set(left.id, { cols: 200, rows: 50 })
      const right = (await open('sessions.openShell', { pluginId: 'a.one', beside: left.id })) as { tabId: string; placed?: boolean }
      expect(right.placed).toBe(true)
      const inSplit = (await open('sessions.openShell', { pluginId: 'a.one', into: left.id })) as { tabId: string; placed?: boolean }
      expect(inSplit.placed).toBe(false)
      expect(stacks(A)).toEqual([{ members: [left.id, right.tabId] }])

      const lead = tabs.create(A, { kind: 'claude' })
      const opened: string[] = []
      for (let i = 0; i < 15; i++) {
        const r = (await open('sessions.openShell', { pluginId: 'a.one', into: lead.id })) as { tabId: string; placed?: boolean }
        expect(r.placed).toBe(true)
        opened.push(r.tabId)
      }
      expect(((await open('sessions.openShell', { pluginId: 'a.one', into: lead.id })) as { placed?: boolean }).placed).toBe(false)
      expect(stacks(A)[1]).toEqual({ kind: 'stack', members: [lead.id, ...opened] })
      // A plugin never takes a tab out of its group: `beside` a member opens plain.
      expect(((await open('sessions.openShell', { pluginId: 'a.one', beside: opened[0] })) as { placed?: boolean }).placed).toBe(false)
      expect(stacks(A)[1]!.members).toHaveLength(16)
    })

    it('refuses into with beside or side, a bad shape, and an unknown or foreign anchor, before the budget', async () => {
      const open = hostA()
      const anchor = tabs.create(A, { kind: 'shell' })
      const foreign = tabs.create(B, { kind: 'shell' })
      await expect(open('sessions.open', { pluginId: 'a.one', into: anchor.id, beside: anchor.id })).rejects.toThrow('into cannot go with beside or side')
      await expect(open('sessions.openShell', { pluginId: 'a.one', into: anchor.id, side: 'down' })).rejects.toThrow('into cannot go with beside or side')
      await expect(open('sessions.openCommand', { pluginId: 'a.one', argv: ['x'], into: 5 })).rejects.toThrow('into must be a tab id')
      await expect(open('sessions.open', { pluginId: 'a.one', into: '' })).rejects.toThrow('into must be a tab id')
      const errors: string[] = []
      for (let i = 0; i < MAX_OPENS_PER_WINDOW; i++) {
        for (const into of [foreign.id, 'no-such-tab']) {
          await open('sessions.open', { pluginId: 'a.one', into }).catch((err: Error) => errors.push(err.message))
        }
      }
      expect(new Set(errors)).toEqual(new Set(['sessions.open: into: no such tab in this window']))
      expect(tabs.list(A)).toHaveLength(1)
      // The whole budget is still there.
      for (let i = 0; i < MAX_OPENS_PER_WINDOW; i++) await open('sessions.openShell', { pluginId: 'a.one', into: anchor.id })
      await expect(open('sessions.openShell', { pluginId: 'a.one', into: anchor.id })).rejects.toThrow(`more than ${MAX_OPENS_PER_WINDOW} tabs`)
    })

    it('groupName names the tab group the open makes (trimmed), never one that exists; a plain open ignores it', async () => {
      const open = hostA()
      const lead = tabs.create(A, { kind: 'claude' })
      const one = (await open('sessions.open', { pluginId: 'a.one', into: lead.id, groupName: '  Build it  ' })) as { tabId: string; placed?: boolean }
      expect(one.placed).toBe(true)
      expect(places.at(-1)).toEqual({ into: lead.id, pluginId: 'a.one', groupName: 'Build it' })
      expect(groups.groupsOf(A).map((g) => g.name)).toEqual(['Build it'])
      await open('sessions.openShell', { pluginId: 'a.one', into: one.tabId, groupName: 'Other' })
      await open('sessions.openCommand', { pluginId: 'a.one', argv: ['glow'], into: lead.id, groupName: 'Other' })
      expect(groups.groupsOf(A).map((g) => [g.name, leavesOf(g.root).length])).toEqual([['Build it', 4]])
      // Not placed (the anchor is in a split): a plain tab, no group named.
      const left = tabs.create(A, { kind: 'shell' })
      forced.set(left.id, { cols: 200, rows: 50 })
      expect(((await open('sessions.openShell', { pluginId: 'a.one', beside: left.id })) as { placed?: boolean }).placed).toBe(true)
      const plain = (await open('sessions.openShell', { pluginId: 'a.one', into: left.id, groupName: 'Nope' })) as { placed?: boolean }
      expect(plain.placed).toBe(false)
      expect(groups.groupsOf(A).map((g) => g.name)).toEqual(['Build it', undefined])
    })

    it('refuses a bad groupName, and groupName without into, before the budget', async () => {
      const open = hostA()
      const anchor = tabs.create(A, { kind: 'shell' })
      const bad: Array<[Record<string, unknown>, string]> = [
        [{ into: anchor.id, groupName: 5 }, 'sessions.openShell: groupName must be a string'],
        [{ into: anchor.id, groupName: null }, 'sessions.openShell: groupName must be a string'],
        [{ into: anchor.id, groupName: '   ' }, 'sessions.openShell: groupName: name must not be empty'],
        [{ into: anchor.id, groupName: 'x'.repeat(61) }, 'sessions.openShell: groupName: name is longer than 60 characters'],
        [{ into: anchor.id, groupName: 'a' + String.fromCharCode(0x202e) + 'b' }, 'sessions.openShell: groupName: name may not contain control'],
        [{ groupName: 'Team' }, 'sessions.openShell: groupName needs into'],
        [{ beside: anchor.id, groupName: 'Team' }, 'sessions.openShell: groupName needs into']
      ]
      for (let i = 0; i < MAX_OPENS_PER_WINDOW; i++) {
        for (const [o, message] of bad) await expect(open('sessions.openShell', { pluginId: 'a.one', ...o })).rejects.toThrow(message)
      }
      expect(tabs.list(A)).toHaveLength(1)
      expect(groups.groupsOf(A)).toEqual([])
      // The whole budget is still there; 60 characters is the cap, kept.
      const ok = (await open('sessions.openShell', { pluginId: 'a.one', into: anchor.id, groupName: 'x'.repeat(60) })) as { placed?: boolean }
      expect(ok.placed).toBe(true)
      expect(groups.groupsOf(A)[0]!.name).toBe('x'.repeat(60))
    })

    it('a placed into carries no view; focus is passed through for the caller to drop (pluginFocus)', async () => {
      deps.viewWindow = (view) => ({ 'web:1': WIN_A })[view]
      const api = new HostApi(deps, scopeA(), () => {})
      apis.push(api)
      const anchor = tabs.create(A, { kind: 'shell' })
      await api.handlers['sessions.openShell']!({ pluginId: 'a.one', into: anchor.id, focus: true }, { view: 'web:1' })
      expect(places).toEqual([{ into: anchor.id, pluginId: 'a.one' }])
      // The focus flag still reaches main: an `into` that stays plain is selected as any unplaced open.
      expect(announced.at(-1)!.focus).toBe(true)
      expect(groups.pluginFocus(A, { tabId: 'x', placed: true, into: true }, 'web:1', () => anchor.id)).toBeUndefined()
      expect(groups.pluginFocus(A, { tabId: 'x', placed: false, into: true }, 'web:1', () => anchor.id)).toEqual({ to: 'window', tabId: 'x' })
    })
  })

  describe('rooms.open beside', () => {
    let rooms: RoomService
    beforeEach(() => {
      rooms = new RoomService({
        dir: join(root, 'rooms-beside'),
        tabs: {
          setRoom: (p, t, r) => tabs.setRoom(p, t, r),
          clearRoom: (p, t) => tabs.clearRoom(p, t),
          roomOf: (p, t) => tabs.roomOf(p, t),
          kindOf: (p, t) => tabs.kindOf(p, t),
          close: (_p, t) => {
            closedTabs.push(t)
          }
        },
        sessions: registry,
        log: () => {}
      })
      deps.rooms = rooms
    })
    afterEach(() => {
      rooms.dispose()
      delete deps.rooms
    })
    const closedTabs: string[] = []
    beforeEach(() => {
      closedTabs.length = 0
    })

    it('rooms.remove with closeTab closes an app-opened, untyped member tab and answers { closed: 1 }', async () => {
      const open = hostA()
      const id = await newRoom(open)
      const { tabId } = (await open('rooms.open', { pluginId: 'a.one', id, name: 'bob' })) as { tabId: string }
      await expect(open('rooms.remove', { pluginId: 'a.one', id, name: 'bob', closeTab: true })).resolves.toEqual({ closed: 1 })
      expect(closedTabs).toEqual([tabId])
    })
    const newRoom = async (open: ReturnType<typeof hostA>): Promise<string> =>
      ((await open('rooms.create', { pluginId: 'a.one', title: 'Review' })) as { id: string }).id

    it('opens a member as a split pane beside a tab of this window, never focused, and answers placed', async () => {
      const open = hostA()
      const id = await newRoom(open)
      const anchor = tabs.create(A, { kind: 'claude' })
      const r = (await open('rooms.open', { pluginId: 'a.one', id, name: 'bob', beside: anchor.id, side: 'down', focus: true })) as {
        tabId: string
        placed?: boolean
      }
      expect(r).toEqual({ tabId: expect.any(String), placed: true })
      expect(members(A)).toEqual([[anchor.id, r.tabId]])
      expect(groups.groupsOf(A)[0]!.root.dir).toBe('column')
      expect(places.map((p) => p && 'beside' in p && { beside: p.beside, side: p.side })).toEqual([{ beside: anchor.id, side: 'down' }])
      // `focus` is never read for a room tab.
      expect(announced.at(-1)).not.toHaveProperty('focus')
      expect(tabs.roomOf(A, r.tabId)).toEqual(expect.objectContaining({ id, name: 'bob' }))
      // Without `beside`: no `placed`.
      expect(await open('rooms.open', { pluginId: 'a.one', id, name: 'carol' })).toEqual({ tabId: expect.any(String) })
    })

    it('fails soft to a plain tab when the group has 4 panes, still a member', async () => {
      const open = hostA()
      const id = await newRoom(open)
      const anchor = tabs.create(A, { kind: 'claude' })
      forced.set(anchor.id, { cols: 200, rows: 24 }) // room for four panes in a row: the count is what refuses
      for (const name of ['m1', 'm2', 'm3']) {
        expect(((await open('rooms.open', { pluginId: 'a.one', id, name, beside: anchor.id })) as { placed?: boolean }).placed).toBe(true)
      }
      const full = (await open('rooms.open', { pluginId: 'a.one', id, name: 'm4', beside: anchor.id })) as { tabId: string; placed?: boolean }
      expect(full.placed).toBe(false)
      expect(members(A)[0]).toHaveLength(4)
      expect(tabs.roomOf(A, full.tabId)).toEqual(expect.objectContaining({ id, name: 'm4' }))
    })

    it('an unknown anchor and another window’s tab are the same error, before the budget is spent and before a tab starts', async () => {
      const open = hostA()
      const id = await newRoom(open)
      const foreign = tabs.create(B, { kind: 'shell' })
      const errors: string[] = []
      for (let i = 0; i < MAX_OPENS_PER_WINDOW; i++) {
        for (const beside of [foreign.id, 'no-such-tab']) {
          await open('rooms.open', { pluginId: 'a.one', id, name: 'bob', beside }).catch((err: Error) => errors.push(err.message))
        }
      }
      expect(new Set(errors)).toEqual(new Set(['rooms.open: beside: no such tab in this window']))
      expect(errors).toHaveLength(2 * MAX_OPENS_PER_WINDOW)
      expect(tabs.list(A)).toHaveLength(0)
      expect(await open('rooms.members', { pluginId: 'a.one', id })).toEqual([])
      await expect(open('rooms.open', { pluginId: 'a.one', id, name: 'bob', side: 'left', beside: foreign.id })).rejects.toThrow('rooms.open:')
      // The whole budget is still there.
      const anchor = tabs.create(A, { kind: 'shell' })
      for (let i = 0; i < MAX_OPENS_PER_WINDOW; i++) await open('rooms.open', { pluginId: 'a.one', id, name: `m${i}`, beside: anchor.id })
      await expect(open('rooms.open', { pluginId: 'a.one', id, name: 'late', beside: anchor.id })).rejects.toThrow(
        `rooms.open: more than ${MAX_OPENS_PER_WINDOW} tabs`
      )
      expect(tabs.list(B)).toHaveLength(1)
      expect(groups.groupsOf(B)).toEqual([])
    })

    it('opens a member into the coordinator’s tab group, never focused, and answers placed', async () => {
      const open = hostA()
      const id = await newRoom(open)
      const lead = tabs.create(A, { kind: 'claude' })
      const bob = (await open('rooms.open', { pluginId: 'a.one', id, name: 'bob', into: lead.id, focus: true })) as { tabId: string; placed?: boolean }
      const carol = (await open('rooms.open', { pluginId: 'a.one', id, name: 'carol', into: lead.id })) as { tabId: string; placed?: boolean }
      expect([bob.placed, carol.placed]).toEqual([true, true])
      expect(groups.groupsOf(A).map((g) => [g.kind, leavesOf(g.root)])).toEqual([['stack', [lead.id, bob.tabId, carol.tabId]]])
      expect(announced.at(-2)).not.toHaveProperty('focus')
      expect(tabs.roomOf(A, bob.tabId)).toEqual(expect.objectContaining({ id, name: 'bob' }))
      await expect(open('rooms.open', { pluginId: 'a.one', id, name: 'dan', into: lead.id, beside: lead.id })).rejects.toThrow(
        'rooms.open: into cannot go with beside or side'
      )
    })

    it('names the team’s tab group with groupName when the first member makes it; later members leave the name', async () => {
      const open = hostA()
      const id = await newRoom(open)
      const lead = tabs.create(A, { kind: 'claude' })
      await open('rooms.open', { pluginId: 'a.one', id, name: 'bob', into: lead.id, groupName: 'Build it' })
      await open('rooms.open', { pluginId: 'a.one', id, name: 'carol', into: lead.id, groupName: 'Renamed' })
      expect(groups.groupsOf(A).map((g) => [g.name, leavesOf(g.root).length])).toEqual([['Build it', 3]])
      // Checked before the tab opens: no member joins on a refusal.
      await expect(open('rooms.open', { pluginId: 'a.one', id, name: 'dan', into: lead.id, groupName: '' })).rejects.toThrow(
        'rooms.open: groupName: name must not be empty'
      )
      expect(tabs.list(A)).toHaveLength(3)
    })
  })
})

describe('ctx.rooms (rooms.*, design-rooms.md §4)', () => {
  let rooms: RoomService

  beforeEach(() => {
    rooms = new RoomService({
      dir: join(root, 'rooms'),
      tabs: {
        setRoom: (p, t, r) => tabs.setRoom(p, t, r),
        clearRoom: (p, t) => tabs.clearRoom(p, t),
        roomOf: (p, t) => tabs.roomOf(p, t),
        kindOf: (p, t) => tabs.kindOf(p, t),
          close: () => {}
      },
      sessions: registry,
      log: () => {}
    })
    deps.rooms = rooms
  })

  afterEach(() => {
    rooms.dispose()
  })

  const hostB = () =>
    hostFor({ projectId: B, windowId: WIN_B, projectDir: projB, plugins: [{ id: 'a.one', dir: pluginOne, panels: ['board'] }] })

  async function newRoom(call = hostA(), title = 'Review'): Promise<string> {
    return ((await call('rooms.create', { pluginId: 'a.one', title })) as { id: string }).id
  }

  it('rooms.remove rejects a closeTab that is not a boolean', async () => {
    const call = hostA()
    const id = await newRoom(call)
    await expect(call('rooms.remove', { pluginId: 'a.one', id, name: 'bob', closeTab: 'yes' })).rejects.toThrow('closeTab must be true or false')
  })

  it('rooms.end rejects a closeTabs that is not a boolean', async () => {
    const call = hostA()
    const id = await newRoom(call)
    await expect(call('rooms.end', { pluginId: 'a.one', id, closeTabs: 'yes' })).rejects.toThrow('closeTabs must be true or false')
    await expect(call('rooms.end', { pluginId: 'a.one', id, closeTabs: true })).resolves.toEqual({ closed: 0 })
  })

  it('creates, lists, ends and deletes the plugin\'s own rooms, with no message text in the list', async () => {
    const call = hostA()
    const id = await newRoom(call)
    const tab = tabs.create(A, { kind: 'claude' })
    rooms.addMember({ pluginId: 'a.one', projectId: A }, id, { tabId: tab.id, name: 'bob' })
    await call('rooms.send', { pluginId: 'a.one', id, to: 'bob', text: 'secret words' })
    const listed = (await call('rooms.list', { pluginId: 'a.one' })) as Record<string, unknown>[]
    expect(listed).toEqual([{ id, title: 'Review', createdAt: expect.any(Number), paused: false, members: 1 }])
    expect(JSON.stringify(listed)).not.toContain('secret words')
    await expect(call('rooms.delete', { pluginId: 'a.one', id })).rejects.toThrow('rooms.delete: only an ended room can be deleted')
    await expect(call('rooms.end', { pluginId: 'a.one', id })).resolves.toEqual({ closed: 0 })
    // The member's tab left the room with it: the tab record and SessionInfo follow.
    expect(tabs.roomOf(A, tab.id)).toBeUndefined()
    expect((await call('rooms.list', { pluginId: 'a.one' })) as unknown[]).toEqual([expect.objectContaining({ id, endedAt: expect.any(Number) })])
    await expect(call('rooms.delete', { pluginId: 'a.one', id })).resolves.toBeNull()
    await expect(call('rooms.list', { pluginId: 'a.one' })).resolves.toEqual([])
    await expect(call('rooms.create', { pluginId: 'a.one', title: 'a "quoted" title' })).rejects.toThrow('rooms.create:')
  })

  it("refuses another plugin's room and another window's as no such room, and an unknown plugin", async () => {
    const call = hostA()
    const id = await newRoom(call)
    for (const [method, extra] of [
      ['rooms.end', {}],
      ['rooms.delete', {}],
      ['rooms.members', {}],
      ['rooms.invite', { name: 'bob' }],
      ['rooms.remove', { name: 'bob' }],
      ['rooms.send', { to: 'all', text: 'hi' }],
      ['rooms.docs.list', {}],
      ['rooms.docs.get', { path: 'shared/a.md' }],
      ['rooms.docs.put', { path: 'shared/a.md', text: 'x' }],
      ['rooms.log', {}],
      ['rooms.open', { name: 'bob' }]
    ] as const) {
      // The other plugin of the same host, and the same plugin id in another project's window.
      await expect(call(method, { pluginId: 'a.two', id, ...extra }), `${method} a.two`).rejects.toThrow(`${method}: no such room`)
      await expect(hostB()(method, { pluginId: 'a.one', id, ...extra }), `${method} window B`).rejects.toThrow(`${method}: no such room`)
    }
    expect(tabsBackend.spawned).toEqual([])
    await expect(call('rooms.list', { pluginId: 'a.two' })).resolves.toEqual([])
    await expect(hostB()('rooms.list', { pluginId: 'a.one' })).resolves.toEqual([])
    await expect(call('rooms.create', { pluginId: 'nope', title: 'x' })).rejects.toThrow('rooms.create: unknown plugin')
    // The room is untouched.
    expect(((await call('rooms.list', { pluginId: 'a.one' })) as unknown[]).length).toBe(1)
  })

  it('opens a member tab through sessions.open: its checks, the room and name first, the shared open budget', async () => {
    const call = hostA()
    const id = await newRoom(call)
    const { tabId } = (await call('rooms.open', {
      pluginId: 'a.one',
      id,
      name: 'lead',
      coordinator: true,
      prompt: 'read your kickoff',
      model: 'sonnet',
      effort: 'high',
      cwd: 'sub',
      // Never read: a room tab opens unselected.
      focus: true,
      // Never read: the mark is the person's; a join starts it on (design-rooms.md §2), no plugin field decides it.
      mark: false
    })) as { tabId: string }
    expect(ptyOf(tabId).argv).toEqual([
      'claude', '--settings', '/data/hooks.json', '--model', 'sonnet', '--effort', 'high', '--', ' read your kickoff'
    ])
    expect(ptyOf(tabId).options.cwd).toBe(join(projA, 'sub'))
    expect(announced).toEqual([{ projectId: A, tab: expect.objectContaining({ id: tabId }), windowId: WIN_A }])
    expect(tabs.roomOf(A, tabId)).toEqual(expect.objectContaining({ id, name: 'lead', coordinator: true, mark: true }))
    expect(registry.get(tabId)?.room).toEqual(expect.objectContaining({ title: 'Review', name: 'lead', coordinator: true }))
    expect(await call('rooms.members', { pluginId: 'a.one', id })).toEqual([{ name: 'lead', coordinator: true, tabId, held: 0 }])

    // Refused before a tab starts and before the budget is spent.
    for (const [extra, message] of [
      [{ name: 'lead' }, 'already a member'],
      [{ name: 'Bad Name' }, 'rooms.open:'],
      [{ name: 'all' }, 'rooms.open:'],
      [{ name: 'bob', coordinator: 'yes' }, 'rooms.open: coordinator must be a boolean'],
      [{ name: 'bob', model: 'gpt' }, 'rooms.open: model must be one of'],
      [{ name: 'bob', effort: 'extreme' }, 'rooms.open: effort must be one of'],
      [{ name: 'bob', env: { PATH: '/evil' } }, 'rooms.open: env: PATH is not allowed'],
      [{ name: 'bob', cwd: '../outside' }, 'outside the project'],
      [{ name: 'bob', prompt: '/compact' }, '"/", "!", "#" or "&"']
    ] as const) {
      await expect(call('rooms.open', { pluginId: 'a.one', id, ...extra }), JSON.stringify(extra)).rejects.toThrow(message)
    }
    expect(tabsBackend.spawned).toHaveLength(1)

    // One budget with sessions.open: 1 spent above, so 3 more opens and one room open reach the cap.
    for (let i = 0; i < MAX_OPENS_PER_WINDOW - 2; i++) await call('sessions.open', { pluginId: 'a.one' })
    await call('rooms.open', { pluginId: 'a.one', id, name: 'bob' })
    await expect(call('rooms.open', { pluginId: 'a.one', id, name: 'carol' })).rejects.toThrow(
      `rooms.open: more than ${MAX_OPENS_PER_WINDOW} tabs`
    )
    await expect(call('sessions.open', { pluginId: 'a.one' })).rejects.toThrow(`more than ${MAX_OPENS_PER_WINDOW} tabs`)
    expect(tabsBackend.spawned).toHaveLength(MAX_OPENS_PER_WINDOW)
    expect(((await call('rooms.members', { pluginId: 'a.one', id })) as { name: string }[]).map((m) => m.name)).toEqual(['lead', 'bob'])
  })

  it('opens a member tab with an allowed env and answers the names applied', async () => {
    const CODE_MODE = 'CLAUDE_CODE_EXPERIMENTAL_CODE_MODE'
    const call = hostA()
    const id = await newRoom(call)
    const r = (await call('rooms.open', { pluginId: 'a.one', id, name: 'lead', env: { [CODE_MODE]: '1' } })) as { tabId: string; env?: string[] }
    expect(r).toEqual({ tabId: r.tabId, env: [CODE_MODE] })
    expect(ptyOf(r.tabId).options.env[CODE_MODE]).toBe('1')
    const plain = (await call('rooms.open', { pluginId: 'a.one', id, name: 'bob' })) as { tabId: string }
    expect(plain).toEqual({ tabId: plain.tabId })
  })

  it('refuses rooms.open over membersPerRoom before a tab starts, and when the cap drops while the tab starts', async () => {
    let cap = 1
    let spawnedAtDrop = Infinity
    rooms.dispose()
    rooms = new RoomService({
      dir: join(root, 'rooms-caps'),
      tabs: {
        setRoom: (p, t, r) => tabs.setRoom(p, t, r),
        clearRoom: (p, t) => tabs.clearRoom(p, t),
        roomOf: (p, t) => tabs.roomOf(p, t),
        kindOf: (p, t) => tabs.kindOf(p, t),
          close: () => {}
      },
      sessions: registry,
      limits: () => ({ ...DEFAULT_PLUGIN_LIMITS, membersPerRoom: tabsBackend.spawned.length >= spawnedAtDrop ? 1 : cap }),
      log: () => {}
    })
    deps.rooms = rooms
    const call = hostA()
    const id = await newRoom(call)
    await call('rooms.open', { pluginId: 'a.one', id, name: 'lead' })
    const spawned = tabsBackend.spawned.length
    // Over the cap: refused before the open budget is spent and no tab starts.
    await expect(call('rooms.open', { pluginId: 'a.one', id, name: 'bob' })).rejects.toThrow('rooms.open:')
    expect(tabsBackend.spawned).toHaveLength(spawned)
    // The cap drops while the tab starts: the pre-check passed, the join is refused, the tab stays.
    cap = 2
    spawnedAtDrop = spawned + 1
    const open = call('rooms.open', { pluginId: 'a.one', id, name: 'bob' })
    await expect(open).rejects.toThrow('opened but did not join')
    expect(tabsBackend.spawned).toHaveLength(spawned + 1)
    expect(((await call('rooms.members', { pluginId: 'a.one', id })) as { name: string }[]).map((m) => m.name)).toEqual(['lead'])
  })

  it('invites, removes, sends from plugin, and reads and writes every doc of its room', async () => {
    const call = hostA()
    const id = await newRoom(call)
    const invite = (await call('rooms.invite', { pluginId: 'a.one', id, name: 'helper' })) as { code: string; expiresAt: number }
    expect(Object.keys(invite).sort()).toEqual(['code', 'expiresAt'])
    await expect(call('rooms.invite', { pluginId: 'a.one', id, name: 'x', coordinator: 1 })).rejects.toThrow(
      'rooms.invite: coordinator must be a boolean'
    )
    const tab = waitingTab(A)
    rooms.addMember({ pluginId: 'a.one', projectId: A }, id, { tabId: tab, name: 'bob' })
    const answer = (await call('rooms.send', { pluginId: 'a.one', id, to: 'bob', text: 'start' })) as { to: string; path: string }[]
    expect(answer).toEqual([{ to: 'bob', path: 'delivered' }])
    await expect(call('rooms.send', { pluginId: 'a.one', id, to: 'nobody', text: 'x' })).resolves.toEqual([{ to: 'nobody', path: 'gone' }])
    await expect(call('rooms.send', { pluginId: 'a.one', id, to: 'bob', text: '' })).rejects.toThrow('rooms.send:')

    await call('rooms.docs.put', { pluginId: 'a.one', id, path: 'members/bob/kickoff.md', text: '# do it\n' })
    await call('rooms.docs.put', { pluginId: 'a.one', id, path: 'shared/brief.md', text: 'brief' })
    await expect(call('rooms.docs.get', { pluginId: 'a.one', id, path: 'members/bob/kickoff.md' })).resolves.toBe('# do it\n')
    expect(await call('rooms.docs.list', { pluginId: 'a.one', id })).toEqual(
      expect.arrayContaining([
        { path: 'members/bob/kickoff.md', size: 8 },
        { path: 'shared/brief.md', size: 5 }
      ])
    )
    await expect(call('rooms.docs.put', { pluginId: 'a.one', id, path: 'shared/x.md', text: 'bell\x07' })).rejects.toThrow('rooms.docs.put:')
    await expect(call('rooms.docs.get', { pluginId: 'a.one', id, path: '../room.json' })).rejects.toThrow('rooms.docs.get:')

    await expect(call('rooms.remove', { pluginId: 'a.one', id, name: 'bob' })).resolves.toEqual({ closed: 0 })
    expect(tabs.roomOf(A, tab)).toBeUndefined()
    await expect(call('rooms.members', { pluginId: 'a.one', id })).resolves.toEqual([])
  })

  it('answers the log as pages on the seq cursor, with a capped limit', async () => {
    const call = hostA()
    const id = await newRoom(call)
    await call('rooms.invite', { pluginId: 'a.one', id, name: 'bob' })
    await call('rooms.invite', { pluginId: 'a.one', id, name: 'carol' })
    type Page = { entries: { type: string; seq: number; member?: string }[]; more: boolean }
    const log = (await call('rooms.log', { pluginId: 'a.one', id })) as Page
    expect(log).toEqual({ entries: [expect.objectContaining({ type: 'create', seq: 1 }), expect.anything(), expect.anything()], more: false })
    // No cursor: the newest. A cursor: the oldest after it, and `more` while newer ones remain.
    expect(await call('rooms.log', { pluginId: 'a.one', id, limit: 1 })).toEqual({ entries: [expect.objectContaining({ member: 'carol' })], more: true })
    expect(await call('rooms.log', { pluginId: 'a.one', id, since: 1, limit: 1 })).toEqual({ entries: [expect.objectContaining({ member: 'bob' })], more: true })
    expect(await call('rooms.log', { pluginId: 'a.one', id, since: log.entries[2]!.seq })).toEqual({ entries: [], more: false })
    await expect(call('rooms.log', { pluginId: 'a.one', id, limit: 0 })).rejects.toThrow('rooms.log: limit must be')
    for (const since of ['x', 1.5, -1]) {
      await expect(call('rooms.log', { pluginId: 'a.one', id, since }), String(since)).rejects.toThrow('rooms.log: since must be a seq')
    }
    // More than the cap asked for is the cap, and a page is bounded by bytes too (it is one RPC message).
    const spy = vi.spyOn(rooms, 'log')
    await call('rooms.log', { pluginId: 'a.one', id, limit: MAX_ROOM_LOG_ENTRIES * 10 })
    expect(spy.mock.calls[0]?.[2]).toEqual({ limit: MAX_ROOM_LOG_ENTRIES, maxBytes: MAX_ROOM_LOG_PAGE_BYTES })
  })

  it('refuses every rooms call while main says the plugin is off in the project, checked at call time (review M1)', async () => {
    const call = hostA()
    const id = await newRoom(call)
    const asked: string[] = []
    let off: string | undefined = 'plugin disabled'
    deps.roomsOff = (owner) => {
      asked.push(`${owner.pluginId}@${owner.projectId}`)
      return off
    }
    // The host still runs the plugin (its restart has not come yet), but the sweep's rule already says off.
    for (const [method, extra] of [
      ['rooms.create', { title: 'Again' }],
      ['rooms.list', {}],
      ['rooms.end', {}],
      ['rooms.delete', {}],
      ['rooms.members', {}],
      ['rooms.invite', { name: 'bob' }],
      ['rooms.remove', { name: 'bob' }],
      ['rooms.send', { to: 'all', text: 'hi' }],
      ['rooms.docs.list', {}],
      ['rooms.docs.get', { path: 'shared/a.md' }],
      ['rooms.docs.put', { path: 'shared/a.md', text: 'x' }],
      ['rooms.log', {}],
      ['rooms.open', { name: 'bob' }]
    ] as const) {
      await expect(call(method, { pluginId: 'a.one', id, ...extra }), method).rejects.toThrow(
        `${method}: the plugin is not on in this project (plugin disabled)`
      )
    }
    // The owner asked about is main's (this host's plugin and project), and nothing was made.
    expect(new Set(asked)).toEqual(new Set([`a.one@${A}`]))
    expect(tabsBackend.spawned).toEqual([])
    expect(rooms.list({ pluginId: 'a.one', projectId: A })).toHaveLength(1)
    off = undefined
    await expect(call('rooms.list', { pluginId: 'a.one' })).resolves.toHaveLength(1)
  })

  it('a member tab that opened as the plugin was switched off does not join (the race with the sweep)', async () => {
    const call = hostA()
    const id = await newRoom(call)
    let off: string | undefined
    deps.roomsOff = () => off
    const open = deps.openTab
    deps.openTab = async (...args) => {
      // The switch and its sweep land while the tab starts: the room has no member yet, so the sweep ended nothing.
      off = 'plugin disabled'
      return open(...args)
    }
    const err = (await call('rooms.open', { pluginId: 'a.one', id, name: 'bob' }).catch((e: unknown) => e)) as Error
    expect(err.message).toMatch(/^rooms\.open: tab \S+ opened but did not join: the plugin is not on in this project \(plugin disabled\)$/)
    const tabId = /tab (\S+) opened/.exec(err.message)?.[1] as string
    expect(tabs.kindOf(A, tabId)).toBe('claude')
    expect(tabs.roomOf(A, tabId)).toBeUndefined()
    expect(rooms.members({ pluginId: 'a.one', projectId: A }, id)).toEqual([])
  })

  it('a member tab whose room ended while it opened stays a plain tab, named in the refusal, and the open is charged', async () => {
    const call = hostA()
    const id = await newRoom(call)
    const open = deps.openTab
    deps.openTab = async (...args) => {
      rooms.end({ pluginId: 'a.one', projectId: A }, id)
      return open(...args)
    }
    const err = (await call('rooms.open', { pluginId: 'a.one', id, name: 'bob' }).catch((e: unknown) => e)) as Error
    expect(err.message).toMatch(/^rooms\.open: tab \S+ opened but did not join: the room has ended$/)
    const tabId = /tab (\S+) opened/.exec(err.message)?.[1] as string
    expect(tabs.kindOf(A, tabId)).toBe('claude')
    expect(tabs.roomOf(A, tabId)).toBeUndefined()
    expect(tabsBackend.spawned).toHaveLength(1)
    // The open was charged: the rest of the budget, then the cap.
    deps.openTab = open
    for (let i = 0; i < MAX_OPENS_PER_WINDOW - 1; i++) await call('sessions.open', { pluginId: 'a.one' })
    await expect(call('sessions.open', { pluginId: 'a.one' })).rejects.toThrow(`more than ${MAX_OPENS_PER_WINDOW} tabs`)
  })

  it('refuses every rooms call once the host is revoked, and without the room service', async () => {
    const api = new HostApi(deps, scopeA(), () => {})
    apis.push(api)
    api.revoke()
    await expect(Promise.resolve().then(() => api.handlers['rooms.list']!({ pluginId: 'a.one' }))).rejects.toThrow('stopping')
    delete deps.rooms
    await expect(hostA()('rooms.create', { pluginId: 'a.one', title: 'x' })).rejects.toThrow('rooms.create: rooms are not available')
    await expect(hostA()('rooms.open', { pluginId: 'a.one', id: 'x', name: 'bob' })).rejects.toThrow('rooms.open: rooms are not available')
  })
})

// The person's per-plugin caps (design-rooms.md §6): HostApi asks `limits(pluginId)` on every open and
// send, so an override applies to the next call, per plugin, and a cap hit names the cap and its value.
describe('the person\'s per-plugin limits', () => {
  it('an override replaces the open cap for every open kind, read on every call, per plugin', async () => {
    const overrides = new Map<string, Partial<PluginLimits>>([['a.one', { opensPerMinute: 7 }]])
    const asked: string[] = []
    deps.limits = (pluginId) => {
      asked.push(pluginId)
      return { ...DEFAULT_PLUGIN_LIMITS, ...overrides.get(pluginId) }
    }
    const open = hostA()
    for (let i = 0; i < 3; i++) await open('sessions.open', { pluginId: 'a.one' })
    for (let i = 0; i < 2; i++) await open('sessions.openShell', { pluginId: 'a.one' })
    for (let i = 0; i < 2; i++) await open('sessions.openCommand', { pluginId: 'a.one', argv: ['ls'] })
    expect(tabsBackend.spawned).toHaveLength(7)
    await expect(open('sessions.open', { pluginId: 'a.one' })).rejects.toThrow(
      'sessions.open: more than 7 tabs a minute (the opensPerMinute limit; the person can change it in Settings › Plugins)'
    )
    // Raised meanwhile: the next open fits, with no host restart.
    overrides.set('a.one', { opensPerMinute: 8 })
    await open('sessions.openShell', { pluginId: 'a.one' })
    await expect(open('sessions.openCommand', { pluginId: 'a.one', argv: ['ls'] })).rejects.toThrow('more than 8 tabs a minute')
    // a.two has no override: the default.
    for (let i = 0; i < DEFAULT_PLUGIN_LIMITS.opensPerMinute; i++) await open('sessions.open', { pluginId: 'a.two' })
    await expect(open('sessions.open', { pluginId: 'a.two' })).rejects.toThrow(`more than ${DEFAULT_PLUGIN_LIMITS.opensPerMinute} tabs a minute`)
    expect(new Set(asked)).toEqual(new Set(['a.one', 'a.two']))
  })

  it('an override replaces the send cap; lowered, it applies to the next send', async () => {
    let sends = 2
    deps.limits = () => ({ ...DEFAULT_PLUGIN_LIMITS, sendsPerMinute: sends })
    const tab = waitingTab(A)
    const send = hostA()
    await send('sessions.send', { pluginId: 'a.one', tabId: tab, text: 'one' })
    await send('sessions.send', { pluginId: 'a.one', tabId: tab, text: 'two' })
    await expect(send('sessions.send', { pluginId: 'a.one', tabId: tab, text: 'three' })).rejects.toThrow(
      'sessions.send: more than 2 texts a minute (the sendsPerMinute limit; the person can change it in Settings › Plugins)'
    )
    sends = 3
    await send('sessions.send', { pluginId: 'a.one', tabId: tab, text: 'three' })
    sends = 1
    await expect(send('sessions.send', { pluginId: 'a.one', tabId: tab, text: 'four' })).rejects.toThrow('more than 1 texts a minute')
  })

  // The global values (design-rooms.md §6): through the real store, a global change reaches the next open of every
  // plugin without an override, an override keeps its own, and each plugin counts against its own budget.
  it('a global value is each plugin\'s own budget, applies live, and yields to an override', async () => {
    let global: unknown = { opensPerMinute: 2 }
    const overrides: Record<string, unknown> = {}
    const store = new PluginLimitsStore({
      storage: {
        get: (id) => overrides[id],
        set: (id, v) => {
          overrides[id] = v
        },
        getGlobal: () => global,
        setGlobal: (v) => {
          global = v
        }
      },
      known: () => true
    })
    deps.limits = (pluginId) => store.limits(pluginId)
    const open = hostA()
    // a.one and a.two each get 2: one plugin's opens do not spend the other's.
    for (const id of ['a.one', 'a.two']) {
      for (let i = 0; i < 2; i++) await open('sessions.open', { pluginId: id })
      await expect(open('sessions.open', { pluginId: id })).rejects.toThrow('more than 2 tabs a minute')
    }
    // a.two gets its own 4; a.one still has the global 2.
    store.set('a.two', [['opensPerMinute', 4]], [])
    await open('sessions.open', { pluginId: 'a.two' })
    await open('sessions.openShell', { pluginId: 'a.two' })
    await expect(open('sessions.open', { pluginId: 'a.two' })).rejects.toThrow('more than 4 tabs a minute')
    await expect(open('sessions.open', { pluginId: 'a.one' })).rejects.toThrow('more than 2 tabs a minute')
    // Raised globally to 3: the next open of a.one fits, with no host restart; a.two keeps its override.
    store.setGlobal([['opensPerMinute', 3]], [])
    await open('sessions.openShell', { pluginId: 'a.one' })
    await expect(open('sessions.open', { pluginId: 'a.one' })).rejects.toThrow('more than 3 tabs a minute')
    await expect(open('sessions.open', { pluginId: 'a.two' })).rejects.toThrow('more than 4 tabs a minute')
    // Reset: the default (5) for a plugin without an override.
    store.setGlobal([], ['opensPerMinute'])
    await open('sessions.open', { pluginId: 'a.one' })
  })

  it('a failing limits store gives the defaults rather than refusing every open', async () => {
    deps.limits = () => {
      throw new Error('broken')
    }
    const open = hostA()
    for (let i = 0; i < DEFAULT_PLUGIN_LIMITS.opensPerMinute; i++) await open('sessions.open', { pluginId: 'a.one' })
    await expect(open('sessions.open', { pluginId: 'a.one' })).rejects.toThrow(`more than ${DEFAULT_PLUGIN_LIMITS.opensPerMinute} tabs a minute`)
  })
})

// Provenance (docs/design-overlay-views.md §4, D-4): the host sends the service caller chain as `via` on overlay calls
// and `handle.addSources` for deferred fills; main keeps only this host's plugins, grows the overlay's set before the
// call's content goes out, and hands `files.open`'s taker the calling plugin as `requestedBy`.
describe('overlay provenance (via) and requestedBy', () => {
  const H = '4f6c2c4e-1111-4222-8333-944455556666'
  const GUEST = 'web:7'
  /** a.one is the Reviewer (perView); the guest sees it and a.three, never a.two (Gmail). */
  const shown = (p: string): boolean => p === 'a.one' || p === 'a.three'
  const managers: OverlayManager[] = []
  afterEach(() => {
    for (const m of managers.splice(0)) m.disposeAll()
  })

  /** `extra`: that many more plugins (`p.0`...), for a host with more plugins than MAX_OVERLAY_SOURCES. */
  const scope = (extra = 0): HostScope => ({
    ...scopeA(),
    plugins: [
      { id: 'a.one', dir: pluginOne, panels: ['board'], overlaysPerView: true },
      { id: 'a.two', dir: pluginTwo, panels: ['inbox'] },
      { id: 'a.three', dir: pluginTwo, panels: [] },
      ...Array.from({ length: extra }, (_, i) => ({ id: `p.${i}`, dir: pluginTwo, panels: [] }))
    ]
  })

  function setup(opts: { sources?: boolean; extra?: number } = {}) {
    const log: string[] = []
    /** Whether the guest could see each overlay at the moment its list went out (what the guest filter decides then). */
    const listed: boolean[][] = []
    const view: UrlView = { setBounds: () => {}, setVisible: () => {}, focus: () => {}, destroy: () => {} }
    const visible = (id: string): boolean => m.visibleTo(WIN_A, id, () => false, shown)
    const m: OverlayManager = new OverlayManager({
      ownerView: (v) => v !== GUEST,
      backend: overlayBackend,
      views: { create: () => view, focusWindow: () => {} },
      isWindowOpen: (id) => id === WIN_A,
      env: () => ({ PATH: '/usr/bin' }),
      emit: (_w, channel, payload) => {
        log.push(`emit ${channel}`)
        if (channel === 'overlays.updated') listed.push((payload as Array<{ id: string }>).map((o) => visible(o.id)))
      },
      emitToView: (viewId, channel, payload) => {
        const message = (payload as { message?: string }).message
        log.push(`${viewId} ${channel}${message !== undefined ? ` ${message}` : ''}`)
        return true
      },
      isViewLive: (viewId, windowId) => windowId === WIN_A && viewId.startsWith('web:'),
      mayConnectCopy: (_w, overlayId) => visible(overlayId),
      commandForChord: () => undefined,
      log: () => {}
    })
    managers.push(m)
    deps.openOverlay = (windowId, spec, opener, peerGone, ch, pluginId, origin, options) =>
      m.open(windowId, spec, opener, peerGone, ch, pluginId, origin, undefined, options)
    deps.postOverlay = (windowId, overlayId, text, options) => m.post(windowId, overlayId, text, options)
    deps.setOverlayButtons = (windowId, overlayId, buttons) => m.setButtons(windowId, overlayId, buttons)
    if (opts.sources !== false) deps.addOverlaySources = (windowId, overlayId, ids) => m.addSources(windowId, overlayId, ids)
    else delete deps.addOverlaySources
    deps.viewAccess = (viewId): GuestAccess =>
      viewId === GUEST ? { kind: 'guest', id: 'g7', name: 'Ann', role: 'write', projectId: A, scope: { kind: 'all' } as never } : { kind: 'owner' }
    const events: { event: string; params: unknown }[] = []
    const api = new HostApi(deps, scope(opts.extra ?? 0), (event, params) => {
      events.push({ event, params })
      if (event === 'overlay.disconnect') log.push(`disconnect ${(params as { view?: string }).view ?? 'desktop'}`)
    })
    apis.push(api)
    const call = (method: string, params?: unknown): Promise<unknown> => Promise.resolve().then(() => api.handlers[method]!(params))
    const open = async (extra: Record<string, unknown> = {}, kind: 'html' | 'terminal' = 'html'): Promise<string> => {
      const before = m.infos(WIN_A).length
      const spec = kind === 'html' ? { kind: 'html', file: 'page.html', title: 'Re: salary' } : { kind: 'terminal', argv: ['true'], title: 'Re: salary' }
      void call('overlay.open', { pluginId: 'a.one', spec, handle: H, ...extra }).catch(() => {})
      await vi.waitFor(() => expect(m.infos(WIN_A)).toHaveLength(before + 1))
      return m.infos(WIN_A).at(-1)!.id
    }
    return { m, call, open, log, listed, visible, events }
  }

  it("A -> B -> Reviewer: the open's chain attributes both; the guest never sees it, not even in its first listing", async () => {
    const { open, listed, visible } = setup()
    const id = await open({ via: ['a.three', 'a.two'] })
    expect(listed).toEqual([[false]])
    expect(visible(id)).toBe(false)
  })

  // Task 4 review: a source cut to a bound fails open. A host with more plugins than the floor sends a longer list
  // (filtered to its plugins, deduped); main takes it whole, bounded by the host's plugin count.
  it('a host with more plugins than MAX_OVERLAY_SOURCES: a list that long is taken whole, one longer refused', async () => {
    const n = MAX_OVERLAY_SOURCES + 5
    const { m, open, call } = setup({ extra: n })
    const id = await open()
    const ids = Array.from({ length: n }, (_, i) => `p.${i}`)
    await expect(call('overlay.addSources', { pluginId: 'a.one', handle: H, ids })).resolves.toBe(true)
    expect(m.visibleTo(WIN_A, id, () => false, (p) => p === 'a.one' || p !== `p.${n - 1}`)).toBe(false)
    expect(m.visibleTo(WIN_A, id, () => false, () => true)).toBe(true)
    const tooMany = Array.from({ length: n + 4 }, () => 'p.0')
    await expect(call('overlay.addSources', { pluginId: 'a.one', handle: H, ids: tooMany })).rejects.toThrow(`more than ${n + 3} sources`)
  })

  it("a plugin's own overlay (no via) is unchanged: the guest who sees the opener sees it", async () => {
    const { open, listed } = setup()
    await open()
    expect(listed).toEqual([[true]])
  })

  it("ids that are not this host's plugins are dropped (open, post, addSources); malformed lists are refused", async () => {
    const { m, open, call, visible } = setup()
    const id = await open({ via: ['x.mail', 5, 'b.one', 'a.three'] })
    expect(visible(id)).toBe(true)
    await expect(call('overlay.addSources', { pluginId: 'a.one', handle: H, ids: ['x.mail', null, {}] })).resolves.toBe(true)
    await expect(call('overlay.post', { pluginId: 'a.one', handle: H, message: 1, via: ['x.mail'] })).resolves.toBe(true)
    expect(visible(id)).toBe(true)
    await expect(call('overlay.addSources', { pluginId: 'a.one', handle: H, ids: 'a.two' })).rejects.toThrow('ids must be an array')
    await expect(call('overlay.post', { pluginId: 'a.one', handle: H, message: 1, via: 'a.two' })).rejects.toThrow('via must be an array')
    const tooMany = Array.from({ length: MAX_OVERLAY_SOURCES + 1 }, () => 'a.two')
    await expect(call('overlay.addSources', { pluginId: 'a.one', handle: H, ids: tooMany })).rejects.toThrow(`more than ${MAX_OVERLAY_SOURCES}`)
    await expect(call('overlay.open', { pluginId: 'a.one', spec: { kind: 'html', file: 'page.html' }, via: 7 })).rejects.toThrow('via must be an array')
    expect(visible(id)).toBe(true)
    // A handle another plugin opened, or none at all: false, nothing grows.
    await expect(call('overlay.addSources', { pluginId: 'a.two', handle: H, ids: ['a.two'] })).resolves.toBe(false)
    expect(visible(id)).toBe(true)
    expect(m.infos(WIN_A)).toHaveLength(1)
  })

  it('deferred addSources: grows the live overlay, so a guest no longer gets it', async () => {
    const { open, call, visible, listed } = setup()
    const id = await open()
    expect(visible(id)).toBe(true)
    await expect(call('overlay.addSources', { pluginId: 'a.one', handle: H, ids: ['a.two'] })).resolves.toBe(true)
    expect(visible(id)).toBe(false)
    expect(listed.at(-1)).toEqual([false])
  })

  it('addSources and a chained post made while the open still waits count from the first listing', async () => {
    const { m, call, listed, visible } = setup()
    void call('overlay.open', { pluginId: 'a.one', spec: { kind: 'terminal', argv: ['true'], title: 'Re: salary' }, handle: H }).catch(() => {})
    await expect(call('overlay.addSources', { pluginId: 'a.one', handle: H, ids: ['a.two'] })).resolves.toBe(true)
    await vi.waitFor(() => expect(m.infos(WIN_A)).toHaveLength(1))
    expect(listed[0]).toEqual([false])
    expect(visible(m.infos(WIN_A)[0]!.id)).toBe(false)
    // A post carrying the chain before its overlay exists lands in the same set.
    const H3 = '5f6c2c4e-1111-4222-8333-944455556666'
    void call('overlay.open', { pluginId: 'a.one', spec: { kind: 'html', file: 'page.html', title: 'Re: rent' }, handle: H3 }).catch(() => {})
    await expect(call('overlay.post', { pluginId: 'a.one', handle: H3, message: 'the mail', via: ['a.two'] })).resolves.toBe(true)
    await vi.waitFor(() => expect(m.infos(WIN_A)).toHaveLength(2))
    expect(listed.at(-1)).toEqual([false, false])
  })

  it("a post carrying a hidden source releases the guest's copy before the post is delivered to anyone", async () => {
    const { m, open, call, log, events } = setup()
    const id = await open()
    const own = m.connectReady(WIN_A, id, 'web:3')
    const guest = m.connectCopy(WIN_A, id, GUEST)
    if (!('copy' in own) || !guest.ok) throw new Error('refused')
    // Both join broadcasts; the guest's page is not up, so its starting state waits in its queue.
    await call('overlay.post', { pluginId: 'a.one', handle: H, message: 'start', copy: own.copy })
    await call('overlay.post', { pluginId: 'a.one', handle: H, message: 'start', copy: guest.copy })
    log.length = 0
    await expect(call('overlay.post', { pluginId: 'a.one', handle: H, message: 'the mail', via: ['a.two'] })).resolves.toBe(true)
    expect(log).toEqual([`disconnect ${GUEST}`, `${GUEST} overlays.hide`, 'emit overlays.updated', 'web:3 overlays.message "the mail"'])
    expect(m.copyReady(WIN_A, id, GUEST, guest.copy)).toBe(false)
    expect(events.filter((e) => e.event === 'overlay.disconnect')).toHaveLength(1)
    // The same chain again grows nothing: no second list, no release.
    log.length = 0
    await call('overlay.post', { pluginId: 'a.one', handle: H, message: 'more', via: ['a.two'] })
    expect(log).toEqual(['web:3 overlays.message "more"'])
  })

  it('setButtons carrying a hidden source grows the set before the buttons are applied', async () => {
    const { open, call, listed } = setup()
    await open({}, 'terminal')
    await call('overlay.setButtons', { pluginId: 'a.one', handle: H, buttons: [{ id: 'archive', label: 'Archive' }], via: ['a.two'] })
    // One list for the growth (already hidden), one for the buttons: never a visible one in between.
    expect(listed.slice(1)).toEqual([[false], [false]])
  })

  it('without the manager call wired, a call that names a new source is refused, never delivered unattributed', async () => {
    const { open, call, log } = setup({ sources: false })
    await open()
    log.length = 0
    await expect(call('overlay.post', { pluginId: 'a.one', handle: H, message: 'the mail', via: ['a.two'] })).rejects.toThrow('not available')
    await expect(call('overlay.addSources', { pluginId: 'a.one', handle: H, ids: ['a.two'] })).rejects.toThrow('not available')
    expect(log).toEqual([])
    // Nothing named: as before.
    await expect(call('overlay.post', { pluginId: 'a.one', handle: H, message: 'own' })).resolves.toBe(true)
  })

  it("files.open hands the route the calling plugin main bound as requestedBy, never one from the payload", async () => {
    const asked: Array<readonly string[] | undefined> = []
    deps.openFile = async (_caller, _path, _tabId, _view, requestedBy) => {
      asked.push(requestedBy)
      return 'plugin'
    }
    const call = hostA()
    await call('files.open', { pluginId: 'a.two', path: 'src/a.ts', requestedBy: 'a.one' })
    await call('files.open', { pluginId: 'a.one', path: 'src/a.ts' })
    expect(asked).toEqual([['a.two'], ['a.one']])
  })

  it('files.open: a chain through a service is attributed in full, outermost first and the caller last; checked like via', async () => {
    const asked: Array<readonly string[] | undefined> = []
    deps.openFile = async (_caller, _path, _tabId, _view, requestedBy) => {
      asked.push(requestedBy)
      return 'plugin'
    }
    const { call } = setup()
    // Hidden a.two called shown a.three's service, which opened the file: both, a.three last.
    await call('files.open', { pluginId: 'a.three', path: 'src/a.ts', via: ['a.two'] })
    // Not this host's plugins: dropped, never trusted; duplicates once; the caller itself named earlier moves last.
    await call('files.open', { pluginId: 'a.three', path: 'src/a.ts', via: ['b.other', 'a.three', 'a.two', 'a.two', 'a.one'] })
    expect(asked).toEqual([
      ['a.two', 'a.three'],
      ['a.two', 'a.one', 'a.three']
    ])
    // Malformed or past the bound: refused whole before anything is routed or spent, never cut (fail closed).
    await expect(call('files.open', { pluginId: 'a.three', path: 'src/a.ts', via: 'a.two' })).rejects.toThrow('via must be an array')
    const tooMany = Array.from({ length: MAX_OVERLAY_SOURCES + 1 }, () => 'a.two')
    await expect(call('files.open', { pluginId: 'a.three', path: 'src/a.ts', via: tooMany })).rejects.toThrow('more than')
    expect(asked).toHaveLength(2)
  })

  it("sessions.openFile carries its requester and the chain to the taker; a refused chain spends nothing", async () => {
    const asked: Array<readonly string[] | undefined> = []
    deps.openSessionFile = async (_caller, _tabId, _file, _view, requestedBy) => {
      asked.push(requestedBy)
      return true
    }
    const mine = tabs.create(A, { kind: 'claude' })
    const { call } = setup()
    await expect(call('sessions.openFile', { pluginId: 'a.two', tabId: mine.id, path: 'a.ts' })).resolves.toBeNull()
    await expect(call('sessions.openFile', { pluginId: 'a.three', tabId: mine.id, path: 'a.ts', via: ['a.two', 'b.other'] })).resolves.toBeNull()
    await expect(call('sessions.openFile', { pluginId: 'a.three', tabId: mine.id, path: 'a.ts', via: { a: 1 } })).rejects.toThrow(
      'via must be an array'
    )
    expect(asked).toEqual([['a.two'], ['a.two', 'a.three']])
  })
})

describe('tab toggles (the plugin side)', () => {
  // a.one declares a replies toggle and a plain one; a.two declares one with the same id (keys are per plugin).
  const toggleScope = (): HostScope => ({
    ...scopeA(),
    plugins: [
      { id: 'a.one', dir: pluginOne, panels: ['board'], tabToggles: [{ id: 'read', replies: true }, { id: 'mark', replies: false }] },
      { id: 'a.two', dir: pluginTwo, panels: ['inbox'], tabToggles: [{ id: 'read', replies: false }] }
    ]
  })
  const toggleHost = (events: { event: string; params: unknown }[] = [], changed?: () => void) => {
    if (changed) deps.togglesChanged = changed
    const scope = toggleScope()
    const api = new HostApi(deps, scope, (event, params) => events.push({ event, params }))
    apis.push(api)
    const call = (method: string, params?: unknown): Promise<unknown> => Promise.resolve().then(() => api.handlers[method]!(params))
    return { api, call }
  }

  it('setBusy counts only where the person switched that toggle on, under the replies bit it declares', async () => {
    const changed = vi.fn()
    const { api, call } = toggleHost([], changed)
    const tab = tabs.create(A, { kind: 'claude' })
    expect(await call('tabToggles.setBusy', { pluginId: 'a.one', tabId: tab.id, toggleId: 'read', busy: true })).toBe(false)
    expect(api.toggleState().busy).toEqual([])
    tabs.setPluginToggle(A, tab.id, 'a.one/read', true, true)
    expect(await call('tabToggles.setBusy', { pluginId: 'a.one', tabId: tab.id, toggleId: 'read', busy: true })).toBe(true)
    expect(api.toggleState().busy).toEqual([{ tabId: tab.id, key: 'a.one/read' }])
    expect(changed).toHaveBeenCalledWith(A)
    // Switched off: the marker is gone, so is its pulse (read against the switches, not kept apart).
    tabs.setPluginToggle(A, tab.id, 'a.one/read', false, false)
    expect(api.toggleState().busy).toEqual([])
    // On again under the same bit: the old pulse does not come back (the plugin never said busy for this switch).
    tabs.setPluginToggle(A, tab.id, 'a.one/read', true, true)
    expect(api.toggleState().busy).toEqual([])
    tabs.setPluginToggle(A, tab.id, 'a.one/read', false, false)
    // On under another replies bit (an older manifest's) is not this toggle's switch now.
    tabs.setPluginToggle(A, tab.id, 'a.one/read', true, false)
    expect(await call('tabToggles.setBusy', { pluginId: 'a.one', tabId: tab.id, toggleId: 'read', busy: true })).toBe(false)
  })

  it("refuses an undeclared toggle, another project's tab and another plugin's id", async () => {
    const { call } = toggleHost()
    const mine = tabs.create(A, { kind: 'claude' })
    const theirs = tabs.create(B, { kind: 'claude' })
    await expect(call('tabToggles.setBusy', { pluginId: 'a.one', tabId: mine.id, toggleId: 'nope', busy: true })).rejects.toThrow(/declares no such tab toggle/)
    await expect(call('tabToggles.setBusy', { pluginId: 'a.one', tabId: theirs.id, toggleId: 'read', busy: true })).rejects.toThrow(/unknown tab/)
    await expect(call('tabToggles.setBusy', { pluginId: 'b.one', tabId: mine.id, toggleId: 'read', busy: true })).rejects.toThrow()
    await expect(call('tabToggles.setUnavailable', { pluginId: 'a.two', toggleId: 'mark', reason: 'x' })).rejects.toThrow(/declares no such tab toggle/)
  })

  it('setUnavailable keeps a plain reason per toggle, clears on null and refuses hidden characters', async () => {
    const { api, call } = toggleHost()
    expect(await call('tabToggles.setUnavailable', { pluginId: 'a.one', toggleId: 'read', reason: '  Install a voice first ' })).toBe(null)
    expect([...api.toggleState().unavailable]).toEqual([['a.one/read', 'Install a voice first']])
    await expect(call('tabToggles.setUnavailable', { pluginId: 'a.one', toggleId: 'read', reason: 'bad' + String.fromCharCode(0x202e) })).rejects.toThrow(/plain text/)
    await expect(call('tabToggles.setUnavailable', { pluginId: 'a.one', toggleId: 'read', reason: 'x'.repeat(121) })).rejects.toThrow()
    await call('tabToggles.setUnavailable', { pluginId: 'a.one', toggleId: 'read', reason: null })
    expect([...api.toggleState().unavailable]).toEqual([])
  })

  it("a plugin's dispose clears its busy and unavailable, the others' stay", async () => {
    const { api, call } = toggleHost()
    const tab = tabs.create(A, { kind: 'claude' })
    tabs.setPluginToggle(A, tab.id, 'a.one/read', true, true)
    tabs.setPluginToggle(A, tab.id, 'a.two/read', true, false)
    await call('tabToggles.setBusy', { pluginId: 'a.one', tabId: tab.id, toggleId: 'read', busy: true })
    await call('tabToggles.setBusy', { pluginId: 'a.two', tabId: tab.id, toggleId: 'read', busy: true })
    await call('tabToggles.setUnavailable', { pluginId: 'a.one', toggleId: 'mark', reason: 'later' })
    api.contextDisposed({ pluginId: 'a.one' })
    expect(api.toggleState().busy).toEqual([{ tabId: tab.id, key: 'a.two/read' }])
    expect([...api.toggleState().unavailable]).toEqual([])
  })

  it('sessions.list gives each plugin its own toggle ids only; the event carries them by plugin for the host to split', async () => {
    vi.useFakeTimers()
    const events: { event: string; params: unknown }[] = []
    const { call } = toggleHost(events)
    const tab = tabs.create(A, { kind: 'claude' })
    tabs.setPluginToggle(A, tab.id, 'a.one/read', true, true)
    tabs.setPluginToggle(A, tab.id, 'a.two/read', true, false)
    // An unknown plugin's key and one switched on under another bit are nobody's.
    tabs.setPluginToggle(A, tab.id, 'a.one/mark', true, true)
    tabs.setPluginToggle(A, tab.id, 'gone.plugin/read', true, true)
    const one = (await call('sessions.list', { pluginId: 'a.one' })) as { toggles?: string[] }[]
    const two = (await call('sessions.list', { pluginId: 'a.two' })) as { toggles?: string[] }[]
    const none = (await call('sessions.list', {})) as { toggles?: string[] }[]
    expect(one[0]!.toggles).toEqual(['read'])
    expect(two[0]!.toggles).toEqual(['read'])
    expect('toggles' in none[0]!).toBe(false)
    expect(JSON.stringify(one)).not.toContain('togglesByPlugin')
    await vi.advanceTimersByTimeAsync(SESSIONS_EVENT_INTERVAL_MS)
    const last = events.filter((e) => e.event === 'sessions').at(-1)?.params as { sessions: Record<string, unknown>[] }
    expect(last.sessions[0]!.togglesByPlugin).toEqual({ 'a.one': ['read'], 'a.two': ['read'] })
    expect('toggles' in last.sessions[0]!).toBe(false)
  })
})

describe('tab toggles in server mode', () => {
  it('setBusy and setUnavailable do nothing (still checked), and no plugin is told a switch is on', async () => {
    vi.useFakeTimers()
    deps.server = true
    const events: { event: string; params: unknown }[] = []
    const changed = vi.fn()
    const scope: HostScope = { ...scopeA(), plugins: [{ id: 'a.one', dir: pluginOne, panels: ['board'], tabToggles: [{ id: 'read', replies: true }] }] }
    const api = new HostApi(deps, scope, (event, params) => events.push({ event, params }))
    apis.push(api)
    deps.togglesChanged = changed
    const call = (method: string, params?: unknown): Promise<unknown> => Promise.resolve().then(() => api.handlers[method]!(params))
    const tab = tabs.create(A, { kind: 'claude' })
    // Stored by a hand-edited record or a desktop run before: still nobody's in server mode.
    tabs.setPluginToggle(A, tab.id, 'a.one/read', true, true)
    expect(await call('tabToggles.setBusy', { pluginId: 'a.one', tabId: tab.id, toggleId: 'read', busy: true })).toBe(false)
    expect(await call('tabToggles.setUnavailable', { pluginId: 'a.one', toggleId: 'read', reason: 'No voice' })).toBeNull()
    expect(api.toggleState()).toEqual({ unavailable: new Map(), busy: [] })
    expect(changed).not.toHaveBeenCalled()
    await expect(call('tabToggles.setBusy', { pluginId: 'a.one', tabId: tab.id, toggleId: 'nope', busy: true })).rejects.toThrow(/declares no such tab toggle/)
    const list = (await call('sessions.list', { pluginId: 'a.one' })) as Record<string, unknown>[]
    expect('toggles' in list[0]!).toBe(false)
    await vi.advanceTimersByTimeAsync(SESSIONS_EVENT_INTERVAL_MS)
    expect(JSON.stringify(events.filter((e) => e.event === 'sessions'))).not.toContain('togglesByPlugin')
  })
})

describe('tab toggles across a restore and a restart', () => {
  it('a late Stop of a process that already exited delivers no reply (the real registry and sink)', async () => {
    const tab = tabs.create(A, { kind: 'claude' })
    tabs.setPluginToggle(A, tab.id, 'a.one/read', true, true)
    const deliver = vi.fn(() => true)
    const sink = createReplySink({ entry: (id) => registry.get(id), deliver })
    expect(registry.applyHook(tab.id, 'Stop', { last_assistant_message: 'live' })).toBe(true)
    sink(tab.id, { last_assistant_message: 'live' })
    expect(deliver).toHaveBeenCalledTimes(1)
    const pty = tabsBackend.spawned.find((p) => p.options.env.APP_TAB_ID === tab.id)!
    pty.exit(1)
    await vi.waitFor(() => expect(registry.get(tab.id)?.status).toBe('ended'))
    // The registry still answers "applied" for a tab it has; the reducer left the entry ended.
    expect(registry.applyHook(tab.id, 'Stop', { last_assistant_message: 'late' })).toBe(true)
    sink(tab.id, { last_assistant_message: 'late' })
    expect(deliver).toHaveBeenCalledTimes(1)
  })

  it("the registry's mirror (what delivery reads) has a restored tab's switches, and keeps them across a restart", async () => {
    const tab = tabs.restoreTab(A, { kind: 'claude', toggles: [{ key: 'a.one/read', replies: true }] })
    expect(registry.get(tab.id)?.toggles).toEqual([{ key: 'a.one/read', replies: true }])
    const pty = tabsBackend.spawned.find((p) => p.options.env.APP_TAB_ID === tab.id)!
    pty.exit(1)
    await vi.waitFor(() => expect(tabs.list(A).find((t) => t.id === tab.id)?.exit).toBeDefined())
    const restarted = tabs.restart(A, tab.id)
    expect(registry.get(restarted.id)?.toggles).toEqual([{ key: 'a.one/read', replies: true }])
  })
})
