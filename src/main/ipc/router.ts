// The one place IPC handlers are registered. Every handler gets a context main resolved itself
// from `event.sender` (which window, which project) and the payload; nothing a renderer sends can
// change which project a handler acts on. A sender main did not open is refused before any
// handler runs.
//
// No runtime `electron` import: `ipcMain` comes in through `IpcMainLike` so vitest can drive the
// router with fake events.
import { fileURLToPath } from 'node:url'
import type {
  AppearanceView,
  CccCommandView,
  ClaudeCodeView,
  CommandsView,
  DiscussAnswer,
  InvokeChannel,
  Req,
  Res,
  LayoutView,
  MarketplaceUpdateAllResult,
  MarketplaceView,
  NotificationSoundData,
  NotificationSoundGroup,
  OverlayInfo,
  OverlayReadyAnswer,
  PluginSettingsSaveResult,
  PluginView,
  ProjectSettingsView,
  RemoteConnectAnswer,
  RemoteConnectRequest,
  RemoteEditRequest,
  RemoteServerInfo,
  RemoteServerSettings,
  ProjectSummary,
  SessionsSnapshot,
  SettingsPageInfo,
  SettingsProject,
  ShellPrefs,
  TabCommandMenu,
  GroupsReply,
  TabBeside,
  TabCreateRequest,
  TabInfo,
  UpdateState,
  WindowInfo
} from '../../shared/ipc'
import { remoteAllowed } from '../../shared/ipc'
import { projectColorOf, type ProjectColor } from '../../shared/project-color'
import { MAX_REMOTE_SECRET, type RemoteAnswers, type SshAuth } from '../../shared/remote-servers'
import { PLUGIN_ID_MAX_LENGTH, PLUGIN_ID_PATTERN, type SettingsPageScope } from '../../shared/manifest'
import { isSettingsPageScope } from '../../shared/settings-page'
import type { Theme } from '../../shared/theme'
import type { PluginServicesView } from '../../shared/services'
import type { GlobalPluginLimitsView, PluginLimitsView } from '../../shared/plugin-limits'
import type { TabFlag } from '../../shared/tab-flag'
import { MAX_ID_CHARS } from '../../shared/room-names'
import type { ScreenAnswer } from '../../shared/terminal-screen'
import type { ProjectView, TabCommandEntry, TabKind } from '../../shared/types'
import {
  uploadSourceOf,
  type UploadBeginReply,
  type UploadError,
  type UploadFoldersReply,
  type UploadPasteReply,
  type UploadResolveReply,
  type UploadSource
} from '../../shared/uploads'
import type { UploadCaller } from '../files/uploads'
import { checkWebUrl, MAX_EXTERNAL_URL_LENGTH } from '../../shared/web-url'
import type {
  WebAccessIndicator,
  WebAccessPatch,
  WebAccessSetReply,
  WebAccessView,
  WebActionReply,
  WebLinkReply,
  WebSecretsStatus
} from '../../shared/web-access'
import { remoteIndicator, REMOTE_SECRETS_UNAVAILABLE_TEXT } from '../../shared/web-access'
import type { AccessActor } from '../web/access-log'
import type { WebviewManager, WebviewOwner } from '../webview/webview-manager'
import type { WebviewViewers } from '../webview/webview-viewers'
import type { WebviewInput } from '../webview/webview-input'
import type { OverlayButtonClick } from '../overlays/overlay-manager'
import type { DiscussTarget } from '../../shared/discuss'
import type { DiscussGuest } from '../overlays/discuss'
import type { SenderContext } from '../windows/window-manager'
import { desktopViewId, isRemoteViewId, type ViewAccess, type ViewId, type Who } from '../../shared/views'
import { guestClassOf, guestRoleAllows, type GuestTarget } from '../../shared/guest-class'
import {
  askVisible,
  guestCommands,
  guestGroups,
  guestLayout,
  guestOverlays,
  guestSessions,
  guestTab,
  guestTabIds,
  guestTabs,
  guestWindowInfo,
  pluginOfPanelKey,
  type GuestAskInfo,
  type GuestAskKind,
  type GuestFilterContext
} from '../../shared/guest-filter'
import {
  GUEST_NAME_MAX,
  guestLifetimeOf,
  guestRoleOf,
  guestScopeOf,
  MAX_GUEST_TABS,
  type GuestOnlyAccess,
  type GuestView
} from '../../shared/guests'
import { guestVisibilityOf } from '../../shared/guest-access'
import type { GuestCloseAsk } from '../tabs/guest-close-asks'
import type { GuestDeps } from './guest-deps'
import type { OpenTarget } from '../external/open-external'
import { warnLog } from '../warn-log'
import { mayAskClaudeOffer, type ClaudeOfferCaller } from '../hooks/claude-offer'
import { OAUTH_PASTE_REFUSED, type OAuthPasteAnswer } from '../../shared/oauth-paste'
import { isPlainObject } from '../../shared/guards'
import { isPaneEdge, type GroupsSnapshot, type PlaceIntent, type StackIntent } from '../../shared/tab-groups'
import { splitGeometryOf, type SplitGeometry } from '../../shared/pane-zoom'

/** The parts of an Electron `IpcMainInvokeEvent` the router reads. */
export interface IpcEventLike {
  sender: { id: number }
  /**
   * The frame that sent the message; null once it navigated or was destroyed. Only the top frame
   * of our page may talk to main: plugin panels are subframes (sandboxed iframes without the
   * preload), and a message from one would mean the isolation already broke.
   */
  senderFrame: { parent: unknown; url: string } | null
}

/**
 * Where the shell UI is loaded from: the Vite dev server under `npm run dev`, else the built
 * index.html. `loadRenderer` loads it and `appPageMatcher` pins IPC senders to it, so the two
 * cannot drift apart.
 */
export type RendererLocation = { kind: 'url'; url: string } | { kind: 'file'; path: string }

/**
 * A predicate for "this frame URL is our own shell page". The router checks it on every message
 * (Electron security checklist: validate the sender of all IPC messages) so the authority check
 * does not rest on the navigation guard in create-window.ts alone: a top frame that somehow ended
 * up on another document is refused here too.
 * - dev server: same origin (any path, query or hash: Vite serves the page and HMR from it).
 * - built file: a file: URL whose decoded path is exactly index.html (query and hash ignored;
 *   Chromium percent-encodes the frame URL, so paths are compared decoded, not as strings).
 */
export function appPageMatcher(location: RendererLocation): (url: string) => boolean {
  if (location.kind === 'url') {
    const origin = new URL(location.url).origin
    return (url) => parseUrl(url)?.origin === origin
  }
  return (url) => {
    const parsed = parseUrl(url)
    if (parsed?.protocol !== 'file:') return false
    try {
      return fileURLToPath(parsed) === location.path
    } catch {
      // A file URL with a host or an encoded `/` has no local path, so it is not our page.
      return false
    }
  }
}

function parseUrl(url: string): URL | undefined {
  try {
    return new URL(url)
  } catch {
    return undefined
  }
}

export interface IpcMainLike {
  handle(channel: string, listener: (event: IpcEventLike, ...args: unknown[]) => unknown): void
}

/** Context for a handler that acts on the sender's project. */
export interface ProjectContext {
  windowId: number
  projectId: string
}

/** A SenderContext for a project window (never the picker). */
export type ProjectSenderContext = Extract<SenderContext, { kind: 'project' }>

/**
 * A call from the desktop window's own page, through Electron IPC. Authenticated as today: the top
 * frame, on the app page, of a webContents main opened (`resolveSender`).
 */
export interface ElectronCaller {
  readonly kind: 'electron'
  readonly event: IpcEventLike
}

/**
 * A call from a remote (browser) view over the gateway (design-web.md §2.1). The gateway builds it
 * once, at handshake, from the project window it bound the connection to (§4) and the view id it
 * minted: nothing in a frame or a payload can name another window, project or view. Only a project
 * window: the gateway never binds a remote view to the picker.
 */
export interface WebCaller {
  readonly kind: 'web'
  readonly context: ProjectSenderContext
  readonly viewId: ViewId
  readonly who: Who
}

export type Caller = ElectronCaller | WebCaller

/**
 * Build a WebCaller. Main's gateway is the only caller; the check here is a second line against a
 * gateway bug (a desktop id or a picker context on a remote connection), not input validation.
 * Frozen so a handler cannot rebind the connection it was handed. `who` has no default (03e D): a caller that
 * forgot it must not become the owner.
 */
export function webCaller(context: ProjectSenderContext, viewId: ViewId, who: Who): WebCaller {
  if (context.kind !== 'project') throw new Error('webCaller: a remote view binds to a project window only')
  if (!isRemoteViewId(viewId)) throw new Error('webCaller: not a remote view id')
  return Object.freeze({
    kind: 'web',
    context: Object.freeze({ kind: 'project', windowId: context.windowId, projectId: context.projectId }),
    viewId,
    who
  })
}

/**
 * Which view a call came from, the third argument of every handler. Handlers that keep per-view state
 * (selection, overlay answers, terminal size) key it by `viewId`; the rest ignore it. `remote` is
 * true for a browser view, for the few `adapted` channels (design §6.1) that answer it differently.
 */
export interface CallView {
  viewId: ViewId
  who: Who
  remote: boolean
  /**
   * A guest's access as the router checked it for this call (design-guests §4): role, scope, project. Present
   * only for a guest; read live from GuestService at the call, so a handler that awaits before it changes
   * something re-checks it (IpcRouter.guestAccessNow).
   */
  access?: GuestOnlyAccess
}

/**
 * Whether the caller is the owner (design-guests §2): the desktop page, the hidden page, or a browser view of
 * the owner's. Authority checks use this, never `view.remote`, which only says the call came over the gateway.
 */
export function isOwner(view: Pick<CallView, 'who'>): boolean {
  return view.who === 'owner'
}

/**
 * A guest call's access, for the handlers that take a guest's path (03e D, fail closed): undefined for the owner,
 * by `who`; a guest view the router bound no access to throws, so a guest can never fall through to the owner's
 * path because `access` was left unset.
 */
export function guestCall(view: Pick<CallView, 'who' | 'access'>, channel: string): GuestOnlyAccess | undefined {
  if (view.who === 'owner') return undefined
  if (!view.access) throw new Error(`${channel}: refused`)
  return view.access
}

/**
 * What the router needs to let a guest through (design-guests §4; 07 wires it in index.ts). The services are 02's
 * and 04's (guest-deps.ts); the target resolvers are main's own modules'. Absent, or any piece absent: every
 * guest call that needs it is refused.
 */
export interface GuestRouterDeps extends GuestDeps {
  /** The plugin whose slot frame `frameId` is in the project now (the layout's slot frames). */
  frameOwner?(projectId: string, frameId: string): string | undefined
  /**
   * Whether a guest may see the overlay (guest-wiring.ts overlayVisibleOf): opened from a tab it sees or by a plugin
   * it sees, AND every plugin of its `via` visible to it (D-4), and not hidden by that guest.
   */
  overlayVisible?(projectId: string, overlayId: string, access: GuestOnlyAccess): boolean
  /**
   * What the ask `requestId` of the window is about (asks/guest-asks.ts askInfoFrom over the trash asks and the
   * download offers); the router decides with shared/guest-filter.ts askVisible, the rule 02's sink drops by.
   */
  askInfo?(windowId: number, requestId: string): { kind: GuestAskKind; info: GuestAskInfo } | undefined
  /** The name of the person behind a view of the project (the owner's D-24 name or a guest's), for filters. */
  personOf?(viewId: string | null): string | undefined
  /** The project's folder, so a session's files reach a guest project-relative (guestSessions); absent: none do. */
  projectRoot?(projectId: string): string | undefined
}

type Result<C extends InvokeChannel> = Res<C> | Promise<Res<C>>

/** A registered handler, as the router stores it for both transports. */
type Route = (caller: Caller, payload: unknown) => unknown

export class IpcRouter {
  private readonly ipc: IpcMainLike
  private readonly resolveSender: (senderId: number) => SenderContext | undefined
  private readonly isAppPage: (url: string) => boolean
  private readonly log: (message: string) => void
  private readonly isOpenProjectWindow: (windowId: number, projectId: string) => boolean
  /**
   * Every handler, by channel, so a web frame reaches the very function an Electron invoke does
   * (`dispatch`). A Map, not an object: a channel name from a frame is untrusted, and `__proto__`
   * or `toString` must not resolve to anything.
   */
  private readonly routes = new Map<string, Route>()
  /** Guests' services and resolvers (setGuestDeps); undefined: every guest caller is refused. */
  private guestDeps: GuestRouterDeps | undefined
  /** Guest tab opens in flight, per guest id (D-21's cap counts them): every way a guest opens a tab shares it. */
  private readonly guestCreating = new Map<string, number>()

  /**
   * `isAppPage` is normally `appPageMatcher(<where the shell UI is loaded from>)`.
   * `isOpenProjectWindow` says whether that window is open now and still holds that project; a web
   * call is checked against it every time, as an Electron call re-resolves its sender. The default
   * answers no, so a router nobody told about windows refuses every web call (fail closed).
   */
  constructor(
    ipc: IpcMainLike,
    resolveSender: (senderId: number) => SenderContext | undefined,
    isAppPage: (url: string) => boolean,
    log: (message: string) => void = warnLog,
    isOpenProjectWindow: (windowId: number, projectId: string) => boolean = () => false
  ) {
    this.ipc = ipc
    this.resolveSender = resolveSender
    this.isAppPage = isAppPage
    this.log = log
    this.isOpenProjectWindow = isOpenProjectWindow
  }

  /**
   * The guest services and target resolvers (design-guests §4). Until they are set, the router refuses every
   * caller that is not the owner, whatever the channel.
   */
  setGuestDeps(deps: GuestRouterDeps | undefined): void {
    this.guestDeps = deps
  }

  /**
   * A guest's access now (role, scope), for a handler that awaited between the router's check and its change
   * (design §4 "re-check the role right before the change"). Undefined: the owner (no guest checks apply).
   * Throws when the guest is gone, now has another project, or no longer has `cls`.
   */
  guestAccessNow(channel: string, ctx: ProjectContext, view: CallView, cls: 'read' | 'write' = 'write'): GuestOnlyAccess | undefined {
    if (view.who === 'owner') return undefined
    const access = this.liveGuest(view.who, ctx.projectId)
    if (!access || !guestRoleAllows(access.role, cls)) {
      this.log(`ipc ${channel}: refused for guest view ${view.viewId} (access changed)`)
      throw new Error(`${channel}: refused`)
    }
    return access
  }

  /**
   * Whether the caller may type into `tabId` now, as `tabs.input`'s own check would decide it: always for the
   * owner; for a guest, still this project's write guest with the tab in its scope, read live. False on any
   * doubt. For a handler whose request names no tab and that writes a tab's input itself (`uploads.paste`).
   */
  writesTabNow(channel: string, ctx: ProjectContext, view: CallView, tabId: string): boolean {
    if (view.who === 'owner') return true
    try {
      const live = this.guestAccessNow(channel, ctx, view)
      return live !== undefined && this.guestDeps?.guests?.tabVisible(live.id, tabId) === true
    } catch {
      return false
    }
  }

  /**
   * The filter context of a guest's call (shared/guest-filter.ts), for the handlers that answer with lists
   * (design-guests §5, spec-review 3). Undefined for the owner: answer unfiltered. `tabOrder`: the project's tab
   * ids in order, for the filters that re-index (only `tabs.moved` today).
   */
  guestFilter(ctx: ProjectContext, view: CallView, tabOrder: () => readonly string[] = () => []): GuestFilterContext | undefined {
    if (view.who === 'owner') return undefined
    if (!view.access) throw new Error('refused')
    return this.filterFor(ctx.projectId, view.viewId, view.access, tabOrder)
  }

  /**
   * D-21 for every way a guest's act opens a tab (`tabs.create`, Discuss's new session, 03e B): at most
   * MAX_GUEST_TABS live opened tabs, the opens still spawning counted too (several frames of one socket all run
   * before the first spawn ends). `create` opens it tagged as the guest's (`openedByGuest`); after it the access is
   * read again (gone or downgraded meanwhile: `close` closes it and this throws), then the tab is noted as the
   * guest's (it joins its scope, D-9 lets it close it). Null: `create` opened nothing.
   */
  async openGuestTab<T>(
    channel: string,
    ctx: ProjectContext,
    view: CallView,
    access: GuestOnlyAccess,
    liveTabs: readonly string[],
    create: () => Promise<T | null> | T | null,
    idOf: (tab: T) => string,
    close: (tabId: string) => void
  ): Promise<T | null> {
    const guests = this.guestService()
    if (!guests) throw new Error(`${channel}: refused`)
    const live = new Set(liveTabs)
    const pending = this.guestCreating.get(access.id) ?? 0
    if (guests.openedTabs(access.id).filter((id) => live.has(id)).length + pending >= MAX_GUEST_TABS) {
      throw new Error(`${channel}: a guest may have at most ${MAX_GUEST_TABS} tabs open`)
    }
    this.guestCreating.set(access.id, pending + 1)
    try {
      const tab = await create()
      if (tab === null) return null
      const id = idOf(tab)
      try {
        this.guestAccessNow(channel, ctx, view)
      } catch (err) {
        close(id)
        throw err
      }
      guests.noteOpenedTab(access.id, id)
      return tab
    } finally {
      const left = (this.guestCreating.get(access.id) ?? 1) - 1
      if (left > 0) this.guestCreating.set(access.id, left)
      else this.guestCreating.delete(access.id)
    }
  }

  /**
   * A guest caller's Discuss (03e A, B; overlays/discuss.ts DiscussGuest), undefined for the owner. `allowed` reads
   * the access live (still this project's write guest, still seeing a tab target), false on any doubt; `openTab` is
   * openGuestTab, so a Discuss new session is one of the guest's D-21 tabs. `overlayId` (an overlay's Discuss): the
   * guest also gets `seesOverlay`, the one overlay rule (`overlayVisible`, guest-wiring.ts overlayVisibleOf) over the
   * access read live, false on any doubt or with no rule wired (fail closed).
   */
  discussGuest(channel: string, ctx: ProjectContext, view: CallView, overlayId?: string): DiscussGuest | undefined {
    const access = guestCall(view, channel)
    if (!access) return undefined
    const now = (): GuestOnlyAccess | undefined => {
      const live = this.guestAccessNow(channel, ctx, view)
      return live !== undefined && live.id === access.id ? live : undefined
    }
    return {
      id: access.id,
      viewId: view.viewId,
      allowed: (target) => {
        try {
          const live = now()
          if (!live) return false
          return target.kind === 'new' || this.guestService()?.tabVisible(live.id, target.tabId) === true
        } catch {
          return false
        }
      },
      ...(overlayId !== undefined
        ? {
            seesOverlay: () => {
              try {
                const live = now()
                return live !== undefined && this.guestDeps?.overlayVisible?.(ctx.projectId, overlayId, live) === true
              } catch {
                return false
              }
            }
          }
        : {}),
      openTab: (liveTabs, create, idOf, close) => this.openGuestTab(channel, ctx, view, access, liveTabs, create, idOf, close)
    }
  }

  private filterFor(projectId: string, viewId: ViewId, access: GuestOnlyAccess, tabOrder: () => readonly string[] = () => []): GuestFilterContext {
    const deps = this.guestDeps
    const guests = deps?.guests
    if (!guests) throw new Error('refused')
    return {
      viewId,
      access,
      tabVisible: (tabId) => guests.tabVisible(access.id, tabId),
      pluginVisible: (pluginId) => guests.pluginVisible(projectId, pluginId),
      overlayVisible: (overlayId) => deps?.overlayVisible?.(projectId, overlayId, access) === true,
      personOf: (id) => deps?.personOf?.(id),
      tabOrder,
      projectRoot: () => deps?.projectRoot?.(projectId)
    }
  }

  /** The guest service, for handlers that act on a guest's behalf (D-9, D-21); undefined until wired. */
  guestService(): GuestRouterDeps['guests'] {
    return this.guestDeps?.guests
  }

  /** Presence (02's), for `presence.get`; undefined until wired. */
  presenceService(): GuestRouterDeps['presence'] {
    return this.guestDeps?.presence
  }

  /** Plugin guest access (04's), for `settings.pluginGuestAccessSet`; undefined until wired. */
  pluginAccessService(): GuestRouterDeps['pluginAccess'] {
    return this.guestDeps?.pluginAccess
  }

  /** A handler any window main opened may call (the picker included). */
  handleWindow<C extends InvokeChannel>(
    channel: C,
    handler: (ctx: SenderContext, payload: Req<C>, view: CallView) => Result<C>
  ): void {
    this.register(channel, (caller, payload) => {
      const { ctx, view } = this.authenticate(channel, caller, payload)
      return handler(ctx, payload as Req<C>, view)
    })
  }

  /** A handler that acts on the sender's project; a picker (no project) is refused. */
  handleProject<C extends InvokeChannel>(
    channel: C,
    handler: (ctx: ProjectContext, payload: Req<C>, view: CallView) => Result<C>
  ): void {
    this.register(channel, (caller, payload) => {
      const { ctx, view } = this.authenticate(channel, caller, payload)
      if (ctx.kind !== 'project') {
        this.log(`ipc ${channel}: refused, sender window ${ctx.windowId} has no project`)
        throw new Error(`${channel}: not a project window`)
      }
      return handler({ windowId: ctx.windowId, projectId: ctx.projectId }, payload as Req<C>, view)
    })
  }

  /**
   * Run a remote view's invoke through the same handler an Electron invoke reaches. Always async,
   * like `ipcRenderer.invoke`: a throwing handler rejects. The channel is untrusted text from the
   * frame: an unknown name or a `no`-class channel is refused before any handler runs (authenticate).
   *
   * `live` is the connection's own "socket still open" (connection.ts), asked again here, in the
   * same microtask as the handler: the frame was checked when it arrived, but the handler runs a
   * microtask later, and `ws` emits every frame of one read before any of them runs, so an earlier
   * frame of that read (a Revoke all, or main's own revoke between them) may already have revoked
   * the device and terminated its socket. Nothing is awaited between this check and the handler.
   */
  dispatch(caller: WebCaller, channel: string, payload: unknown, live: () => boolean = () => true): Promise<unknown> {
    return Promise.resolve().then(() => {
      if (!live()) throw new Error('refused, the view is closed')
      if (!remoteAllowed(channel)) {
        // The name is not logged: it is whatever the remote frame sent.
        this.log(`ipc: refused a channel remote views may not call (view ${caller.viewId})`)
        throw new Error('refused')
      }
      // A guest's `no` channel is refused before the lookup too, so a channel with no handler and one with a
      // handler answer a guest the same (design-guests §4); authenticate checks the class again with the role.
      if (caller.who !== 'owner' && guestClassOf(channel).cls === 'no') {
        this.log(`ipc: refused a channel guests may not call (guest view ${caller.viewId})`)
        throw new Error('refused')
      }
      const route = this.routes.get(channel)
      if (!route) {
        this.log(`ipc ${channel}: no handler (view ${caller.viewId})`)
        throw new Error(`${channel}: no handler`)
      }
      return route(caller, payload)
    })
  }

  private register(channel: InvokeChannel, route: Route): void {
    if (this.routes.has(channel)) throw new Error(`second handler for ${channel}`)
    this.routes.set(channel, route)
    // Only the first argument is the payload; extra arguments are dropped, not passed along.
    this.ipc.handle(channel, (event, ...args) => route({ kind: 'electron', event }, args[0]))
  }

  private authenticate(channel: string, caller: Caller, payload: unknown): { ctx: SenderContext; view: CallView } {
    if (caller.kind === 'web') {
      // Checked here as well as in `dispatch`: the router, not each entry point, is the one place a
      // `no`-class channel (host access, native dialogs, the host's own window) is kept from a
      // remote view.
      if (!remoteAllowed(channel)) {
        this.log(`ipc ${channel}: refused for remote view ${caller.viewId}`)
        throw new Error(`${channel}: refused`)
      }
      // The context was bound at handshake and the gateway closes the socket when its window
      // closes, but a frame can still arrive in between (the close and the socket drop race), and
      // the router is the one place for the authority check: a window that is gone, or now holds
      // another project, is refused here, so `tabs.open` can never spawn for a project no window
      // holds any more.
      const { windowId, projectId } = caller.context
      if (!this.isOpenProjectWindow(windowId, projectId)) {
        this.log(`ipc ${channel}: refused, window ${windowId} of remote view ${caller.viewId} is closed`)
        throw new Error(`${channel}: refused`)
      }
      if (caller.who === 'owner') return { ctx: caller.context, view: { viewId: caller.viewId, who: caller.who, remote: true } }
      const access = this.checkGuest(channel, caller, payload)
      return { ctx: caller.context, view: { viewId: caller.viewId, who: caller.who, remote: true, access } }
    }
    const { event } = caller
    if (!event.senderFrame || event.senderFrame.parent !== null) {
      this.log(`ipc ${channel}: refused, not sent by the top frame of webContents ${event.sender.id}`)
      throw new Error(`${channel}: refused`)
    }
    if (!this.isAppPage(event.senderFrame.url)) {
      // Not logged with the URL itself: it may carry whatever the foreign page put in it.
      this.log(`ipc ${channel}: refused, webContents ${event.sender.id} is not on the app page`)
      throw new Error(`${channel}: refused`)
    }
    const ctx = this.resolveSender(event.sender.id)
    if (!ctx) {
      this.log(`ipc ${channel}: refused, unknown sender webContents ${event.sender.id}`)
      throw new Error(`${channel}: refused`)
    }
    return { ctx, view: { viewId: desktopViewId(ctx.windowId), who: 'owner', remote: false } }
  }

  /**
   * A guest's call (design-guests §4), after `remoteAllowed` and the window check: the guest must be live, of
   * this project, allowed the channel's class (GUEST_CLASS, read live with the role), and see every target the
   * request names (the extractor fails closed on a malformed payload). One log line per refusal, no payload.
   */
  private checkGuest(channel: string, caller: WebCaller, payload: unknown): GuestOnlyAccess {
    const refuse = (why: string): never => {
      this.log(`ipc ${channel}: refused for guest view ${caller.viewId} (${why})`)
      throw new Error(`${channel}: refused`)
    }
    const access = this.liveGuest(caller.who, caller.context.projectId)
    if (!access) return refuse('not a live guest of this project')
    const rule = guestClassOf(channel)
    if (!guestRoleAllows(access.role, rule.cls)) return refuse(`class ${rule.cls}, role ${access.role}`)
    const targets = rule.target ? rule.target(payload) : []
    if (targets === undefined) return refuse('malformed target')
    for (const target of targets) {
      if (!this.targetVisible(target, access, caller.context, caller.viewId)) return refuse('target not visible')
    }
    return access
  }

  /** The guest behind `who`, live, when it is a guest of `projectId`; undefined otherwise (gone, other project, no store). */
  private liveGuest(who: Who, projectId: string): GuestOnlyAccess | undefined {
    if (who === 'owner') return undefined
    const access = this.guestDeps?.guests?.access(who)
    if (!access || access.kind !== 'guest' || access.projectId !== projectId) return undefined
    return access
  }

  /** One target of a guest's request (shared/guest-class.ts GuestTarget); a kind with no resolver is refused. */
  private targetVisible(target: GuestTarget, access: GuestOnlyAccess, ctx: ProjectSenderContext, viewId: ViewId): boolean {
    const deps = this.guestDeps
    const guests = deps?.guests
    if (!deps || !guests) return false
    const pluginVisible = (pluginId: string | undefined): boolean => pluginId !== undefined && guests.pluginVisible(ctx.projectId, pluginId)
    if ('tab' in target) return guests.tabVisible(access.id, target.tab)
    if ('plugin' in target) return pluginVisible(target.plugin)
    if ('panel' in target) return pluginVisible(pluginOfPanelKey(target.panel))
    if ('frame' in target) return pluginVisible(deps.frameOwner?.(ctx.projectId, target.frame))
    if ('overlay' in target) return deps.overlayVisible?.(ctx.projectId, target.overlay, access) === true
    if ('ask' in target) {
      const ask = deps.askInfo?.(ctx.windowId, target.ask)
      return ask !== undefined && askVisible(ask.kind, ask.info, access, this.filterFor(ctx.projectId, viewId, access))
    }
    // A group target: no channel a guest may call names one (groups.* writes are `no`).
    return false
  }
}

/** What the core handlers need from the rest of main. */
export interface CoreHandlerDeps {
  /** Project record by id (the sender's own project only; see `window.info`). */
  getProject(id: string): ProjectView | undefined
  recentProjects(): ProjectView[]
  /** Show the native folder dialog (parented to the asking window) and open the choice. */
  openFolderDialog(windowId: number): Promise<boolean>
  openRecent(id: string): void
  /**
   * Show the project picker, or focus it when it is open (WindowManager.showPicker).
   * `callerWindowId` is the asking project window (resolved by the router from the sender): the
   * picker opens as its modal child.
   */
  showPicker(callerWindowId: number): void
  /** Whether a project window is in full screen (window.info for a window restored that way). */
  isFullScreen?(windowId: number): boolean
  /** Whether main created this project window transparent (WindowManager.isTransparent). */
  isTransparent?(windowId: number): boolean
  /**
   * Close this project's window and open it again from the current settings, its tabs restored
   * as after a restart (WindowManager.reopen; main's onProjectClosed queues them).
   */
  reopenWindow?(projectId: string): void
  /** The picker is a modal child of a project window right now. */
  pickerModal?(): boolean
  /** Close the modal picker (its Cancel / Esc). */
  dismissPicker?(): void
  /** Folder dialog, relink the missing project `id` to the choice and open it; false if cancelled. */
  relink(windowId: number, id: string): Promise<boolean>
  /** Forget the missing recent project `id`. */
  forget(id: string): void
  /** The user's home folder as a real path (the picker writes it as `~`). */
  homeDir(): string
  /** The chord the menu's Open Folder accelerator uses in the picker (menu.ts `openFolderKey`). */
  pickerOpenFolderKey(): string | undefined
  /**
   * Hand an already validated http(s) URL to the openExternal adapter (external/open-external.ts) for
   * the calling view: the system browser on the desktop, a clickable notice in a browser view
   * (design-web.md §6.1), never the host's browser in server mode.
   */
  openExternal(url: string, target: OpenTarget): void | Promise<void>
  /**
   * The theme `viewId` shows now (ThemeService.forView): the pick for every view, else by the view's
   * own screen. Never per project.
   */
  currentTheme(viewId: ViewId): Theme
  /**
   * A browser view's reported `prefers-color-scheme` (ThemeService.setViewScheme). Called only for a
   * remote view; absent: ignored.
   */
  setViewScheme?(viewId: ViewId, dark: boolean): void
  /** The app settings the shell page applies itself (AppearanceService.prefs), defaults applied. */
  shellPrefs(): ShellPrefs
  /** The project's commands with keys resolved (main's registry + the user's overrides). */
  commands(projectId: string): CommandsView
  /** Run a plugin command the project's host registered (HostManager.runCommand); rejects otherwise. */
  /**
   * `view`: the remote view that ran it (main's id from the caller), absent for the desktop. `access`: who ran it
   * (the owner, or a guest's role), main's word from the bound caller, which the command's `run(from)` gets.
   */
  runCommand(projectId: string, id: string, view?: ViewId, access?: ViewAccess): Promise<void>
  /**
   * Main runs as a server (server-mode.ts, design-web.md §9): the one flag `projects.close` reads.
   * Absent or false: the desktop, where no view may close a window through the router.
   */
  server?: boolean
  /**
   * Close this project window for every device, as "Close for everyone" does
   * (WindowManager.closeForEveryone): its tabs end and its views get `windowClosed`. `viewId`: the
   * browser view that asked, for the log line.
   */
  closeProjectWindow?(windowId: number, viewId: ViewId): void
}

/**
 * Parse a link a renderer wants opened outside the app (shared/web-url.ts checkWebUrl, the same
 * check as ctx.openExternal's): http and https only, the normalized `href` returned.
 */
export function webUrlOf(value: unknown): string {
  return checkWebUrl(value, { method: 'app.openExternal', maxLength: MAX_EXTERNAL_URL_LENGTH })
}

/** Register the handlers of this task. Later tasks add theirs here too, through the same router. */
export function registerCoreHandlers(router: IpcRouter, deps: CoreHandlerDeps): void {
  router.handleWindow('window.info', (ctx, _payload, view): WindowInfo => {
    const info = windowInfo(ctx)
    // Server mode's desktop view is the hidden page: told so, it never loads a perView overlay's copy
    // (docs/design-overlay-views.md §5). By main's flag and the view it bound, never a payload.
    if (info.kind === 'project' && deps.server === true && !view.remote && isOwner(view)) info.hiddenPage = true
    // D-33: a guest gets the project as { id, name, colour }, never the host's path or record.
    return isOwner(view) ? info : guestWindowInfo(info)
  })
  const windowInfo = (ctx: SenderContext): WindowInfo => {
    if (ctx.kind === 'picker') {
      const key = deps.pickerOpenFolderKey()
      return {
        kind: 'picker',
        home: deps.homeDir(),
        ...(deps.pickerModal?.() ? { modal: true } : {}),
        ...(key ? { openFolderKey: key } : {})
      }
    }
    const project = deps.getProject(ctx.projectId)
    if (!project) throw new Error('window.info: project record is gone')
    return {
      kind: 'project',
      project: summary(project),
      ...(deps.isFullScreen?.(ctx.windowId) ? { fullScreen: true } : {}),
      // From main's own table, never the current setting: the window is what it was made as.
      ...(deps.isTransparent?.(ctx.windowId) ? { transparent: true } : {})
    }
  }

  router.handleWindow('projects.recent', () => deps.recentProjects().map(summary))

  router.handleWindow('projects.openFolder', (ctx) => deps.openFolderDialog(ctx.windowId))

  router.handleWindow('projects.openRecent', (_ctx, payload) => {
    const id: unknown = (payload as { id?: unknown } | undefined)?.id
    if (typeof id !== 'string') throw new Error('projects.openRecent: id must be a string')
    deps.openRecent(id)
  })

  // The top strip's "+". Nothing in the payload: the picker is app-wide and there is one; the
  // window it opens over is the sender's, resolved here and not named by the page.
  router.handleProject('projects.showPicker', (ctx) => {
    deps.showPicker(ctx.windowId)
  })

  // Settings › Window's "Reopen window" (a creation-only setting changed). The window is the
  // sender's, resolved here; nothing in the payload is read, so a page can only ever reopen
  // itself, and the picker (no project) is refused by handleProject.
  router.handleProject('window.reopen', (ctx) => {
    if (!deps.reopenWindow) throw new Error('window.reopen: not available')
    deps.reopenWindow(ctx.projectId)
  })

  // Picker only; main decides whether this picker may be dismissed (a modal one).
  router.handleWindow('projects.closePicker', (ctx) => {
    if (ctx.kind !== 'picker') throw new Error('projects.closePicker: only the picker may close itself')
    deps.dismissPicker?.()
  })

  // `adapted` (design-web.md §9.8): a server's browser view closes its own project window for every
  // device (the in-page confirm is the person's answer; nothing asks again). The window is the one
  // main bound the caller to (ctx), and the payload is never read, so a view naming another project
  // still closes only its own. Allowed only when main runs as a server and the caller is a remote
  // view: on the desktop a browser must not close the host's window (only its own screen, the
  // desktop's close dialog, decides that), and the desktop page has its window's close button.
  router.handleProject('projects.close', (ctx, _payload, view) => {
    if (deps.server !== true || !view.remote || !isOwner(view) || !deps.closeProjectWindow) {
      throw new Error('projects.close: only a browser view of a server may close a project')
    }
    deps.closeProjectWindow(ctx.windowId, view.viewId)
  })

  // Picker only: a project window has no business relinking or forgetting projects.
  router.handleWindow('projects.relink', (ctx, payload) => {
    if (ctx.kind !== 'picker') throw new Error('projects.relink: only the picker may relink')
    const id: unknown = (payload as { id?: unknown } | undefined)?.id
    if (typeof id !== 'string') throw new Error('projects.relink: id must be a string')
    return deps.relink(ctx.windowId, id)
  })

  router.handleWindow('projects.forget', (ctx, payload) => {
    if (ctx.kind !== 'picker') throw new Error('projects.forget: only the picker may forget')
    const id: unknown = (payload as { id?: unknown } | undefined)?.id
    if (typeof id !== 'string') throw new Error('projects.forget: id must be a string')
    deps.forget(id)
  })

  // `adapted`: decided by the view main bound to the call, never by the payload. The adapter turns a
  // browser view's call into a notice in that view (external/open-external.ts).
  router.handleWindow('app.openExternal', async (ctx, payload, view) => {
    const url = webUrlOf((payload as { url?: unknown } | undefined)?.url)
    await deps.openExternal(url, { windowId: ctx.windowId, viewId: view.viewId })
  })

  // Read-only: any of our windows may ask. `adapted`: answered for the view main bound to the call
  // (a browser's own appearance with no pick, design-web.md §5.7), never by the payload. Changes
  // arrive as `theme.changed`, per view.
  router.handleWindow('theme.get', (_ctx, _payload, view) => deps.currentTheme(view.viewId))
  // `adapted`: a browser view's own appearance. Taken only from a remote view (`view.remote`, main's
  // binding): the desktop page follows nativeTheme, and a desktop call is ignored rather than
  // refused (the shared shell code may report from either). It can only pick between the two
  // built-ins for this one view.
  router.handleWindow('theme.scheme', (_ctx, payload, view) => {
    const dark = fields('theme.scheme', payload).dark
    if (typeof dark !== 'boolean') throw new Error('theme.scheme: dark must be a boolean')
    if (!view.remote) return
    deps.setViewScheme?.(view.viewId, dark)
  })
  // Same shape: app-wide and read-only; the picker loads the same page and asks too. Changes
  // arrive as `prefs.changed`.
  router.handleWindow('prefs.get', () => deps.shellPrefs())

  // The project comes from the sender; plugin commands are per project.
  router.handleProject('commands.list', (ctx, _payload, view) => {
    const list = deps.commands(ctx.projectId)
    const guest = router.guestFilter(ctx, view)
    return guest ? guestCommands(list, guest) : list
  })

  // Plugin commands only: they run in the sender's project's host, which main looks up itself.
  // Core commands run in the renderer and have no business here. A remote view's run carries that
  // view (the caller main bound, never the payload), so what the command opens or focuses shows
  // on that screen (design-web.md §5.3, origin-view.ts).
  router.handleProject('commands.run', async (ctx, payload, view) => {
    const id: unknown = (payload as { id?: unknown } | undefined)?.id
    if (typeof id !== 'string' || id.length > 200 || !id.includes('/')) {
      throw new Error('commands.run: id must name a plugin command')
    }
    // Who ran it, for the plugin's `run(from)`: a plugin that acts on the owner's things (Annotate opens the owner's
    // tab's reply) refuses a guest by it. From the caller main bound (a guest's live role), never the payload.
    const access: ViewAccess | undefined = isOwner(view) ? 'owner' : view.access?.role
    if (access === undefined) throw new Error('commands.run: refused')
    await deps.runCommand(ctx.projectId, id, remoteViewOf(view), access)
  })
}

/** What the plugin panel handlers need (panel-ports.ts, host-manager.ts). */
export interface PanelHandlerDeps {
  /** Connect a panel instance of the calling view (PanelPortHub.connect); false when refused. */
  connect(projectId: string, viewId: ViewId, panelKey: unknown, nonce: unknown): boolean
  /** Start the project's plugin host again if it gave up (HostManager.restartStopped). */
  restartHost(projectId: string): Promise<void>
  /**
   * A header action click (HostManager.panelAction); false when the host dropped it. `view`: the
   * remote view it came from (main's id from the caller), absent for the desktop.
   */
  panelAction(projectId: string, panelKey: string, actionId: string, view?: ViewId): boolean
}

/**
 * Plugin panel handlers. The project and window are the sender's; the panel key and nonce are
 * passed on as renderer input, and PanelPortHub only looks them up inside that project.
 */
export function registerPanelHandlers(router: IpcRouter, deps: PanelHandlerDeps): void {
  // The port goes back to the view that asked (main's id from the caller, design-web.md §5.3).
  router.handleProject('panels.connect', (ctx, payload, view) => {
    const { panelKey, nonce } = fields('panels.connect', payload)
    return deps.connect(ctx.projectId, view.viewId, panelKey, nonce)
  })
  router.handleProject('plugins.restart', (ctx) => deps.restartHost(ctx.projectId))
  // The project is the sender's; the key and id are only looked up in that project's host
  // (HostApi.panelAction), which delivers nothing but an action its plugin set there. The caps
  // keep a junk payload from being carried any further. The view is the caller's, as for commands.run.
  router.handleProject('panels.action', (ctx, payload, view) => {
    const { panelKey, actionId } = fields('panels.action', payload)
    if (typeof panelKey !== 'string' || panelKey.length > 300 || typeof actionId !== 'string' || actionId.length > 40) {
      throw new Error('panels.action: panelKey and actionId must be short strings')
    }
    return deps.panelAction(ctx.projectId, panelKey, actionId, remoteViewOf(view))
  })
}

/** What the slot frame handlers need (panel-ports.ts, layout-service.ts). */
export interface SlotHandlerDeps {
  /** Connect a slot frame of the calling view (PanelPortHub.connectSlot); false when refused. */
  connect(projectId: string, viewId: ViewId, frameId: unknown, nonce: unknown): boolean
  /** The calling view's shell unmounted the frame (PanelPortHub.disconnectSlot): only that view's instance. */
  disconnect(projectId: string, viewId: ViewId, frameId: string): void
  /** The frame's page asked for a height (LayoutService.setSlotHeight); false when refused. */
  setHeight(projectId: string, frameId: string, height: number): boolean
}

/**
 * Slot frames (design-next §2): the shell asks for a frame's port, says when it unmounted one,
 * and passes on a page's `ccPanel.slot.setHeight`. The project and window are the sender's; the
 * frame id is renderer input, capped here and only looked up in that project's frames by main.
 */
export function registerSlotHandlers(router: IpcRouter, deps: SlotHandlerDeps): void {
  const frameIdOf = (channel: string, payload: unknown): string => {
    const { frameId } = fields(channel, payload)
    if (typeof frameId !== 'string' || frameId.length > 40) throw new Error(`${channel}: frameId must be a short string`)
    return frameId
  }
  // Keyed by the calling view: each view's frame of an id is its own instance (design-web.md §5.3).
  router.handleProject('slots.connect', (ctx, payload, view) => {
    const frameId = frameIdOf('slots.connect', payload)
    return deps.connect(ctx.projectId, view.viewId, frameId, fields('slots.connect', payload).nonce)
  })
  router.handleProject('slots.disconnect', (ctx, payload, view) => {
    deps.disconnect(ctx.projectId, view.viewId, frameIdOf('slots.disconnect', payload))
    return null
  })
  router.handleProject('slots.height', (ctx, payload, view) => {
    const frameId = frameIdOf('slots.height', payload)
    const { height } = fields('slots.height', payload)
    if (typeof height !== 'number' || !Number.isFinite(height)) throw new Error('slots.height: height must be a number')
    // A slot's height is the shared layout's (every view of the window, the owner's included): a read guest only
    // watches, so its frame's report changes nothing (03e E). A write guest's counts like the owner's.
    if (guestCall(view, 'slots.height')?.role === 'read') return false
    return deps.setHeight(ctx.projectId, frameId, height)
  })
}

/** What the page tab frame handlers need (index.ts, panel-ports.ts). */
export interface PageTabHandlerDeps {
  /**
   * The `cc-plugin://` URL of the page the tab's plugin's manifest names for its type, when `tabId`
   * is a page tab of the project whose plugin is on there and still declares the type.
   */
  src(projectId: string, tabId: string): string | undefined
  /** Connect a page tab's frame in the calling view (PanelPortHub.connectPageTab); false when refused. */
  connect(projectId: string, viewId: ViewId, tabId: string, nonce: unknown): boolean
  /** The calling view's shell unmounted the frame (PanelPortHub.disconnectPageTab): only that view's instance. */
  disconnect(projectId: string, viewId: ViewId, tabId: string): void
  /**
   * The calling view's page of `tabId` holds unsaved changes or not (TabManager.setPageDirty): per
   * (tab, view), for a page tab of the project only.
   */
  dirty(projectId: string, viewId: ViewId, tabId: string, dirty: boolean): void
  /** The titles of the project's page tabs dirty in any view. */
  unsaved(projectId: string): string[]
  /**
   * Ask Claude from a page tab (PageTabDiscuss.discuss): the caller is the window, project and view
   * main bound the sender to; the tab id, question and target are renderer input, checked there.
   */
  discuss(
    caller: { windowId: number; projectId: string; viewId: ViewId },
    tabId: string,
    question: unknown,
    target: unknown,
    guest?: DiscussGuest
  ): Promise<DiscussAnswer>
  /** Server mode: the window's own page is the hidden page, which never mounts a page tab. */
  server: boolean
}

/**
 * Page tab frames (design-editor.md §1 "Frame lifetime"): the page a tab shows, its port and its
 * unmount. The project and view are the sender's; the tab id is renderer input, capped here and only
 * looked up in that project's tabs by main. In server mode the desktop view is the hidden page, which
 * nothing looks at: it gets no page and no port, so a page tab never runs its page there (§1 "never
 * mounted in server mode's hidden page"); the browsers mount their own.
 */
export function registerPageTabHandlers(router: IpcRouter, deps: PageTabHandlerDeps): void {
  const tabIdShort = (channel: string, payload: unknown): string => {
    const tabId = tabIdOf(channel, payload)
    if (tabId.length > MAX_ID_CHARS) throw new Error(`${channel}: tabId must be a short string`)
    return tabId
  }
  const hiddenPage = (view: CallView): boolean => deps.server && !view.remote
  router.handleProject('pageTabs.src', (ctx, payload, view) => {
    const tabId = tabIdShort('pageTabs.src', payload)
    if (hiddenPage(view)) return null
    return deps.src(ctx.projectId, tabId) ?? null
  })
  router.handleProject('pageTabs.connect', (ctx, payload, view) => {
    const tabId = tabIdShort('pageTabs.connect', payload)
    if (hiddenPage(view)) return false
    return deps.connect(ctx.projectId, view.viewId, tabId, fields('pageTabs.connect', payload).nonce)
  })
  router.handleProject('pageTabs.disconnect', (ctx, payload, view) => {
    deps.disconnect(ctx.projectId, view.viewId, tabIdShort('pageTabs.disconnect', payload))
    return null
  })
  // Dirty per view (design-editor.md §1 "Dirty and close"): the view is the sender, never a payload
  // field. The hidden page mounts no page tab, so whatever it says is nothing.
  router.handleProject('pageTabs.dirty', (ctx, payload, view) => {
    const tabId = tabIdShort('pageTabs.dirty', payload)
    const { dirty } = fields('pageTabs.dirty', payload)
    if (typeof dirty !== 'boolean') throw new Error('pageTabs.dirty: dirty must be a boolean')
    if (hiddenPage(view)) return null
    deps.dirty(ctx.projectId, view.viewId, tabId, dirty)
    return null
  })
  router.handleProject('pageTabs.unsaved', (ctx, _payload, view) => {
    const unsaved = deps.unsaved(ctx.projectId)
    const guest = router.guestFilter(ctx, view)
    return guest ? guestTabIds(unsaved, guest) : unsaved
  })
  // Ask Claude (design-editor.md §4): the hidden page shows no page tab, so it has nothing to ask about.
  router.handleProject('pageTabs.discuss', (ctx, payload, view) => {
    const tabId = tabIdShort('pageTabs.discuss', payload)
    if (hiddenPage(view)) return { ok: false, error: 'Ask Claude is not available here' }
    const { question, target } = fields('pageTabs.discuss', payload)
    const guest = router.discussGuest('pageTabs.discuss', ctx, view)
    const caller = { windowId: ctx.windowId, projectId: ctx.projectId, viewId: view.viewId }
    return guest === undefined ? deps.discuss(caller, tabId, question, target) : deps.discuss(caller, tabId, question, target, guest)
  })
}

/** What the plugin settings page handlers need (index.ts, panel-ports.ts). */
export interface SettingsPageHandlerDeps {
  /** The page's URL for the sender's project, or that the plugin does not run there; null when it has no such page. */
  info(projectId: string, pluginId: string, scope: SettingsPageScope): SettingsPageInfo | null
  /** Connect the page in the calling view (PanelPortHub.connectSettingsPage); false when refused. */
  connect(projectId: string, viewId: ViewId, pluginId: string, scope: SettingsPageScope, nonce: unknown): boolean
  /** The calling view's shell unmounted the page (PanelPortHub.disconnectSettingsPage): ends it only when that view holds it. */
  disconnect(projectId: string, viewId: ViewId, pluginId: string): void
}

/**
 * A plugin's html settings page (design-next §5.4): its URL, its port and its unmount. The project
 * and window are the sender's; the plugin id and scope are renderer input, checked for shape here
 * and only looked up by main.
 */
export function registerSettingsPageHandlers(router: IpcRouter, deps: SettingsPageHandlerDeps): void {
  const pluginIdOf = (channel: string, payload: unknown): string => {
    const { pluginId } = fields(channel, payload)
    if (typeof pluginId !== 'string' || pluginId.length > PLUGIN_ID_MAX_LENGTH || !PLUGIN_ID_PATTERN.test(pluginId)) {
      throw new Error(`${channel}: pluginId must be a plugin id`)
    }
    return pluginId
  }
  const scopeOf = (channel: string, payload: unknown): SettingsPageScope => {
    const { scope } = fields(channel, payload)
    if (!isSettingsPageScope(scope)) throw new Error(`${channel}: scope must be "app" or "project"`)
    return scope
  }
  router.handleProject('settingsPage.info', (ctx, payload) =>
    deps.info(ctx.projectId, pluginIdOf('settingsPage.info', payload), scopeOf('settingsPage.info', payload))
  )
  router.handleProject('settingsPage.connect', (ctx, payload, view) =>
    deps.connect(
      ctx.projectId,
      view.viewId,
      pluginIdOf('settingsPage.connect', payload),
      scopeOf('settingsPage.connect', payload),
      fields('settingsPage.connect', payload).nonce
    )
  )
  router.handleProject('settingsPage.disconnect', (ctx, payload, view) => {
    deps.disconnect(ctx.projectId, view.viewId, pluginIdOf('settingsPage.disconnect', payload))
    return null
  })
}

/**
 * What the settings handlers need (SettingsService implements it). Every method takes renderer
 * input as `unknown` and checks it itself; the router only passes fields on, with the sender's
 * window id where a native dialog opens.
 */
export interface SettingsHandlerDeps {
  projects(): SettingsProject[]
  openProject(id: unknown): void
  relinkProject(windowId: number, id: string): Promise<boolean>
  removeProject(id: unknown): void
  /** The Plugins page's rows for the sender's project (04: its guest visibility is per project). */
  plugins(projectId: string): PluginView[]
  installPlugin(url: unknown, tag: unknown): Promise<PluginView>
  linkPlugin(windowId: number): Promise<boolean>
  updatePlugin(id: unknown, tag: unknown): Promise<PluginView>
  uninstallPlugin(id: unknown): Promise<void>
  /** "Off in all projects" of a bundled plugin; the service refuses any other id. */
  setBundledOff(id: unknown, off: unknown): Promise<void>
  marketplace(): MarketplaceView
  installMarketplace(indexUrl: unknown, id: unknown, expect: unknown): Promise<PluginView>
  updateMarketplace(indexUrl: unknown, id: unknown, expect: unknown): Promise<PluginView>
  /** "Update all": the service checks the list (shape, cap, duplicates) and every item as a single update. */
  updateAllMarketplace(items: unknown): Promise<MarketplaceUpdateAllResult>
  refreshMarketplace(): Promise<MarketplaceView>
  /** A listing's preview bytes, or null; the service finds the entry in main's own index state. */
  marketplacePreview(indexUrl: unknown, id: unknown): Promise<Uint8Array | null>
  setMarketplaceUrls(urls: unknown): Promise<MarketplaceView>
  /** `secrets`: the form's secret edits (SecretEdits), checked by the service like `values`. */
  savePluginSettings(id: unknown, values: unknown, secrets: unknown): Promise<PluginSettingsSaveResult>
  /** The global values of a plugin's project fields (SettingsService.saveProjectDefaults), checked like the app ones. */
  saveProjectDefaults(id: unknown, values: unknown, secrets: unknown): Promise<PluginSettingsSaveResult>
  /** A plugin's caps (SettingsService.pluginLimits); the store checks the id. */
  pluginLimits(id: unknown): PluginLimitsView
  /** Change a plugin's caps (SettingsService.setPluginLimits); the store checks everything. */
  setPluginLimits(id: unknown, set: unknown, reset: unknown): PluginLimitsView
  /** The global value of each cap (SettingsService.globalPluginLimits). */
  globalPluginLimits(): GlobalPluginLimitsView
  /** Change the global values (SettingsService.setGlobalPluginLimits); the store checks everything. */
  setGlobalPluginLimits(set: unknown, reset: unknown): GlobalPluginLimitsView
}

/**
 * Settings overlay handlers. The overlay lives in a project window, so these are
 * project handlers (a picker has no settings screen); the data they act on is app-wide. Nothing
 * a payload names is trusted: ids are looked up in main's own tables inside the service.
 */
export function registerSettingsHandlers(router: IpcRouter, deps: SettingsHandlerDeps, options: { server?: boolean } = {}): void {
  const idOf = (channel: string, payload: unknown): unknown => fields(channel, payload).id
  // The confirmation's repo and commit must travel with an install: a call without them would skip the check.
  const expectOf = (v: unknown): { repo: unknown; commit: unknown } => {
    if (typeof v !== 'object' || v === null) throw new Error('bad payload: the shown repository and commit are missing')
    const { repo, commit } = v as Record<string, unknown>
    return { repo, commit }
  }

  router.handleProject('settings.projects', () => deps.projects())
  // `adapted`: opening a project makes its window on the host's screen. A browser view of a desktop
  // may not put windows on the person's screen (design-web.md §2.3); in server mode the window is the
  // hidden page and a browser is the only screen, so it may. Decided by the view main bound the call
  // to and main's own `server` flag, never by the payload.
  router.handleProject('settings.projectOpen', (_ctx, payload, view) => {
    if ((view.remote && options.server !== true) || !isOwner(view)) throw new Error('settings.projectOpen: refused for a browser view outside server mode')
    deps.openProject(idOf('settings.projectOpen', payload))
  })
  router.handleProject('settings.projectRelink', (ctx, payload) => {
    const id = idOf('settings.projectRelink', payload)
    if (typeof id !== 'string') throw new Error('settings.projectRelink: id must be a string')
    return deps.relinkProject(ctx.windowId, id)
  })
  router.handleProject('settings.projectRemove', (_ctx, payload) => {
    deps.removeProject(idOf('settings.projectRemove', payload))
  })

  router.handleProject('settings.plugins', (ctx) => deps.plugins(ctx.projectId))
  router.handleProject('settings.pluginInstall', (_ctx, payload) => {
    const p = fields('settings.pluginInstall', payload)
    return deps.installPlugin(p.url, p.tag)
  })
  router.handleProject('settings.pluginLink', (ctx) => deps.linkPlugin(ctx.windowId))
  router.handleProject('settings.pluginUpdate', (_ctx, payload) => {
    const p = fields('settings.pluginUpdate', payload)
    return deps.updatePlugin(p.id, p.tag)
  })
  router.handleProject('settings.pluginUninstall', (_ctx, payload) =>
    deps.uninstallPlugin(idOf('settings.pluginUninstall', payload))
  )
  router.handleProject('settings.pluginBundledOff', (_ctx, payload) => {
    const p = fields('settings.pluginBundledOff', payload)
    return deps.setBundledOff(p.id, p.off)
  })
  router.handleProject('settings.marketplace', () => deps.marketplace())
  router.handleProject('settings.marketplaceInstall', (_ctx, payload) => {
    const p = fields('settings.marketplaceInstall', payload)
    return deps.installMarketplace(p.indexUrl, p.id, expectOf(p.expect))
  })
  router.handleProject('settings.marketplaceUpdate', (_ctx, payload) => {
    const p = fields('settings.marketplaceUpdate', payload)
    return deps.updateMarketplace(p.indexUrl, p.id, expectOf(p.expect))
  })
  router.handleProject('settings.marketplaceUpdateAll', (_ctx, payload) =>
    deps.updateAllMarketplace(fields('settings.marketplaceUpdateAll', payload).items)
  )
  router.handleProject('settings.marketplaceRefresh', () => deps.refreshMarketplace())
  router.handleProject('settings.marketplacePreview', (_ctx, payload) => {
    const p = fields('settings.marketplacePreview', payload)
    return deps.marketplacePreview(p.indexUrl, p.id)
  })
  router.handleProject('settings.marketplaceSetUrls', (_ctx, payload) =>
    deps.setMarketplaceUrls(fields('settings.marketplaceSetUrls', payload).urls)
  )
  router.handleProject('settings.pluginSettingsSave', (_ctx, payload) => {
    const p = fields('settings.pluginSettingsSave', payload)
    return deps.savePluginSettings(p.id, p.values, p.secrets)
  })
  router.handleProject('settings.pluginProjectDefaultsSave', (_ctx, payload) => {
    const p = fields('settings.pluginProjectDefaultsSave', payload)
    return deps.saveProjectDefaults(p.id, p.values, p.secrets)
  })
  // A plugin's caps (design-rooms.md §6). The read is any view's. The write is `adapted`: raising a cap widens what a
  // plugin may do on the host, so a browser of a desktop is refused (the person changes it at the desktop); in server
  // mode a browser is the only screen and may. Decided by the view main bound the call to and main's own flag.
  router.handleProject('plugins.limits.get', (_ctx, payload) => deps.pluginLimits(idOf('plugins.limits.get', payload)))
  router.handleProject('plugins.limits.set', (_ctx, payload, view) => {
    if ((view.remote && options.server !== true) || !isOwner(view)) throw new Error('plugins.limits.set: refused for a browser view outside server mode')
    const p = fields('plugins.limits.set', payload)
    return deps.setPluginLimits(p.id, p.set, p.reset)
  })
  // The global values (Settings › General): the same rule, since a global raise widens every plugin without an override.
  router.handleProject('plugins.globalLimits.get', () => deps.globalPluginLimits())
  router.handleProject('plugins.globalLimits.set', (_ctx, payload, view) => {
    if ((view.remote && options.server !== true) || !isOwner(view)) throw new Error('plugins.globalLimits.set: refused for a browser view outside server mode')
    const p = fields('plugins.globalLimits.set', payload)
    return deps.setGlobalPluginLimits(p.set, p.reset)
  })
}

/** Plugin services on the Plugins page (ServiceChoices, main/plugins/service-choices.ts). */
export interface ServiceHandlerDeps {
  /** Service status (and the open-file pick) of the sender's project. */
  status(projectId: string): Promise<PluginServicesView>
  /** The names arrive unchecked (the service checks them); the project is the sender's. */
  setProvider(projectId: string, service: unknown, pluginId: unknown): Promise<void>
}

/**
 * The Plugins page's service channels. Project handlers like the rest of Settings: the project is
 * the asking window's (ctx.projectId), never one from the payload, so a window reads and picks
 * providers only for itself.
 */
export function registerServiceHandlers(router: IpcRouter, deps: ServiceHandlerDeps): void {
  router.handleProject('settings.pluginServices', (ctx) => deps.status(ctx.projectId))
  router.handleProject('settings.pluginServiceProvider', (ctx, payload) => {
    const p = fields('settings.pluginServiceProvider', payload)
    return deps.setProvider(ctx.projectId, p.service, p.pluginId)
  })
}

/**
 * What the "This Project", "General" and "Appearance" handlers need (ProjectSettingsService and
 * AppearanceService, joined in main's index.ts). A per-project method gets the sender's project id
 * from the router, never from the payload; the payload's fields arrive as `unknown` and the
 * service checks them.
 */
export interface ProjectSettingsHandlerDeps {
  projectView(projectId: string): ProjectSettingsView
  setPluginEnabled(projectId: string, pluginId: unknown, enabled: unknown): Promise<void>
  saveProjectPluginSettings(projectId: string, pluginId: unknown, values: unknown, secrets: unknown): Promise<PluginSettingsSaveResult>
  movePanel(projectId: string, panelKey: unknown, zone: unknown): void
  /** Set or clear the project's colour (ProjectSettingsService.setColor checks the value). */
  setProjectColor(projectId: string, value: unknown): ProjectColor | null
  /** `viewId`: the calling view, whose theme "Showing ..." names (it differs per screen with no pick). */
  appearance(projectId: string, viewId: ViewId): AppearanceView
  setTheme(id: unknown): void
  setKey(projectId: string, commandId: unknown, chord: unknown): void
  setTabExit(value: unknown): void
  setClaudeTabOnOpen(value: unknown): void
  setSessionGist(value: unknown): void
  setStatusLineUsage(value: unknown): void
  setKeepAwake(value: unknown): void
  setDiscussPrompt(value: unknown): void
  /** This window's own project (ProjectSettingsService.setDiscussPrompt checks the value). */
  setProjectDiscussPrompt(projectId: string, value: unknown): void
  setNotificationSounds(value: unknown): void
  /** The "Sound" dropdown: built-ins, then the OS sound folders as listed now (SystemSounds.groups). */
  notificationSoundOptions(): Promise<NotificationSoundGroup[]>
  /** AppearanceService.setNotificationSound checks the id (a system one against a fresh listing). */
  setNotificationSound(value: unknown): Promise<void>
  /** A system sound's bytes for an id main finds in a fresh listing (SystemSounds.read); null otherwise. */
  notificationSoundData(id: unknown): Promise<NotificationSoundData | null>
  setZoneAutoHide(value: unknown): void
  setMinTerminalWidth(value: unknown): void
  /** AppSettings.confirmTabClose with the default applied. */
  confirmTabClose(): boolean
  setConfirmTabClose(value: unknown): void
  setTabCloseSide(value: unknown): void
  setTerminalFont(value: unknown): void
  setWindowBackground(value: unknown): void
  /** Replace one level's new-tab menu entries (TabCommandsService.set checks everything). */
  setTabCommands(projectId: string, level: unknown, entries: unknown): TabCommandEntry[]
}

export function registerProjectSettingsHandlers(router: IpcRouter, deps: ProjectSettingsHandlerDeps, options: { server?: boolean } = {}): void {
  router.handleProject('settings.project', (ctx) => deps.projectView(ctx.projectId))
  router.handleProject('settings.projectPluginEnable', (ctx, payload) => {
    const p = fields('settings.projectPluginEnable', payload)
    return deps.setPluginEnabled(ctx.projectId, p.pluginId, p.enabled)
  })
  router.handleProject('settings.projectPluginSettingsSave', (ctx, payload) => {
    const p = fields('settings.projectPluginSettingsSave', payload)
    return deps.saveProjectPluginSettings(ctx.projectId, p.pluginId, p.values, p.secrets)
  })
  router.handleProject('settings.projectPanelMove', (ctx, payload) => {
    const p = fields('settings.projectPanelMove', payload)
    deps.movePanel(ctx.projectId, p.panelKey, p.zone)
  })
  // The sender's own project, whatever the payload says: a window colours only itself. (The
  // picker, which lists every project, has no way to set one: handleProject refuses it.)
  router.handleProject('settings.projectColorSet', (ctx, payload) =>
    deps.setProjectColor(ctx.projectId, fields('settings.projectColorSet', payload).value)
  )
  router.handleProject('settings.appearance', (ctx, _payload, view) => deps.appearance(ctx.projectId, view.viewId))
  router.handleProject('settings.themeSet', (_ctx, payload) => {
    deps.setTheme(fields('settings.themeSet', payload).id)
  })
  router.handleProject('settings.keySet', (ctx, payload) => {
    const p = fields('settings.keySet', payload)
    deps.setKey(ctx.projectId, p.commandId, p.chord)
  })
  router.handleProject('settings.tabExitSet', (_ctx, payload) => {
    deps.setTabExit(fields('settings.tabExitSet', payload).value)
  })
  router.handleProject('settings.claudeTabOnOpenSet', (_ctx, payload) => {
    deps.setClaudeTabOnOpen(fields('settings.claudeTabOnOpenSet', payload).value)
  })
  router.handleProject('settings.sessionGistSet', (_ctx, payload) => {
    deps.setSessionGist(fields('settings.sessionGistSet', payload).value)
  })
  router.handleProject('settings.statusLineUsageSet', (_ctx, payload) => {
    deps.setStatusLineUsage(fields('settings.statusLineUsageSet', payload).value)
  })
  // `adapted`: whether the host's computer may idle-sleep is the person's at that computer. A browser of a desktop is
  // refused (turning it on keeps the host up, and reachable, for longer); in server mode a browser is the only screen
  // and may. Decided by the view main bound the call to and main's own flag, like plugins.globalLimits.set.
  router.handleProject('settings.keepAwakeSet', (_ctx, payload, view) => {
    if ((view.remote && options.server !== true) || !isOwner(view)) throw new Error('settings.keepAwakeSet: refused for a browser view outside server mode')
    deps.setKeepAwake(fields('settings.keepAwakeSet', payload).value)
  })
  router.handleProject('settings.discussPromptSet', (_ctx, payload) => {
    deps.setDiscussPrompt(fields('settings.discussPromptSet', payload).value)
  })
  // The sender's own project, whatever the payload says (like the colour).
  router.handleProject('settings.projectDiscussPromptSet', (ctx, payload) => {
    deps.setProjectDiscussPrompt(ctx.projectId, fields('settings.projectDiscussPromptSet', payload).value)
  })
  router.handleProject('settings.notificationSoundsSet', (_ctx, payload) => {
    deps.setNotificationSounds(fields('settings.notificationSoundsSet', payload).value)
  })
  router.handleProject('settings.notificationSoundOptions', () => deps.notificationSoundOptions())
  router.handleProject('settings.notificationSoundSet', (_ctx, payload) =>
    deps.setNotificationSound(fields('settings.notificationSoundSet', payload).value)
  )
  // The page plays a picked system sound (a chime, the Play button) with these bytes. The id is
  // only a claim: main finds it in a fresh listing of its own folders or answers null.
  router.handleProject('notify.soundData', (_ctx, payload) => deps.notificationSoundData(fields('notify.soundData', payload).id))
  router.handleProject('settings.zoneAutoHideSet', (_ctx, payload) => {
    deps.setZoneAutoHide(fields('settings.zoneAutoHideSet', payload).value)
  })
  router.handleProject('settings.minTerminalWidthSet', (_ctx, payload) => {
    deps.setMinTerminalWidth(fields('settings.minTerminalWidthSet', payload).value)
  })
  router.handleProject('settings.confirmTabClose', () => deps.confirmTabClose())
  router.handleProject('settings.confirmTabCloseSet', (_ctx, payload) => {
    deps.setConfirmTabClose(fields('settings.confirmTabCloseSet', payload).value)
  })
  router.handleProject('settings.tabCloseSideSet', (_ctx, payload) => {
    deps.setTabCloseSide(fields('settings.tabCloseSideSet', payload).value)
  })
  router.handleProject('settings.terminalFontSet', (_ctx, payload) => {
    deps.setTerminalFont(fields('settings.terminalFontSet', payload).value)
  })
  router.handleProject('settings.windowBackgroundSet', (_ctx, payload) => {
    deps.setWindowBackground(fields('settings.windowBackgroundSet', payload).value)
  })
  // The project level is the sender's project, as everywhere; the payload names only the level.
  router.handleProject('settings.tabCommandsSet', (ctx, payload) => {
    const p = fields('settings.tabCommandsSet', payload)
    return deps.setTabCommands(ctx.projectId, p.level, p.entries)
  })
}

/** The update notice and its Settings toggle (UpdateChecker, main/updates/update-check.ts). */
export interface UpdateHandlerDeps {
  state(): UpdateState
  setEnabled(value: boolean): void
  /** `version` is a string the renderer sent, not yet compared with the offer. */
  dismiss(version: string): void
  /**
   * Opens the release page of the available version, which main built; nothing from a renderer.
   * `target`: the asking window and view, as the router bound them, for the openExternal adapter (a
   * browser view gets a clickable notice instead, design-web.md §6.1).
   */
  openRelease(target: OpenTarget): void | Promise<void>
}

export function registerUpdateHandlers(router: IpcRouter, deps: UpdateHandlerDeps): void {
  router.handleWindow('updates.state', () => deps.state())
  router.handleProject('updates.setEnabled', (_ctx, payload) => {
    const value = (payload as { value?: unknown } | undefined)?.value
    if (typeof value !== 'boolean') throw new Error('updates.setEnabled: value must be a boolean')
    deps.setEnabled(value)
  })
  // A wrong type is ignored, not an error, as any other version that is not on offer is.
  router.handleWindow('updates.dismiss', (_ctx, payload) => {
    const version = (payload as { version?: unknown } | undefined)?.version
    if (typeof version === 'string') deps.dismiss(version)
  })
  // No payload is read: the URL is main's own.
  router.handleWindow('updates.openRelease', (ctx, _payload, view) => deps.openRelease({ windowId: ctx.windowId, viewId: view.viewId }))
}

/** A server's in-page notices (notifier.ts PageNoticeBackend, design-web.md §9.9). */
export interface NoticeHandlerDeps {
  /** Main's server flag: in-page notices exist only then; on the desktop notices are the OS's. */
  server: boolean
  /** The action of a notice main shows in `windowId` (or app-wide); false for any other id. */
  click(windowId: number, requestId: string): boolean
  /** The ✕ of such a notice; false for any other id. */
  dismiss(windowId: number, requestId: string): boolean
}

/**
 * `adapted`: a click or ✕ from a browser view of a server, for a notice of the window main bound the
 * view to (ctx), never one the payload names, so an id of another window's notice settles nothing.
 * Refused outright on the desktop (a remote view there sees no notice, and the OS's are clicked on the
 * host) and from the hidden page, which never shows one: a click there is nobody's.
 */
export function registerNoticeHandlers(router: IpcRouter, deps: NoticeHandlerDeps): void {
  for (const channel of ['notices.click', 'notices.dismiss'] as const) {
    router.handleProject(channel, (ctx, payload, view) => {
      if (!deps.server || !view.remote || !isOwner(view)) throw new Error(`${channel}: only a browser view of a server shows in-page notices`)
      const { requestId } = fields(channel, payload)
      if (typeof requestId !== 'string') throw new Error(`${channel}: requestId must be a string`)
      return channel === 'notices.click' ? deps.click(ctx.windowId, requestId) : deps.dismiss(ctx.windowId, requestId)
    })
  }
}

/** A plugin's OAuth sign-in settled by a pasted address (oauth/plugin-oauth.ts, design-web.md §9.9). */
export interface OAuthPasteHandlerDeps {
  /** Main's server flag: the paste box exists only then; on the desktop the loopback gets the redirect. */
  server: boolean
  /** PluginOAuth.paste: true when it settled the sign-in `signIn` of `windowId`; the payload's fields unchecked. */
  paste(windowId: number, signIn: unknown, url: unknown): boolean
}

/**
 * `adapted`: a paste from a browser view of a server, for a sign-in of the window main bound the view
 * to (ctx), never one the payload names. Everything else gets the same answer as a wrong address
 * (OAUTH_PASTE_REFUSED, never the address): a remote view on the desktop (where `ctx.oauth` from a
 * browser is refused anyway, and the redirect reaches the loopback), the desktop page in either mode
 * (it shows no box), a malformed payload. Answered, not thrown, so no error line carries the payload.
 */
export function registerOAuthPasteHandlers(router: IpcRouter, deps: OAuthPasteHandlerDeps): void {
  const refused: OAuthPasteAnswer = { ok: false, error: OAUTH_PASTE_REFUSED }
  router.handleProject('oauth.paste', (ctx, payload, view): OAuthPasteAnswer => {
    if (!deps.server || !view.remote || !isOwner(view)) return refused
    const { signIn, url } = isPlainObject(payload) ? payload : {}
    return deps.paste(ctx.windowId, signIn, url) ? { ok: true } : refused
  })
}

/** The "Install ccc command" row of General (CccCommandInstaller, main/hooks/ccc-install.ts). */
export interface CccCommandHandlerDeps {
  status(): CccCommandView | Promise<CccCommandView>
  install(): CccCommandView | Promise<CccCommandView>
  setOffer(value: boolean): void
  /**
   * The start-up question (CccOffer.claim): a view when this window should ask, else null. `viewId` is the
   * asking view: main holds the claim while the Claude Code question is up in another window.
   */
  offer(viewId: ViewId): CccCommandView | null | Promise<CccCommandView | null>
}

export function registerCccCommandHandlers(router: IpcRouter, deps: CccCommandHandlerDeps): void {
  router.handleProject('settings.cccStatus', () => deps.status())
  router.handleProject('settings.cccInstall', () => deps.install())
  router.handleProject('settings.cccOfferSet', (_ctx, payload) => {
    const value = (payload as { value?: unknown } | undefined)?.value
    if (typeof value !== 'boolean') throw new Error('settings.cccOfferSet: value must be a boolean')
    deps.setOffer(value)
  })
  router.handleProject('ccc.offer', (_ctx, _payload, view) => deps.offer(view.viewId))
}

/** Claude Code on the host (main/hooks/claude-offer.ts): the start-up question, its setting, the installer tab. */
export interface ClaudeCodeHandlerDeps {
  /** Main's server flag: who may be asked and may install (mayAskClaudeOffer). */
  server: boolean
  status(): ClaudeCodeView | Promise<ClaudeCodeView>
  setOffer(value: boolean): void
  /** ClaudeOffer.claim for this caller, then the view when `claude` is not found; else null. `viewId` is the asking view. */
  offer(caller: ClaudeOfferCaller, viewId: ViewId): ClaudeCodeView | null | Promise<ClaudeCodeView | null>
  /** Open the installer tab in the caller's project window (main's constant command); `viewId` is the asking view. */
  install(projectId: string, windowId: number, viewId: ViewId): Promise<TabInfo>
}

/**
 * The status is `yes` (it reads the host's PATH, like settings.cccStatus). The rest is `adapted`: the
 * owner's own desktop page, or in server mode the owner's browser (the only screen there), decided by
 * mayAskClaudeOffer over main's flag and the view main bound, never the payload. A refused offer is an
 * answer (null), not an error, as for every view that will not be asked; a refused set or install throws.
 */
export function registerClaudeCodeHandlers(router: IpcRouter, deps: ClaudeCodeHandlerDeps): void {
  const mayAct = (view: CallView): boolean => mayAskClaudeOffer(deps.server, { remote: view.remote, owner: isOwner(view) })
  router.handleProject('settings.claudeStatus', () => deps.status())
  router.handleProject('settings.claudeOfferSet', (_ctx, payload, view) => {
    if (!mayAct(view)) throw new Error('settings.claudeOfferSet: refused for this view')
    const value = (payload as { value?: unknown } | undefined)?.value
    if (typeof value !== 'boolean') throw new Error('settings.claudeOfferSet: value must be a boolean')
    deps.setOffer(value)
  })
  router.handleProject('claude.offer', (_ctx, _payload, view) => deps.offer({ remote: view.remote, owner: isOwner(view) }, view.viewId))
  // Nothing of the payload is read: the command is main's constant (claude-offer.ts).
  router.handleProject('claude.install', (ctx, _payload, view) => {
    if (!mayAct(view)) throw new Error('claude.install: refused for this view')
    return deps.install(ctx.projectId, ctx.windowId, view.viewId)
  })
}

/**
 * What the web access handlers need (WebAccessService, main/web/access-service.ts). What adds or
 * widens access (the settings, the link, add-device, the password, the confirm answer) is `no`-class:
 * the router refuses a remote caller before a handler runs. The read side and Revoke/Disconnect are
 * `adapted` (design-web.md §9.4, §9.6): open to a remote view only when main runs as a server
 * (WebAccessHandlerOptions.server, main's flag, never the payload), refused to one on the desktop.
 */
export interface WebAccessHandlerDeps {
  view(): WebAccessView
  set(patch: WebAccessPatch): Promise<WebAccessSetReply>
  link(): Promise<WebLinkReply>
  regenerate(): Promise<WebLinkReply>
  addDevice(): WebLinkReply
  /** `id` is whatever the renderer sent: the service checks the type. `by`: the acting browser (the log). */
  disconnect(id: unknown, by?: AccessActor): boolean
  /** `how.by`: the acting browser, for the log; absent for the desktop page, as before. */
  revoke(id: unknown, how?: { by?: AccessActor }): boolean
  revokeAll(how?: { by?: AccessActor }): number
  /** `password` is whatever the renderer sent: the service checks it. */
  setPassword(password: unknown): Promise<WebActionReply>
  indicator(): WebAccessIndicator
  /** `{ id, allow, code }` as the renderer sent it: the service checks every field. */
  answerConfirm(payload: unknown): WebActionReply
}

export interface WebAccessHandlerOptions {
  /** Main's server-mode flag for the run: the only thing that opens the `adapted` channels to a browser. */
  server?: boolean
  /**
   * The signed-in device behind a remote view (WebConnections.actorOf), named in `web-access.log`
   * for a browser's Revoke and Disconnect; undefined for a view that is gone.
   */
  actorOf?(viewId: ViewId): AccessActor | undefined
  /** Server mode: the run's secret store for the browser's card (what `ccc web status` shows). */
  secrets?(): Promise<WebSecretsStatus>
}

export function registerWebAccessHandlers(router: IpcRouter, deps: WebAccessHandlerDeps, options: WebAccessHandlerOptions = {}): void {
  // An `adapted` channel from a remote view: allowed only in server mode, where every signed-in device
  // is the owner (§9.6). On the desktop web access is the desktop's alone, as before: a browser
  // would read the device list or revoke the desktop's other devices.
  const gate = (channel: InvokeChannel, view: CallView): void => {
    if ((view.remote && options.server !== true) || !isOwner(view)) throw new Error(`${channel}: refused for a browser view outside server mode`)
  }
  // The device that acts, from the view main bound the call to: a view that is already gone (its
  // socket closed while the call was on its way) acts for nobody, so the call is refused rather
  // than logged without a name.
  const actor = (channel: InvokeChannel, view: CallView): AccessActor | undefined => {
    if (!view.remote) return undefined
    const by = options.actorOf?.(view.viewId)
    if (by === undefined) throw new Error(`${channel}: refused, the browser view is gone`)
    return by
  }
  router.handleProject('settings.webAccess', async (_ctx, _payload, view) => {
    gate('settings.webAccess', view)
    const out = { ...deps.view() }
    if (options.secrets) out.secrets = await options.secrets()
    if (view.remote) {
      // The card draws neither TLS path nor the store's failure text (which names the key file's
      // absolute path): a browser gets only that a cert is set and a path-free reason, so the
      // server user's home path does not reach a lost phone. The desktop keeps the full view.
      out.form = { ...out.form, certPath: out.form.certPath === '' ? '' : 'set', keyPath: out.form.keyPath === '' ? '' : 'set' }
      if (out.secrets && out.secrets.unavailable !== null) out.secrets = { ...out.secrets, unavailable: REMOTE_SECRETS_UNAVAILABLE_TEXT }
    }
    return out
  })
  router.handleProject('settings.webAccessSet', (_ctx, payload) => deps.set((payload as { value?: WebAccessPatch } | undefined)?.value as WebAccessPatch))
  router.handleProject('settings.webAccessLink', () => deps.link())
  router.handleProject('settings.webAccessRegenerate', () => deps.regenerate())
  router.handleProject('settings.webAccessAddDevice', () => deps.addDevice())
  router.handleProject('settings.webDeviceDisconnect', (_ctx, payload, view) => {
    gate('settings.webDeviceDisconnect', view)
    const by = actor('settings.webDeviceDisconnect', view)
    const id = isPlainObject(payload) ? payload.id : undefined
    return by ? deps.disconnect(id, by) : deps.disconnect(id)
  })
  router.handleProject('settings.webDeviceRevoke', (_ctx, payload, view) => {
    gate('settings.webDeviceRevoke', view)
    const by = actor('settings.webDeviceRevoke', view)
    const id = isPlainObject(payload) ? payload.id : undefined
    return by ? deps.revoke(id, { by }) : deps.revoke(id)
  })
  router.handleProject('settings.webDevicesRevokeAll', (_ctx, _payload, view) => {
    gate('settings.webDevicesRevokeAll', view)
    const by = actor('settings.webDevicesRevokeAll', view)
    return by ? deps.revokeAll({ by }) : deps.revokeAll()
  })
  router.handleProject('settings.webAccessSetPassword', (_ctx, payload) => deps.setPassword((payload as { password?: unknown } | undefined)?.password))
  router.handleProject('webAccess.state', (_ctx, _payload, view) => {
    gate('webAccess.state', view)
    return view.remote ? remoteIndicator(deps.indicator()) : deps.indicator()
  })
  router.handleProject('webAccess.confirmAnswer', (_ctx, payload) => deps.answerConfirm(payload))
}

/**
 * What the remote desktop handlers need (RemoteService, main/remote/remote-service.ts). Undefined in
 * server mode: remote windows are a desktop feature (a server has no screen to open them on).
 */
export interface RemoteServerHandlerDeps {
  list(): Promise<RemoteServerInfo[]>
  connect(request: RemoteConnectRequest): Promise<RemoteConnectAnswer>
  open(serverId: string, projectId?: string, answers?: RemoteAnswers): Promise<RemoteConnectAnswer>
  edit(request: RemoteEditRequest): Promise<RemoteConnectAnswer>
  /** The key file dialog, a sheet on window `windowId` (the picker main resolved). */
  pickKey(windowId: number): Promise<string | null>
  rename(serverId: string, name: string): { ok: true } | { ok: false; error: string }
  forget(serverId: string): Promise<void>
}

/** A text field of a `remote.*` payload is cut off here (the store checks the exact limits and characters). */
const REMOTE_TEXT_MAX = 4096
/** A `SHA256:` fingerprint is 50 characters; anything far past that is not one. */
const REMOTE_HOST_KEY_MAX = 200

/** A required string field of a `remote.*` payload, type and length checked (content is the store's). */
function remoteText(channel: string, body: Record<string, unknown>, key: string, max = REMOTE_TEXT_MAX): string {
  const value = body[key]
  if (typeof value !== 'string' || value.length > max) throw new Error(`${channel}: ${key} must be a string`)
  return value
}

/** An optional string field: absent or undefined reads as absent, anything but a string is refused. */
function remoteOptionalText(channel: string, body: Record<string, unknown>, key: string, max = REMOTE_TEXT_MAX): string | undefined {
  return body[key] === undefined ? undefined : remoteText(channel, body, key, max)
}

/** A port field: a whole number (its range is the store's to check, with its own words). */
function remotePort(channel: string, body: Record<string, unknown>, key: string): number {
  const value = body[key]
  if (typeof value !== 'number' || !Number.isInteger(value)) throw new Error(`${channel}: ${key} must be a whole number`)
  return value
}

/** The SSH sign-in: one of the three kinds, a key's path a string (the store checks the path). */
function remoteAuth(channel: string, value: unknown): SshAuth {
  const auth = fields(`${channel}: auth`, value)
  if (auth.kind === 'auto' || auth.kind === 'password') return { kind: auth.kind }
  if (auth.kind === 'key') return { kind: 'key', path: remoteText(channel, auth, 'path') }
  throw new Error(`${channel}: auth.kind must be auto, password or key`)
}

/**
 * The answers of a connect or open (design §5.4), field by field. The secrets are capped as the
 * store caps them; nothing of them is ever put in an error or a log.
 */
function remoteAnswers(channel: string, value: unknown): RemoteAnswers | undefined {
  if (value === undefined) return undefined
  const body = fields(`${channel}: answers`, value)
  const hostKey = remoteOptionalText(channel, body, 'hostKey', REMOTE_HOST_KEY_MAX)
  const password = remoteOptionalText(channel, body, 'password', MAX_REMOTE_SECRET)
  const passphrase = remoteOptionalText(channel, body, 'passphrase', MAX_REMOTE_SECRET)
  // A guest invite's certificate as the prompt showed it (hex or colon pairs); main checks it against the pin
  // and the certificate it read itself (remote-service.ts, D-29), so this is only bounded here.
  const certificate = remoteOptionalText(channel, body, 'certificate', REMOTE_CERTIFICATE_ANSWER_MAX)
  const remember = body.remember
  if (remember !== undefined && typeof remember !== 'boolean') throw new Error(`${channel}: remember must be a boolean`)
  return {
    ...(hostKey === undefined ? {} : { hostKey }),
    ...(password === undefined ? {} : { password }),
    ...(passphrase === undefined ? {} : { passphrase }),
    ...(certificate === undefined ? {} : { certificate }),
    ...(remember === undefined ? {} : { remember })
  }
}

/** The longest certificate answer: SHA-256 as colon pairs is 95 characters; room for spaces around it. */
const REMOTE_CERTIFICATE_ANSWER_MAX = 128

/** A server's settings (connect, edit), only the fields named passed on. */
function remoteSettings(channel: string, body: Record<string, unknown>): RemoteServerSettings {
  const name = remoteOptionalText(channel, body, 'name')
  const named = name === undefined ? {} : { name }
  if (body.kind === 'ssh') {
    const user = remoteOptionalText(channel, body, 'user')
    const ccc = remoteOptionalText(channel, body, 'ccc')
    return {
      kind: 'ssh',
      host: remoteText(channel, body, 'host'),
      ...(user === undefined ? {} : { user }),
      ...(body.port === undefined ? {} : { port: remotePort(channel, body, 'port') }),
      ...(body.auth === undefined ? {} : { auth: remoteAuth(channel, body.auth) }),
      ...(ccc === undefined ? {} : { ccc }),
      ...named
    }
  }
  if (body.kind === 'tunnel') {
    const sshHost = remoteOptionalText(channel, body, 'sshHost')
    const link = remoteOptionalText(channel, body, 'link')
    return {
      kind: 'tunnel',
      localPort: remotePort(channel, body, 'localPort'),
      remotePort: remotePort(channel, body, 'remotePort'),
      ...(sshHost === undefined ? {} : { sshHost }),
      ...(link === undefined ? {} : { link }),
      ...named
    }
  }
  if (body.kind === 'direct') return { kind: 'direct', link: remoteText(channel, body, 'link'), ...named }
  throw new Error(`${channel}: kind must be ssh, tunnel or direct`)
}

/**
 * The remote desktop's picker calls (design-remote-desktop.md §3). They dial out over SSH, keep
 * device cookies, passwords and passphrases on this machine, show a native dialog and open windows
 * on its screen, so they answer the desktop picker page only: a project window has no business with
 * them, and a browser view never (they are `no`-class, refused before any handler for a remote
 * caller; checked again here, by the context and the view main resolved, never by the payload).
 * Every payload field is type-checked by hand; the service and the store check what the text may hold.
 */
export function registerRemoteServerHandlers(router: IpcRouter, deps: RemoteServerHandlerDeps | undefined): void {
  const pickerOnly = (channel: InvokeChannel, ctx: SenderContext, view: CallView): RemoteServerHandlerDeps => {
    if (ctx.kind !== 'picker' || view.remote) throw new Error(`${channel}: only the project picker may use remote servers`)
    if (!deps) throw new Error(`${channel}: not available in server mode`)
    return deps
  }
  router.handleWindow('remote.list', (ctx, _payload, view) => pickerOnly('remote.list', ctx, view).list())
  router.handleWindow('remote.connect', (ctx, payload, view) => {
    const service = pickerOnly('remote.connect', ctx, view)
    const body = fields('remote.connect', payload)
    const settings = remoteSettings('remote.connect', body)
    // A tunnel asks nothing; SSH carries its answers (host key, secrets); Direct only a guest invite's
    // certificate (D-29), the one question it can ask.
    if (settings.kind === 'tunnel') return service.connect(settings)
    const answers = remoteAnswers('remote.connect', body.answers)
    if (settings.kind === 'direct') {
      return service.connect(answers?.certificate === undefined ? settings : { ...settings, answers: { certificate: answers.certificate } })
    }
    return service.connect(answers === undefined ? settings : { ...settings, answers })
  })
  router.handleWindow('remote.open', (ctx, payload, view) => {
    const service = pickerOnly('remote.open', ctx, view)
    const body = fields('remote.open', payload)
    const serverId = remoteText('remote.open', body, 'serverId')
    const projectId = remoteOptionalText('remote.open', body, 'projectId')
    const answers = remoteAnswers('remote.open', body.answers)
    return service.open(serverId, projectId === '' ? undefined : projectId, answers)
  })
  router.handleWindow('remote.edit', (ctx, payload, view) => {
    const service = pickerOnly('remote.edit', ctx, view)
    const body = fields('remote.edit', payload)
    const serverId = remoteText('remote.edit', body, 'serverId')
    const forget = body.forgetHostKey
    if (forget !== undefined && typeof forget !== 'boolean') throw new Error('remote.edit: forgetHostKey must be a boolean')
    return service.edit({ ...remoteSettings('remote.edit', body), serverId, ...(forget === true ? { forgetHostKey: true } : {}) })
  })
  router.handleWindow('remote.pickKey', (ctx, _payload, view) => pickerOnly('remote.pickKey', ctx, view).pickKey(ctx.windowId))
  router.handleWindow('remote.rename', (ctx, payload, view) => {
    const service = pickerOnly('remote.rename', ctx, view)
    const body = fields('remote.rename', payload)
    return service.rename(remoteText('remote.rename', body, 'serverId'), remoteText('remote.rename', body, 'name'))
  })
  router.handleWindow('remote.forget', (ctx, payload, view) => {
    const service = pickerOnly('remote.forget', ctx, view)
    return service.forget(remoteText('remote.forget', fields('remote.forget', payload), 'serverId'))
  })
}

/** What a renderer may see of a project (the title bar, the picker rows). Exported for main's pushes. */
export function summary(view: ProjectView): ProjectSummary {
  const out: ProjectSummary = { id: view.id, name: view.name, path: view.path, missing: view.missing }
  // The registry already repaired a damaged stored value; checked again because this is the last
  // stop before a renderer, which drops the value into a style.
  const color = projectColorOf(view.color)
  if (color !== undefined) out.color = color
  return out
}

/** What the tab handlers need from the tab manager (all project-scoped by the caller). */
export interface TabHandlerDeps {
  /**
   * Async: a project's saved tabs, or its first Claude tab, are started on the first attach
   * (restore.ts, tabs/first-tab.ts). `windowId` is the asking window: a late attach from a window
   * already closed must not spend the arm of the window opened after it.
   */
  attach(projectId: string, windowId: number): TabInfo[] | Promise<TabInfo[]>
  /** The plain list (TabManager.list): what a remote view gets for `tabs.list`, with no re-attach. */
  list(projectId: string): TabInfo[]
  /**
   * `windowId` is the asking window (main's, from the sender): create and restart wait for the
   * login env first and must refuse when that window closed meanwhile. null: a command entry
   * that opens as an overlay, which went on `windowId`'s overlay stack instead of the tab strip.
   * `from: 'desktop'`: the owner's desktop page asked (the router decided it from the view it bound: not remote, the
   * owner), so a new Claude tab may start with the person's "Turn on in new tabs" defaults; absent for a browser view
   * and a guest, whose tabs start with every plugin switch off. Never read from the payload.
   */
  create(
    projectId: string,
    options: TabCreateRequest,
    windowId: number,
    guestId?: string,
    from?: 'desktop'
  ): TabInfo | null | Promise<TabInfo | null>
  /** The user entries of the project's [+] menu (TabCommandsService.menu). */
  commands(projectId: string): TabCommandMenu
  close(projectId: string, tabId: string): void
  /**
   * A page tab of the project that some view's page said holds unsaved changes (TabManager.pageUnsaved):
   * `tabs.close` without `discard` leaves it open. Absent (unit tests of other handlers): never.
   */
  pageUnsaved?(projectId: string, tabId: string): boolean
  /**
   * `block` (the group handle's drag, D9): the whole group of `tabId` moves. Without it a group
   * member dropped outside its segment leaves the group (main/tabs/tab-groups.ts `reorder`).
   */
  reorder(projectId: string, tabId: string, toIndex: number, block: boolean): void
  rename(projectId: string, tabId: string, name: string | null): void
  /** The person's flag (TabManager.setFlag checks the patch); answers the flag as stored. */
  flag(projectId: string, tabId: string, patch: unknown): TabFlag | null
  toggleFlag(projectId: string, tabId: string): TabFlag | null
  restart(projectId: string, tabId: string, windowId: number): TabInfo | Promise<TabInfo>
  /** `viewId`: the view that typed (a typing take of the terminal's size, terminal-sizes.ts). */
  input(projectId: string, tabId: string, data: string, viewId: ViewId): void
  /** The view's own size for the tab; the pty takes it only while that view sizes the tab. */
  resize(projectId: string, tabId: string, cols: number, rows: number, viewId: ViewId): void
  /** "Fit to this screen": the view takes the tab's size now. */
  fit(projectId: string, tabId: string, viewId: ViewId): boolean
  /** The view was hidden or shown: hidden views never size a tab. */
  visible(viewId: ViewId, visible: boolean): void
  ack(projectId: string, tabId: string, count: number): void
  /**
   * The desktop page's screen of a tab (TabManager.screen, `tabs.screen`), its shape checked here.
   * Absent (unit tests of other handlers): the answer is dropped.
   */
  screen?(projectId: string, tabId: string, answer: ScreenAnswer): void
  /**
   * The view `viewId` shows this tab now (design-web.md §5.1): its own selection, and the project's
   * active tab as the view that acted last (tabs/view-selections.ts, after a check that the tab is
   * the project's).
   */
  select(projectId: string, tabId: string, viewId: ViewId): void
  /**
   * A remote view's terminal flow (web/view-terminals.ts, design-web.md §5.2): its ack counts for
   * that view alone, and its selection joins the tab's terminal stream for it. Keyed by the view id
   * main bound to the socket; the tab is checked against the view's own window there.
   */
  viewAck(viewId: ViewId, tabId: string, count: number): void
  viewSelect(viewId: ViewId, tabId: string): void
  /**
   * The person moves a shell or command tab between the main area and the Terminal panel (main/tabs/dock.ts):
   * the group, the save, the selections, `tabs.docked` to every view, the guests' reconnects. Throws for a bad
   * tab. Absent: `tabs.dock` is refused.
   */
  dock?(projectId: string, tabId: string, dock: 'panel' | 'main', viewId: ViewId): void
  /**
   * The view's Terminal panel shows `tabId` (ViewSelections.panelSelected): never the active tab or presence.
   * False for a tab that is not a docked tab of the project. Absent: `tabs.panelSelected` changes nothing.
   */
  panelSelect?(projectId: string, tabId: string, viewId: ViewId): boolean
  /** A remote view's panel tab joins its terminal stream (WebConnection.panelSelected, design §13.7). */
  viewPanelSelect?(viewId: ViewId, tabId: string): void
  /**
   * Tell the window's views other than `viewId` (ViewRegistry.toOthers): a tab one view created,
   * restarted, flagged (`tabs.added`, merged by id and generation), closed (`tabs.removed`) or moved
   * (`tabs.moved`, at the index main applied). The
   * acting view has it from its reply; without this the desktop and a browser keep different tab
   * strips. Absent (unit tests of other handlers): nobody else is told.
   */
  others?(windowId: number, viewId: ViewId, event: TabListEvent): void
  /**
   * The same event to every view of the window (views.toWindow): a close nobody's page made itself (a guest's
   * close the owner answered later, D-9), so no view has it from a reply. Absent: `others` minus the asker.
   */
  everyone?(windowId: number, event: TabListEvent): void
  /**
   * A guest's terminal acts (design-guests §7, §8), wired to the modules' guest-aware calls. Absent: a guest's
   * selection, size report, keys and close of a tab it did not open change nothing (fail closed).
   */
  guest?: GuestTabDeps
}

/** What a guest's view does to tabs, apart from the owner's paths (registerTabHandlers `guest`). */
export interface GuestTabDeps {
  /** ViewSelections.guestActed: the view's own selection (presence), never the project's active tab. */
  select(projectId: string, tabId: string, viewId: ViewId): void
  /** TabManager.guestResize: remembered for the guest's explicit take only (D-14). */
  resize(projectId: string, tabId: string, cols: number, rows: number, viewId: ViewId): void
  /** tabs/view-input.ts guestViewInputHandler: `typed` set (D-3), never the active tab. */
  input(projectId: string, tabId: string, data: string, viewId: ViewId): void
  /** Ask the owner's views to close a tab the guest did not open (D-9, tabs/guest-close-asks.ts); true: close it. */
  closeAsk(windowId: number, ask: GuestCloseAsk): Promise<boolean>
  /** An owner view's answer to that ask (SharedAsks.answer); false for an unknown or settled id. */
  closeAnswer(windowId: number, requestId: string, close: boolean): boolean
}

/** What `TabHandlerDeps.others` carries: the tab-list events every page understands. */
export type TabListEvent =
  | { channel: 'tabs.added'; payload: TabInfo }
  | { channel: 'tabs.removed'; payload: { tabId: string; gen: number } }
  | { channel: 'tabs.moved'; payload: { tabId: string; toIndex: number } }

/**
 * Tab handlers. Every one acts on `ctx.projectId`, the project main resolved from the sender;
 * the tab id in a payload is only looked up inside that project. The payload is renderer input,
 * so each field is type-checked here rather than trusted to match the declared type.
 */
export function registerTabHandlers(router: IpcRouter, tabs: TabHandlerDeps): void {
  // The tab as main has it now, told to the window's other views (a change one view made).
  const announce = (ctx: ProjectContext, view: { viewId: ViewId }, tabId: string): void => {
    const tab = tabs.list(ctx.projectId).find((t) => t.id === tabId)
    if (tab) tabs.others?.(ctx.windowId, view.viewId, { channel: 'tabs.added', payload: tab })
  }
  // Attaching resets flow control (TabManager.attach), so call this once per page load only,
  // never to refresh the list after create/exit/reorder: with xterm saturated that would wipe
  // the unacked count and resume a paused PTY. Task 8 should take refreshes from tab events.
  // `adapted`: a remote view gets the plain list. Attaching is the desktop page's: it resets (or
  // resyncs) the DESKTOP's terminals and runs the window's restore, and a browser joining or
  // reconnecting must leave the desktop exactly as it was; its own terminals start at its select.
  // The desktop's first attach restores the window's saved tabs or opens its first Claude tab, and
  // it alone gets them in this reply: a browser that joined while that was under way took a list
  // without them (its own `tabs.list` never waits for the desktop's restore, which may not run until
  // the desktop page loads). So each tab the attach brought is announced to the other views, merged
  // by id and generation there; with no browser attached that tells nobody, as before.
  router.handleProject('tabs.list', async (ctx, _payload, view) => {
    if (view.remote) {
      const list = tabs.list(ctx.projectId)
      const guest = router.guestFilter(ctx, view)
      return guest ? guestTabs(list, guest) : list
    }
    const before = new Set(tabs.list(ctx.projectId).map((t) => t.id))
    const list = await tabs.attach(ctx.projectId, ctx.windowId)
    for (const tab of list) {
      if (!before.has(tab.id)) tabs.others?.(ctx.windowId, view.viewId, { channel: 'tabs.added', payload: tab })
    }
    return list
  })

  router.handleProject('tabs.commands', (ctx) => tabs.commands(ctx.projectId))

  router.handleProject('tabs.create', async (ctx, payload, view) => {
    const guestAccess = guestCall(view, 'tabs.create')
    const tab = guestAccess ? await createGuestTab(ctx, payload, view, guestAccess) : await createTab(ctx, payload, view)
    if (tab) tabs.others?.(ctx.windowId, view.viewId, { channel: 'tabs.added', payload: tab })
    const guest = tab ? router.guestFilter(ctx, view) : undefined
    return guest && tab ? (guestTab(tab, guest) ?? null) : tab
  })
  // D-21 (design-guests §7): a write guest opens a Claude or shell tab (GUEST_CLASS's extractor refused any other
  // kind), in the project folder (a guest names no host path, D-33), at most MAX_GUEST_TABS live ones. The tab is
  // the owner's process, tagged with the guest and added to its scope. The role is checked again after the
  // spawn's await: a guest downgraded meanwhile gets nothing and the tab it caused is closed.
  const createGuestTab = async (ctx: ProjectContext, payload: unknown, view: CallView, access: GuestOnlyAccess): Promise<TabInfo | null> => {
    if (!router.guestService()) throw new Error('tabs.create: refused')
    const p = fields('tabs.create', payload)
    const kind = p.kind
    if (kind !== 'claude' && kind !== 'shell') throw new Error('tabs.create: refused')
    // The Terminal panel is the owner's (design-terminal-panel.md §8): GUEST_CLASS refused it already; again here,
    // so a guest's `dock` can never turn into a main-area tab it did not ask for.
    if (p.dock !== undefined) throw new Error('tabs.create: refused')
    const beside = besideOf(p.beside)
    // The cap, the reservation, the re-check and the note: IpcRouter.openGuestTab, shared with Discuss's new session.
    return router.openGuestTab(
      'tabs.create',
      ctx,
      view,
      access,
      tabs.list(ctx.projectId).map((t) => t.id),
      () => tabs.create(ctx.projectId, beside === undefined ? { kind } : { kind, beside }, ctx.windowId, access.id),
      (tab) => tab.id,
      (tabId) => tabs.close(ctx.projectId, tabId)
    )
  }
  const createTab = (ctx: ProjectContext, payload: unknown, view: CallView): TabInfo | null | Promise<TabInfo | null> => {
    const p = fields('tabs.create', payload)
    const kind = p.kind
    // Split right / down (create and place in one step): only the shape is checked here; the anchor
    // is looked up in the sender's project by main's TabGroups, and an unknown or foreign one leaves
    // the new tab plain (D15), the same as a group that is full.
    const beside = besideOf(p.beside)
    const withBeside = beside === undefined ? {} : { beside }
    // `dock`: opened in the Terminal panel (design-terminal-panel.md §3), shell and command tabs only, never beside a
    // pane (no groups in the panel).
    const dock = p.dock
    if (dock !== undefined) {
      if (dock !== 'panel') throw new Error("tabs.create: dock must be 'panel'")
      if (kind !== 'shell' && kind !== 'command') throw new Error('tabs.create: only a shell or command tab opens in the Terminal panel')
      if (beside !== undefined) throw new Error('tabs.create: dock and beside never together')
    }
    const withDock = dock === undefined ? {} : { dock: 'panel' as const }
    if (kind === 'command') {
      // A menu entry, by level and id only. Only these two fields are read: a `command` or
      // `label` riding along in the payload is never looked at, so a renderer cannot have main run
      // text of its own; main looks the command up in its settings (TabCommandsService.resolve).
      const { level, entryId } = p
      if (level !== 'app' && level !== 'project') throw new Error("tabs.create: level must be 'app' or 'project'")
      if (typeof entryId !== 'string') throw new Error('tabs.create: entryId must be a string')
      return tabs.create(ctx.projectId, { kind, level, entryId, ...withBeside, ...withDock }, ctx.windowId)
    }
    if (kind !== 'claude' && kind !== 'shell') throw new Error('tabs.create: unknown kind')
    const cwd = p.cwd
    if (cwd !== undefined && typeof cwd !== 'string') {
      throw new Error('tabs.create: cwd must be a string')
    }
    // No prompt from the renderer: programmatic prompts come through sessions.open (Task 20).
    if (kind === 'shell') {
      return tabs.create(ctx.projectId, { kind, ...(cwd === undefined ? {} : { cwd }), ...withBeside, ...withDock }, ctx.windowId)
    }
    // The person's own Claude tab on the desktop page may start with their "Turn on in new tabs" switches (main picks
    // and gates them, index.ts createTab); a browser view's starts off, like every tab main or a plugin opens.
    const options: TabCreateRequest = cwd === undefined ? { kind, ...withBeside } : { kind, cwd, ...withBeside }
    if (!view.remote && isOwner(view)) return tabs.create(ctx.projectId, options, ctx.windowId, undefined, 'desktop')
    return tabs.create(ctx.projectId, options, ctx.windowId)
  }

  router.handleProject('tabs.close', (ctx, payload, view) => {
    const tabId = tabIdOf('tabs.close', payload)
    const discard = fields('tabs.close', payload).discard
    if (discard !== undefined && typeof discard !== 'boolean') throw new Error('tabs.close: discard must be a boolean')
    // A view decides whether to ask from its copy of the tab's dirty, which lags a page's report
    // (one typed and closed before `tabs.added` came back, or another view's page): main has the
    // reports, so a close that did not ask is refused here and the view asks now. Not a boundary
    // (the same view can send `discard`); it keeps a race from dropping the person's text unasked.
    if (discard !== true && tabs.pageUnsaved?.(ctx.projectId, tabId) === true) return { unsaved: true as const }
    // D-9: a guest closes only the tabs it opened; any other is the owner's to close, so the owner is asked.
    const guestAccess = guestCall(view, 'tabs.close')
    if (guestAccess && !router.guestService()?.openedTabs(guestAccess.id).includes(tabId)) return askOwnerToClose(ctx, view, guestAccess, tabId)
    closeNow(ctx, view.viewId, tabId)
  })
  const closeNow = (ctx: ProjectContext, viewId: ViewId, tabId: string): void => {
    // Its generation before it goes: the other views drop only the process they hold or an older one.
    const gen = tabs.list(ctx.projectId).find((t) => t.id === tabId)?.gen
    tabs.close(ctx.projectId, tabId)
    if (gen !== undefined) tabs.others?.(ctx.windowId, viewId, { channel: 'tabs.removed', payload: { tabId, gen } })
  }
  // The guest gets `{ asked: true }` at once ("Asked <owner>"); the tab closes only on an owner's Close. The tab is
  // checked again then (closed meanwhile: nothing). A guest that ENDED meanwhile (kicked, revoked, expired) has its
  // asks settled as moot (GuestStore `ended`, settleGuestCloseAsks), so no Close lands; one that only left still
  // gets the owner's Close. Every view is told, the asker included; the asker's views also get `tabs.guestCloseDone`.
  const askOwnerToClose = (ctx: ProjectContext, view: CallView, access: GuestOnlyAccess, tabId: string): { asked: true } => {
    const ask = tabs.guest?.closeAsk
    const tab = tabs.list(ctx.projectId).find((t) => t.id === tabId)
    if (!ask || !tab) throw new Error('tabs.close: refused')
    const title = tab.name ?? tab.label ?? tab.page?.title ?? (tab.kind === 'shell' ? 'Shell' : 'Claude')
    void ask(ctx.windowId, { tabId, guestId: access.id, guestName: access.name, title }).then(
      (close) => {
        if (!close) return
        const gen = tabs.list(ctx.projectId).find((t) => t.id === tabId)?.gen
        if (gen === undefined) return
        tabs.close(ctx.projectId, tabId)
        const removed: TabListEvent = { channel: 'tabs.removed', payload: { tabId, gen } }
        if (tabs.everyone) tabs.everyone(ctx.windowId, removed)
        else tabs.others?.(ctx.windowId, view.viewId, removed)
      },
      () => undefined
    )
    return { asked: true }
  }

  // The owner's answer to a guest's close ask (D-9): `no` for guests (GUEST_CLASS), and checked again here.
  router.handleProject('tabs.guestCloseAnswer', (ctx, payload, view) => {
    if (!isOwner(view)) throw new Error('tabs.guestCloseAnswer: refused')
    const { requestId, close } = fields('tabs.guestCloseAnswer', payload)
    if (typeof requestId !== 'string' || requestId.length > 64) throw new Error('tabs.guestCloseAnswer: requestId must be a short string')
    if (typeof close !== 'boolean') throw new Error('tabs.guestCloseAnswer: close must be a boolean')
    return tabs.guest?.closeAnswer(ctx.windowId, requestId, close) ?? false
  })

  router.handleProject('tabs.reorder', (ctx, payload, view) => {
    const toIndex = fields('tabs.reorder', payload).toIndex
    if (typeof toIndex !== 'number' || !Number.isInteger(toIndex)) {
      throw new Error('tabs.reorder: toIndex must be an integer')
    }
    const block = fields('tabs.reorder', payload).block
    if (block !== undefined && typeof block !== 'boolean') throw new Error('tabs.reorder: block must be a boolean')
    const tabId = tabIdOf('tabs.reorder', payload)
    tabs.reorder(ctx.projectId, tabId, toIndex, block === true)
    // The index main applied (TabManager.reorder clamps to the ends), never the requested one: a
    // view asking for 99 must not leave the others to clamp against a strip of their own length.
    const applied = tabs.list(ctx.projectId).findIndex((t) => t.id === tabId)
    if (applied >= 0) tabs.others?.(ctx.windowId, view.viewId, { channel: 'tabs.moved', payload: { tabId, toIndex: applied } })
  })

  // The windows draw the name from the sessions snapshot, which reaches every view; the tab as
  // stored is announced too, so each view's tab list holds it like any other change one view made.
  router.handleProject('tabs.rename', (ctx, payload, view) => {
    const name = fields('tabs.rename', payload).name
    if (name !== null && typeof name !== 'string') throw new Error('tabs.rename: name must be a string or null')
    const tabId = tabIdOf('tabs.rename', payload)
    tabs.rename(ctx.projectId, tabId, name)
    announce(ctx, view, tabId)
  })

  // The person's flag: only from the shell page's top frame of the tab's own project window
  // (handleProject), the one way a flag is ever written. The patch is checked field by field in
  // main (shared/tab-flag.ts checkFlagPatch, through TabManager.setFlag).
  router.handleProject('tabs.flag', (ctx, payload, view) => {
    const p = fields('tabs.flag', payload)
    if (!('flag' in p)) throw new Error('tabs.flag: flag must be an object or null')
    const tabId = tabIdOf('tabs.flag', payload)
    const flag = tabs.flag(ctx.projectId, tabId, p.flag)
    announce(ctx, view, tabId)
    return flag
  })

  router.handleProject('tabs.toggleFlag', (ctx, payload, view) => {
    const tabId = tabIdOf('tabs.toggleFlag', payload)
    const flag = tabs.toggleFlag(ctx.projectId, tabId)
    announce(ctx, view, tabId)
    return flag
  })

  router.handleProject('tabs.restart', async (ctx, payload, view) => {
    const tab = await tabs.restart(ctx.projectId, tabIdOf('tabs.restart', payload), ctx.windowId)
    tabs.others?.(ctx.windowId, view.viewId, { channel: 'tabs.added', payload: tab })
    const guest = router.guestFilter(ctx, view)
    if (!guest) return tab
    // The target was checked visible; a tab that is not any more (scope changed during the await) is refused.
    const shown = guestTab(tab, guest)
    if (!shown) throw new Error('tabs.restart: refused')
    return shown
  })

  router.handleProject('tabs.input', (ctx, payload, view) => {
    const data = fields('tabs.input', payload).data
    if (typeof data !== 'string') throw new Error('tabs.input: data must be a string')
    const tabId = tabIdOf('tabs.input', payload)
    // A write guest's keys (D-3): `typed` set like the owner's, never the project's active tab. Unwired: nothing.
    if (guestCall(view, 'tabs.input')) {
      if (!tabs.guest) throw new Error('tabs.input: refused')
      tabs.guest.input(ctx.projectId, tabId, data, view.viewId)
      return
    }
    tabs.input(ctx.projectId, tabId, data, view.viewId)
  })

  // Sizes are kept per view, keyed by the id main bound to the caller (never one from the payload).
  router.handleProject('tabs.resize', (ctx, payload, view) => {
    const { cols, rows } = fields('tabs.resize', payload)
    if (typeof cols !== 'number' || typeof rows !== 'number') {
      throw new Error('tabs.resize: cols and rows must be numbers')
    }
    const tabId = tabIdOf('tabs.resize', payload)
    // D-14: a guest's report is remembered for its explicit take only (typing, Fit); unwired, it is dropped.
    if (guestCall(view, 'tabs.resize')) tabs.guest?.resize(ctx.projectId, tabId, cols, rows, view.viewId)
    else tabs.resize(ctx.projectId, tabId, cols, rows, view.viewId)
  })

  router.handleProject('tabs.fit', (ctx, payload, view) => tabs.fit(ctx.projectId, tabIdOf('tabs.fit', payload), view.viewId))

  router.handleProject('tabs.visibility', (_ctx, payload, view) => {
    const visible = fields('tabs.visibility', payload).visible
    if (typeof visible !== 'boolean') throw new Error('tabs.visibility: visible must be a boolean')
    tabs.visible(view.viewId, visible)
  })

  // `adapted`: a remote view's ack is its own flow (it never reaches the pty, which main consumes
  // while web access is on); the desktop's goes to TabManager as before.
  router.handleProject('tabs.ack', (ctx, payload, view) => {
    const count = fields('tabs.ack', payload).count
    if (typeof count !== 'number') throw new Error('tabs.ack: count must be a number')
    const tabId = tabIdOf('tabs.ack', payload)
    if (view.remote) tabs.viewAck(view.viewId, tabId, count)
    else tabs.ack(ctx.projectId, tabId, count)
  })

  // `no`: the desktop page's answer to main's `tabs.screenAsk` (terminals/mirror.ts "Seeding"). The
  // router already refuses a remote view; checked again, since a browser's screen would be shown
  // to the other views. Only the shape is checked here: the tab against the sender's project in
  // TabManager, the ask id, the size and MAX_SCREEN_CHARS in the mirror.
  router.handleProject('tabs.screen', (ctx, payload, view) => {
    if (view.remote) throw new Error('tabs.screen: refused')
    const p = fields('tabs.screen', payload)
    const tabId = tabIdOf('tabs.screen', payload)
    if (typeof p.id !== 'number' || !Number.isSafeInteger(p.id)) throw new Error('tabs.screen: id must be an integer')
    const answer: ScreenAnswer = { id: p.id }
    if (p.busy === true) answer.busy = true
    if (p.screen !== undefined) {
      const screen = p.screen
      if (typeof screen !== 'object' || screen === null) throw new Error('tabs.screen: bad screen')
      const { cols, rows, data } = screen as Record<string, unknown>
      if (typeof cols !== 'number' || typeof rows !== 'number' || typeof data !== 'string') {
        throw new Error('tabs.screen: bad screen')
      }
      answer.screen = { cols, rows, data }
    }
    tabs.screen?.(ctx.projectId, tabId, answer)
  })

  // The person's move between the main area and the Terminal panel (design-terminal-panel.md §3). REMOTE `yes`
  // (an owner's browser moves its own tabs, as tabs.reorder), GUEST_CLASS `no`, and the owner checked again here.
  router.handleProject('tabs.dock', (ctx, payload, view) => {
    if (!isOwner(view) || !tabs.dock) throw new Error('tabs.dock: refused')
    const dock = fields('tabs.dock', payload).dock
    if (dock !== 'panel' && dock !== 'main') throw new Error("tabs.dock: dock must be 'panel' or 'main'")
    tabs.dock(ctx.projectId, tabIdOf('tabs.dock', payload), dock, view.viewId)
  })

  // The view's Terminal panel shows this docked tab (design §13.5, §13.7). `adapted`: a remote view's also joins the
  // tab's stream, on its own path (never viewSelect, whose one `selected` and group queue are the main area's).
  router.handleProject('tabs.panelSelected', (ctx, payload, view) => {
    if (!isOwner(view)) throw new Error('tabs.panelSelected: refused')
    const tabId = tabIdOf('tabs.panelSelected', payload)
    const shown = tabs.panelSelect?.(ctx.projectId, tabId, view.viewId) === true
    if (shown && view.remote) tabs.viewPanelSelect?.(view.viewId, tabId)
  })

  // Only the id travels; whether it is one of the sender's project's tabs is main's check (select).
  // `adapted`: a remote view's selection also joins that tab's terminal stream for the view (a
  // snapshot, then live output); the desktop parses every tab's output all along.
  router.handleProject('tabs.selected', (ctx, payload, view) => {
    const tabId = tabIdOf('tabs.selected', payload)
    // A guest's selection is its view's own (design-guests §7): never the project's active tab or lastActing.
    if (guestCall(view, 'tabs.selected')) tabs.guest?.select(ctx.projectId, tabId, view.viewId)
    else tabs.select(ctx.projectId, tabId, view.viewId)
    if (view.remote) tabs.viewSelect(view.viewId, tabId)
  })
}

/** What the guest handlers need beyond the router's guest deps (design-guests §16.2; 07 wires it). */
export interface GuestHandlerDeps {
  /** Main runs as a server (server-mode.ts): there an owner's browser may widen access too (D-11). */
  server: boolean
  /**
   * Store the owner's guest visibility of a plugin and answer its Plugins page row (04's
   * SettingsService.setPluginGuestAccess, which shape-checks it again). The router has checked the caller (owner),
   * the fields and D-11 first. Absent: refused.
   */
  setPluginGuestAccess?(projectId: string, req: Req<'settings.pluginGuestAccessSet'>): PluginView
}

/**
 * The owner's guest controls (design-guests §3, §6, §14). GUEST_CLASS `no` for every one: a guest never manages
 * guests. REMOTE_CLASS `adapted`, decided by the view main bound: narrowing (list, kick, revoke an invite, read
 * role, unshare, hide a plugin) from any owner view; widening (invite, write role, a scope or share that adds tabs,
 * show a plugin or fall back to the app value) only from the desktop page, or in server mode from an owner's
 * browser too (D-11: its dialog arms the confirm; main's rule is `server && isOwner`). Guest ids are looked up in
 * the caller's own project: an unknown and a foreign id are the same `false`.
 */
export function registerGuestHandlers(router: IpcRouter, deps: GuestHandlerDeps): void {
  const owner = (channel: string, view: CallView): NonNullable<GuestRouterDeps['guests']> => {
    const guests = router.guestService()
    if (!isOwner(view) || !guests) throw new Error(`${channel}: refused`)
    return guests
  }
  const widening = (channel: string, view: CallView): void => {
    if (view.remote && !deps.server) throw new Error(`${channel}: only the desktop page may widen a guest's access`)
  }
  const idOf = (channel: string, value: unknown): string => {
    if (typeof value !== 'string' || value.length === 0 || value.length > 64) throw new Error(`${channel}: bad id`)
    return value
  }
  const ownGuest = (guests: NonNullable<GuestRouterDeps['guests']>, ctx: ProjectContext, guestId: string): GuestView | undefined =>
    guests.list().find((g) => g.id === guestId && g.projectId === ctx.projectId)

  router.handleProject('guests.list', (ctx, _payload, view) => owner('guests.list', view).list().filter((g) => g.projectId === ctx.projectId))

  router.handleProject('guests.invite', async (ctx, payload, view) => {
    const guests = owner('guests.invite', view)
    widening('guests.invite', view)
    const p = fields('guests.invite', payload)
    const role = guestRoleOf(p.role)
    const scope = guestScopeOf(p.scope)
    const lifetime = guestLifetimeOf(p.lifetime)
    if (typeof p.name !== 'string' || p.name.trim() === '' || p.name.length > GUEST_NAME_MAX) throw new Error('guests.invite: bad name')
    if (role === undefined || scope === undefined || lifetime === undefined) throw new Error('guests.invite: bad role, scope or lifetime')
    return guests.invite(ctx.projectId, { name: p.name.trim(), role, scope, lifetime })
  })

  router.handleProject('guests.revokeInvite', (ctx, payload, view) => {
    const guests = owner('guests.revokeInvite', view)
    const inviteId = idOf('guests.revokeInvite', fields('guests.revokeInvite', payload).inviteId)
    if (!guests.list().some((g) => g.inviteId === inviteId && g.projectId === ctx.projectId)) return false
    return guests.revokeInvite(inviteId)
  })

  router.handleProject('guests.kick', (ctx, payload, view) => {
    const guests = owner('guests.kick', view)
    const guestId = idOf('guests.kick', fields('guests.kick', payload).guestId)
    return ownGuest(guests, ctx, guestId) ? guests.kick(guestId) : false
  })

  router.handleProject('guests.setRole', (ctx, payload, view) => {
    const guests = owner('guests.setRole', view)
    const p = fields('guests.setRole', payload)
    const guestId = idOf('guests.setRole', p.guestId)
    const role = guestRoleOf(p.role)
    if (role === undefined) throw new Error('guests.setRole: bad role')
    if (role === 'write') widening('guests.setRole', view)
    return ownGuest(guests, ctx, guestId) ? guests.setRole(guestId, role) : false
  })

  router.handleProject('guests.setScope', (ctx, payload, view) => {
    const guests = owner('guests.setScope', view)
    const p = fields('guests.setScope', payload)
    const guestId = idOf('guests.setScope', p.guestId)
    const scope = guestScopeOf(p.scope)
    if (scope === undefined) throw new Error('guests.setScope: bad scope')
    const current = ownGuest(guests, ctx, guestId)
    if (!current) return false
    // Narrowing: a list that only drops tabs of the current scope. Anything else adds tabs.
    const narrows = scope !== 'all' && (current.scope === 'all' || scope.every((t) => current.scope.includes(t)))
    if (!narrows) widening('guests.setScope', view)
    return guests.setScope(guestId, scope)
  })

  router.handleProject('guests.shareTab', (ctx, payload, view) => {
    const guests = owner('guests.shareTab', view)
    const p = fields('guests.shareTab', payload)
    const guestId = idOf('guests.shareTab', p.guestId)
    const tabId = tabIdOf('guests.shareTab', payload)
    if (typeof p.shared !== 'boolean') throw new Error('guests.shareTab: shared must be a boolean')
    if (p.shared) widening('guests.shareTab', view)
    return ownGuest(guests, ctx, guestId) ? guests.shareTab(guestId, tabId, p.shared) : false
  })

  router.handleProject('presence.get', (_ctx, _payload, view) => {
    const presence = router.presenceService()
    if (!presence) throw new Error('presence.get: not available')
    // PresenceService filters for a guest's view itself (guestPresence); the view is main's, never the payload's.
    return presence.snapshotFor(view.viewId)
  })

  router.handleProject('settings.pluginGuestAccessSet', (ctx, payload, view) => {
    if (!isOwner(view) || !deps.setPluginGuestAccess) throw new Error('settings.pluginGuestAccessSet: refused')
    const p = fields('settings.pluginGuestAccessSet', payload)
    if (typeof p.pluginId !== 'string' || p.pluginId.length > PLUGIN_ID_MAX_LENGTH || !PLUGIN_ID_PATTERN.test(p.pluginId)) {
      throw new Error('settings.pluginGuestAccessSet: bad plugin id')
    }
    if (p.target !== 'app' && p.target !== 'project') throw new Error("settings.pluginGuestAccessSet: target must be 'app' or 'project'")
    if (p.value !== null && guestVisibilityOf(p.value) === undefined) throw new Error('settings.pluginGuestAccessSet: bad value')
    const value = p.value === null ? null : guestVisibilityOf(p.value)!
    // Hiding narrows; showing or falling back to the next value may widen (D-11).
    if (value !== 'hidden') widening('settings.pluginGuestAccessSet', view)
    return deps.setPluginGuestAccess(ctx.projectId, { pluginId: p.pluginId, target: p.target, value })
  })
}

/** What the split group handlers need from main (main/tabs/tab-groups.ts, all project-scoped by the caller). */
export interface GroupHandlerDeps {
  get(projectId: string): GroupsSnapshot
  place(projectId: string, intent: PlaceIntent): GroupsReply
  stack(projectId: string, intent: StackIntent): GroupsReply
  remove(projectId: string, tabId: string): GroupsReply
  /** Ungroup split: a tab group's split member, by its node id, out as its own split group. */
  removeMember(projectId: string, memberId: string): GroupsReply
  dissolve(projectId: string, groupId: string): GroupsReply
  resize(projectId: string, groupId: string, splitId: string, sizes: readonly number[]): GroupsReply
  rename(projectId: string, groupId: string, name: string | null): GroupsReply
  /** A view's split geometry (`groups.area`), already checked; undefined: the report was malformed, forget it. */
  area?(projectId: string, viewId: ViewId, geometry: SplitGeometry | undefined): void
}

/**
 * Split groups (team run 001 design §1, decisions D1, D12): every edit is a small intent naming tab,
 * group or split ids, applied by main in arrival order; all REMOTE_CLASS `yes`, the same class as
 * `tabs.close` / `tabs.reorder` (the person's arrangement, no host screen, no wider access). Every id
 * is looked up in the sender's own project (`ctx.projectId`, main's): an unknown and a foreign id are
 * the same refusal, which changes nothing and publishes nothing. Only the payload's shape is checked
 * here; a refusal of the model (`full`, `too-deep`, ...) is a `{ ok: false }` answer, not a throw.
 */
export function registerGroupHandlers(router: IpcRouter, groups: GroupHandlerDeps): void {
  router.handleProject('groups.get', (ctx, _payload, view) => {
    const snapshot = groups.get(ctx.projectId)
    const guest = router.guestFilter(ctx, view)
    // D-16: hidden members removed, shares renormalised, the name hidden when a member is.
    return guest ? guestGroups(snapshot, guest) : snapshot
  })

  router.handleProject('groups.place', (ctx, payload) => {
    const p = fields('groups.place', payload)
    const { tabId, at, edge } = p
    if (typeof tabId !== 'string' || typeof at !== 'string') throw new Error('groups.place: tabId and at must be strings')
    if (!isPaneEdge(edge)) throw new Error('groups.place: bad edge')
    return groups.place(ctx.projectId, { tabId, at, edge })
  })

  // Exactly one of `tabId` (a plain tab) and `group` (a split's group id), and exactly one of `with` (a tab id) and
  // `into` (a group id), all strings; the ids are looked up by the service.
  router.handleProject('groups.stack', (ctx, payload) => {
    const p = fields('groups.stack', payload)
    const hasTab = p.tabId !== undefined
    const hasGroup = p.group !== undefined
    if (hasTab === hasGroup) throw new Error('groups.stack: give exactly one of tabId and group')
    const what = hasTab ? p.tabId : p.group
    if (typeof what !== 'string') throw new Error(`groups.stack: ${hasTab ? 'tabId' : 'group'} must be a string`)
    const hasWith = p.with !== undefined
    const hasInto = p.into !== undefined
    if (hasWith === hasInto) throw new Error('groups.stack: give exactly one of with and into')
    const other = hasWith ? p.with : p.into
    if (typeof other !== 'string') throw new Error(`groups.stack: ${hasWith ? 'with' : 'into'} must be a string`)
    if (hasGroup) return groups.stack(ctx.projectId, hasWith ? { group: what, with: other } : { group: what, into: other })
    return groups.stack(ctx.projectId, hasWith ? { tabId: what, with: other } : { tabId: what, into: other })
  })

  // Exactly one of `tabId` (a tab out of its group) and `member` (Ungroup split: a split member's node id).
  router.handleProject('groups.remove', (ctx, payload) => {
    const p = fields('groups.remove', payload)
    const hasTab = p.tabId !== undefined
    if (hasTab === (p.member !== undefined)) throw new Error('groups.remove: give exactly one of tabId and member')
    if (hasTab) return groups.remove(ctx.projectId, tabIdOf('groups.remove', payload))
    if (typeof p.member !== 'string') throw new Error('groups.remove: member must be a string')
    return groups.removeMember(ctx.projectId, p.member)
  })

  router.handleProject('groups.dissolve', (ctx, payload) => groups.dissolve(ctx.projectId, groupIdOf('groups.dissolve', payload)))

  router.handleProject('groups.resize', (ctx, payload) => {
    const p = fields('groups.resize', payload)
    const { splitId, sizes } = p
    if (typeof splitId !== 'string') throw new Error('groups.resize: splitId must be a string')
    // A split has at most GROUP_CAPS.maxPanes children; a longer list is junk before it is a refusal.
    if (!Array.isArray(sizes) || sizes.length > 64 || !sizes.every((v) => typeof v === 'number')) {
      throw new Error('groups.resize: sizes must be a list of numbers')
    }
    return groups.resize(ctx.projectId, groupIdOf('groups.resize', payload), splitId, sizes as number[])
  })

  // Keyed by the view main bound to the caller, never a payload's; bad numbers are dropped, not thrown on (a report
  // is advisory: it only makes a plugin's pane open plain).
  router.handleProject('groups.area', (ctx, payload, view) => {
    groups.area?.(ctx.projectId, view.viewId, splitGeometryOf(payload))
  })

  router.handleProject('groups.rename', (ctx, payload) => {
    const name = fields('groups.rename', payload).name
    if (name !== null && typeof name !== 'string') throw new Error('groups.rename: name must be a string or null')
    return groups.rename(ctx.projectId, groupIdOf('groups.rename', payload), name)
  })
}

/** What the Claude status handlers need from main (the session registry and the windows). */
export interface SessionHandlerDeps {
  /** The sender's project's view (see SessionRegistry.snapshotFor). */
  snapshotFor(projectId: string): SessionsSnapshot
  /** Scoped to `projectId`: false for a tab of another project, an unknown tab or a gone item. */
  cancelQueued(projectId: string, tabId: string, itemId: string): boolean
  /**
   * A view's answer to a plugin's close ask (CloseAsks.answer): the first from any view of the
   * window wins, a decline waits for the others; false for an ask its window was not sent. A winning
   * Close closes the tab in main and answers whether it did.
   */
  closeAnswer(windowId: number, viewId: ViewId, requestId: string, answer: { closed: boolean; declined: boolean; discard?: boolean }): boolean
  /**
   * A view's Allow or Deny of a `ccc plugin link` confirm (LinkAsks.answer): the first from any view of
   * the window wins, but a remote view's Allow is refused (only the desktop approves a plugin link).
   */
  linkAnswer(windowId: number, requestId: string, allow: boolean, remote: boolean): boolean
  /**
   * A view's Move or Cancel of a ctx.files.trash confirm (TrashAsks.answer): the first from any view
   * of the window wins; false for an ask of another window, an unknown or a settled one.
   */
  trashAnswer(windowId: number, requestId: string, move: boolean): boolean
  /**
   * Main runs as a server: there a write guest may Allow a trash ask; on a desktop host a guest's Allow is ignored
   * (D-10, Deny only). Absent: the desktop's rule.
   */
  server?: boolean
  /**
   * Download in a `ccc download` offer's dialog (Downloads.accept): `viewId` is the sender, already
   * known to be a remote view; main finds its device and checks the offer's window and, for a Try
   * again, the accepting device. Absent: refused.
   */
  downloadAccept?(windowId: number, viewId: ViewId, requestId: string, all: boolean): Promise<boolean>
  /** Cancel in that dialog (Downloads.decline): settles the offer for every view of the window. Absent: refused. */
  downloadDecline?(windowId: number, requestId: string): boolean
}

/**
 * Claude status handlers, each on the sender's own project. Focusing another window's tab and a
 * session's file click went with the core Sessions panel and strip (design-next §4): the plugin that
 * draws them now asks through ctx.sessions.focus / openFile (host-api.ts), with its limits.
 */
export function registerSessionHandlers(router: IpcRouter, deps: SessionHandlerDeps): void {
  router.handleProject('sessions.list', (ctx, _payload, view) => {
    const snapshot = deps.snapshotFor(ctx.projectId)
    const guest = router.guestFilter(ctx, view)
    return guest ? guestSessions(snapshot, guest) : snapshot
  })

  router.handleProject('sessions.cancelQueued', (ctx, payload) => {
    const itemId = fields('sessions.cancelQueued', payload).itemId
    if (typeof itemId !== 'string') throw new Error('sessions.cancelQueued: itemId must be a string')
    return deps.cancelQueued(ctx.projectId, tabIdOf('sessions.cancelQueued', payload), itemId)
  })

  // `adapted`: the window and whether the caller is a remote view are the sender's (ctx, view.remote),
  // never values in the payload. LinkAsks.answer ignores another window's id and refuses a remote
  // Allow: a browser may Deny a plugin link, only the desktop may approve one (design-web.md §6.1).
  router.handleProject('links.answer', (ctx, payload, view) => {
    const { requestId, allow } = fields('links.answer', payload)
    if (typeof requestId !== 'string') throw new Error('links.answer: requestId must be a string')
    if (typeof allow !== 'boolean') throw new Error('links.answer: allow must be a boolean')
    // D-4: the plugin link approval installs code as the owner; never a guest's (GUEST_CLASS `no`, and here).
    if (!isOwner(view)) return false
    return deps.linkAnswer(ctx.windowId, requestId, allow, view.remote)
  })

  // `yes`: any view of the window may answer a Move to Trash confirm, either way (trash-asks.ts says
  // why). The window is the sender's (ctx), never one in the payload, so an answer only reaches an ask
  // main sent to this window.
  router.handleProject('trash.answer', (ctx, payload, view) => {
    const { requestId, move } = fields('trash.answer', payload)
    if (typeof requestId !== 'string') throw new Error('trash.answer: requestId must be a string')
    if (typeof move !== 'boolean') throw new Error('trash.answer: move must be a boolean')
    // D-10: a guest (write, of a visible plugin's ask: the router checked) may Deny anywhere, Allow only on a
    // server. On a desktop host its Allow is ignored: the ask stays for the owner.
    if (guestCall(view, 'trash.answer') && move && deps.server !== true) return false
    return deps.trashAnswer(ctx.windowId, requestId, move)
  })

  // `adapted` (design-download.md §6): Download in a `ccc download` offer is taken only from a remote
  // view (`view.remote`, main's own binding), never the desktop page or server mode's hidden page (the
  // file is already on that computer, and nobody sits at the hidden page); the window, the view and
  // its device are the sender's, never the payload's. Downloads.accept checks the offer's window and,
  // for a Try again, the accepting device.
  router.handleProject('downloads.accept', async (ctx, payload, view) => {
    const { requestId, all } = fields('downloads.accept', payload)
    if (typeof requestId !== 'string') throw new Error('downloads.accept: requestId must be a string')
    if (typeof all !== 'boolean') throw new Error('downloads.accept: all must be a boolean')
    if (!view.remote || !deps.downloadAccept) return false
    return deps.downloadAccept(ctx.windowId, view.viewId, requestId, all)
  })

  // `yes`: Cancel declines an offer of the sender's own window (ctx), for every view; one "no" is the
  // person's answer, and Claude may ask again.
  router.handleProject('downloads.answer', (ctx, payload) => {
    const { requestId } = fields('downloads.answer', payload)
    if (typeof requestId !== 'string') throw new Error('downloads.answer: requestId must be a string')
    return deps.downloadDecline?.(ctx.windowId, requestId) ?? false
  })

  // The window and the view are the sender's (ctx, view), never values in the payload: only a view
  // of the window an ask went to can settle it (shared ask: any of its views, first answer wins).
  router.handleProject('sessions.closeAnswer', (ctx, payload, view) => {
    const { requestId, closed, declined, discard } = fields('sessions.closeAnswer', payload)
    if (typeof requestId !== 'string') throw new Error('sessions.closeAnswer: requestId must be a string')
    if (typeof closed !== 'boolean') throw new Error('sessions.closeAnswer: closed must be a boolean')
    if (declined !== undefined && typeof declined !== 'boolean') throw new Error('sessions.closeAnswer: declined must be a boolean')
    if (discard !== undefined && typeof discard !== 'boolean') throw new Error('sessions.closeAnswer: discard must be a boolean')
    return deps.closeAnswer(ctx.windowId, view.viewId, requestId, { closed, declined: declined === true, discard: discard === true })
  })
}

/** The terminal entry's paste request as the router hands it on (design-upload.md §4.3; the rule is Uploads.paste). */
export interface UploadPasteCall {
  caller: UploadCaller
  projectId: string
  /** The calling browser view (its selected tab is one of the paste's checks). */
  viewId: ViewId
  /** A guest's text is relative to the tab's starting folder, never a host path (D-33). */
  guest: boolean
  uploadId: unknown
  manual: boolean
  /** The page's word that its terminal is in bracketed-paste mode, absent when it shows none (UploadPasteFacts.bracketed). */
  bracketed: boolean | undefined
  /**
   * Whether this view may type into the tab now (IpcRouter.writesTabNow: the owner, or a write guest with the
   * tab in its scope): the paste writes as the view's own `tabs.input` would, so it passes that input's check.
   */
  mayType(tabId: string): boolean
}

/** What the upload handlers need from main (design-upload.md §3.1): files/uploads.ts and main's own tables. */
export interface UploadHandlerDeps {
  /**
   * The signed-in device behind a browser view bound to `windowId` (WebConnections.deviceIdOf: `none` for every
   * None-mode view, as the gateway keys `/u/`); undefined for a view that is gone or bound elsewhere.
   */
  deviceOf(viewId: ViewId, windowId: number): string | undefined
  /** A panel the project's layout places in a zone now, any kind (LayoutService.placedPanel); undefined otherwise. */
  placedPanel(projectId: string, panelKey: string): { pluginId: string; panelId: string } | undefined
  /** The kind of a tab of the project (TabManager); undefined for an unknown tab or another project's. */
  tabKind(projectId: string, tabId: string): TabKind | undefined
  begin(caller: UploadCaller, source: UploadSource, folder: unknown, files: unknown): Promise<UploadBeginReply>
  resolve(caller: UploadCaller, uploadId: unknown, choice: unknown): Promise<UploadResolveReply>
  cancel(caller: UploadCaller, uploadId: unknown): Promise<void>
  folders(windowId: number, path: unknown): Promise<UploadFoldersReply | UploadError>
  /**
   * The paste rule and its write (Uploads.paste: the upload's source tab, its status, the view's selection,
   * then the text as the view's own input in the same synchronous step). Synchronous: an await between the
   * checks and the write would reopen the window the step closes.
   */
  paste(call: UploadPasteCall): UploadPasteReply
}

/** A `{tab}` source that is no Claude or shell tab of the project (a page tab, a command tab, another project's). */
export const UPLOAD_TAB_REFUSED = 'uploads go into a Claude or shell tab of this project only'
/** A `{panel}` source the project's layout does not place now (closed meanwhile, hidden, never there). */
export const UPLOAD_PANEL_REFUSED = 'the panel is not open in this project'

/**
 * Uploads from the person's device (design-upload.md §3.1, §6). Every channel is `adapted`, decided by the
 * caller main bound, never by the payload:
 *   - only a browser view (`view.remote`): the desktop page and server mode's hidden page are on that computer
 *     already (the desktop has nothing to upload from, nobody sits at the hidden page);
 *   - the owner, or a write guest (GUEST_CLASS `write`: the router checked the role and the targets, a visible
 *     plugin's panel or a tab in scope, before this runs); a guest view the router bound no access to throws;
 *   - the device and the window are the connection's (`deviceOf`), so an upload id answers only to the device
 *     that began it (files/uploads.ts) and `/u/` takes its tokens only with that device's cookie;
 *   - the source is resolved in the caller's own project, for the owner too (the guest check never runs for
 *     the owner): a panel the layout places now, or a Claude or shell tab (never a page or command tab);
 *   - after an await (begin and resolve check the disk, folders reads it), the guest's role is read again: a
 *     guest made read-only or ended meanwhile gets a refusal, and what the await began is cancelled.
 */
export function registerUploadHandlers(router: IpcRouter, deps: UploadHandlerDeps): void {
  const callerOf = (channel: string, ctx: ProjectContext, view: CallView): UploadCaller => {
    guestCall(view, channel)
    if (!view.remote) throw new Error(`${channel}: refused, uploads come from a browser's device`)
    const deviceId = deps.deviceOf(view.viewId, ctx.windowId)
    if (deviceId === undefined) throw new Error(`${channel}: refused`)
    return { deviceId, windowId: ctx.windowId }
  }
  /** A Claude or shell tab of the caller's project: the terminal entry's tabs (§4.1). */
  const terminalTab = (ctx: ProjectContext, tabId: string): boolean => {
    const kind = deps.tabKind(ctx.projectId, tabId)
    return kind === 'claude' || kind === 'shell'
  }

  router.handleProject('uploads.begin', async (ctx, payload, view) => {
    const caller = callerOf('uploads.begin', ctx, view)
    const { source: rawSource, folder, files } = fields('uploads.begin', payload)
    const source = uploadSourceOf(rawSource)
    if (!source) throw new Error('uploads.begin: bad source')
    if ('panel' in source ? !deps.placedPanel(ctx.projectId, source.panel) : !terminalTab(ctx, source.tab)) {
      return { error: 'panel' in source ? UPLOAD_PANEL_REFUSED : UPLOAD_TAB_REFUSED }
    }
    const reply = await deps.begin(caller, source, folder, files)
    try {
      router.guestAccessNow('uploads.begin', ctx, view)
    } catch (err) {
      if ('uploadId' in reply) await deps.cancel(caller, reply.uploadId)
      throw err
    }
    return reply
  })

  router.handleProject('uploads.resolve', async (ctx, payload, view) => {
    const caller = callerOf('uploads.resolve', ctx, view)
    const { uploadId, choice } = fields('uploads.resolve', payload)
    const reply = await deps.resolve(caller, uploadId, choice)
    try {
      router.guestAccessNow('uploads.resolve', ctx, view)
    } catch (err) {
      await deps.cancel(caller, uploadId)
      throw err
    }
    return reply
  })

  router.handleProject('uploads.cancel', async (ctx, payload, view) => {
    const caller = callerOf('uploads.cancel', ctx, view)
    await deps.cancel(caller, fields('uploads.cancel', payload).uploadId)
  })

  router.handleProject('uploads.paste', async (ctx, payload, view) => {
    const caller = callerOf('uploads.paste', ctx, view)
    const { uploadId, manual, bracketed } = fields('uploads.paste', payload)
    if (manual !== undefined && typeof manual !== 'boolean') throw new Error('uploads.paste: manual must be a boolean')
    if (bracketed !== undefined && typeof bracketed !== 'boolean') throw new Error('uploads.paste: bracketed must be a boolean')
    return deps.paste({
      caller,
      projectId: ctx.projectId,
      viewId: view.viewId,
      guest: !isOwner(view),
      uploadId,
      manual: manual === true,
      bracketed,
      mayType: (tabId) => router.writesTabNow('uploads.paste', ctx, view, tabId)
    })
  })

  // The folder chooser's listing names the terminal tab it is for (§4.2): a write guest whose scope holds no tab
  // cannot list the project's folders through it (the router checked the tab against its scope).
  router.handleProject('uploads.folders', async (ctx, payload, view) => {
    callerOf('uploads.folders', ctx, view)
    const { tab, path } = fields('uploads.folders', payload)
    if (typeof tab !== 'string') throw new Error('uploads.folders: tab must be a string')
    if (!terminalTab(ctx, tab)) return { error: UPLOAD_TAB_REFUSED }
    const reply = await deps.folders(ctx.windowId, path)
    router.guestAccessNow('uploads.folders', ctx, view)
    return reply
  })
}

/** What the layout handlers need from main (the layout service). */
export interface LayoutHandlerDeps {
  /** undefined for a project that has no record (cannot happen for an open window). */
  view(projectId: string): LayoutView | undefined
  /** `keepGeometry`: a remote view's edit, whose sizes and collapsed zones stay its own (LayoutService.set). */
  set(projectId: string, layout: unknown, opts?: { keepGeometry?: boolean }): LayoutView | undefined
}

/**
 * Zone layout handlers. Both act on the sender's own project. The layout in `layout.set` is
 * renderer input: here it is only checked to be an object, and the service normalizes and
 * reconciles it against the panels that exist before anything is stored.
 */
export function registerLayoutHandlers(router: IpcRouter, deps: LayoutHandlerDeps): void {
  router.handleProject('layout.get', (ctx, _payload, callView) => {
    const view = deps.view(ctx.projectId)
    if (!view) throw new Error('layout.get: project record is gone')
    const guest = router.guestFilter(ctx, callView)
    return guest ? guestLayout(view, guest) : view
  })

  // `adapted` for a remote view: sizes and collapsed zones are per view (design-web.md §5.1), so
  // main takes only the shared part of its layout and the desktop's geometry stays as it was.
  router.handleProject('layout.set', (ctx, payload, callView) => {
    const layout = fields('layout.set', payload).layout
    if (typeof layout !== 'object' || layout === null) {
      throw new Error('layout.set: layout must be an object')
    }
    if (layoutTooLarge(layout as Record<string, unknown>)) {
      throw new Error('layout.set: layout is too large')
    }
    const view = callView.remote ? deps.set(ctx.projectId, layout, { keepGeometry: true }) : deps.set(ctx.projectId, layout)
    if (!view) throw new Error('layout.set: project record is gone')
    return view
  })
}

/** What the overlay handlers need from main (the overlay manager), all scoped to a window. */
export interface OverlayHandlerDeps {
  /** The calling view's re-attach (OverlayManager.list): only the html pages it holds reload. */
  list(windowId: number, viewId: ViewId): OverlayInfo[]
  close(windowId: number, overlayId: string): boolean
  /** Input and sizes are the caller's view's (OverlayManager: per-view sizes, the typing view sizes). */
  input(windowId: number, overlayId: string, data: string, viewId: ViewId): void
  resize(windowId: number, overlayId: string, cols: number, rows: number, viewId: ViewId): void
  /** A write guest's measured size (OverlayManager.guestResize, D-14); absent: a guest's report is dropped. */
  guestResize?(windowId: number, overlayId: string, cols: number, rows: number, viewId: ViewId): void
  ack(windowId: number, overlayId: string, count: number): void
  setBounds(
    windowId: number,
    overlayId: string,
    bounds: { x: number; y: number; width: number; height: number }
  ): void
  /**
   * The page, the reports and the answer below come from the view holding an html overlay's page
   * only (design-web.md §5.4); the manager drops them from any other view of the window.
   */
  result(windowId: number, overlayId: string, value: unknown, viewId: ViewId): boolean
  /** A plugin overlay page's message (OverlayManager.pageMessage checks text and size). */
  message(windowId: number, overlayId: string, text: string, viewId: ViewId): boolean
  /** The page's port is up (OverlayManager.pageReady). */
  ready(windowId: number, overlayId: string, viewId: ViewId): void
  /** The page called `ccPanel.ready()` (OverlayManager.pageLoaded): its loader goes. */
  loaded(windowId: number, overlayId: string, viewId: ViewId): void
  /** "Take over": the html overlay's page moves to the calling view (OverlayManager.take). */
  take(windowId: number, viewId: ViewId, overlayId: string): boolean
  /**
   * A toolbar button click (OverlayManager.buttonClick checks it is a button it shows now), from
   * `viewId` (the caller main bound): the plugin's handlers run in it when it is a remote view.
   */
  button(windowId: number, overlayId: string, click: OverlayButtonClick, viewId: ViewId): boolean
  /**
   * Discuss with Claude's Send (OverlayManager.discuss checks the overlay and target again); `guest`: a guest's
   * (03e). `viewId`: the caller main bound, always passed (the opener's onDiscuss hears who asked, an owner's
   * browser included, docs/design-overlay-views.md §3).
   */
  discuss(windowId: number, overlayId: string, target: DiscussTarget, guest?: DiscussGuest, viewId?: ViewId): Promise<DiscussAnswer>
  /**
   * Per-view copies (docs/design-overlay-views.md §5). `perView` is main's own flag for an open overlay of the
   * window (OverlayManager.isPerView): when true, `ready`, `loaded`, `message` and `result` go to the copy
   * calls below with the calling view's copy, never to the holder's. Absent: no overlay is perView and the
   * copy calls are never made (an older wiring keeps today's channels exactly).
   */
  perView?(windowId: number, overlayId: string): boolean
  /** The page's port is up in `viewId`: mint its copy and mark it ready (OverlayManager.connectCopy + copyReady). */
  connectCopy?(windowId: number, overlayId: string, viewId: ViewId): OverlayReadyAnswer
  /** OverlayManager.copyLoaded: that copy's loader only. */
  copyLoaded?(windowId: number, overlayId: string, viewId: ViewId, copy: string): boolean
  /** OverlayManager.copyMessage: dropped unless `copy` is `viewId`'s live copy. */
  copyMessage?(windowId: number, overlayId: string, viewId: ViewId, copy: string, text: string): boolean
  /** OverlayManager.copyResult: owner views only, `viewId`'s live copy only. */
  copyResult?(windowId: number, overlayId: string, viewId: ViewId, copy: string, value: unknown): boolean
  /** OverlayManager.releaseCopy: `viewId`'s own live copy only, let go (never a hide). */
  releaseCopy?(windowId: number, overlayId: string, viewId: ViewId, copy: string): boolean
  /**
   * OverlayManager.guestHide: a read guest's hide (`overlays.release { hide: true }`, its ✕ or page result),
   * recorded for the guest `viewId` belongs to, with or without a live copy there. Without it a hide is refused.
   */
  guestHide?(windowId: number, overlayId: string, viewId: ViewId): boolean
}

/**
 * Overlay handlers. Overlays live in project windows only, and each one acts on the window main
 * resolved from the sender: an overlay id is looked up in that window's stack, so a page cannot
 * close, type into or answer another window's overlay. Numbers and strings are type-checked here;
 * the manager bounds them further (bounds, result size).
 */
export function registerOverlayHandlers(router: IpcRouter, deps: OverlayHandlerDeps): void {
  router.handleProject('overlays.list', (ctx, _payload, view) => {
    const list = deps.list(ctx.windowId, view.viewId)
    const guest = router.guestFilter(ctx, view)
    return guest ? guestOverlays(list, guest) : list
  })

  router.handleProject('overlays.close', (ctx, payload) =>
    deps.close(ctx.windowId, overlayIdOf('overlays.close', payload))
  )

  router.handleProject('overlays.input', (ctx, payload, view) => {
    const data = fields('overlays.input', payload).data
    if (typeof data !== 'string') throw new Error('overlays.input: data must be a string')
    deps.input(ctx.windowId, overlayIdOf('overlays.input', payload), data, view.viewId)
  })

  router.handleProject('overlays.resize', (ctx, payload, view) => {
    const { cols, rows } = fields('overlays.resize', payload)
    if (typeof cols !== 'number' || typeof rows !== 'number') {
      throw new Error('overlays.resize: cols and rows must be numbers')
    }
    const overlayId = overlayIdOf('overlays.resize', payload)
    if (guestCall(view, 'overlays.resize')) deps.guestResize?.(ctx.windowId, overlayId, cols, rows, view.viewId)
    else deps.resize(ctx.windowId, overlayId, cols, rows, view.viewId)
  })

  // The desktop page's acks are a terminal overlay's flow control (PtyService pauses the PTY on a
  // saturated desktop xterm). A remote view's are dropped: the fastest view would otherwise hide
  // the desktop's backlog, and a browser that falls behind is bounded by its socket instead
  // (connection.ts SOCKET_HIGH_WATER closes it to resync).
  router.handleProject('overlays.ack', (ctx, payload, view) => {
    const count = fields('overlays.ack', payload).count
    if (typeof count !== 'number') throw new Error('overlays.ack: count must be a number')
    if (view.remote) return
    deps.ack(ctx.windowId, overlayIdOf('overlays.ack', payload), count)
  })

  router.handleProject('overlays.bounds', (ctx, payload) => {
    const { x, y, width, height } = fields('overlays.bounds', payload)
    if (
      typeof x !== 'number' ||
      typeof y !== 'number' ||
      typeof width !== 'number' ||
      typeof height !== 'number'
    ) {
      throw new Error('overlays.bounds: x, y, width and height must be numbers')
    }
    deps.setBounds(ctx.windowId, overlayIdOf('overlays.bounds', payload), { x, y, width, height })
  })

  // A perView overlay (docs/design-overlay-views.md §5 "Copy binding") is told apart by main's own flag, never
  // by whether the payload carries a `copy`: its page calls must name the calling view's copy (refused without
  // one), and the manager accepts that copy only from the view main bound the call to, while it is that view's
  // live copy. Any other overlay keeps the holder's calls; a `copy` there names nothing and is dropped.
  const perView = (windowId: number, overlayId: string): boolean => deps.perView?.(windowId, overlayId) === true

  // A guest's page calls (docs/design-overlay-views.md §5 "Guest rows"): `ready`, `loaded`, `message` and `release`
  // are guest `read` for a perView overlay's copies only. A guest never gets a non-perView overlay's single-holder
  // page (design-guests §9), so its call there is refused here, before the holder's path, with the gate's answer:
  // the class widens nothing for an older plugin. Who is a guest is the view main bound (guestCall), never the payload.
  const refuseGuestHolder = (channel: string, ctx: ProjectContext, view: CallView, overlayId: string): void => {
    if (guestCall(view, channel) && !perView(ctx.windowId, overlayId)) throw new Error(`${channel}: refused`)
  }

  // Results are the owner's (docs/design-overlay-views.md §5): a guest's is refused on both paths, whatever its
  // role (`write` by class so a read guest's forged one fails at the gate; a write guest's ✕ closes with no result).
  router.handleProject('overlays.result', (ctx, payload, view) => {
    if (guestCall(view, 'overlays.result')) throw new Error('overlays.result: refused')
    const overlayId = overlayIdOf('overlays.result', payload)
    const { value } = fields('overlays.result', payload)
    const copy = copyOf('overlays.result', payload)
    if (perView(ctx.windowId, overlayId)) {
      return deps.copyResult?.(ctx.windowId, overlayId, view.viewId, requireCopy('overlays.result', copy), value) ?? false
    }
    if (copy !== undefined) return false
    return deps.result(ctx.windowId, overlayId, value, view.viewId)
  })

  // Only to the opener of an overlay of the SENDER's window (the manager looks the id up there).
  router.handleProject('overlays.message', (ctx, payload, view) => {
    const message = fields('overlays.message', payload).message
    if (typeof message !== 'string') throw new Error('overlays.message: message must be a string')
    const overlayId = overlayIdOf('overlays.message', payload)
    refuseGuestHolder('overlays.message', ctx, view, overlayId)
    const copy = copyOf('overlays.message', payload)
    if (perView(ctx.windowId, overlayId)) {
      return deps.copyMessage?.(ctx.windowId, overlayId, view.viewId, requireCopy('overlays.message', copy), message) ?? false
    }
    if (copy !== undefined) return false
    return deps.message(ctx.windowId, overlayId, message, view.viewId)
  })

  // A perView overlay's page connects here: main mints the calling view's copy (the opener hears it) and
  // answers its id, which every later call of that page names. Any other overlay answers nothing, as before.
  router.handleProject('overlays.ready', (ctx, payload, view): OverlayReadyAnswer | undefined => {
    const overlayId = overlayIdOf('overlays.ready', payload)
    refuseGuestHolder('overlays.ready', ctx, view, overlayId)
    if (perView(ctx.windowId, overlayId)) return deps.connectCopy?.(ctx.windowId, overlayId, view.viewId) ?? { refused: 'not-allowed' }
    deps.ready(ctx.windowId, overlayId, view.viewId)
    return undefined
  })

  router.handleProject('overlays.loaded', (ctx, payload, view) => {
    const overlayId = overlayIdOf('overlays.loaded', payload)
    refuseGuestHolder('overlays.loaded', ctx, view, overlayId)
    const copy = copyOf('overlays.loaded', payload)
    if (perView(ctx.windowId, overlayId)) {
      deps.copyLoaded?.(ctx.windowId, overlayId, view.viewId, requireCopy('overlays.loaded', copy))
      return
    }
    if (copy !== undefined) return
    deps.loaded(ctx.windowId, overlayId, view.viewId)
  })

  // Plain: the calling view's own copy only, let go (an unmount, a reload), for every caller: the manager matches
  // the copy against the view main bound the call to, so a view cannot release another's.
  // `hide: true`: a read guest's ✕ or page result (D-2: it can only hide the overlay from itself), recorded for
  // that guest by the role main read live for this call and the view it bound, never the payload's (a copy named
  // is not needed and not read: the hide holds with no live copy too). Refused for the owner and a write guest,
  // not ignored: their ✕ is overlays.close (for everyone, D-2) and the owner's views get every overlay (D-1), so
  // a hide from them is a shell bug that should show.
  router.handleProject('overlays.release', (ctx, payload, view) => {
    const overlayId = overlayIdOf('overlays.release', payload)
    refuseGuestHolder('overlays.release', ctx, view, overlayId)
    const { hide } = fields('overlays.release', payload)
    if (hide !== undefined && hide !== true) throw new Error('overlays.release: hide must be true or absent')
    if (hide === true) {
      if (guestCall(view, 'overlays.release')?.role !== 'read') {
        throw new Error("overlays.release: hide is a read guest's; the owner and a write guest close with overlays.close")
      }
      if (!deps.guestHide) throw new Error('overlays.release: hide is not available')
      return deps.guestHide(ctx.windowId, overlayId, view.viewId)
    }
    const copy = requireCopy('overlays.release', copyOf('overlays.release', payload))
    return deps.releaseCopy?.(ctx.windowId, overlayId, view.viewId, copy) ?? false
  })

  // The calling view's own id from the router, never a view named in the payload.
  router.handleProject('overlays.take', (ctx, payload, view) =>
    deps.take(ctx.windowId, view.viewId, overlayIdOf('overlays.take', payload))
  )

  // Only a button of an overlay of the SENDER's window; the manager checks it is one it shows.
  router.handleProject('overlays.button', (ctx, payload, view) => {
    const { source, pluginId, buttonId } = fields('overlays.button', payload)
    if (typeof buttonId !== 'string') throw new Error('overlays.button: buttonId must be a string')
    const overlayId = overlayIdOf('overlays.button', payload)
    if (source === 'opener') return deps.button(ctx.windowId, overlayId, { source, buttonId }, view.viewId)
    if (source === 'type' && typeof pluginId === 'string') return deps.button(ctx.windowId, overlayId, { source, pluginId, buttonId }, view.viewId)
    throw new Error('overlays.button: source must be opener, or type with a pluginId')
  })

  // Discuss on an overlay of the SENDER's window; a tab target is checked there to be a Claude tab
  // of that window (twice: now and just before the send).
  router.handleProject('overlays.discuss', (ctx, payload, view) => {
    const { target } = fields('overlays.discuss', payload)
    const overlayId = overlayIdOf('overlays.discuss', payload)
    const t = (target ?? {}) as Record<string, unknown>
    // A guest's also re-checks it still sees the overlay after every await (the manager asks `seesOverlay`).
    const guest = router.discussGuest('overlays.discuss', ctx, view, overlayId)
    // The caller's view always goes too: the opener hears who asked, an owner's browser included.
    const send = (to: DiscussTarget): Promise<DiscussAnswer> => deps.discuss(ctx.windowId, overlayId, to, guest, view.viewId)
    if (t.kind === 'new') return send({ kind: 'new' })
    if (t.kind === 'tab' && typeof t.tabId === 'string') return send({ kind: 'tab', tabId: t.tabId })
    throw new Error('overlays.discuss: target must be { kind: "tab", tabId } or { kind: "new" }')
  })
}

/** A webview panel of a project, as main's layout knows it (LayoutService.webviewPanel). */
export interface WebviewPanelRef {
  pluginId: string
  panelId: string
}

/**
 * What the webview panel handlers need: main's own lookup of a panel key, and the view manager
 * (webview-manager.ts), which keys every view and report by main's window id.
 */
export interface WebviewHandlerDeps {
  /** The panel `panelKey` names when it is a webview panel of `projectId` now, else undefined. */
  panel(projectId: string, panelKey: unknown): WebviewPanelRef | undefined
  views: Pick<WebviewManager, 'setPlacement' | 'back' | 'forward' | 'reload' | 'current'>
  /**
   * Main's server flag: the only thing that opens `webviews.place`, `webviews.fit`, `webviews.step`
   * and `webviews.current` to a remote view (the desktop page and the hidden page never send the first two).
   */
  server?: boolean
  /** Server mode's viewers and size owner (webview-viewers.ts); absent: the two channels refuse. */
  viewers?: Pick<WebviewViewers, 'report' | 'claimOwner' | 'leave'>
  /** Server mode's input gate (webview-input.ts); absent: `webviews.input`, `.insertText` and `.selectChoose` refuse. */
  input?: Pick<WebviewInput, 'accept' | 'acceptText' | 'acceptChoice'>
}

/**
 * Webview panel handlers (plan B Task 8). The window and project are the sender's: a report or a
 * toolbar click only ever reaches the view of that panel in THAT window, so another window
 * reporting the same panel key moves its own view (if it has one), never this one. A key that is
 * not a webview panel of the sender's project is refused before it reaches the manager, so a page
 * cannot fill main's placement table with made-up panels.
 */
export function registerWebviewHandlers(router: IpcRouter, deps: WebviewHandlerDeps): void {
  const panelOf = (channel: string, ctx: ProjectContext, payload: unknown): WebviewOwner => {
    const ref = deps.panel(ctx.projectId, fields(channel, payload).panelKey)
    if (!ref) throw new Error(`${channel}: not a webview panel of this project`)
    return { windowId: ctx.windowId, projectId: ctx.projectId, pluginId: ref.pluginId, panelId: ref.panelId }
  }
  router.handleProject('webviews.placement', (ctx, payload) => {
    const owner = panelOf('webviews.placement', ctx, payload)
    const { x, y, width, height, visible } = fields('webviews.placement', payload)
    if (typeof x !== 'number' || typeof y !== 'number' || typeof width !== 'number' || typeof height !== 'number') {
      throw new Error('webviews.placement: x, y, width and height must be numbers')
    }
    if (typeof visible !== 'boolean') throw new Error('webviews.placement: visible must be a boolean')
    // The manager cleans the numbers (NaN, negatives, huge) before anything reaches Electron.
    deps.views.setPlacement(owner.windowId, owner.pluginId, owner.panelId, { bounds: { x, y, width, height }, visible })
  })
  // `adapted` (design-web-browser.md §3.5): the toolbar. The desktop page acts as before; a remote
  // view only when main runs as a server (its panel is a streamed page there, the desktop's
  // placeholder otherwise), decided by main's flag and the view main bound. The panel is resolved
  // through the caller's own window, so a browser of one window never steps another window's view.
  const toolbarAllowed = (channel: string, view: CallView): void => {
    if (view.remote && deps.server !== true) throw new Error(`${channel}: only a browser view of a server has a webview toolbar`)
  }
  router.handleProject('webviews.step', (ctx, payload, view) => {
    toolbarAllowed('webviews.step', view)
    const owner = panelOf('webviews.step', ctx, payload)
    const step = fields('webviews.step', payload).step
    if (step !== 'back' && step !== 'forward' && step !== 'reload') {
      throw new Error('webviews.step: step must be back, forward or reload')
    }
    deps.views[step](owner)
  })
  router.handleProject('webviews.current', (ctx, payload, view) => {
    toolbarAllowed('webviews.current', view)
    return deps.views.current(panelOf('webviews.current', ctx, payload))
  })

  // `adapted` (design-web-browser.md §3.2): a server's browser view reports where it shows a
  // webview panel, and asks "Fit to this screen". Main's flag and the view main bound decide,
  // never the payload: the desktop page (and in server mode the hidden page, which has the panels
  // open in the shared layout but is on no screen) is refused, as is a browser outside server mode
  // (its panel is the desktop's placeholder). The panel is the caller's window's, by main's layout.
  const viewersFor = (channel: string, view: CallView): Pick<WebviewViewers, 'report' | 'claimOwner' | 'leave'> => {
    if (deps.server !== true || !view.remote || !deps.viewers) {
      throw new Error(`${channel}: only a browser view of a server shows a streamed webview`)
    }
    return deps.viewers
  }
  router.handleProject('webviews.place', (ctx, payload, view) => {
    const viewers = viewersFor('webviews.place', view)
    const { panelKey, width, height, visible, hidden } = fields('webviews.place', payload)
    if (typeof width !== 'number' || typeof height !== 'number' || !Number.isFinite(width) || !Number.isFinite(height)) {
      throw new Error('webviews.place: width and height must be finite numbers')
    }
    if (typeof visible !== 'boolean' || typeof hidden !== 'boolean') throw new Error('webviews.place: visible and hidden must be booleans')
    const ref = deps.panel(ctx.projectId, panelKey)
    if (!ref) {
      // The key names no webview panel of this project (now): its plugin may have just been turned
      // off, and the view's unmount report must still take the view off the panel, or it would stay
      // a viewer of a panel it no longer shows. `leave` only touches this view's own entry in this
      // window, so a made-up key reaches nothing; the report is still refused.
      if (typeof panelKey === 'string') viewers.leave(ctx.windowId, view.viewId, panelKey)
      throw new Error('webviews.place: not a webview panel of this project')
    }
    // The viewers clamp the sizes ([64, 4096] CSS px) and decide viewer and owner.
    // A guest's view (spec-review 14): the role tells the viewers whether it may own the size.
    viewers.report({ windowId: ctx.windowId, pluginId: ref.pluginId, panelId: ref.panelId }, view.viewId, { width, height, visible, hidden }, guestCall(view, 'webviews.place')?.role ?? 'owner')
  })
  router.handleProject('webviews.fit', (ctx, payload, view) => {
    const viewers = viewersFor('webviews.fit', view)
    const owner = panelOf('webviews.fit', ctx, payload)
    // Ignored from a view that is not a viewer of the panel now (webview-viewers.ts).
    viewers.claimOwner({ windowId: owner.windowId, pluginId: owner.pluginId, panelId: owner.panelId }, view.viewId)
  })
  // `adapted` (design-web-browser.md §4.1): pointer, wheel and keys into the streamed page, trusted
  // input once sent. The same gate as place/fit (main's flag, the view main bound), the panel by the
  // caller's own window's layout; the input gate checks the view is a viewer of it now, every
  // field, the page bounds and the rate (webview-input.ts).
  const inputFor = (channel: string, view: CallView): Pick<WebviewInput, 'accept' | 'acceptText' | 'acceptChoice'> => {
    if (deps.server !== true || !view.remote || !deps.input) {
      throw new Error(`${channel}: only a browser view of a server shows a streamed webview`)
    }
    return deps.input
  }
  router.handleProject('webviews.input', (ctx, payload, view) => {
    const input = inputFor('webviews.input', view)
    const owner = panelOf('webviews.input', ctx, payload)
    input.accept({ windowId: owner.windowId, pluginId: owner.pluginId, panelId: owner.panelId }, view.viewId, fields('webviews.input', payload).events)
  })
  // `adapted` (§4.2): committed text and pasted text, by the same gate; the input gate checks the
  // viewer, the size (64 KB) and takes it from the same rate bucket (webview-input.ts acceptText).
  router.handleProject('webviews.insertText', (ctx, payload, view) => {
    const input = inputFor('webviews.insertText', view)
    const owner = panelOf('webviews.insertText', ctx, payload)
    input.acceptText({ windowId: owner.windowId, pluginId: owner.pluginId, panelId: owner.panelId }, view.viewId, fields('webviews.insertText', payload).text)
  })
  // `adapted` (§4.4): the answer to a select popup main sent this view, by the same gate; the input
  // gate takes only this view's current popup id for the panel, and an index that popup listed as
  // choosable (webview-input.ts acceptChoice).
  router.handleProject('webviews.selectChoose', (ctx, payload, view) => {
    const input = inputFor('webviews.selectChoose', view)
    const owner = panelOf('webviews.selectChoose', ctx, payload)
    const { id, index } = fields('webviews.selectChoose', payload)
    input.acceptChoice({ windowId: owner.windowId, pluginId: owner.pluginId, panelId: owner.panelId }, view.viewId, id, index)
  })
}

/** The caller's view when it is a remote one (main bound it), else undefined: the desktop acts as before. */
function remoteViewOf(view: CallView): ViewId | undefined {
  return view.remote ? view.viewId : undefined
}

function overlayIdOf(channel: string, payload: unknown): string {
  const overlayId = fields(channel, payload).overlayId
  if (typeof overlayId !== 'string') throw new Error(`${channel}: overlayId must be a string`)
  return overlayId
}

/** A page call's `copy` (a perView overlay's copy id): a string, or absent. */
function copyOf(channel: string, payload: unknown): string | undefined {
  const copy = fields(channel, payload).copy
  if (copy !== undefined && typeof copy !== 'string') throw new Error(`${channel}: copy must be a string`)
  return copy
}

/** A perView overlay's page call must name its copy (docs/design-overlay-views.md §5 "Copy binding"). */
function requireCopy(channel: string, copy: string | undefined): string {
  if (copy === undefined) throw new Error(`${channel}: copy is required for an overlay shown in every view`)
  return copy
}

/**
 * Most entries one list of a `layout.set` layout may hold. A real layout has one entry per panel
 * that exists (and at most MAX_REMEMBERED + hidden remembered ones), far below this. The bound
 * exists because normalizing does `includes` per remembered entry and capping is quadratic in the
 * entry count: a page sending ~1e5 entries would block main's thread and freeze every window.
 */
const MAX_LAYOUT_ENTRIES = 1000

/**
 * Count the lists before anything walks them; `Object.keys` and `.length` are linear at worst.
 * The object checks here deliberately let arrays through (not isPlainObject): this is only a size
 * bound, so it counts whatever shape arrived; the layout normalizer rejects a wrong shape later.
 */
function layoutTooLarge(layout: Record<string, unknown>): boolean {
  const tooMany = (list: unknown): boolean =>
    Array.isArray(list)
      ? list.length > MAX_LAYOUT_ENTRIES
      : typeof list === 'object' && list !== null && Object.keys(list).length > MAX_LAYOUT_ENTRIES
  if (tooMany(layout.hidden) || tooMany(layout.remembered) || tooMany(layout.zones)) return true
  const zones = layout.zones
  if (typeof zones !== 'object' || zones === null) return false
  return Object.values(zones).some(
    (zone) => typeof zone === 'object' && zone !== null && tooMany((zone as Record<string, unknown>).panels)
  )
}

export function fields(channel: string, payload: unknown): Record<string, unknown> {
  if (typeof payload !== 'object' || payload === null) throw new Error(`${channel}: bad payload`)
  return payload as Record<string, unknown>
}

function groupIdOf(channel: string, payload: unknown): string {
  const groupId = fields(channel, payload).groupId
  if (typeof groupId !== 'string') throw new Error(`${channel}: groupId must be a string`)
  return groupId
}

/** `tabs.create`'s `beside`: absent, or `{ tabId: string, edge: PaneEdge }` (anything else throws). */
function besideOf(raw: unknown): TabBeside | undefined {
  if (raw === undefined) return undefined
  if (!isPlainObject(raw)) throw new Error('tabs.create: beside must be an object')
  const { tabId, edge } = raw
  if (typeof tabId !== 'string') throw new Error('tabs.create: beside.tabId must be a string')
  if (!isPaneEdge(edge)) throw new Error('tabs.create: bad beside.edge')
  return { tabId, edge }
}

export function tabIdOf(channel: string, payload: unknown): string {
  const tabId = fields(channel, payload).tabId
  if (typeof tabId !== 'string') throw new Error(`${channel}: tabId must be a string`)
  return tabId
}
