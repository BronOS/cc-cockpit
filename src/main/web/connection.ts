// One remote view per gateway socket (design-web.md §2.1, §3): the handshake that binds the socket
// to one open project window, invokes run through the IPC router's own handlers, and events from
// the ViewRegistry go out as `event` frames.
//
// The binding is made once, at `hello`, from main's own table (`windowIdOf`): the frame names a
// project, main looks up the window that shows it now and mints the view id. From then on the
// connection's WebCaller (router.ts `webCaller`, frozen) is the only identity its invokes carry;
// nothing in a later frame or payload can name another window, project or view, and a second
// `hello` closes the socket. The router re-checks the window on every call, and the registry tells
// the connection when its window closes (`windowClosed`), which closes the socket.
//
// Terminals (Task 12, design-web.md §5.2): a remote view gets its tabs' output as `term.snapshot` /
// `term.data` frames from the headless mirror (view-terminals.ts), joined when the view selects a
// tab (`tabs.selected`, the router's `viewSelect`) and flow-controlled by its own acks (`viewAck`),
// never as `tabs.data` events: those are the desktop's, numbered nowhere, and the pty no longer
// waits for any view's ack.
//
// Plugin pages (Task 20, design-web.md §5.5): `ready` also carries where this view's browser loads
// plugin files and inline overlays (WebPagePaths: a token per (device, plugin), plugin-pages.ts),
// and a `paths` frame replaces them when the installed plugins change (`pathsChanged`). The
// gateway serves a path only while its device has a view bound here (`deviceViews`).
//
// Panel ports (Task 22, design-web.md §5.3): the view's sink takes the page end of each panel,
// slot and settings page channel main makes for it (`postPort`), and port-relay.ts relays it as
// `port.*` frames; the view leaving closes every end it held. A device may hold at most
// MAX_VIEWS_PER_DEVICE_WINDOW views of one window: each view adds a host port per panel and slot,
// so the views are what bound them (a `hello` past the cap is closed `tooManyViews`).
//
// No `ws` import: the gateway hands in its socket as `WsLike`, tests pass a fake.

import { errorText } from '../../shared/error-text'
import type { EventChannel, LayoutView, OverlayInfo, TabInfo } from '../../shared/ipc'
import { MAX_GUEST_VIEWS_PER_DEVICE, type GuestAccess, type GuestOnlyAccess } from '../../shared/guests'
import { remoteViewId, type ViewId, type Who } from '../../shared/views'
import { MAX_VIEWS_PER_DEVICE_WINDOW, MAX_WEBVIEW_FRAME_BYTES, type WebPagePaths, type WebProjectEntry } from '../../shared/web-protocol'
import type { ProjectContext, WebCaller } from '../ipc/router'
import { webCaller } from '../ipc/router'
import type { ViewSink } from '../views/view-registry'
import type { GroupsChange, PaneClose } from '../tabs/tab-groups'
import { remoteIndicator, type WebAccessIndicator } from '../../shared/web-access'
import type { AccessActor } from './access-log'
import type { WebDevice } from './devices'
import { guestEvent, guestSnapshot, type GuestEventContext } from './guest-events'
import { PortRelay } from './port-relay'
import { type TerminalSource, ViewTerminals } from './view-terminals'
import {
  CLOSE,
  encodeFrame,
  eventAllowed,
  frameBytes,
  invokeAllowed,
  MAX_FRAME_BYTES,
  parseClientFrame,
  PROTOCOL_VERSION,
  type PortCloseFrame,
  type PortResyncFrame,
  type PortMsgFrame,
  type PortOpenFrame,
  type ServerFrame,
  type WebSnapshot
} from './protocol'

/** The parts of a `ws` WebSocket a connection uses. */
export interface WsLike {
  readonly readyState: number
  /** Bytes queued and not sent yet (port-relay.ts drops a panel's port past its high water). */
  readonly bufferedAmount: number
  /** Text for a frame, bytes for a binary one (a webview's JPEG, `sendFrame`). */
  send(data: string | Uint8Array): void
  close(code?: number, reason?: string): void
  on(event: 'message', listener: (data: unknown, isBinary: boolean) => void): unknown
  on(event: 'close', listener: () => void): unknown
}

/** `WebSocket.OPEN`. */
const OPEN = 1

/** A page must say hello this soon after connecting, or the socket closes. */
export const HELLO_TIMEOUT_MS = 5000

/**
 * Invokes a view may have in flight at once. A page waits on a handful (the shell's start-up asks a
 * dozen); one that sends thousands without waiting gets `busy` answers instead of main holding a
 * promise for each.
 */
export const MAX_PENDING_INVOKES = 256

/**
 * Bytes a view's socket may have queued and unsent before the view is closed (`failed`, so the page
 * reconnects to a fresh snapshot). A view that stops reading while its socket stays open (a phone
 * asleep, before the gateway's heartbeat drops it) would otherwise pile up every window event and
 * result in main's memory. Well above what a working view queues: a tab snapshot of a few MiB plus
 * each followed tab's terminal window (VIEW_HIGH_WATER characters), and the port relay's own limit
 * (RELAY_HIGH_WATER), which closes only a panel's port, comes first.
 */
export const SOCKET_HIGH_WATER = 32 * 1024 * 1024

export interface WebConnectionDeps {
  /**
   * IpcRouter.dispatch: the same handlers an Electron invoke reaches. `live` says whether this
   * connection's socket is still open; the router asks it right before the handler runs.
   */
  dispatch(caller: WebCaller, channel: string, payload: unknown, live: () => boolean): Promise<unknown>
  /**
   * ViewRegistry.addRemote, with `who` as `hello` bound it (design-guests §2, spec-review 5). Pass it on: the
   * registry's default is the owner, so a wiring that drops it makes every guest view the owner's to the router.
   */
  addView(windowId: number, viewId: ViewId, sink: ViewSink, who: Who): () => void
  /** The window that shows the project now (WindowManager.windowIdOf); project windows only. */
  windowIdOf(projectId: string): number | undefined
  /**
   * The window's state for `ready`. Synchronous on purpose: it is taken in the same tick the view
   * is registered, so no event falls between the snapshot and the first event frame.
   */
  snapshot(ctx: ProjectContext): WebSnapshot
  /** The headless terminals (TerminalMirror) a view's tabs are joined in. */
  mirror: TerminalSource
  /** Whether `tabId` is one of the project's tabs now (TabManager's own table). */
  hasTab(projectId: string, tabId: string): boolean
  /**
   * The tabs a view selecting `tabId` follows (TabGroups.joinOrder): the tab first, then the rest of
   * its split group, from main's own groups, never from the page. Absent: the tab alone.
   */
  joinOrder?(projectId: string, tabId: string): string[]
  /**
   * The project's main-area tab order now (TabManager's order without the Terminal panel's tabs). Read when a view's
   * selected tab closes, while the closing tab is still in it, to pick the neighbour the view's page shows instead.
   * Absent: main keeps the closed tab as the view's selection until the page reports another.
   */
  mainOrder?(projectId: string): string[]
  /**
   * Where the device's browser loads plugin files and inline overlays (PluginPages.paths). Absent:
   * none (every plugin frame and image stays empty).
   */
  pagePaths?(deviceId: string): WebPagePaths
  /**
   * The browser's colour scheme from `hello` (ThemeService.viewJoined), once the view is bound and
   * before `ready`. Must not send the view anything: `ready` is its first frame. `dark` undefined:
   * not reported.
   */
  viewScheme?(viewId: ViewId, dark: boolean | undefined): void
  /** A view is bound to a project (presence.ts viewJoined): `who` as `hello` bound it. */
  viewJoined?(viewId: ViewId, projectId: string, who: Who): void
  /** The view is gone (TabManager.viewGone): the tabs it sized fall back to a remaining view. */
  viewGone?(viewId: ViewId): void
  /**
   * Main's server-mode flag: the events `remoteEvent` passes to a remote view only in server mode
   * (`webAccess.changed`, design-web.md §9.4). Absent: false.
   */
  server?: boolean
  log(message: string): void
  helloTimeoutMs?: number
  /**
   * Guests (design-guests §5, D-18). Absent: a guest device's `hello` is closed `accessEnded` (a build
   * with no guest store has no guest to be).
   */
  guests?: ConnectionGuests
}

/** What a connection asks about guests (GuestStore and guest-events.ts, wired by index.ts). */
export interface ConnectionGuests {
  /** The guest's rights now (GuestStore.access): read on every event, never cached. */
  access(who: Who): GuestAccess
  /** A guest view's filter context (guest-events.ts `guestContext` over main's live sources). */
  context(viewId: ViewId, access: GuestOnlyAccess): GuestEventContext
  /** A guest's views joined or left: `live` says whether it has a bound view now (GuestStore.viewsChanged). */
  viewsChanged?(guestId: string, live: boolean): void
}

/**
 * What a join reads for `ready`. Plain reads only, and typed so: the desktop's re-attach calls
 * (`TabManager.attach`, `OverlayManager.list`) reset the desktop's terminal flow, and `list` also
 * marks every html overlay's page as not ready (an opener's later posts wait in the outbox for a
 * `pageReady` the desktop page, which did not reload, never sends) and brings its loader back. A
 * browser joining or reconnecting must leave the desktop exactly as it was.
 */
export interface SnapshotSources {
  tabs: { list(projectId: string): TabInfo[] }
  layouts: { view(projectId: string): LayoutView | undefined }
  overlays: { infos(windowId: number): OverlayInfo[] }
  /** A plain read of the window's pending plugin close asks (CloseAsks.pendingFor). */
  closeAsks: { pendingFor(windowId: number): Array<{ requestId: string; tabId: string }> }
  /** A plain read of the window's pending guest close asks (SharedAsks.pendingFor, D-9). Absent: none. */
  guestCloseAsks?: { pendingFor(windowId: number): NonNullable<WebSnapshot['guestCloseAsks']> }
  /** A plain read of the window's pending `ccc plugin link` confirms (LinkAsks.pendingFor). */
  linkAsks: { pendingFor(windowId: number): WebSnapshot['linkAsks'] }
  /** A plain read of the window's pending Move to Trash confirms (TrashAsks.pendingFor). Absent: none. */
  trashAsks?: { pendingFor(windowId: number): NonNullable<WebSnapshot['trashAsks']> }
  /** A plain read of the window's waiting `ccc download` offers (Downloads.pendingOffers). Absent: none. */
  downloadOffers?: { pendingOffers(windowId: number): NonNullable<WebSnapshot['downloadOffers']> }
  /** A plain read of the window's pending room member Remove confirms (index.ts roomRemoveAsks). Absent: none. */
  roomRemoveAsks?: { pendingFor(windowId: number): NonNullable<WebSnapshot['roomRemoveAsks']> }
  /** A plain read of the in-page notices for the window (PageNoticeBackend.pendingFor, server mode). Absent: none. */
  notices?: { pendingFor(windowId: number): NonNullable<WebSnapshot['notices']> }
  /** A plain read of the window's pending plugin sign-ins (PluginOAuth.pendingFor, server mode only). Absent: none. */
  signIns?: { pendingFor(windowId: number): NonNullable<WebSnapshot['signIns']> }
  /** Main's server-mode flag, passed on as `WebSnapshot.server` (a UI hint). Absent: false. */
  server?: boolean
}

/** The window's state for `ready` (`WebConnectionDeps.snapshot`); throws when the project is gone. */
export function windowSnapshot(sources: SnapshotSources, { windowId, projectId }: ProjectContext): WebSnapshot {
  const layout = sources.layouts.view(projectId)
  if (!layout) throw new Error('project record is gone')
  return {
    tabs: sources.tabs.list(projectId),
    layout,
    overlays: sources.overlays.infos(windowId),
    closeAsks: sources.closeAsks.pendingFor(windowId),
    guestCloseAsks: sources.guestCloseAsks?.pendingFor(windowId) ?? [],
    linkAsks: sources.linkAsks.pendingFor(windowId),
    trashAsks: sources.trashAsks?.pendingFor(windowId) ?? [],
    downloadOffers: sources.downloadOffers?.pendingOffers(windowId) ?? [],
    roomRemoveAsks: sources.roomRemoveAsks?.pendingFor(windowId) ?? [],
    notices: sources.notices?.pendingFor(windowId) ?? [],
    signIns: sources.signIns?.pendingFor(windowId) ?? [],
    server: sources.server === true
  }
}

/**
 * The web picker's list (gateway PROJECTS_PATH): the projects that have a window open now, from
 * main's window table, never the registry's recents: a remote view can only bind to an open window
 * (the hello above looks it up the same way) and on the desktop cannot open one on the host (server
 * mode's recents and open are the gateway's `serverProjects`, open-project.ts). A window whose
 * record is gone mid-close is left out. Plain fields only (and the project's colour, for the row's dot).
 */
export function openProjectEntries(
  windows: { projectWindows(): Array<{ projectId: string }> },
  record: (projectId: string) => { id: string; name: string; path: string; color?: WebProjectEntry['color'] } | undefined
): WebProjectEntry[] {
  return windows.projectWindows().flatMap(({ projectId }) => {
    const r = record(projectId)
    // The colour as the record has it; the gateway checks it again before it goes on the wire.
    return r ? [{ id: r.id, name: r.name, path: r.path, ...(r.color !== undefined ? { color: r.color } : {}) }] : []
  })
}

/** Accepts gateway sockets (`WebGateway.setSocketHandler`) and mints a view id for each. */
export class WebConnections {
  private nextView = 1
  private readonly open = new Map<ViewId, WebConnection>()
  /** Set by `endAll`: from then on a new socket is closed with the same notice at once. */
  private ended: { code: number; reason: string } | undefined

  constructor(private readonly deps: WebConnectionDeps) {}

  accept(ws: WsLike, device: WebDevice): WebConnection {
    const viewId = remoteViewId(this.nextView++)
    const conn = new WebConnection(
      ws,
      device,
      viewId,
      this.deps,
      () => {
        this.open.delete(viewId)
        this.guestViewsChanged(device)
      },
      (deviceId, windowId) => this.boundViews(deviceId, windowId),
      () => this.guestViewsChanged(device)
    )
    this.open.set(viewId, conn)
    if (this.ended) conn.end(this.ended.code, this.ended.reason)
    return conn
  }

  /**
   * Close every view with a notice the page shows (the app quitting: design-web.md §5.6, `CLOSE.appQuit`),
   * and every socket accepted after this too. Called on `before-quit`, while the windows are still
   * open: each window closing would otherwise close its views with `windowClosed` ("the project window
   * was closed"), and the gateway's stop on `will-quit` drops sockets without a close frame (1006,
   * which the page retries as "host unreachable"). The close frames go out while the windows close.
   */
  endAll(code: number, reason: string): void {
    this.ended = { code, reason }
    for (const conn of [...this.open.values()]) conn.end(code, reason)
  }

  /**
   * The windows and projects a device's bound views show now (plugin-pages.ts serves a device's
   * paths only for these). A view still waiting for `hello`, or gone, shows nothing.
   */
  deviceViews(deviceId: string): ProjectContext[] {
    const out: ProjectContext[] = []
    for (const conn of this.open.values()) {
      const bound = conn.deviceId === deviceId ? conn.binding() : undefined
      if (bound) out.push(bound)
    }
    return out
  }

  /** How many open views `deviceId` has bound to `windowId` (the cap at `hello`). */
  private boundViews(deviceId: string, windowId: number): number {
    let n = 0
    for (const conn of this.open.values()) if (conn.deviceId === deviceId && conn.binding()?.windowId === windowId) n++
    return n
  }

  /** A guest device's view bound or left: the guest store hears whether the guest is live. */
  private guestViewsChanged(device: WebDevice): void {
    if (device.guestId === undefined) return
    try {
      this.deps.guests?.viewsChanged?.(device.guestId, this.guestLive(device.guestId))
    } catch (err) {
      this.deps.log(`web access: guest presence update failed: ${errorText(err)}`)
    }
  }

  /**
   * Close every view of a guest with `code` (GuestStore: kicked, role changed, access changed, ended), sockets
   * still waiting for `hello` included; the count closed. The page reads the code (guestCloseText).
   */
  closeGuest(guestId: string, code: number, reason: string): number {
    let n = 0
    for (const conn of [...this.open.values()]) {
      if (conn.guestId !== guestId) continue
      // One socket's failure must not leave the guest's other views open: a kick or an end closes them all.
      try {
        conn.end(code, reason)
      } catch (err) {
        this.deps.log(`web access: closing a guest view failed: ${errorText(err)}`)
      }
      n++
    }
    return n
  }

  /** Whether the guest has a bound view now (the owner's list: live). */
  guestLive(guestId: string): boolean {
    for (const conn of this.open.values()) if (conn.guestId === guestId && conn.binding() !== undefined) return true
    return false
  }

  /** The installed plugins changed: every bound view whose paths differ now gets a `paths` frame. */
  pathsChanged(): void {
    for (const conn of this.open.values()) conn.refreshPaths()
  }

  /** Connections whose socket is still open (bound or still waiting for hello). */
  size(): number {
    return this.open.size
  }

  /**
   * A view's ack of a tab's output (router `viewAck`). The view id is the one main bound to the
   * socket the call came on, never the page's; a view that is gone is ignored.
   */
  ack(viewId: ViewId, tabId: string, count: number): void {
    this.open.get(viewId)?.terminalAck(tabId, count)
  }

  /** A view shows this tab now (router `viewSelect`): join its terminal stream (and its group's). */
  /** The view's Terminal panel shows a docked tab (router `viewPanelSelect`, design-terminal-panel.md §13.7). */
  panelSelect(viewId: ViewId, tabId: string): void {
    this.open.get(viewId)?.terminalPanelSelect(tabId)
  }

  select(viewId: ViewId, tabId: string): void {
    this.open.get(viewId)?.terminalSelect(tabId)
  }

  /**
   * A project's split groups changed (TabGroups): every view of it whose selected tab is in a group
   * joins the members it does not follow yet (a pane added in another view shows here too). A view whose
   * selected tab left a tab group (`successors`: closed, ungrouped, moved out, from wherever) joins the member
   * the group shows instead, as its page does.
   */
  groupsChanged(projectId: string, change?: GroupsChange): void {
    for (const conn of this.open.values()) conn.groupsChanged(projectId, change)
  }

  /**
   * Test hook (`viewFollows`): each bound browser view of the project, what it selected last and the terminals it
   * streams now. Never read outside the e2e hooks.
   */
  follows(projectId: string): Record<string, { remote: true; selected: string | null; followed: string[] }> {
    const out: Record<string, { remote: true; selected: string | null; followed: string[] }> = {}
    for (const [viewId, conn] of this.open) {
      const f = conn.follows(projectId)
      if (f) out[viewId] = f
    }
    return out
  }

  /**
   * A tab's process started (TabManager's lifecycle `started`): every view that selected it while
   * it had none joins its stream now (view-terminals.ts `started`).
   */
  tabStarted(tabId: string): void {
    for (const conn of this.open.values()) conn.terminalStarted(tabId)
  }

  /**
   * A tab is gone (TabManager's lifecycle `closed`, after TabGroups' own close, so a stack successor has already moved
   * the views that showed it): views stop waiting for its start, and a view still on it moves to what its page shows:
   * a split's pane that took its space (`pane`, TabGroups.paneCloseOf, read before the close), else the neighbour.
   * `gone`: the project's window is closing (TabManager.closeProject), every tab goes, so nobody moves.
   */
  tabClosed(tabId: string, opts: { pane?: PaneClose; gone?: boolean } = {}): void {
    for (const conn of this.open.values()) conn.terminalClosed(tabId, opts)
  }

  /**
   * The name of the device behind an open view (TabInfo.typedBy), as it was when the view
   * connected; undefined for a view that is gone. The requester's own text, plain (devices.ts).
   */
  deviceName(viewId: ViewId): string | undefined {
    return this.open.get(viewId)?.deviceName
  }

  /**
   * The signed-in device behind an open view bound to `windowId` (`none` for None's anonymous caller),
   * for a download's token (files/downloads.ts: the GET's cookie must name the same device); undefined
   * for a view that is gone, not bound yet or bound elsewhere. The id is main's own, never the page's.
   */
  deviceIdOf(viewId: ViewId, windowId: number): string | undefined {
    const conn = this.open.get(viewId)
    return conn?.binding()?.windowId === windowId ? conn.deviceId : undefined
  }

  /**
   * What ties an open view to the views of the same screen before and after a reconnect (the size
   * a dropped view held goes back to it, views/view-sizes.ts `departed`): its signed-in device's id.
   * Undefined for None's anonymous caller (every browser is that one "device") and a view that is
   * gone. The id is main's own (devices.ts), never the page's.
   */
  lineageOf(viewId: ViewId): string | undefined {
    const conn = this.open.get(viewId)
    return conn !== undefined && conn.deviceMode !== 'none' ? `device:${conn.deviceId}` : undefined
  }

  /**
   * The signed-in device behind an open view, for `web-access.log` when it acts on the card (server
   * mode's Revoke and Disconnect, design-web.md §9.6); undefined for a view that is gone.
   */
  actorOf(viewId: ViewId): AccessActor | undefined {
    const conn = this.open.get(viewId)
    return conn?.binding() !== undefined ? { device: conn.deviceId, name: conn.deviceName } : undefined
  }
}

/**
 * What of an event (already `eventAllowed`) a remote view gets: the payload to send, or undefined to
 * send nothing. `webAccess.changed` is `adapted` (design-web.md §9.4): a server's browsers follow the
 * card live, but on the desktop web access is the desktop's alone, so a browser gets none of it; and
 * never a desktop-confirm request (`remoteIndicator`). The chime and the in-page notices are `adapted`
 * the same way (§9.9): a server's browsers get them, but on the desktop notifications and their sound
 * stay on the host (§6.1), whatever sent the event.
 */
export function remoteEvent(channel: EventChannel, payload: unknown, server: boolean): { payload: unknown } | undefined {
  // A webview toolbar's page (design-web-browser.md §3.5), a streamed page's cursor (§4.1), its
  // selection (§4.2), its select popups (§4.4) and "go to that project" (focusTabInView): in
  // server mode only; a desktop project's browsers draw the placeholder and must not learn the
  // host's page URLs (main sends a cursor only to a server's viewers anyway).
  if (
    channel === 'notify.chime' ||
    channel === 'notices.show' ||
    channel === 'notices.gone' ||
    channel === 'webviews.navigated' ||
    channel === 'webviews.cursor' ||
    channel === 'webviews.selection' ||
    channel === 'webviews.select' ||
    channel === 'project.goto'
  ) {
    return server ? { payload } : undefined
  }
  if (channel === 'webAccess.changed') {
    if (!server) return undefined
    return { payload: remoteIndicator(payload as WebAccessIndicator) }
  }
  return { payload }
}

export class WebConnection {
  private caller: WebCaller | undefined
  private closed = false
  private pending = 0
  private removeView: (() => void) | undefined
  private terminals: ViewTerminals | undefined
  /** The tab this view selected last (`terminalSelect`): its group is re-joined when groups change. */
  private selected: string | undefined
  /** The page ends of this view's panel ports (made at `hello`; every end closes when the view goes). */
  private ports: PortRelay | undefined
  /**
   * Tabs whose terminal frames failed and have not been resynced since: a second failure before the
   * resync's snapshot goes out closes the view. A snapshot sent whole clears the tab (`synced`), so
   * an unrelated failure hours later resyncs again.
   */
  private readonly failedTabs = new Set<string>()
  private readonly helloTimer: ReturnType<typeof setTimeout>
  /** The paths last sent (JSON), so `refreshPaths` sends only a change. */
  private sentPaths: string | undefined

  constructor(
    private readonly ws: WsLike,
    private readonly device: WebDevice,
    readonly viewId: ViewId,
    private readonly deps: WebConnectionDeps,
    private readonly onGone: () => void,
    private readonly boundViews: (deviceId: string, windowId: number) => number = () => 0,
    private readonly onBound: () => void = () => {}
  ) {
    this.helloTimer = setTimeout(() => this.close(CLOSE.noHello, 'no hello'), deps.helloTimeoutMs ?? HELLO_TIMEOUT_MS)
    ws.on('message', (data, isBinary) => this.message(data, isBinary))
    ws.on('close', () => this.gone())
  }

  /** The signed-in device's id (plugin-pages.ts tokens are per device). */
  get deviceId(): string {
    return this.device.id
  }

  /** The signed-in device's name (TabInfo.typedBy). */
  get deviceName(): string {
    return this.device.name
  }

  /** The guest this view's device belongs to (devices.ts), whether bound yet or not. */
  get guestId(): string | undefined {
    return this.device.mode === 'guest' ? this.device.guestId : undefined
  }

  /**
   * A guest view's filter context, its access read live; undefined for the owner. `'ended'`: the guest is
   * gone (kicked, its lifetime over) or no guest store is wired; the caller closes the view.
   */
  private guestCtx(): GuestEventContext | 'ended' | undefined {
    const who = this.caller?.who
    if (who === undefined || who === 'owner') return undefined
    const guests = this.deps.guests
    if (!guests) return 'ended'
    const access = guests.access(who)
    return access.kind === 'guest' ? guests.context(this.viewId, access) : 'ended'
  }

  /** How the device signed in ('none': the anonymous caller every browser shares, WebConnections.lineageOf). */
  get deviceMode(): WebDevice['mode'] {
    return this.device.mode
  }

  /**
   * The window and project this view is bound to, once `hello` bound it, while its socket is open.
   * A socket the gateway is closing (a revoked device: `terminate` now, the 'close' event later)
   * shows nothing already, so plugin-pages.ts serves its device nothing in that gap.
   */
  binding(): ProjectContext | undefined {
    return this.caller && !this.closed && this.ws.readyState === OPEN ? { windowId: this.caller.context.windowId, projectId: this.caller.context.projectId } : undefined
  }

  private message(data: unknown, isBinary: boolean): void {
    // Not only our own close: a socket the gateway is closing (web access turned off, gateway.ts
    // `close` with a notice) is CLOSING for up to CLOSE_GRACE_MS, and `ws` still emits the frames the
    // peer sent before its close frame. A page (or a hostile one ignoring the handshake) must not
    // reach IPC, terminal input included, after the person turned web access off.
    if (this.closed || this.ws.readyState !== OPEN) return
    if (isBinary) return this.close(CLOSE.badFrame, 'text frames only')
    const text = Buffer.isBuffer(data) ? data.toString('utf8') : Array.isArray(data) ? Buffer.concat(data as Buffer[]).toString('utf8') : String(data)
    const frame = parseClientFrame(text)
    if ('error' in frame) {
      this.deps.log(`web access: view ${this.viewId} closed: ${frame.error}`)
      return this.close(CLOSE.badFrame, frame.error)
    }
    if (frame.t === 'hello') {
      // Exactly once: a second hello would be an attempt to rebind (another project) mid-connection.
      if (this.caller) return this.close(CLOSE.badFrame, 'hello twice')
      return this.hello(frame.v, frame.project, frame.dark)
    }
    if (!this.caller) return this.close(CLOSE.badFrame, 'hello first')
    if (frame.t === 'port.msg') return this.ports?.fromPage(frame.key, frame.nonce, frame.m)
    if (frame.t === 'port.close') return this.ports?.closeFromPage(frame.key, frame.nonce)
    this.invoke(this.caller, frame.id, frame.ch, frame.p)
  }

  private hello(version: number, projectId: string, dark?: boolean): void {
    clearTimeout(this.helloTimer)
    if (version !== PROTOCOL_VERSION) return this.close(CLOSE.version, 'protocol version')
    // A guest's device (design-guests §5): who it is comes from the device, read live, never from the frame.
    // Another project, open or not, is 4403 (the page says "this invite is for another project"), checked
    // before the window lookup so a guest cannot learn which projects are open.
    let who: Who = 'owner'
    let guestAccess: GuestOnlyAccess | undefined
    if (this.device.mode === 'guest') {
      const access = this.device.guestId !== undefined ? this.deps.guests?.access({ guest: this.device.guestId }) : undefined
      if (access?.kind !== 'guest') return this.close(CLOSE.accessEnded, 'guest ended')
      if (access.projectId !== projectId) return this.close(CLOSE.guestProject, 'not the guest project')
      who = { guest: access.id }
      guestAccess = access
    }
    const windowId = this.deps.windowIdOf(projectId)
    // Not logged with the id itself: it is whatever the page sent. A guest's own project with no window:
    // the owner closed it (4462, the page waits and retries).
    if (windowId === undefined) return this.close(guestAccess ? CLOSE.projectClosed : CLOSE.noProject, 'project not open')
    // A guest's device has a lower cap (MAX_GUEST_VIEWS_PER_DEVICE): every view of a guest is a port per
    // visible panel, a terminal stream and a presence row, and one person needs a tab or two.
    if (guestAccess && this.boundViews(this.device.id, windowId) >= MAX_GUEST_VIEWS_PER_DEVICE) {
      this.deps.log(`web access: view ${this.viewId} refused: guest device ${this.device.id} has ${MAX_GUEST_VIEWS_PER_DEVICE} views`)
      return this.close(CLOSE.tooManyViews, 'too many views')
    }
    // Counted before this view is bound (it is not one of them yet). A device past the cap is told
    // so, and the page stops instead of retrying (bridge.ts FINAL_CLOSES). Not for None's anonymous
    // caller: every browser is that one "device", so the ninth browser would be refused for the
    // other eight's views, and a cap anyone can step around by being anonymous bounds nothing (the
    // gateway's connection cap does).
    if (this.device.mode !== 'none' && this.boundViews(this.device.id, windowId) >= MAX_VIEWS_PER_DEVICE_WINDOW) {
      this.deps.log(`web access: view ${this.viewId} refused: device ${this.device.id} has ${MAX_VIEWS_PER_DEVICE_WINDOW} views of window ${windowId}`)
      return this.close(CLOSE.tooManyViews, 'too many views')
    }
    const caller = webCaller({ kind: 'project', windowId, projectId }, this.viewId, who)
    let snapshot: WebSnapshot
    try {
      snapshot = this.deps.snapshot(caller.context)
      // The same filters as the events (guest-events.ts), on the snapshot taken in this tick.
      if (guestAccess) snapshot = guestSnapshot(snapshot, (this.deps.guests as ConnectionGuests).context(this.viewId, guestAccess))
    } catch (err) {
      this.deps.log(`web access: view ${this.viewId} snapshot failed: ${errorText(err)}`)
      return this.close(CLOSE.failed, 'snapshot failed')
    }
    // Registered in the same tick as the snapshot, and `ready` is the first frame on the socket:
    // every event after the snapshot reaches this view, none of them before `ready`. Guarded like
    // the snapshot: this runs in `ws`'s message listener, so a throw here (addRemote refuses a
    // duplicate view id, which monotonic ids rule out today) must close the socket, not escape
    // into the receiver as an uncaught exception in main.
    const ports = new PortRelay({
      send: (frame) => this.sendPort(frame),
      buffered: () => this.ws.bufferedAmount,
      log: (m) => this.deps.log(m)
    })
    try {
      this.removeView = this.deps.addView(windowId, this.viewId, {
        send: (channel, payload) => this.event(channel, payload),
        // The page end of a panel, slot or settings page port main made for this view (panel-ports.ts).
        postPort: (channel, payload, port) => ports.take(channel, payload, port),
        sendFrame: (frame) => this.sendFrame(frame),
        frameBuffered: () => this.ws.bufferedAmount,
        isClosed: () => this.closed,
        // A guest's page says "the owner closed the project" and waits (4462), an owner's goes to the picker.
        windowClosed: () => this.close(guestAccess ? CLOSE.projectClosed : CLOSE.windowClosed, 'window closed')
      }, who)
    } catch (err) {
      this.deps.log(`web access: view ${this.viewId} bind failed: ${errorText(err)}`)
      return this.close(CLOSE.failed, 'bind failed')
    }
    this.caller = caller
    this.ports = ports
    // After `caller` is set, so `gone` drops it again (viewGone runs only for a bound view); before
    // `ready`, so the view's first `theme.get` answers by its own appearance. A throw costs the view
    // only its scheme (it gets the OS rule), never the connection.
    try {
      this.deps.viewScheme?.(this.viewId, dark)
    } catch (err) {
      this.deps.log(`web access: view ${this.viewId} colour scheme failed: ${errorText(err)}`)
    }
    // Presence (a person here): a throw costs the view its place in the list, never the connection.
    try {
      this.deps.viewJoined?.(this.viewId, projectId, who)
    } catch (err) {
      this.deps.log(`web access: view ${this.viewId} presence failed: ${errorText(err)}`)
    }
    // Joined tab by tab as the view selects them; nothing is sent before `ready` (a select is an invoke).
    this.terminals = new ViewTerminals({
      mirror: this.deps.mirror,
      // A guest follows only a tab it sees, asked live at each join: a tab unshared since stops at the next.
      canFollow: (tabId) => this.deps.hasTab(caller.context.projectId, tabId) && this.canSee(tabId),
      send: (frame) => this.send(frame),
      failed: (tabId, err) => this.terminalFailed(tabId, err),
      synced: (tabId) => {
        this.failedTabs.delete(tabId)
      },
      // A group's next member is joined once the previous snapshot has left the socket.
      buffered: () => this.ws.bufferedAmount
    })
    this.deps.log(`web access: view ${this.viewId} (device ${this.device.id}) joined window ${windowId}`)
    const paths = this.pagePaths()
    this.sentPaths = JSON.stringify(paths)
    this.send({ t: 'ready', v: PROTOCOL_VERSION, view: this.viewId, snapshot, paths })
    if (guestAccess) this.onBound()
  }

  /** Whether this view may see the tab: always for the owner; for a guest, its live tab rule. */
  private canSee(tabId: string): boolean {
    const g = this.guestCtx()
    if (g === undefined) return true
    return g !== 'ended' && g.tabVisible(tabId)
  }

  private pagePaths(): WebPagePaths {
    try {
      return this.deps.pagePaths?.(this.device.id) ?? { plugins: {}, overlays: '' }
    } catch (err) {
      // No paths only costs this view its plugin frames; never the connection.
      this.deps.log(`web access: view ${this.viewId}: plugin paths failed: ${errorText(err)}`)
      return { plugins: {}, overlays: '' }
    }
  }

  /** Sends the view its paths again when they changed (WebConnections.pathsChanged). */
  refreshPaths(): void {
    // Not for a socket that is closing: the gateway drops a revoked device's tokens, then terminates
    // its sockets, and the 'close' event that takes the view out comes later. A plugin-set change
    // in that gap would mint the revoked device fresh tokens that nothing drops again (its id is gone).
    if (this.closed || !this.caller || this.ws.readyState !== OPEN) return
    const paths = this.pagePaths()
    const text = JSON.stringify(paths)
    if (text === this.sentPaths) return
    this.sentPaths = text
    this.send({ t: 'paths', paths })
  }

  private invoke(caller: WebCaller, id: number, channel: string, payload: unknown): void {
    // Checked here, before the router, so a refused name never reaches it; the router checks again.
    if (!invokeAllowed(channel)) return this.send({ t: 'result', id, ok: false, err: `${channel.slice(0, 64)}: refused` })
    if (this.pending >= MAX_PENDING_INVOKES) return this.send({ t: 'result', id, ok: false, err: 'busy' })
    this.pending++
    // Asked again by the router right before the handler, a microtask later: a revoke (or web
    // access off) in between terminates the socket, and a frame read before it must then change nothing.
    this.deps.dispatch(caller, channel, payload, () => !this.closed && this.ws.readyState === OPEN).then(
      (value: unknown) => {
        this.pending--
        this.send({ t: 'result', id, ok: true, v: value })
      },
      (err: unknown) => {
        this.pending--
        // The message only, as an IPC invoke rejects with: never a stack or the error object.
        this.send({ t: 'result', id, ok: false, err: errorText(err) })
      }
    )
  }

  /** The page acked a tab's output (router `viewAck`). */
  terminalAck(tabId: string, count: number): void {
    if (!this.closed) this.terminals?.ack(tabId, count)
  }

  /**
   * The page shows this tab now (router `viewSelect`); a tab not of this window is refused there.
   * In a split group the view shows every pane: the group's members are joined after it (paced,
   * view-terminals.ts `selectGroup`), from main's groups.
   */
  terminalSelect(tabId: string): void {
    if (this.closed || !this.caller) return
    this.selected = tabId
    // A guest joins only the panes it sees (a split group may hold tabs outside its scope).
    const order = (this.deps.joinOrder?.(this.caller.context.projectId, tabId) ?? [tabId]).filter((t) => this.canSee(t))
    this.terminals?.selectGroup(order)
  }

  /**
   * The view's Terminal panel shows this docked tab now (router `viewPanelSelect`; design-terminal-panel.md §13.7).
   * Joined beside the main area's tabs (ViewTerminals follows a set, so both terminals stream), on its own path:
   * the main area's `selected`, its group join queue and presence are left alone, where `terminalSelect` would
   * replace the queue and make `groupsChanged` re-run on the panel tab. Never a guest's (it sees no docked tab:
   * `canFollow` refuses, and the router refuses the channel).
   */
  terminalPanelSelect(tabId: string): void {
    if (this.closed || !this.caller) return
    this.terminals?.select(tabId)
  }

  /**
   * The project's groups changed: join what the selected tab's group gained (WebConnections.groupsChanged). When the
   * selected tab left a tab group, the view's page now shows another member: the first of the group's candidates
   * (TabGroups' successorsOf, in the page's next-then-previous walk), worked out over the arrangement THIS view's page
   * gets (a guest's: `projectGroups`, where a stack left with one member it sees is a plain tab that stays shown) and
   * still a tab. That one is joined and becomes the selection, from main's own record of what this view selected: no
   * `tabs.selected` from the page is needed. No such member changes nothing.
   */
  groupsChanged(projectId: string, change?: GroupsChange): void {
    if (this.closed || this.caller?.context.projectId !== projectId || this.selected === undefined) return
    const next = change?.(this.sees())
      .get(this.selected)
      ?.find((t) => this.deps.hasTab(projectId, t) && this.canSee(t))
    this.terminalSelect(next ?? this.selected)
  }

  /** What this view selected and streams, when it is a bound view of `projectId` (WebConnections.follows). */
  follows(projectId: string): { remote: true; selected: string | null; followed: string[] } | undefined {
    if (this.closed || this.caller?.context.projectId !== projectId) return undefined
    return { remote: true, selected: this.selected ?? null, followed: this.terminals?.following() ?? [] }
  }

  /** The tab's process started (WebConnections.tabStarted). */
  terminalStarted(tabId: string): void {
    if (!this.closed) this.terminals?.started(tabId)
  }

  /**
   * The tab is gone (WebConnections.tabClosed). When it was this view's selection and nothing moved the view meanwhile
   * (no stack successor this view may see), the view's page shows the tab that slides into its place: the nearest
   * main-area tab to its right, else to its left (tabs-store's close, then its docked-tab settle), among the tabs this
   * page holds (a guest's: the ones it may see). Main joins that one from its own record, as it does for a successor:
   * a page left keys off by a close elsewhere reports no `tabs.selected`, and a view kept on the closed tab would
   * stream nothing (a blank pane). A plain tab closed while the keys are on gets the same pick, and the page's later
   * report of it changes nothing. A split's pane in this view's arrangement goes to the pane that took its space, as
   * its page's close picks (already joined; the selection moves so a later close elsewhere does not leave the view on
   * a dead tab). Not when the window is closing (`gone`): its tabs all go, one by one, and nothing should be joined.
   */
  terminalClosed(tabId: string, opts: { pane?: PaneClose; gone?: boolean } = {}): void {
    if (this.closed) return
    const projectId = this.caller?.context.projectId
    if (opts.gone !== true && projectId !== undefined && this.selected === tabId) {
      const pane = opts.pane?.(this.sees())
      const usable = (t: string): boolean => this.deps.hasTab(projectId, t) && this.canSee(t)
      let next: string | undefined
      if (pane?.pane === true) next = pane.next !== undefined && usable(pane.next) ? pane.next : undefined
      else {
        const order = this.deps.mainOrder?.(projectId) ?? []
        const at = order.indexOf(tabId)
        const walk = at < 0 ? [] : [...order.slice(at + 1), ...order.slice(0, at).reverse()]
        next = walk.find(usable)
      }
      if (next !== undefined) this.terminalSelect(next)
    }
    this.terminals?.closed(tabId)
  }

  /** What this view may see, for a judgement over its page's arrangement: undefined for the owner (everything). */
  private sees(): ((tabId: string) => boolean) | undefined {
    return this.guestCtx() === undefined ? undefined : (t) => this.canSee(t)
  }

  /**
   * A tab's terminal frames could not be sent (view-terminals.ts left the tab): the page may hold a
   * partial snapshot or a gap. Resync by joining the tab again, on a later turn (not inside the
   * mirror's callback); a second failure on the same tab before that resync's snapshot went out
   * closes the view, which reconnects to a fresh `ready`, rather than loop on a send that keeps
   * failing.
   */
  private terminalFailed(tabId: string, err: unknown): void {
    if (this.closed) return
    this.deps.log(`web access: view ${this.viewId}: terminal frames failed: ${errorText(err)}`)
    if (this.failedTabs.has(tabId)) return this.close(CLOSE.failed, 'terminal stream failed')
    this.failedTabs.add(tabId)
    setTimeout(() => {
      if (!this.closed) this.terminals?.select(tabId)
    }, 0)
  }

  private event(channel: EventChannel, payload: unknown): void {
    // The registry sends every event of the window; a `no`-class one (or a name that is not an
    // event channel) never leaves main for a remote view.
    if (!eventAllowed(channel)) return
    // The desktop's terminal output: this view gets its own, numbered, as term.* frames (header).
    if (channel === 'tabs.data') return
    const out = remoteEvent(channel, payload, this.deps.server === true)
    if (out === undefined) return
    // D-18: a guest's view gets every event through GUEST_EVENT, here, at its one sink.
    const g = this.guestCtx()
    if (g === 'ended') return this.close(CLOSE.accessEnded, 'guest ended')
    if (g === undefined) return this.send({ t: 'event', ch: channel, p: out.payload })
    let filtered: unknown
    try {
      filtered = guestEvent(channel, out.payload, g)
    } catch (err) {
      // Dropped, never sent unfiltered: a guest missing an event is out of step at worst (it reconnects).
      this.deps.log(`web access: view ${this.viewId}: guest filter for ${channel} failed: ${errorText(err)}`)
      return
    }
    if (filtered === undefined) return
    this.send({ t: 'event', ch: channel, p: filtered })
  }

  private send(frame: ServerFrame): void {
    if (this.closed || this.ws.readyState !== OPEN) return
    let text: string
    try {
      text = encodeFrame(frame)
    } catch (err) {
      // A value JSON cannot hold (a cycle, a BigInt): an answer becomes an error; anything else
      // would leave the view out of step, so it reconnects to a fresh snapshot.
      if (frame.t === 'result') return this.send({ t: 'result', id: frame.id, ok: false, err: 'result not serializable' })
      this.deps.log(`web access: view ${this.viewId}: ${frame.t} not serializable: ${errorText(err)}`)
      return this.close(CLOSE.failed, 'not serializable')
    }
    if (frameBytes(text) > MAX_FRAME_BYTES) {
      if (frame.t === 'result' && frame.ok) return this.send({ t: 'result', id: frame.id, ok: false, err: 'result too large' })
      // A dropped event would leave the view showing something else than the window; closing makes
      // it reconnect and start again from a snapshot (design-web.md §3: no resume in v1).
      this.deps.log(`web access: view ${this.viewId}: ${frame.t === 'event' ? frame.ch : frame.t} frame over ${MAX_FRAME_BYTES} bytes`)
      return this.close(CLOSE.tooLarge, 'frame too large')
    }
    if (this.ws.bufferedAmount > SOCKET_HIGH_WATER) {
      this.deps.log(`web access: view ${this.viewId}: over ${SOCKET_HIGH_WATER} bytes unsent, closed to resync`)
      return this.close(CLOSE.failed, 'view behind')
    }
    this.ws.send(text)
  }

  /**
   * A binary webview frame (ViewSink.sendFrame). Droppable by nature, unlike an event: the next
   * paint replaces it, so none of the refusals closes the view. False when it did not go out: a
   * closing socket, a frame over MAX_WEBVIEW_FRAME_BYTES (logged), or a socket already past
   * SOCKET_HIGH_WATER (left to `send`, which closes a view that keeps falling behind, to notice).
   */
  private sendFrame(frame: Uint8Array): boolean {
    if (this.closed || this.ws.readyState !== OPEN) return false
    if (frame.byteLength > MAX_WEBVIEW_FRAME_BYTES) {
      this.deps.log(`web access: view ${this.viewId}: webview frame of ${frame.byteLength} bytes over ${MAX_WEBVIEW_FRAME_BYTES}, not sent`)
      return false
    }
    if (this.ws.bufferedAmount > SOCKET_HIGH_WATER) return false
    this.ws.send(frame)
    return true
  }

  /**
   * A port frame: false when it did not go out (closing socket, or over MAX_FRAME_BYTES). Unlike an
   * event, an oversize panel message costs only its port (port-relay.ts closes it; a page tab loses
   * only that message), never the view.
   */
  private sendPort(frame: PortOpenFrame | PortMsgFrame | PortCloseFrame | PortResyncFrame): boolean {
    if (this.closed || this.ws.readyState !== OPEN) return false
    const text = encodeFrame(frame)
    if (frameBytes(text) > MAX_FRAME_BYTES) {
      this.deps.log(`web access: view ${this.viewId}: panel ${frame.key} message over ${MAX_FRAME_BYTES} bytes, its port closed (a page tab's message only dropped)`)
      return false
    }
    this.ws.send(text)
    return true
  }

  /** Close the view with `code` (WebConnections.endAll). */
  end(code: number, reason: string): void {
    this.close(code, reason)
  }

  private close(code: number, reason: string): void {
    if (this.closed) return
    this.gone()
    this.ws.close(code, reason)
  }

  /** The socket closed (or main closed it): the view leaves the registry, its answers are dropped. */
  private gone(): void {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.helloTimer)
    this.terminals?.dispose()
    this.terminals = undefined
    // Every page end this view held closes, so each plugin host detaches this view's ports (the
    // socket is gone: nothing is sent). Before viewGone, which ends the view's slot instances.
    this.ports?.closeAll()
    this.ports = undefined
    this.removeView?.()
    this.removeView = undefined
    if (this.caller) {
      try {
        this.deps.viewGone?.(this.viewId)
      } catch (err) {
        this.deps.log(`web access: view ${this.viewId} size fallback failed: ${errorText(err)}`)
      }
    }
    this.onGone()
    if (this.caller) this.deps.log(`web access: view ${this.viewId} left`)
  }
}
