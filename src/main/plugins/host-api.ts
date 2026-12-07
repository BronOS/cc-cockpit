// What a plugin host may ask of main for sessions, badges and overlays (plan Task 27; design §5
// Host API: sessions, UI). One HostApi exists per host PROCESS: host-manager.ts builds it when it
// spawns the host and closes over the project and window main spawned that process for. Nothing in
// a request names a project or window, and every id a request does name (a tab, a panel, a plugin)
// is only looked up inside that scope (CLAUDE.md: main is the only authority):
//
//   sessions.list   { pluginId?, scope? }      -> SessionInfo[]  this project's Claude tabs only;
//                                                                `scope: 'all'`: SessionSummary[] of every
//                                                                window, only for a plugin whose manifest
//                                                                declares `access.sessions: 'all-windows'`
//   sessions.rateLimits { pluginId }           -> RateLimits | null  the account's plan usage (app-wide,
//                                                                any plugin: not tied to a window)
//   sessions.focus  { pluginId, tabId }        -> boolean        select a Claude tab of ANY window, raising it
//   sessions.machines { pluginId }             -> MachineInfo[]  the servers with a remote window open, as
//                                                                counts only (machine-status.ts); the same
//                                                                `access` declaration as scope 'all'
//   sessions.focusMachine { pluginId, id }     -> boolean        that server's most recently focused remote
//                                                                window; the declaration, focus's budget
//   sessions.close  { pluginId, tabId }        -> { closed }     a Claude tab of THIS project, through the
//                                                                person's close path (the dialog may ask)
//   sessions.openFile { pluginId, tabId, path, via? } -> null    a file main recorded for a tab of THIS
//                                                                project, routed like the panel's click;
//                                                                `requestedBy` as for files.open
//   sessions.rename { pluginId, tabId, name }  -> null           name (1-60 chars, no control/bidi/format chars) or
//                                                                null for Claude's title; a tab of THIS project
//   sessions.send   { pluginId, tabId, text }  -> SendResult     a tab of THIS project, through the gate
//   sessions.open   { pluginId, cwd?, prompt?, focus?, model?, effort?, beside?, side?, into?, groupName? } -> { tabId, placed? }
//                                                                a new Claude tab in this project;
//                                                                `focus: true` selects it in the window
//   sessions.openShell { pluginId, cwd?, focus?, beside?, side?, into?, groupName? } -> { tabId, placed? }  a plain shell tab
//   tabToggles.setBusy { pluginId, tabId, toggleId, busy } -> boolean   the marker pulses; only where the person
//                                                                switched that toggle on (false: ignored)
//   tabToggles.setUnavailable { pluginId, toggleId, reason } -> null   greys the menu item in this window (null clears)
//                                                                in this project, the person's "+" > shell:
//                                                                no command, argv or env from the plugin;
//                                                                the open budget
//   sessions.openCommand { pluginId, argv, cwd?, title?, focus?, beside?, side?, into?, groupName? } -> { tabId, placed? }
//                                                                a command tab in this project running
//                                                                `argv` with no shell, marked with the
//                                                                plugin; the open budget
//                                                                `beside` (all three): the new tab only is
//                                                                placed beside a tab of THIS window (split
//                                                                groups, D7), fails soft to a plain tab;
//                                                                `into` instead: the new tab joins that
//                                                                tab's tab group, never selected;
//                                                                `groupName` names the group only when
//                                                                that open makes it
//   badge           { pluginId, panelId, value}-> null           a panel the plugin itself declares
//   panels.show     { pluginId, panelId }      -> null           a panel the plugin itself declares (any kind)
//   panels.header   { pluginId, panelId, header } -> null        the title bar of a panel the plugin itself
//                                                                declares (any kind), checked again here
//                                                                (shared/panel-header.ts); null clears it
//   tabs.openPage   { pluginId, type, params?, title, icon?, focus? } -> { tabId }  a page tab of one of
//                                                                the plugin's own declared types in this
//                                                                project's window (design-editor.md §1); the
//                                                                spec checked again by the tab manager, the
//                                                                page-tab open budget
//   tabs.list       { pluginId, type }         -> PageTabInfo[]  the plugin's own page tabs of that type here
//   tabs.setTitle   { pluginId, tabId, title, icon? } -> null    a page tab of THIS project that is the
//                                                                plugin's own; the title budget
//   tabs.focus      { pluginId, tabId }        -> null           select a page tab of THIS project that is
//                                                                the plugin's own, in the host's window;
//                                                                the page-tab open budget
//   tabs.markUnseen { pluginId, tabId }        -> { marked }     give a page tab of THIS project that is the
//                                                                plugin's own the unseen dot again (not when
//                                                                the project shows it); the page-tab open budget
//   tabs.close      { pluginId, tabId }        -> { closed }     close a page tab of THIS project that is
//                                                                the plugin's own, the person's way (a tab
//                                                                dirty in a view asks there); the close budget
//   slots.available { pluginId, type }                    -> boolean  whether a provider would draw a slot of
//                                                                `type` here now (ctx.slots.available)
//   panels.slots    { pluginId, panelId, placements } -> null    slot placements in the column of a panel the
//                                                                plugin itself declares, each type one that
//                                                                panel's manifest `slots` lists and not an
//                                                                app slot type, checked again here
//                                                                (shared/slots.ts); null clears them. The
//                                                                layout service resolves the providers.
//   overlay.open    { pluginId, spec, handle?, via? } -> OverlayResult on this project's window; `handle`
//                                                                (ctx.overlay.start) names the overlay
//                                                                in the calls below
//   overlay.post    { pluginId, handle, message, copy?, via? } -> boolean  to that html overlay's page; `copy`
//                                                                (a perView overlay only, else refused): to
//                                                                that one copy, false when it is gone
//                                                                `via` (open, post, setButtons): the plugins
//                                                                the call is made for, the service caller
//                                                                chain (docs/design-overlay-views.md §4);
//                                                                only this host's plugins are kept, the
//                                                                overlay's set only grows, and it grows
//                                                                before the post or buttons go out
//   overlay.addSources { pluginId, handle, ids } -> boolean      the same growth for a deferred fill
//                                                                (handle.addSources)
//   overlay.hide    { pluginId, handle, copy } -> boolean        a perView overlay's copy leaves its own view
//                                                                (released; `overlays.hide` to that view only)
//   overlay.close   { pluginId, handle }       -> boolean        dismiss it (false: it already ended)
//   overlay.focus   { pluginId, handle }       -> boolean        bring it to the top of the window's stack
//   overlay.setButtons { pluginId, handle, buttons, via? } -> boolean  replace that overlay's opener buttons
//                                                                (checked again, shared/overlay-buttons.ts)
//   overlay.discussPrimary { pluginId, handle, on } -> boolean   Discuss drawn as the primary button or not
//   overlay.discussable { pluginId, handle, on } -> boolean      that overlay's opener has an onDiscuss
//                                                                handler now (on) or no more: Discuss shows
//   secrets.get     { pluginId, key }          -> string | null  the plugin's app-wide secret store
//   secrets.set     { pluginId, key, value }   -> null           (plugin-secrets.ts: limits, the
//   secrets.delete  { pluginId, key }          -> null            reserved `setting:` prefix,
//   secrets.keys    { pluginId }               -> string[]        encryption; ctx.secrets)
//   appStorage.get  { pluginId, key }          -> { value } | null  the plugin's app-wide KV store
//   appStorage.set  { pluginId, key, value }   -> null              (app-storage.ts: one file per
//   appStorage.delete { pluginId, key }        -> null               plugin, the same key rules and
//   appStorage.keys { pluginId }               -> string[]           caps as ctx.storage; every call
//   appStorage.increment { pluginId, key, by? } -> number            applied whole, one at a time,
//                                                                     so increment is atomic across
//                                                                     windows; ctx.appStorage)
//   themes.set      { pluginId, themeId, theme } -> null         replace one of the plugin's own declared
//                                                                themes (`contributes.themes` id, never
//                                                                another plugin's or a built-in) in memory,
//                                                                app-wide; id forced to <pluginId>/<themeId>,
//                                                                checked by validateTheme, 32 KiB as JSON
//                                                                (ThemeService.update; ctx.themes.set)
//   oauth.authorize { pluginId, spec }         -> OAuthTokens    browser + loopback + PKCE (plugin-oauth.ts)
//   oauth.refresh   { pluginId, spec, refreshToken } -> OAuthTokens
//   webview.navigate { pluginId, panelId, target } -> null      a webview panel the plugin declares, in this
//   webview.back|forward|reload { pluginId, panelId } -> null    window only (webview-manager.ts decides
//   webview.current { pluginId, panelId }      -> { url, title } what a target may be and where a page may go)
//   files.open      { pluginId, path, tabId?, via? } -> { via }  a project file through the project's open-file
//                                                                pick (open-file.ts routeProjectFile: the path
//                                                                checked against THIS project's folder, a tabId
//                                                                kept only when it is this project's; `via` is
//                                                                'plugin' or 'builtin'); no manifest declaration.
//                                                                The taker's open event carries `requestedBy`:
//                                                                the request's `via` (the service caller
//                                                                chain, checked as for overlay calls), then
//                                                                the plugin this request was checked for
//   openExternal    { pluginId, url, view? }   -> null           the system browser on an http(s) link
//                                                                (shared/web-url.ts checkWebUrl: no other
//                                                                scheme, no user:pass@, 2048 chars); the
//                                                                normalized href is what is opened. `view`
//                                                                (a `from.view` id): that view only, a
//                                                                live view of THIS window (a guest's only
//                                                                while live and shown the plugin), else
//                                                                refused; never the system opener but for
//                                                                `'desktop'`: this window's desktop page
//                                                                (refused in server mode)
//   files.reveal    { pluginId, path }         -> null           a project file or folder ('' the project
//   files.openWithSystem { pluginId, path }    -> null            folder, reveal only) handed to the system:
//   files.trash     { pluginId, path }         -> { trashed }     main/files/system-files.ts checks the path
//                                                                against THIS project by its real path,
//                                                                refuses runnable files to openWithSystem,
//                                                                and trash asks the person in this window
//                                                                first (false: they said no)
//   files.download  { pluginId, path, includeAll } -> null    a project file or folder ('' the project
//                                                                folder, a zip) to the browser view the
//                                                                request came from (originOf), only that
//                                                                one: main/files/downloads.ts checks the
//                                                                path and mints the view's link
//   rooms.create    { pluginId, title }        -> { id }         ctx.rooms (design-rooms.md §4), each call on
//   rooms.list      { pluginId }               -> RoomInfo[]      the plugin's OWN rooms of THIS project only:
//   rooms.end        { pluginId, id, closeTabs? } -> { closed }  (closeTabs: also close the opened, untyped,
//                                              non-coordinator members' tabs)
//   rooms.delete     { pluginId, id }          -> null            the owner is main's (the plugin this host runs,
//   rooms.open      { pluginId, id, name, coordinator?, cwd?,     the project it was spawned for), another
//                     prompt?, model?, effort?, beside?, side?,   plugin's or window's room is "no such room";
//                     into?, groupName? }
//                     -> { tabId, placed? }
//   rooms.invite    { pluginId, id, name, coordinator? } -> { code, expiresAt }   open is sessions.open (its
//   rooms.members   { pluginId, id }           -> RoomMember[]    checks and its budget) plus the membership;
//   rooms.remove    { pluginId, id, name, closeTab? } -> { closed }          send is `from plugin` through the delivery
//   rooms.send      { pluginId, id, to, text } -> RoomSendAnswer[] (its caps); the docs are the owner's role
//   rooms.docs.list|get|put { pluginId, id, path?, text? }        (every doc of the room); log the room's
//   rooms.log       { pluginId, id, since?, limit? } -> RoomLogPage  events (room-service.ts does the rest)
// Every request may carry the remote view it acts for (rpc.ts `view`, host/ctx/origin-view.ts): used
// by sessions.focus (select in that view), panels.show (reveal there), overlay.open (an html page
// opens in that view, design-web.md §5.4), files.open and sessions.openFile (handed on to the plugin
// that opens the file), openExternal without `view` (a link notice there) and the desktop-only calls
// (refused), and only when it is a live view of this host's own window (originOf); otherwise ignored.
// openExternal's own `view` field is an address, not this hint: checked strictly and refused, never ignored.
// events main pushes to the host:
//   sessions        { sessions: SessionInfo[] }                  this project's tabs changed (throttled); each
//                                                                entry's `togglesByPlugin` is split by the host so a
//                                                                plugin sees its own switches only (SessionInfo.toggles)
//   sessions.reply  { pluginId, tabId, sessionId?, toggle, text, truncated }  a Stop's reply, to a plugin whose
//                                                                `replies` switch is on in that tab (reply-sink.ts)
//   tabToggles.click { pluginId, tabId, toggleId }               the person clicked that switch's marker
//   terminalButtons.click { pluginId, tabId, buttonId }          the person clicked that terminal button over a Claude
//                                                                tab (only from the shell page; no host method here)
//   sessions.all    { sessions: SessionSummary[] }               any window's Claude tab changed (throttled;
//                                                                only to a host running a plugin with the
//                                                                `access` declaration)
//   sessions.rateLimits { rateLimits: RateLimits }               the plan usage changed (at most one per
//                                                                2 s, RateLimitsStore; to every host)
//   sessions.machines { machines: MachineInfo[] }                the machine list changed (only on a change,
//                                                                machine-status.ts; only to a host running a
//                                                                plugin with the `access` declaration)
//   webview.navigated { pluginId, panelId, url, title }          a view this host drives committed a page
//   overlay.message { pluginId, handle, message, view?, copy?, from }  that overlay's page posted (not a
//                                                                result; `view`: a remote view's page; `copy`:
//                                                                a perView overlay's copy that posted)
//   overlay.connect { pluginId, handle, copy, view?, from }      a perView overlay's copy is up: the plugin
//                                                                answers with a post to that copy
//   overlay.disconnect { pluginId, handle, copy, view?, from }   that copy is gone (its connect's `from`)
//   `from` { view?, access, person? } is who acted (docs/design-overlay-views.md §3), main's own: `view` a
//   remote view's id (absent: the desktop page), `access` that view's ('owner', or a guest's role, read live
//   from the guest store), `person` a guest's invite name (absent for the owner). A revoked or unknown remote
//   view gets nothing: its message is dropped, its click or Discuss refused (never read as the owner's).
//   panel.action    { pluginId, panelId, actionId, view? }       a click on a header action this host set
//                                                                (panelAction: current, not busy/disabled;
//                                                                `view`: a remote view's click)
// requests main makes of the host (overlay toolbar, design-next §3.3; `overlayButtons`, channel onButton):
//   overlay.buttons { key, info }              -> button[]       the type buttons of a typed overlay
//                                                                (each with its plugin id: one of this
//                                                                host's, or the button is refused)
//   overlay.buttonClick { source: 'opener', pluginId, handle, buttonId, view?, from } | { source: 'type',
//                         key, pluginId, buttonId, info, view?, from } -> { close?, notice?, error? } | null  a click, 30 s
//                         bound (`view`: the remote view whose toolbar was clicked; `from` as above)
//   overlay.ended   { key } (event)                              that typed overlay went
//   overlay.discuss { pluginId, handle, view?, from } -> { text } | null  Discuss asks the opener for
//                                                                context, 5 s (`from`: whose Send it was)
// and one event the host sends (host-manager routes it to contextDisposed):
//   plugin.disposed { pluginId }                                 that plugin's ctx ended: its ctx.oauth calls,
//                                                                its webviews, its overlays, its panel
//                                                                headers and its slot placements go
//
// `pluginId` must be one of the plugins this host process runs. Plugins sharing a host can post in
// each other's name (host-manager.ts says why that is accepted); the boundary is the project.
//
// Trust boundary for secrets, stated plainly (design §6): main knows which HOST asks, not which
// plugin inside it. Every plugin enabled in one project shares that project's host, so any of them
// can name any other and read, replace or delete its secrets, and since a plugin's store is
// app-wide, that includes the sign-ins it uses in every other project. What main enforces is only
// that the id is one of this host's plugins: a plugin that is not enabled in this project is out
// of reach. Accepted because installed plugins are trusted code that can already `ctx.exec`
// anything as the user (reading the keychain-backed file's plaintext is no harder than that).
// One cut main does make: `secrets.get` of a `setting:project:<id>:*` key (a project's secret
// settings field) is refused unless <id> is this host's project; app-wide `setting:app:*`, the global
// values of project fields (`setting:projectDefault:*`) and this project's keys stay readable, as
// ctx.settings hands this host their plaintext anyway.
//
// Overlay handles: the host picks a random `handle` per ctx.overlay.start and main keys it by
// `<pluginId>/<handle>` in THIS HostApi, so a post or close only finds an overlay this host process
// opened, in its own window, under the plugin id that opened it; the overlay id never leaves main.
// A page's messages go to the channel registered here at open, so to this host and that plugin
// only. Posts made before the overlay exists (the open is still checking the file) wait in the
// handle's queue and go out, in order, once the manager created it.
//
// Overlays end with the plugin ctx that opened them (plan 20261102 Task 5, the user's call): a dev
// reload, an unload (invalid manifest or settings) or a failed activate disposes the ctx inside a
// host that keeps running, so `dispose()` (process gone) never comes for them, and a reviewer page
// of the old copy stayed up talking to nobody. contextDisposed() dismisses every overlay that
// plugin has open or is opening (one AbortController per plugin copy, passed to the manager as the
// overlay's `peerGone`; dispose() aborts them all); the old copy's `result` resolves as dismissed and a
// terminal overlay's program is ended as on ✕. A new controller is made for the next copy's first
// open, which the port puts behind the event, so the new copy's overlays are never caught by it.
//
// Flood limits: a plugin is code the user installed, but a bug (a send in a loop, an overlay per
// tick, a secret set in a loop, a sign-in per tick opening browser tabs) must not bury the user's
// sessions or screen. Each plugin gets its own budget per window, so one noisy plugin does not use
// up the others'. The ctx.oauth budget too: per plugin per project, not app-wide (a plugin enabled
// in two projects gets two), which the design accepts.
//
// A ctx.oauth call belongs to the plugin ctx that made it, and ends with it. The host disposes a
// ctx however it ends (deactivate, an unload or in-place reload, a failed or timed-out activate,
// the host stopping) and then sends the `plugin.disposed` event: contextDisposed() aborts that
// plugin's pending authorize (loopback closed, the call rejected) and its refreshes, and frees its
// one sign-in slot at once for the next copy. The host side rejects the call itself and drops any
// answer that comes later (src/host/ctx/index.ts), so tokens never reach a disposed copy. The port
// keeps order: the event arrives before any request of a copy created after the dispose. Any
// plugin of the host can send it for any other, like every request here (the trust boundary
// above); at worst it cancels that plugin's sign-in. revoke()
// (the window closed, a restart) aborts every pending sign-in too: a process that is stopping may
// never get to dispose its contexts, and a sign-in left listening for its 5 minutes would hand a
// code to a host that is gone.
//
// No Electron import: main wires the registry, tab manager, layout and overlay manager in as
// functions (index.ts), unit tests pass the real pure ones with fakes underneath.
import { realpath } from 'node:fs/promises'
import { isAbsolute, relative } from 'node:path'
import { MAX_RPC_MESSAGE_LENGTH, type RpcHandler, type RpcMeta } from '../../host/rpc'
import { desktopViewId, isRemoteViewId, PLUGIN_DESKTOP_VIEW, viewIdOf, type ViewAccess, type ViewId } from '../../shared/views'
import type { GuestAccess } from '../../shared/guests'
import { DOWNLOAD_PLUGIN_MAX, DOWNLOAD_PLUGIN_WINDOW_MS } from '../../shared/downloads'
import { DOWNLOAD_DESKTOP_TEXT, DOWNLOAD_NO_ORIGIN_TEXT } from '../files/downloads'
import type {
  OAuthTokens,
  OverlayResult as PluginOverlayResult,
  PageTabInfo,
  RateLimits,
  RoomDoc,
  RoomInfo,
  RoomLogEntry,
  RoomLogPage,
  RoomMember,
  RoomSendAnswer,
  SendResult,
  SessionInfo,
  SessionSummary
} from '../../sdk/types'
import { DISCUSS_ASK_MS } from '../../shared/discuss'
import { ASK_CONTEXT_MS } from '../../shared/ask'
import { isNotesKey, MAX_GLOBAL_NOTE, MAX_NOTE_ANCHOR_JSON, MAX_NOTE_QUOTE, MAX_NOTE_TEXT } from '../../shared/notes-limits'
import { hasEnvelopeKey, HOST_OVERLAY_ANNOUNCED, HOST_OVERLAY_UNANNOUNCED } from '../../shared/overlay-envelope'
import { checkAnnounceRefs, isAnnounceKind, MAX_ANNOUNCES_PER_MINUTE, takeAnnounce } from '../../shared/announce'
import { errorText } from '../../shared/error-text'
import { checkUnavailableReason, splitTabToggleKey, tabToggleKey } from '../../shared/tab-toggles'
import type { PanelBadge, PanelHeaderInfo, TabInfo } from '../../shared/ipc'
import { isPanelHeaderIcon, parsePanelHeader, type CleanPanelHeader } from '../../shared/panel-header'
import { isAppSlotType, parseSlotPlacements, SLOT_TYPE_PATTERN, type SlotPlacement } from '../../shared/slots'
import { checkPageTabSpec, pageTabIconOf, pageTabTitleOf, type PageTabSpec } from '../../shared/page-tabs'
import {
  MAX_OVERLAY_MESSAGE_LENGTH,
  OverlayOutbox,
  type OverlayChannel,
  type OverlayResult,
  type OverlayTypeButtons,
  type OverlayTypeQuery
} from '../overlays/overlay-manager'
import {
  MAX_OVERLAY_BUTTONS,
  MAX_OVERLAY_SOURCES,
  OVERLAY_CLICK_TIMEOUT_MS,
  buttonNotice,
  parseOverlayButtons,
  type CleanOverlayButton,
  type CleanTypeButton,
  type TypeButtonsAnswer
} from '../../shared/overlay-buttons'
import { checkWebUrl, MAX_PLUGIN_URL_LENGTH } from '../../shared/web-url'
import { isPlainObject } from '../../shared/guards'
import { contributedThemeId } from '../../shared/theme'
import { prepareText } from '../sessions/send-gate'
import type { SessionChange } from '../sessions/session-registry'
import type { SendOrigin, SessionEntry } from '../sessions/status-reducer'
import { checkOAuthSpec, checkRefreshToken, type PluginOAuthApi } from '../oauth/plugin-oauth'
import type { OpenTarget } from '../external/open-external'
import type { AppStorageApi } from './app-storage'
import { projectSettingKey, SETTING_KEY_PREFIX, type PluginSecretsApi } from '../secrets/plugin-secrets'
import { checkSessionName } from '../../shared/session-name'
import { checkSessionEnv, checkSessionOptions } from '../../shared/session-options'
import { checkCommandArgv, checkTabCommandLabel, defaultCommandTitle, TAB_COMMAND_LABEL_MAX } from '../../shared/tab-commands'
import { resolveCwd } from '../tabs/tab-manager'
import type { RoomOwner, RoomRecord } from '../rooms/room-registry'
import type { RoomService } from '../rooms/room-service'
import { WebviewLoadError, type WebviewManager, type WebviewOwner, type WebviewPage } from '../webview/webview-manager'
import { pluginFileUrl } from './plugin-protocol'
import { resolveInside } from './validate'
import { warnLog } from '../warn-log'
import { RateWindow } from '../rate-window'
import type { MachineInfo } from '../remote/machine-status'
import { DEFAULT_PLUGIN_LIMITS, type PluginLimits } from '../../shared/plugin-limits'
import type { NotesApi } from '../notes/notes-api'

/**
 * ctx.sessions.send per plugin: at most this many texts per window by default; the person's `sendsPerMinute` limit
 * (plugin-limits.ts, read on every send) replaces it. The gate's queue cap (50) also holds.
 */
export const SEND_WINDOW_MS = 60_000
export const MAX_SENDS_PER_WINDOW = DEFAULT_PLUGIN_LIMITS.sendsPerMinute
/**
 * A plugin open's `beside` (split groups, decisions D4, D6, D7), checked by HostApi: `beside` is a tab
 * of the host's own window (looked up before the open budget is spent), `side` its edge. `view` is
 * the origin view (a hint: where `focus: true` shows the group), never trusted for anything else.
 * Or `into`: a tab of the host's own window whose tab group the new tab joins (or which becomes one with it), looked
 * up the same way; a placed `into` is never selected anywhere, so it carries no view. `groupName` (checked, trimmed)
 * names the group only when this open makes it (a plain anchor): never a rename of a group that exists.
 */
export type PluginPlacement =
  | {
      beside: string
      side: 'right' | 'down'
      /** The host's own plugin the open is for (checked by HostApi.plugin), whose `panesPerGroup` limit main applies. */
      pluginId: string
      view?: ViewId
    }
  | { into: string; pluginId: string; groupName?: string }

/**
 * ctx.sessions.open per plugin: each one starts a `claude` process. The default; the person's `opensPerMinute` limit
 * (plugin-limits.ts, read on every open) replaces it, for openShell, openCommand and rooms.open too (one budget).
 */
export const OPEN_WINDOW_MS = 60_000
export const MAX_OPENS_PER_WINDOW = DEFAULT_PLUGIN_LIMITS.opensPerMinute
/**
 * ctx.sessions.focus / close / openFile per plugin (design-next §4.1). focus moves the person's
 * window and selection, close may put a dialog in front of them, openFile opens a viewer or wakes
 * the picked plugin (the `files.open` budget): each is one per click in a real plugin.
 */
export const FOCUS_WINDOW_MS = 10_000
export const MAX_FOCUSES_PER_WINDOW = 10
export const CLOSE_WINDOW_MS = 60_000
export const MAX_CLOSES_PER_WINDOW = 10
export const SESSION_FILE_WINDOW_MS = 10_000
export const MAX_SESSION_FILES_PER_WINDOW = 20
/** ctx.sessions.rename per plugin: a label on the person's tab, a few per click at most. */
export const RENAME_WINDOW_MS = 60_000
export const MAX_RENAMES_PER_WINDOW = 30
/**
 * ctx.tabs.openPage per plugin (design-editor.md §1): each one is a tab in the person's bar, with no
 * process (unlike sessions.open). The editor opens one per file click, `ccc edit` or go-to-definition;
 * a loop must not fill the bar (the 64-per-plugin cap holds besides).
 */
export const PAGE_TAB_OPEN_WINDOW_MS = 10_000
export const MAX_PAGE_TAB_OPENS_PER_WINDOW = 20
/** A page tab's setTitle per plugin: a label change, a few per save or rename, not a ticker. */
export const PAGE_TAB_TITLE_WINDOW_MS = 10_000
export const MAX_PAGE_TAB_TITLES_PER_WINDOW = 60
/** ctx.overlay.open per plugin: started per window, and open at the same time. */
export const OVERLAY_WINDOW_MS = 60_000
export const MAX_OVERLAYS_PER_WINDOW = 10
export const MAX_OPEN_OVERLAYS = 3
/**
 * ctx.secrets.set/delete per plugin: each one rewrites and fsyncs the whole secrets.json on main's
 * thread (several MB once plugins fill their stores), so a set in a loop would stall the UI and
 * every PTY. A sign-in stores a handful of keys; this is far above any real flow.
 */
export const SECRET_WRITE_WINDOW_MS = 60_000
export const MAX_SECRET_WRITES_PER_WINDOW = 60
/** ctx.oauth.authorize per plugin: each one opens a browser tab. One pending at a time besides: a new one replaces it. */
export const AUTHORIZE_WINDOW_MS = 60_000
export const MAX_AUTHORIZES_PER_WINDOW = 5
/**
 * ctx.oauth.refresh per plugin, in flight at once: each is a request from main (15 s timeout at
 * most). A real plugin refreshes one token at a time; a loop must not pile up sockets in main.
 */
export const MAX_REFRESHES_IN_FLIGHT = 4
/**
 * ctx.webview.navigate per plugin: each one loads a page (and may mint a preview token). A browser
 * plugin navigates once per user action; a loop must not hammer the network or the disk.
 */
export const NAVIGATE_WINDOW_MS = 60_000
export const MAX_NAVIGATES_PER_WINDOW = 60
/** ctx.panels.show per plugin: each real change publishes a layout and fights the user's hide. */
export const PANEL_SHOW_WINDOW_MS = 60_000
export const MAX_PANEL_SHOWS_PER_WINDOW = 30
/** panels.slots: a changed `params` is a new frame identity (a remount), so a loop is bounded. */
export const PANEL_SLOTS_WINDOW_MS = 60_000
export const MAX_PANEL_SLOTS_PER_WINDOW = 60
/**
 * ctx.files.open per plugin: each one may open an overlay (the built-in viewer runs a PTY) or wake
 * the picked plugin. A tree opens one file per click; a loop must not stack viewers on the screen.
 */
export const FILE_OPEN_WINDOW_MS = 10_000
export const MAX_FILE_OPENS_PER_WINDOW = 20
/**
 * ctx.openExternal per plugin: each one puts a tab in the person's browser, outside the app, where
 * a loop is the most intrusive flood of all (and the hardest to clean up). A plugin opens a page on
 * a click; three in 10 s leaves room for a double click and a retry, not for a loop.
 */
export const EXTERNAL_OPEN_WINDOW_MS = 10_000
export const MAX_EXTERNAL_OPENS_PER_WINDOW = 3
/**
 * ctx.files.reveal and ctx.files.openWithSystem per plugin, each its own budget: each one brings
 * another app's window (the file manager, a document's app) in front of the person, the same
 * intrusion as openExternal and the same allowance: a double click and a retry, not a loop.
 */
export const SYSTEM_OPEN_WINDOW_MS = 10_000
export const MAX_REVEALS_PER_WINDOW = 3
export const MAX_SYSTEM_OPENS_PER_WINDOW = 3
/**
 * ctx.files.trash per plugin: each one puts a dialog in front of the person (and only one at a time
 * per window, HostApi.trashing). Ten a minute is a person clearing out files one by one; a loop that
 * nags them until a reflexive click is not.
 */
export const TRASH_WINDOW_MS = 60_000
export const MAX_TRASHES_PER_WINDOW = 10
/**
 * ctx.themes.set per plugin: a changed active theme is re-rendered by every window, its panels and
 * terminals included. A theme follower (the desktop's palette) sets it once per change of the
 * source; a watcher firing in a loop must not repaint the whole app many times a second.
 */
export const THEME_SET_WINDOW_MS = 10_000
export const MAX_THEME_SETS_PER_WINDOW = 10
/**
 * The largest ctx.themes.set theme, as JSON. validateTheme caps entries and lengths already (200
 * vars of 100 characters); this bounds the copy and the compare before that, and a real theme is
 * a few KiB.
 */
export const MAX_THEME_SET_BYTES = 32 * 1024
/** The `setting:` keys of project-scoped secret settings fields (any project). */
const PROJECT_SETTING_PREFIX = `${SETTING_KEY_PREFIX}project:`
/** At most this often the host hears that its project's sessions changed. */
export const SESSIONS_EVENT_INTERVAL_MS = 250

/** main's services, as functions: index.ts defines some of them after the host manager. */
export interface HostApiDeps {
  /**
   * The Notes service (shared/design.md §3) behind `ctx.notes(key)` (task 05's `notes.*` RPC, on the host's own plugin
   * and project only). Absent: every `notes.*` call is refused.
   */
  notes?: NotesApi
  /** This project's Claude tabs (SessionRegistry.listByProject). */
  listSessions(projectId: string): SessionEntry[]
  /**
   * The window's catalogue of tab toggles changed (a reason set or cleared, a marker's busy flipped, the host going):
   * index.ts sends `tabToggles.changed` to the desktop page. Absent: nobody hears it.
   */
  togglesChanged?(projectId: string): void
  /** Any tab's entry (SessionRegistry.get); the scope check is HostApi's. */
  session(tabId: string): SessionEntry | undefined
  /**
   * Whether `tabId` is a terminal tab of `projectId` now (TabManager's own table): a `beside` anchor
   * of another window, an overlay or an unknown id reads the same. Absent: `beside` is refused.
   */
  hasTab?(projectId: string, tabId: string): boolean
  /**
   * The Claude tab this project's window shows (SessionRegistry.activeTab), for
   * `SessionInfo.active`. Without it no tab is ever marked active.
   */
  activeTab?(projectId: string): string | undefined
  /**
   * The send gate (SessionRegistry.send): types now only when the tab is waiting, else queues.
   * HostApi always passes `plugin`, so the person's takeover of the tab (SessionEntry.typed)
   * refuses the text and drops it from the queue (send-gate.ts takenOver).
   */
  send(tabId: string, text: string, origin: SendOrigin): { id: string; delivered: boolean }
  /**
   * Every window's Claude tabs from this project's view (SessionRegistry.summariesFor), for
   * `scope: 'all'`. Without it that scope is refused.
   */
  summaries?(projectId: string): SessionSummary[]
  /**
   * Raise the window of any Claude tab and have it select the tab (the strip's click, the router's
   * `sessions.focus`); false for an id that is no Claude tab. Without it ctx.sessions.focus is refused.
   * `view`: the remote view of this host's window the plugin acts for (originOf); the tab is then
   * selected in that view only when it is that window's, else as without a view.
   */
  focusTab?(tabId: string, view?: ViewId): boolean
  /**
   * Close a tab of `projectId` in its window `windowId` through the person's close path (the close
   * dialog when it is running and the setting asks): true once it closed, false on Cancel or when the
   * window could not ask. Without it ctx.sessions.close is refused.
   */
  closeTab?(windowId: number, projectId: string, tabId: string): Promise<boolean>
  /**
   * The Sessions panel's file click (open-file.ts routeOpenFile): false when the tab is not the
   * caller's project's or the file is not one main recorded for it. Without it ctx.sessions.openFile is refused.
   * `view`: the live remote view the plugin acted for (originOf), handed on to the plugin that opens it.
   * `requestedBy`: the plugins the request was checked for (requesterChain: this host's, main's word, the calling
   * plugin last), handed on to the taker as provenance (docs/design-overlay-views.md §4 "Requests main routes").
   */
  openSessionFile?(
    caller: { windowId: number; projectId: string },
    tabId: string,
    file: string,
    view?: ViewId,
    requestedBy?: readonly string[]
  ): Promise<boolean>
  /**
   * Name a tab of `projectId` (TabManager.rename, which checks the name again; the registry and the
   * saved record follow). Without it ctx.sessions.rename is refused.
   */
  renameTab?(projectId: string, tabId: string, name: string | null): void
  /** Subscribe to registry changes (SessionRegistry.onChange); returns the unsubscribe. */
  onSessionsChange(listener: (change: SessionChange) => void): () => void
  /**
   * The account's plan usage (RateLimitsStore.get), for ctx.sessions.rateLimits. Without it the
   * answer is null.
   */
  rateLimits?(): RateLimits | null
  /**
   * Subscribe to plan usage changes (RateLimitsStore.onChange, throttled there); returns the
   * unsubscribe. Without it no `sessions.rateLimits` event goes out.
   */
  onRateLimitsChange?(listener: (rateLimits: RateLimits) => void): () => void
  /**
   * The other machines (MachineStatus.machines, design-remote-desktop.md §4.1), for
   * ctx.sessions.machines. Absent (server mode: no remote windows): the answer is an empty list.
   */
  machines?(): MachineInfo[]
  /** Subscribe to the machine list (MachineStatus.onChange: only on a change); returns the unsubscribe. */
  onMachinesChange?(listener: (machines: MachineInfo[]) => void): () => void
  /**
   * Focus the most recently focused remote window of the server machine `id` names (MachineStatus
   * resolves the id, RemoteWindows focuses); false for an id that is not listed. Absent: refused.
   */
  focusMachine?(id: string): boolean
  /**
   * Start a Claude tab in the project and tell its window (TabManager.create after the login env).
   * The tab manager realpaths `cwd` inside the project folder and passes `prompt` as one argv
   * element after `--` (claude-argv.ts); it throws for anything else. `windowId` is the host's
   * window: the tab is refused when that window closed while the login env was awaited. `focus`:
   * select the tab in that window too (ctx.sessions.open's `focus: true`); else it is only added.
   * `env`: the tab's extra variables, already checked against SESSION_ENV (shared/session-options.ts);
   * the tab manager checks them again and keeps them for every restart, resume and restore.
   */
  openTab(
    projectId: string,
    options: { cwd?: string; prompt?: string; model?: string; effort?: string; env?: Record<string, string> },
    windowId: number,
    focus?: boolean,
    place?: PluginPlacement,
    /** The view the call came from (originOf), given with `focus` only: a guest's selects there alone (03f). */
    view?: ViewId
  ): Promise<{ id: string; placed?: boolean }>
  /**
   * Start a shell tab in the project and tell its window, as `openTab` does for a Claude tab: the
   * person's login shell (TabManager's `shellArgv`), nothing typed into it. Only `cwd` comes from the
   * plugin, realpath'd inside the project folder by the tab manager. Without it ctx.sessions.openShell
   * is refused.
   */
  openShellTab?(
    projectId: string,
    options: { cwd?: string },
    windowId: number,
    focus?: boolean,
    place?: PluginPlacement,
    /** The view the call came from (originOf), given with `focus` only: a guest's selects there alone (03f). */
    view?: ViewId
  ): Promise<{ id: string; placed?: boolean }>
  /**
   * Start a command tab running `argv` with no shell (TabManager.createPluginCommand) and tell its
   * window, as `openShellTab` does. `openedBy` is the plugin HostApi resolved from the host's own
   * list, never an id the request named unchecked; the tab shows it. Without it
   * ctx.sessions.openCommand is refused.
   */
  openCommandTab?(
    projectId: string,
    options: { argv: string[]; cwd?: string; title: string; openedBy: string },
    windowId: number,
    focus?: boolean,
    place?: PluginPlacement,
    /** The view the call came from (originOf), given with `focus` only: a guest's selects there alone (03f). */
    view?: ViewId
  ): Promise<{ id: string; placed?: boolean }>
  /**
   * Open a page tab in the project (TabManager.createPage, which checks the spec again and holds the
   * per-plugin cap) and tell its window, as `openShellTab` does. `spec.plugin` is the plugin HostApi
   * resolved from the host's own list; its type one that plugin declares. Without it ctx.tabs.openPage
   * is refused.
   */
  openPageTab?(projectId: string, spec: PageTabSpec, windowId: number, focus: boolean, view?: ViewId): Promise<{ id: string }>
  /** The project's tabs (TabManager.list), for ctx.tabs.list and the setTitle check. Without it both are refused. */
  listTabs?(projectId: string): TabInfo[]
  /**
   * A page tab's title and icon (TabManager.setPageTitle: checked and clamped again there, told to
   * every view). HostApi checked the tab is the plugin's own page tab of this project. Without it
   * setTitle is refused.
   */
  setPageTabTitle?(projectId: string, tabId: string, title: string, icon: string | undefined): void
  /**
   * Select a page tab in the project's window (ctx.tabs.focus; HostApi checked it is the plugin's own). Without it focus
   * is refused. `view`: the remote view the plugin acted for (originOf); a guest's selects in that view only (03e).
   */
  focusPageTab?(projectId: string, tabId: string, windowId: number, view?: ViewId): void
  /**
   * Give a page tab the unseen dot again (ctx.tabs.markUnseen, TabManager.markUnseen: not when the
   * project shows it) and tell every view; true when it changed. HostApi checked it is the plugin's
   * own. Without it markUnseen is refused.
   */
  markPageTabUnseen?(projectId: string, tabId: string): boolean
  /** LayoutService.setBadge: false for a panel the project does not have. */
  setBadge(projectId: string, panelKey: string, badge: PanelBadge | null): boolean
  /**
   * LayoutService.setHeader (ctx.panels.header): false for a panel the project does not have.
   * Without it the request is refused.
   */
  setPanelHeader?(projectId: string, panelKey: string, header: PanelHeaderInfo | null): boolean
  /**
   * LayoutService.setSlots (ctx.panels.slots): false for a panel the project does not have.
   * Without it the request is refused.
   */
  setPanelSlots?(projectId: string, panelKey: string, placements: SlotPlacement[] | null): boolean
  /**
   * HostManager.slotProvider is defined (ctx.slots.available): would a placement of `type` draw
   * now in this project. Without it the answer is false.
   */
  slotAvailable?(projectId: string, type: string): boolean
  /**
   * LayoutService.show (ctx.panels.show): unhide, open, expand its zone; false for a panel the
   * project does not have. Without it the request is refused. `view`: the remote view of this host's
   * window the plugin acts for (originOf), the one whose screen reveals the panel.
   */
  showPanel?(projectId: string, panelKey: string, view?: ViewId): boolean
  /**
   * The window a view belongs to (ViewRegistry.windowOf), undefined for an unknown or closed one: the
   * check behind originOf. Without it every view hint is ignored.
   */
  viewWindow?(viewId: ViewId): number | undefined
  /**
   * OverlayManager.open (after the login env); `peerGone` dismisses it, `channel` talks with its page,
   * `pluginId` is the opener, in whose folder its buttons' `.svg` icons resolve.
   */
  openOverlay(
    windowId: number,
    spec: unknown,
    opener: string,
    peerGone?: AbortSignal,
    channel?: OverlayChannel,
    pluginId?: string,
    /** The live remote view of this window the request came from (originOf): an html page opens there. */
    view?: ViewId,
    /**
     * `perView`: the opener's manifest says `overlays.perView` (HostApiPlugin), main's word, never the spec's.
     * `via`: the plugins it is opened for (OverlayStartOptions.via), checked here; a live set, read when the
     * manager creates the overlay, so sources added while the open still waits are counted from the start.
     */
    options?: { perView?: boolean; via?: Iterable<string> }
  ): Promise<OverlayResult>
  /**
   * OverlayManager.post. Without it (and closeOverlay) ctx.overlay.start's post/close are refused. `copy`:
   * a perView overlay's copy (the manager drops a gone one).
   */
  postOverlay?(windowId: number, overlayId: string, text: string, options?: { copy?: string }): boolean
  /**
   * handle.announce (design-parts.md §1): record the opener's consent to parts (OverlayManager.markAnnounced) and
   * answer main's own record of the overlay (title, type) for the window's onAnnounce listeners; undefined when it is
   * gone or not this window's (nothing is announced). Without it announce is refused.
   */
  announceOverlay?(windowId: number, overlayId: string): { title: string; type?: { name: string; data: unknown } } | undefined
  /**
   * ctx.overlay.part (design-parts.md §2): OverlayManager.attachPart, which decides (announced, not a part, perView,
   * one per plugin, at most two) and rejects a refused part before it shows anything. Without it parts are refused.
   * `inHost`: the part plugin is one this host runs (`plugin()` checked it). `peerGone`: the asking plugin copy's
   * signal, as for an open, so the plugin's dispose dismisses its parts.
   */
  attachPart?(
    windowId: number,
    parentId: string,
    pluginId: string,
    spec: unknown,
    channel: OverlayChannel,
    options: { perView?: boolean; inHost?: boolean },
    peerGone?: AbortSignal
  ): Promise<OverlayResult>
  /** OverlayManager.hideCopy (handle.hide). Without it the request is refused. */
  hideOverlayCopy?(windowId: number, overlayId: string, copy: string): boolean
  /**
   * OverlayManager.addSources: the overlay is also shown for these plugins (checked here). Synchronous, and
   * called before the post or buttons that carry their content. Without it any call naming sources is refused
   * (fail closed: content for a hidden plugin must never go out unattributed).
   */
  addOverlaySources?(windowId: number, overlayId: string, pluginIds: string[]): boolean
  /**
   * Who is behind a view of this host's window, read live (GuestStore.whoAccess): the `access` and a guest's
   * `person` on what an overlay's opener hears (`from`). Without it every remote view reads as unknown, so its
   * page messages are dropped and its clicks and Discuss refused (fail closed: never the owner's by default).
   */
  viewAccess?(viewId: ViewId): GuestAccess
  /** OverlayManager.close. */
  closeOverlay?(windowId: number, overlayId: string): boolean
  /** OverlayManager.focus. Without it ctx.overlay.start's focus is refused. */
  focusOverlay?(windowId: number, overlayId: string): boolean
  /** OverlayManager.setButtons (handle.setButtons). Without it the request is refused. */
  setOverlayButtons?(windowId: number, overlayId: string, buttons: CleanOverlayButton[]): boolean
  /** OverlayManager.setDiscussHandler (handle.onDiscuss). Without it the request is refused. */
  setOverlayDiscuss?(windowId: number, overlayId: string, on: boolean): boolean
  /** OverlayManager.setDiscussPrimary (handle.setDiscussPrimary). Without it the request is refused. */
  setOverlayDiscussPrimary?(windowId: number, overlayId: string, on: boolean): boolean
  /** OverlayManager.refreshTypeButtons: a plugin's ctx ended, its type buttons leave the window's toolbars. */
  refreshOverlayButtons?(windowId: number): void
  /** ctx.secrets (PluginSecrets). */
  secrets: PluginSecretsApi
  /** ctx.oauth (PluginOAuth). */
  oauth: PluginOAuthApi
  /** ctx.appStorage (AppStorage, one for the whole app). Without it the appStorage requests are refused. */
  appStorage?: AppStorageApi
  /**
   * ThemeService.update (ctx.themes.set): `id` is the namespaced id HostApi built from the plugin's
   * own declared contribution, `theme` the plugin's payload (validated there). True when it changed.
   * Without it themes.set is refused.
   */
  updateTheme?(id: string, theme: unknown): boolean
  /** ctx.webview (WebviewManager). Without it the webview requests are refused. */
  webview?: Pick<WebviewManager, 'navigate' | 'back' | 'forward' | 'reload' | 'current' | 'destroyPlugin'>
  /**
   * ctx.files.open (open-file.ts routeProjectFile with main's open-file route): `caller` is this
   * host's scope, `path` and `tabId` the plugin's, checked there. Without it files.open is refused.
   * `view`: the live remote view the plugin acted for (originOf), handed on to the plugin that opens it.
   * `requestedBy`: the plugins the request was checked for (requesterChain: the service caller chain the host
   * sent, this host's plugins only, then the calling plugin main bound, last), handed on to the taker as
   * provenance (docs/design-overlay-views.md §4 "Requests main routes").
   */
  openFile?(
    caller: { windowId: number; projectId: string },
    path: string,
    tabId?: string,
    view?: ViewId,
    requestedBy?: readonly string[]
  ): Promise<'plugin' | 'builtin'>
  /**
   * ctx.openExternal: hand an already checked http(s) URL to the openExternal adapter
   * (external/open-external.ts) for this host's window and the view the plugin acted for: the system
   * browser on the desktop, a clickable notice in a browser view, never the host's browser in server
   * mode. Without it openExternal is refused. `target.addressed`: the plugin named the view (`{ view }`,
   * checked here first), so the adapter sends to that view alone or refuses.
   */
  openExternal?(url: string, target: OpenTarget): Promise<void>
  /**
   * GuestStore.pluginVisible: whether guests of `projectId` are shown `pluginId` now (read live). Asked
   * before a plugin's link goes to a guest's view (ctx.openExternal `{ view }`); without it every guest
   * view is refused (fail closed).
   */
  guestPluginVisible?(projectId: string, pluginId: string): boolean
  /**
   * main's server flag (server-mode.ts): true refuses ctx.files.reveal and openWithSystem whatever
   * started the call, and lets ctx.oauth.authorize run for a browser view (design-web.md §9.9).
   * Absent: the desktop.
   */
  server?: boolean
  /**
   * ctx.files.reveal / openWithSystem / trash (main/files/system-files.ts SystemFiles): `caller` is
   * this host's scope, `path` the plugin's, checked there. `trash` resolves false when the person
   * said no; `signal` closes its dialog when the host goes. Without it the three are refused.
   */
  systemFiles?: {
    reveal(caller: { windowId: number; projectId: string }, path: unknown): Promise<void>
    openWithSystem(caller: { windowId: number; projectId: string }, path: unknown): Promise<void>
    trash(caller: { windowId: number; projectId: string }, path: unknown, pluginId: string, signal?: AbortSignal): Promise<boolean>
  }
  /**
   * ctx.files.download (main/files/downloads.ts, design-download.md §2.1): `start` hands the path to
   * Downloads for `view`, a live remote view of this host's window (originOf; HostApi refused every
   * other origin first), and resolves once that view was sent its link; it throws the text the plugin
   * shows. `hasBrowserView`: whether the window has a live browser view now, which tells the two
   * no-origin answers apart (see filesDownload). Without it files.download is refused.
   */
  downloads?: {
    hasBrowserView(windowId: number): boolean
    start(caller: { windowId: number; projectId: string }, view: ViewId, path: string, includeAll: boolean): Promise<void>
  }
  /** ctx.rooms (RoomService). Without it every rooms request is refused. */
  rooms?: HostRoomsApi
  /**
   * Why the owner's plugin is not on in its project now (rooms/rooms-plugin-gate.ts offWhy, the sweep's own rule), or
   * undefined while it is. Asked on every rooms request: a host still running the plugin after a switch-off or an
   * uninstall (the hosts restart one by one) must not create what the sweep just ended.
   */
  roomsOff?: (owner: RoomOwner) => string | undefined
  /**
   * The person's caps for a plugin (PluginLimitsStore.limits, design-rooms.md §6), asked on every open and send so an
   * edit applies to the next call. Without it the defaults apply.
   */
  limits?(pluginId: string): PluginLimits
  log?: (message: string) => void
  /** Test knob (default SESSIONS_EVENT_INTERVAL_MS). */
  sessionsIntervalMs?: number
}

/** A plugin this host process runs, as main resolved it from the index. */
export interface HostApiPlugin {
  id: string
  /** The plugin's folder (absolute): html overlays are pages inside it, never outside. */
  dir: string
  /** Panel ids its manifest declares: the only ones it may badge. */
  panels: readonly string[]
  /** The ids in `panels` of kind `webview`: the only ones ctx.webview may drive. Absent is none. */
  webviewPanels?: readonly string[]
  /** Panel id -> its manifest `slots`: the only types ctx.panels.slots may place there. Absent is none. */
  panelSlots?: Readonly<Record<string, readonly string[]>>
  /** The manifest declares `access.sessions: 'all-windows'`: ctx.sessions scope `all`. Absent is false. */
  sessionsAll?: boolean
  /** The ids of its manifest `contributes.themes`: the only ones ctx.themes.set may replace. Absent is none. */
  themes?: readonly string[]
  /** The types of its manifest `contributes.tabs`: the only page tabs ctx.tabs may open or list. Absent is none. */
  pageTabs?: readonly string[]
  /**
   * The manifest says `overlays.perView` (docs/design-overlay-views.md §2): its html overlays get one copy per
   * view (OverlayManager `{ perView }`), and its posts may name a copy. Absent is false.
   */
  overlaysPerView?: boolean
  /**
   * Its manifest `contributes.tabToggles` (id and `replies`): the only toggles its setBusy / setUnavailable may name,
   * and what its SessionInfo.toggles are read against (a switch turned on under another `replies` is not its own now).
   */
  tabToggles?: readonly { id: string; replies: boolean }[]
}

/**
 * Who acted on an overlay, as the host gets it (docs/design-overlay-views.md §3): the panel port tag's shape
 * (`view` only for a remote view, absent for the desktop page; `access` always) plus a guest's `person`.
 */
export interface OverlayFrom {
  view?: ViewId
  access: ViewAccess
  /** A guest's invite name (GuestStore's record, the owner's own text); absent for the owner. */
  person?: string
}

/**
 * The room service as ctx.rooms reaches it (rooms/room-service.ts RoomService): the owner-side calls, each taking the
 * owner HostApi built from the host's own plugin and project. They throw RoomError for a refusal.
 */
export type HostRoomsApi = Pick<
  RoomService,
  | 'create'
  | 'list'
  | 'end'
  | 'delete'
  | 'checkAdd'
  | 'addMember'
  | 'invite'
  | 'members'
  | 'remove'
  | 'removeOwned'
  | 'sendAsPlugin'
  | 'ownerDocList'
  | 'ownerDocGet'
  | 'ownerDocPut'
  | 'log'
>

/** Who is asking: fixed when main spawned the host process. */
export interface HostScope {
  projectId: string
  windowId: number
  /** The project folder (absolute): the default cwd of a terminal overlay. */
  projectDir: string
  plugins: readonly HostApiPlugin[]
  /**
   * Whether a `ccc` command of the plugin is running in this host now (HostManager's count): a
   * ctx.webview.navigate made meanwhile is one the CLI waits on (`ccc browser open`), so in server
   * mode it loads at once rather than waiting for a browser to show the panel (webview-manager.ts).
   * main's own count, never the plugin's word. Absent: none.
   */
  cliRunning?(pluginId: string): boolean
}

/**
 * How long main waits for a window's type buttons: the host asks every provider at once, each
 * bounded to 500 ms (host/overlay-buttons.ts), so this only covers a host that does not answer.
 */
export const TYPE_BUTTONS_ASK_MS = 2_000

/** A host-chosen overlay handle: a UUID in practice; short and plain so it cannot bloat a key. */
const HANDLE_RE = /^[A-Za-z0-9-]{1,64}$/
/** Longest overlay id a part may name (main mints short ones); anything longer names nothing. */
const MAX_OVERLAY_ID_LENGTH = 100
/** A note id main mints is short; anything longer names no note. */
const MAX_NOTE_ID_LENGTH = 100

/** One ctx.overlay.start of this host: its overlay once created, and what waits for that. */
interface OverlayLink {
  /** Set by the manager's onCreated; undefined while the open is still checking the spec. */
  overlayId?: string
  /** Posts made before the overlay existed. */
  pending: OverlayOutbox
  /** close() came before the overlay existed: it is dismissed as soon as it does. */
  closing: boolean
  /** setButtons() came before the overlay existed: applied as soon as it does (the last one). */
  buttons?: CleanOverlayButton[]
  /** onDiscuss() came before the overlay existed: applied as soon as it does (the last state). */
  discuss?: boolean
  /** setDiscussPrimary() came before the overlay existed: applied as soon as it does (the last one). */
  discussPrimary?: boolean
  /** announce() came before the overlay existed: applied as soon as it does (the last one). */
  announce?: { kind: string; refs: string[] }
  /** The window's listeners were told of an announcement of this overlay: `overlay.unannounced` goes at its end. */
  announced?: boolean
  /** When the last announces were taken (main's own minute budget, MAX_ANNOUNCES_PER_MINUTE). */
  announceTimes: number[]
  /** The opener's manifest says `overlays.perView`: posts may name a copy, and `hide` is offered. */
  perView: boolean
  /**
   * Provenance (docs/design-overlay-views.md §4): the sources named while the overlay did not exist yet
   * (open's `via`, then posts, buttons and addSources before onCreated). Handed to the manager as this live
   * set, so it is read when the overlay is created, before its first listing.
   */
  via: Set<string>
  /**
   * perView: copy id -> the `from` its connect went out with. Its disconnect reuses it (the view may be gone
   * from the registry by then, so a live lookup would read it as revoked), and goes out only when its connect did.
   */
  copies: Map<string, OverlayFrom>
}

/**
 * A per-plugin cap hit (design-rooms.md §6): names the cap, its value and that the person sets it, so a plugin author
 * reading the error knows it is not a fixed rule of the app.
 */
function capHit(max: number, what: string, key: string): string {
  return `more than ${max} ${what} a minute (the ${key} limit; the person can change it in Settings › Plugins)`
}

/**
 * The plugin-facing view of one tab. Field by field, never a spread: the queue (texts other
 * plugins or the user sent), the exit code, the delivering flag and the project id stay in main.
 * `active` (the window shows this tab) is set only when true, so a list has at most one.
 */
export function sessionInfoOf(e: SessionEntry, active = false): SessionInfo {
  const out: { -readonly [K in keyof SessionInfo]: SessionInfo[K] } = {
    tabId: e.tabId,
    status: e.status,
    cwd: e.cwd,
    notes: [...e.notes],
    files: [...e.files],
    // Always present (false until the person types), unlike `active`: a plugin tells an app that
    // detects the takeover from an older one by `typeof typed === 'boolean'` (Autopilot v2).
    typed: e.typed
  }
  if (e.sessionId !== undefined) out.sessionId = e.sessionId
  if (e.tool !== undefined) out.tool = e.tool
  if (e.lastPrompt !== undefined) out.lastPrompt = e.lastPrompt
  if (e.title !== undefined) out.title = e.title
  if (e.name !== undefined) out.name = e.name
  if (e.gist !== undefined) out.gist = e.gist
  if (e.steps !== undefined) out.steps = { ...e.steps }
  // Read-only for plugins: copied out, and nothing in host-api writes a flag (TabManager.setFlag).
  if (e.flag !== undefined) out.flag = e.flag.note === undefined ? { color: e.flag.color } : { color: e.flag.color, note: e.flag.note }
  if (e.costUsd !== undefined) out.costUsd = e.costUsd
  if (e.contextPercent !== undefined) out.contextPercent = e.contextPercent
  // The room's title, the member's name and flag, and the held count; never the messages, which reach
  // only the member's own `ccc room read` (design-rooms.md §5). Summaries (scope all) get neither.
  if (e.room !== undefined) out.room = { title: e.room.title, name: e.room.name, coordinator: e.room.coordinator }
  if (e.held !== undefined) out.held = e.held
  if (active) out.active = true
  return out
}

/** A view for a host message: a remote view's id, nothing for the desktop page (the port tag's convention). */
function remoteView(view: ViewId | undefined): { view?: ViewId } {
  return view !== undefined && isRemoteViewId(view) ? { view } : {}
}

/** `err` with the method in front, kept as the cause (the messages it wraps hold no values). */
function withMethod(what: string, err: unknown): Error {
  return new Error(`${what}: ${errorText(err)}`, { cause: err })
}

/**
 * A checked header as the renderer draws it: a core icon by name, a plugin's .svg as its
 * `cc-plugin://` URL (served only from inside the plugin folder, like a panel icon).
 */
export function headerInfoOf(pluginId: string, header: CleanPanelHeader): PanelHeaderInfo {
  const out: PanelHeaderInfo = {}
  if (header.meta !== undefined) out.meta = header.meta
  if (header.actions) {
    out.actions = header.actions.map((a) => ({
      id: a.id,
      title: a.title,
      ...(isPanelHeaderIcon(a.icon) ? { icon: a.icon } : { iconSrc: pluginFileUrl(pluginId, a.icon) }),
      ...(a.busy ? { busy: true } : {}),
      ...(a.disabled ? { disabled: true } : {})
    }))
  }
  return out
}

/** ctx.badge's value as the layout stores it; throws for anything else. */
export function badgeOf(value: unknown): PanelBadge | null {
  if (value === null) return null
  if (value === 'dot') return { kind: 'dot' }
  // Non-negative, like the host side's checkBadge (ui.ts): a host that bypasses ctx must not
  // depend on the layout clamping a negative count.
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return { kind: 'count', count: value }
  throw new Error('badge: value must be a non-negative number, "dot" or null')
}

/**
 * The `cc-plugin://` URL of one of a plugin's own files for an html overlay. `file` comes from
 * plugin code: a path relative to the plugin folder, realpath'd and required to stay inside it (a
 * `..` or a symlink out is refused), a regular file. The overlay loads it like a panel (Task 28):
 * from the plugin's origin with the plugin's CSP, so it can use its own scripts and the panel SDK,
 * and the protocol handler checks containment again when the page is fetched.
 */
export async function pluginPageSrc(pluginId: string, pluginDir: string, file: unknown): Promise<string> {
  if (typeof file !== 'string' || file === '' || file.includes('\0') || isAbsolute(file)) {
    throw new Error('overlay: file must be a path relative to the plugin folder')
  }
  let root: string
  try {
    root = await realpath(pluginDir)
  } catch {
    throw new Error('overlay: cannot read that file')
  }
  const target = await resolveInside(root, file)
  if (!target.ok) {
    if (target.problem === 'missing') throw new Error('overlay: cannot read that file')
    if (target.problem === 'not-file') throw new Error('overlay: not a regular file')
    throw new Error('overlay: file resolves outside the plugin folder')
  }
  return pluginFileUrl(pluginId, relative(root, target.real))
}

export class HostApi {
  // The person's per-plugin caps (design-rooms.md §6), read on every call; the defaults without a store.
  private readonly sends = new RateWindow((id) => this.limitsOf(id).sendsPerMinute, SEND_WINDOW_MS)
  private readonly opens = new RateWindow((id) => this.limitsOf(id).opensPerMinute, OPEN_WINDOW_MS)
  private readonly overlayStarts = new RateWindow(MAX_OVERLAYS_PER_WINDOW, OVERLAY_WINDOW_MS)
  private readonly secretWrites = new RateWindow(MAX_SECRET_WRITES_PER_WINDOW, SECRET_WRITE_WINDOW_MS)
  private readonly authorizes = new RateWindow(MAX_AUTHORIZES_PER_WINDOW, AUTHORIZE_WINDOW_MS)
  private readonly navigates = new RateWindow(MAX_NAVIGATES_PER_WINDOW, NAVIGATE_WINDOW_MS)
  private readonly panelShows = new RateWindow(MAX_PANEL_SHOWS_PER_WINDOW, PANEL_SHOW_WINDOW_MS)
  private readonly panelSlotCalls = new RateWindow(MAX_PANEL_SLOTS_PER_WINDOW, PANEL_SLOTS_WINDOW_MS)
  private readonly fileOpens = new RateWindow(MAX_FILE_OPENS_PER_WINDOW, FILE_OPEN_WINDOW_MS)
  private readonly externalOpens = new RateWindow(MAX_EXTERNAL_OPENS_PER_WINDOW, EXTERNAL_OPEN_WINDOW_MS)
  private readonly reveals = new RateWindow(MAX_REVEALS_PER_WINDOW, SYSTEM_OPEN_WINDOW_MS)
  private readonly systemOpens = new RateWindow(MAX_SYSTEM_OPENS_PER_WINDOW, SYSTEM_OPEN_WINDOW_MS)
  private readonly trashes = new RateWindow(MAX_TRASHES_PER_WINDOW, TRASH_WINDOW_MS)
  private readonly downloadStarts = new RateWindow(DOWNLOAD_PLUGIN_MAX, DOWNLOAD_PLUGIN_WINDOW_MS)
  private readonly themeSets = new RateWindow(MAX_THEME_SETS_PER_WINDOW, THEME_SET_WINDOW_MS)
  /**
   * A ctx.files.trash dialog of this host is up: a second request is refused, not queued, so no
   * plugin can stack dialogs the person would click away by reflex (the `ccc plugin link` rule).
   */
  private trashing = false
  private readonly focuses = new RateWindow(MAX_FOCUSES_PER_WINDOW, FOCUS_WINDOW_MS)
  private readonly closes = new RateWindow(MAX_CLOSES_PER_WINDOW, CLOSE_WINDOW_MS)
  private readonly sessionFiles = new RateWindow(MAX_SESSION_FILES_PER_WINDOW, SESSION_FILE_WINDOW_MS)
  private readonly renames = new RateWindow(MAX_RENAMES_PER_WINDOW, RENAME_WINDOW_MS)
  private readonly pageTabOpens = new RateWindow(MAX_PAGE_TAB_OPENS_PER_WINDOW, PAGE_TAB_OPEN_WINDOW_MS)
  private readonly pageTabTitles = new RateWindow(MAX_PAGE_TAB_TITLES_PER_WINDOW, PAGE_TAB_TITLE_WINDOW_MS)
  /**
   * Plugins whose webviews this host drove, or whose earlier copy declared webview panels (a dev reload
   * may drop them from the scope before that copy's ctx ends): torn down when their ctx ends (contextDisposed) or the process goes.
   */
  private readonly webviewPlugins = new Set<string>()
  /** pluginId -> its pending ctx.oauth.authorize (aborted by contextDisposed() and revoke()). */
  private readonly signIns = new Map<string, AbortController>()
  /** pluginId -> its ctx.oauth.refresh calls in flight (aborted by contextDisposed(); dispose() via `gone`). */
  private readonly refreshes = new Map<string, Set<AbortController>>()
  /** pluginId -> overlays it has open now. */
  private readonly openOverlays = new Map<string, number>()
  /** `<pluginId>/<handle>` -> its overlay (ctx.overlay.start), while the open is pending. */
  private readonly overlayLinks = new Map<string, OverlayLink>()
  /**
   * pluginId -> the `peerGone` of the overlays its running copy opens: aborted when that ctx ends
   * (contextDisposed) or the process goes (dispose), which dismisses them.
   */
  private readonly overlayCopies = new Map<string, AbortController>()
  /** Panel keys this host badged: cleared when it goes, so a dead plugin leaves no stale count. */
  private readonly badged = new Set<string>()
  /**
   * Panel key -> the header this host set there, as checked: what a click is checked against
   * (panelAction), and what is cleared when the plugin's ctx or the host goes, so no button is
   * left up with nobody to hear it.
   */
  private readonly headers = new Map<string, CleanPanelHeader>()
  /**
   * Panel keys this host placed slots on: cleared, like headers, when the plugin's ctx or the host
   * goes. A placement has no listener of its own, but the frames in it are the host panel's (the
   * design: they live and die with it), and a dead plugin's agenda must not stay drawn.
   */
  private readonly slotted = new Set<string>()
  /** Aborted at dispose: the oauth refreshes in flight end (overlays: `overlayCopies`). */
  private readonly gone = new AbortController()
  private readonly unsubscribe: () => void
  /** The plan usage subscription (absent without the dep). */
  private readonly unsubscribeRateLimits: (() => void) | undefined
  /** The machine list subscription (absent without the dep). */
  private readonly unsubscribeMachines: (() => void) | undefined
  /** The Notes service's change feed (absent without the dep): `notes.changed` to this host. */
  private readonly unsubscribeNotes: (() => void) | undefined
  private readonly interval: number
  private readonly log: (message: string) => void
  private timer: ReturnType<typeof setTimeout> | undefined
  /** The pending `sessions.all` event (its own throttle: other windows' changes do not delay this one's). */
  private allTimer: ReturnType<typeof setTimeout> | undefined
  private disposed = false
  /** Set by revoke() (and dispose()): every request refused, no sessions events. */
  private revoked = false
  /** `<pluginId>/<toggleId>` -> the plugin's reason it cannot work yet (ctx.tabToggles.setUnavailable); this process only. */
  private readonly unavailable = new Map<string, string>()
  /** `<tabId> <key>` pairs whose marker pulses (ctx.tabToggles.setBusy); read against the tab's switches (toggleState). */
  private readonly busy = new Map<string, { tabId: string; key: string }>()

  constructor(
    private readonly deps: HostApiDeps,
    private scope: HostScope,
    /** A one-way event to this host (its RpcEndpoint.emit). */
    private readonly emit: (event: string, params: unknown) => void,
    /**
     * A request to this host (its RpcEndpoint.call): the toolbar's clicks and the type-button asks.
     * Absent: overlay buttons take no clicks and typed overlays get no type buttons.
     */
    private readonly call?: (method: string, params: unknown, options?: { timeoutMs?: number }) => Promise<unknown>
  ) {
    this.interval = deps.sessionsIntervalMs ?? SESSIONS_EVENT_INTERVAL_MS
    this.log = deps.log ?? warnLog
    this.unsubscribe = deps.onSessionsChange((change) => this.sessionsChanged(change))
    this.unsubscribeRateLimits = deps.onRateLimitsChange?.((rateLimits) => this.rateLimitsChanged(rateLimits))
    this.unsubscribeMachines = deps.onMachinesChange?.((machines) => this.machinesChanged(machines))
    this.unsubscribeNotes = deps.notes?.onChange((change) => this.notesChanged(change))
  }

  /** The RPC methods, to merge into the host's endpoint handlers. */
  get handlers(): Record<string, RpcHandler> {
    return {
      'sessions.list': (params) => this.list(params),
      'tabToggles.setBusy': (params) => this.setToggleBusy(params),
      'tabToggles.setUnavailable': (params) => this.setToggleUnavailable(params),
      'sessions.rateLimits': (params) => this.rateLimits(params),
      'sessions.send': (params) => this.send(params),
      'sessions.open': (params, meta) => this.open(params, meta),
      'sessions.openShell': (params, meta) => this.openShell(params, meta),
      'sessions.openCommand': (params, meta) => this.openCommand(params, meta),
      'sessions.focus': (params, meta) => this.focus(params, meta),
      'sessions.machines': (params) => this.machines(params),
      'sessions.focusMachine': (params) => this.focusMachine(params),
      'sessions.close': (params) => this.close(params),
      'sessions.openFile': (params, meta) => this.sessionFile(params, meta),
      'sessions.rename': (params) => this.rename(params),
      badge: (params) => this.badge(params),
      'panels.show': (params, meta) => this.showPanel(params, meta),
      'panels.header': (params) => this.panelHeader(params),
      'panels.slots': (params) => this.panelSlots(params),
      'slots.available': (params) => this.slotAvailable(params),
      'tabs.openPage': (params, meta) => this.openPage(params, meta),
      'tabs.list': (params) => this.listPageTabs(params),
      'tabs.setTitle': (params) => this.setPageTabTitle(params),
      'tabs.focus': (params, meta) => this.focusPageTab(params, meta),
      'tabs.markUnseen': (params) => this.markPageTabUnseen(params),
      'tabs.close': (params) => this.closePageTab(params),
      'overlay.open': (params, meta) => this.overlay(params, meta),
      'overlay.post': (params) => this.overlayPost(params),
      'overlay.hide': (params) => this.overlayHide(params),
      'overlay.addSources': (params) => this.overlayAddSources(params),
      'overlay.close': (params) => this.overlayClose(params),
      'overlay.focus': (params) => this.overlayFocus(params),
      'overlay.setButtons': (params) => this.overlaySetButtons(params),
      'overlay.discussable': (params) => this.overlayDiscussable(params),
      'overlay.discussPrimary': (params) => this.overlayDiscussPrimary(params),
      'overlay.announce': (params) => this.overlayAnnounce(params),
      'overlay.part': (params, meta) => this.overlay(params, meta, true),
      'notes.list': (params) => this.notesCall(params, 'notes.list'),
      'notes.add': (params) => this.notesCall(params, 'notes.add'),
      'notes.change': (params) => this.notesCall(params, 'notes.change'),
      'notes.remove': (params) => this.notesCall(params, 'notes.remove'),
      'notes.setGlobal': (params) => this.notesCall(params, 'notes.setGlobal'),
      'secrets.get': (params) => this.secretsGet(params),
      'secrets.set': (params) => this.secretsSet(params),
      'secrets.delete': (params) => this.secretsDelete(params),
      'secrets.keys': (params) => this.secretsKeys(params),
      'appStorage.get': (params) => this.appStorageCall(params, 'appStorage.get', (store, id, p) => store.get(id, p.key)),
      'appStorage.set': (params) =>
        this.appStorageCall(params, 'appStorage.set', (store, id, p) => {
          store.set(id, p.key, p.value)
          return null
        }),
      'appStorage.delete': (params) =>
        this.appStorageCall(params, 'appStorage.delete', (store, id, p) => {
          store.delete(id, p.key)
          return null
        }),
      'appStorage.keys': (params) => this.appStorageCall(params, 'appStorage.keys', (store, id) => store.keys(id)),
      'appStorage.increment': (params) =>
        this.appStorageCall(params, 'appStorage.increment', (store, id, p) => store.increment(id, p.key, p.by)),
      'themes.set': (params) => this.themesSet(params),
      'oauth.authorize': (params, meta) => this.oauthAuthorize(params, meta),
      'oauth.refresh': (params) => this.oauthRefresh(params),
      'webview.navigate': (params) => this.webviewNavigate(params),
      'webview.back': (params) => this.webviewStep(params, 'back'),
      'webview.forward': (params) => this.webviewStep(params, 'forward'),
      'webview.reload': (params) => this.webviewStep(params, 'reload'),
      'webview.current': (params) => this.webviewCurrent(params),
      'files.open': (params, meta) => this.filesOpen(params, meta),
      openExternal: (params, meta) => this.openExternal(params, meta),
      'files.reveal': (params, meta) => this.filesReveal(params, meta),
      'files.openWithSystem': (params, meta) => this.filesOpenWithSystem(params, meta),
      'files.trash': (params) => this.filesTrash(params),
      'files.download': (params, meta) => this.filesDownload(params, meta),
      'rooms.create': (params) => this.roomsCall(params, 'rooms.create', (rooms, owner, p) => ({ id: rooms.create(owner, { title: p.title }).id })),
      'rooms.list': (params) => this.roomsCall(params, 'rooms.list', (rooms, owner) => rooms.list(owner).map(roomInfoOf)),
      'rooms.end': (params) =>
        this.roomsCall(params, 'rooms.end', (rooms, owner, p) => {
          if (p.closeTabs !== undefined && typeof p.closeTabs !== 'boolean') throw new Error('closeTabs must be true or false')
          return { closed: rooms.end(owner, p.id, { closeTabs: p.closeTabs === true }) }
        }),
      'rooms.delete': (params) =>
        this.roomsVoid(params, 'rooms.delete', (rooms, owner, p) => rooms.delete(owner, p.id)),
      'rooms.open': (params, meta) => this.roomsOpen(params, meta),
      'rooms.invite': (params) =>
        this.roomsCall(params, 'rooms.invite', (rooms, owner, p) => {
          const coordinator = optionalBoolean(p.coordinator, 'coordinator')
          const invite = rooms.invite(owner, p.id, { name: p.name, coordinator })
          return { code: invite.code, expiresAt: invite.expiresAt }
        }),
      'rooms.members': (params) =>
        this.roomsCall(params, 'rooms.members', (rooms, owner, p) =>
          rooms.members(owner, p.id).map(
            (m): RoomMember => ({ name: m.name, coordinator: m.coordinator, held: m.held, ...(m.tabId !== undefined ? { tabId: m.tabId } : {}) })
          )
        ),
      'rooms.remove': (params) =>
        this.roomsCall(params, 'rooms.remove', (rooms, owner, p) => {
          if (p.closeTab !== undefined && typeof p.closeTab !== 'boolean') throw new Error('closeTab must be true or false')
          return { closed: rooms.removeOwned(owner, p.id, p.name, { closeTab: p.closeTab === true }) }
        }),
      'rooms.send': (params) =>
        this.roomsCall(params, 'rooms.send', (rooms, owner, p) =>
          rooms.sendAsPlugin(owner, p.id, p.to, p.text).map((a) => ({ ...a }) as RoomSendAnswer)
        ),
      'rooms.docs.list': (params) =>
        this.roomsCall(params, 'rooms.docs.list', async (rooms, owner, p) =>
          (await rooms.ownerDocList(owner, p.id)).map((d): RoomDoc => ({ path: d.path, size: d.size }))
        ),
      'rooms.docs.get': (params) => this.roomsCall(params, 'rooms.docs.get', (rooms, owner, p) => rooms.ownerDocGet(owner, p.id, p.path)),
      'rooms.docs.put': (params) =>
        this.roomsVoid(params, 'rooms.docs.put', (rooms, owner, p) => rooms.ownerDocPut(owner, p.id, p.path, p.text)),
      'rooms.log': (params) =>
        this.roomsCall(params, 'rooms.log', (rooms, owner, p) => {
          // `since` is a cursor, the `seq` of the last entry seen (0 for the start), never a time: several entries
          // share a millisecond, and a time cursor would skip the ones logged after a poll in the same one.
          if (p.since !== undefined && (typeof p.since !== 'number' || !Number.isSafeInteger(p.since) || p.since < 0)) {
            throw new Error('since must be a seq: a whole number, 0 or more')
          }
          if (p.limit !== undefined && (typeof p.limit !== 'number' || !Number.isInteger(p.limit) || p.limit < 1)) {
            throw new Error('limit must be a positive whole number')
          }
          // At most MAX_ROOM_LOG_ENTRIES and MAX_ROOM_LOG_PAGE_BYTES: a room's log may hold 20 MiB, and the answer is
          // one message (a page past the RPC cap would fail to encode, and a `since` poller would ask for it forever).
          // With `since` they are the oldest after it and `more` says to poll again, so a poller that fell behind loses
          // nothing.
          const limit = Math.min(typeof p.limit === 'number' ? p.limit : MAX_ROOM_LOG_ENTRIES, MAX_ROOM_LOG_ENTRIES)
          const page = rooms.log(owner, p.id, { ...(typeof p.since === 'number' ? { since: p.since } : {}), limit, maxBytes: MAX_ROOM_LOG_PAGE_BYTES })
          return { entries: page.entries as RoomLogEntry[], more: page.more } satisfies RoomLogPage
        })
    }
  }

  /**
   * A plugin of this host was reloaded in place (a linked dev folder changed, Task 29): its folder
   * and panel list may be new, and what it had set up under the old copy goes: its badges are
   * cleared. Only a plugin this host already runs; the scope never grows. The old copy's sign-ins
   * end when the host disposes its ctx (contextDisposed).
   */
  updatePlugin(next: HostApiPlugin): void {
    const prev = this.scope.plugins.find((p) => p.id === next.id)
    if (this.disposed || !prev) return
    // This runs before the host swaps the copies, so the old copy's `plugin.disposed` is checked
    // against the new declarations: a reload that removes the last webview panel would leave the
    // old panel's placement in main, and restoring the panel later would show its first view at
    // those stale bounds while the panel is closed. Remember that it declared some.
    if ((prev.webviewPanels ?? []).length > 0) this.webviewPlugins.add(next.id)
    this.scope = { ...this.scope, plugins: this.scope.plugins.map((p) => (p.id === next.id ? next : p)) }
    for (const key of [...this.badged]) {
      if (!key.startsWith(`${next.id}/`)) continue
      this.badged.delete(key)
      try {
        this.deps.setBadge(this.scope.projectId, key, null)
      } catch (err) {
        this.log(`plugin host ${this.scope.projectId}: clearing badge ${key} failed: ${errorText(err)}`)
      }
    }
    this.clearHeaders((key) => key.startsWith(`${next.id}/`))
    this.clearSlots((key) => key.startsWith(`${next.id}/`))
  }

  /**
   * The host's `plugin.disposed` event: the plugin's ctx ended, for whatever reason. Its pending
   * sign-in goes (left listening, the loopback would take a consent the user finishes later and
   * exchange the code for a copy that is gone) and so do its refreshes. The entries go now, not in
   * the calls' finally: the next copy's first authorize, right behind this event, must not find
   * the slot taken. Works while revoked (aborting is always safe); an id without calls is a no-op.
   */
  contextDisposed(params: unknown): void {
    const pluginId = (params as { pluginId?: unknown } | null)?.pluginId
    if (typeof pluginId !== 'string') return
    const signIn = this.signIns.get(pluginId)
    this.signIns.delete(pluginId)
    signIn?.abort()
    const refreshes = this.refreshes.get(pluginId)
    this.refreshes.delete(pluginId)
    for (const controller of refreshes ?? []) controller.abort()
    // Its views go with it (the host sends this for a ctx that drove one): a reloaded copy starts
    // from an empty panel, and the old copy's preview tokens stop serving.
    this.destroyWebviews(pluginId)
    // And its overlays (the host sends this for a ctx with one open or opening): the new copy
    // starts clean. An open still checking its file finds the signal aborted and is dismissed as
    // soon as it is created (OverlayManager.start).
    const overlays = this.overlayCopies.get(pluginId)
    this.overlayCopies.delete(pluginId)
    overlays?.abort()
    // Its reasons and pulses: a reloaded copy says its own state again.
    this.clearToggleState((key) => key.startsWith(`${pluginId}/`))
    // Its type buttons on other plugins' overlays: their runs went with the ctx, so the window's
    // toolbars are asked again (a reloaded copy's providers answer the next ask).
    if (!this.revoked) this.deps.refreshOverlayButtons?.(this.scope.windowId)
    // And its panel headers (the host sends this for a ctx that set one): their actions had
    // onAction listeners in that ctx only. Unlike a badge, which is a count the next copy will
    // set again, a stale button would take clicks for nobody. Not once revoked: dispose() clears
    // them then, sparing what a newer host of the project may have set on the same keys.
    if (!this.revoked) this.clearHeaders((key) => key.startsWith(`${pluginId}/`))
    // Its slot placements too: the new copy places its own (design-next §2, "cleared when the host
    // plugin's ctx ends"). Not once revoked, for the same reason.
    if (!this.revoked) this.clearSlots((key) => key.startsWith(`${pluginId}/`))
  }

  /** Whether this host set a badge on `panelKey` that is still showing. */
  hasBadged(panelKey: string): boolean {
    return this.badged.has(panelKey)
  }

  /** Whether this host set a header on `panelKey` that is still showing. */
  hasHeader(panelKey: string): boolean {
    return this.headers.has(panelKey)
  }

  /** Whether this host placed slots on `panelKey` that are still placed. */
  hasSlots(panelKey: string): boolean {
    return this.slotted.has(panelKey)
  }

  /**
   * A click on a header action (the renderer's `panels.action`; the router took the project from
   * the sender, host-manager found this project's host). Delivered to the plugin as `panel.action`
   * only when `panelKey` is a header this host set and `actionId` is one of its actions now, not
   * busy and not disabled: the renderer ignores those clicks too, but main does not trust it, and
   * a click can race the header that just made the action busy. False when dropped.
   */
  panelAction(panelKey: string, actionId: string, view?: ViewId): boolean {
    if (this.revoked) return false
    const action = this.headers.get(panelKey)?.actions?.find((a) => a.id === actionId)
    if (!action || action.busy || action.disabled) return false
    const slash = panelKey.indexOf('/')
    // Plugin ids hold no slash, so the first one splits the key (the key is ours: set in panelHeader).
    // `view` (a remote view's click, main's own id from the router): the listeners run in it.
    this.emit('panel.action', {
      pluginId: panelKey.slice(0, slash),
      panelId: panelKey.slice(slash + 1),
      actionId,
      ...(view !== undefined ? { view } : {})
    })
    return true
  }

  /**
   * The host is being stopped (its window closed, or a restart): from now on every request is
   * refused and no more sessions events go out, while the process may still run its plugins'
   * deactivate() for up to the grace (host-manager DEACTIVATE_GRACE_MS). The requests check only
   * `scope.projectId`, and the project can open a new window meanwhile: a dying host left
   * answered would list, type into and open tabs of THAT window. Overlays and badges stay until
   * dispose(), which runs once the process is gone (a reopened window's host waits for that, so
   * there is nothing newer to protect yet). Idempotent; dispose() still runs in full after it.
   */
  revoke(): void {
    if (this.revoked) return
    this.revoked = true
    this.unsubscribe()
    this.unsubscribeRateLimits?.()
    this.unsubscribeMachines?.()
    this.unsubscribeNotes?.()
    // Each pending sign-in closes its loopback and rejects (its finally drops the entry).
    for (const controller of this.signIns.values()) controller.abort()
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
    if (this.allTimer !== undefined) clearTimeout(this.allTimer)
    this.allTimer = undefined
    // A stopping host's reasons and pulses go with it: the next process says its own.
    this.clearToggleState(() => true)
  }

  /**
   * The host process is gone (exit, stop, app quit). Stop the sessions events, dismiss the
   * overlays it opened, clear its badges, headers and slot placements, except the ones `keep`
   * (badges), `keepHeader` and `keepSlots` name: a newer host of the same project (its window
   * reopened while this one was deactivating) owns those now. Idempotent.
   */
  dispose(
    keep?: (panelKey: string) => boolean,
    keepHeader?: (panelKey: string) => boolean,
    keepSlots?: (panelKey: string) => boolean
  ): void {
    if (this.disposed) return
    this.revoke()
    this.disposed = true
    this.gone.abort()
    // Every overlay this host opened is dismissed: its opener is gone.
    for (const copy of this.overlayCopies.values()) copy.abort()
    this.overlayCopies.clear()
    // The process is gone, so no `plugin.disposed` will come for its plugins: their views go now.
    // Plugins that declare webview panels too, navigated or not: a panel reports its placement from
    // mount, and main keeps it for the view created later.
    const ids = new Set(this.webviewPlugins)
    for (const p of this.scope.plugins) if ((p.webviewPanels ?? []).length > 0) ids.add(p.id)
    for (const id of ids) this.destroyWebviews(id)
    for (const key of this.badged) {
      if (keep?.(key)) continue
      try {
        this.deps.setBadge(this.scope.projectId, key, null)
      } catch (err) {
        this.log(`plugin host ${this.scope.projectId}: clearing badge ${key} failed: ${errorText(err)}`)
      }
    }
    this.badged.clear()
    this.clearHeaders((key) => !keepHeader?.(key))
    this.clearSlots((key) => !keepSlots?.(key))
  }

  /** Clear the slot placements this host set on the keys `which` picks (each one also leaves `slotted`). */
  private clearSlots(which: (panelKey: string) => boolean): void {
    for (const key of [...this.slotted]) {
      if (!which(key)) continue
      this.slotted.delete(key)
      try {
        this.deps.setPanelSlots?.(this.scope.projectId, key, null)
      } catch (err) {
        this.log(`plugin host ${this.scope.projectId}: clearing slots ${key} failed: ${errorText(err)}`)
      }
    }
  }

  /** Clear the headers this host set on the keys `which` picks (each one also leaves `headers`). */
  private clearHeaders(which: (panelKey: string) => boolean): void {
    for (const key of [...this.headers.keys()]) {
      if (!which(key)) continue
      this.headers.delete(key)
      try {
        this.deps.setPanelHeader?.(this.scope.projectId, key, null)
      } catch (err) {
        this.log(`plugin host ${this.scope.projectId}: clearing header ${key} failed: ${errorText(err)}`)
      }
    }
  }

  // -------------------------------------------------------------------------------------------

  private list(params: unknown): SessionInfo[] | SessionSummary[] {
    this.alive()
    const { pluginId, scope } = (params ?? {}) as Record<string, unknown>
    // Absent or 'window' is the call as it always was (an older host sends no params at all).
    // An older host sends no plugin id: its list carries no switches at all (never every plugin's).
    if (scope === undefined || scope === 'window') return this.sessionInfos(typeof pluginId === 'string' && this.scope.plugins.some((p) => p.id === pluginId) ? pluginId : '')
    if (scope !== 'all') throw new Error('sessions.list: scope must be "window" or "all"')
    const plugin = this.plugin(pluginId, 'sessions.list')
    if (plugin.sessionsAll !== true) {
      throw new Error(`sessions.list: scope "all" needs "access": { "sessions": "all-windows" } in ${plugin.id}'s plugin.json`)
    }
    return this.summaries()
  }

  /**
   * ctx.sessions.rateLimits: the account's plan usage, the same for every plugin and window. No
   * manifest declaration: it names no tab, project or prompt, only how much of the person's plan is
   * used, which any plugin can learn by running `claude` itself anyway. Only the plugin id is
   * checked (one of this host's), as for every request.
   */
  private rateLimits(params: unknown): RateLimits | null {
    this.alive()
    this.plugin((params as { pluginId?: unknown } | null)?.pluginId, 'sessions.rateLimits')
    return this.deps.rateLimits?.() ?? null
  }

  /** The plan usage changed (already throttled by the store): every host hears it. */
  private rateLimitsChanged(rateLimits: RateLimits): void {
    if (this.revoked) return
    try {
      this.emit('sessions.rateLimits', { rateLimits })
    } catch (err) {
      this.log(`plugin host ${this.scope.projectId}: rate limits event failed: ${errorText(err)}`)
    }
  }

  /** Every window's Claude tabs, summaries only (SessionRegistry.summariesFor builds them field by field). */
  private summaries(): SessionSummary[] {
    if (!this.deps.summaries) throw new Error('sessions.list: scope "all" is not available')
    return this.deps.summaries(this.scope.projectId)
  }

  /**
   * The view a request acts for (design-web.md §5.3 "Where an action came from"): the remote view the
   * host named (rpc.ts `view`, the page whose message the plugin's listener is handling), only when
   * main knows it as a live view of THIS host's window. A view of another window, a closed one or
   * one never minted is ignored and the call acts as it would without (the desktop's): it is a hint
   * for where an action shows, and a host must not steer another window's screen with it.
   */
  private originOf(meta: RpcMeta | undefined): ViewId | undefined {
    const view = meta?.view
    if (view === undefined || !this.deps.viewWindow) return undefined
    return this.deps.viewWindow(view) === this.scope.windowId ? view : undefined
  }

  /**
   * ctx.sessions.focus: any window's Claude tab, by design (the top bar strip's click, cockpit.sessions):
   * it only moves the person's focus, reveals nothing and types nothing. main resolves the tab's
   * window from its own registry (focusTab), never from anything in the request.
   */
  private focus(params: unknown, meta?: RpcMeta): boolean {
    this.alive()
    const { pluginId, tabId } = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(pluginId, 'sessions.focus')
    if (typeof tabId !== 'string') throw new Error('sessions.focus: tabId must be a string')
    if (!this.deps.focusTab) throw new Error('sessions.focus: focusing tabs is not available')
    if (!this.focuses.take(plugin.id)) {
      throw new Error(`sessions.focus: more than ${MAX_FOCUSES_PER_WINDOW} focuses in ${FOCUS_WINDOW_MS / 1000} s`)
    }
    // An id that is no Claude tab moved nothing: it costs nothing either.
    const view = this.originOf(meta)
    if (this.deps.session(tabId) === undefined || !(view === undefined ? this.deps.focusTab(tabId) : this.deps.focusTab(tabId, view))) {
      this.focuses.refund(plugin.id)
      return false
    }
    return true
  }

  /**
   * The machine calls' plugin: one of this host's, with the scope-'all' declaration. The list names
   * which servers the person works on and how busy they are, the same kind of cross-window knowledge
   * as the summaries, so it takes the same declaration rather than a new one.
   */
  private machinePlugin(pluginId: unknown, what: string): HostApiPlugin {
    const plugin = this.plugin(pluginId, what)
    if (plugin.sessionsAll !== true) {
      throw new Error(`${what} needs "access": { "sessions": "all-windows" } in ${plugin.id}'s plugin.json`)
    }
    return plugin
  }

  /** ctx.sessions.machines: the servers with a remote window open, counts only (machine-status.ts builds them). */
  private machines(params: unknown): MachineInfo[] {
    this.alive()
    this.machinePlugin((params as { pluginId?: unknown } | null)?.pluginId, 'sessions.machines')
    return this.deps.machines?.() ?? []
  }

  /**
   * ctx.sessions.focusMachine: like focus, it only moves the person's focus, so it spends focus's
   * budget (one per click; a plugin cannot double its window-raising rate by mixing the two). The id
   * is resolved by main's own table (MachineStatus.serverOf); an unknown one moved nothing and is refunded.
   */
  private focusMachine(params: unknown): boolean {
    this.alive()
    const { pluginId, id } = (params ?? {}) as Record<string, unknown>
    const plugin = this.machinePlugin(pluginId, 'sessions.focusMachine')
    if (typeof id !== 'string') throw new Error('sessions.focusMachine: id must be a string')
    if (!this.deps.focusMachine) throw new Error('sessions.focusMachine: focusing machines is not available')
    if (!this.focuses.take(plugin.id)) {
      throw new Error(`sessions.focusMachine: more than ${MAX_FOCUSES_PER_WINDOW} focuses in ${FOCUS_WINDOW_MS / 1000} s`)
    }
    if (!this.deps.focusMachine(id)) {
      this.focuses.refund(plugin.id)
      return false
    }
    return true
  }

  /**
   * The machine list changed (MachineStatus announces only a change): a host running a plugin with
   * the declaration hears it; other hosts get nothing, as for `sessions.all`.
   */
  private machinesChanged(machines: MachineInfo[]): void {
    if (this.revoked || !this.scope.plugins.some((p) => p.sessionsAll === true)) return
    try {
      this.emit('sessions.machines', { machines })
    } catch (err) {
      this.log(`plugin host ${this.scope.projectId}: sessions.machines event failed: ${errorText(err)}`)
    }
  }

  /**
   * ctx.sessions.close: only this project's Claude tabs (another project's id reads like an unknown
   * one), and only the way the person closes one: a running tab may ask first in its window, so the
   * answer can be `closed: false` (Cancel). No bypass of the dialog: a plugin is not the person.
   */
  private async close(params: unknown): Promise<{ closed: boolean }> {
    this.alive()
    const { pluginId, tabId } = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(pluginId, 'sessions.close')
    this.ownTab(tabId, 'sessions.close')
    if (!this.deps.closeTab) throw new Error('sessions.close: closing tabs is not available')
    if (!this.closes.take(plugin.id)) {
      throw new Error(`sessions.close: more than ${MAX_CLOSES_PER_WINDOW} closes in ${CLOSE_WINDOW_MS / 1000} s`)
    }
    let closed: boolean
    try {
      closed = await this.deps.closeTab(this.scope.windowId, this.scope.projectId, tabId)
    } catch (err) {
      throw withMethod('sessions.close', err)
    }
    return { closed }
  }

  /**
   * ctx.sessions.openFile: the old Sessions panel's click. Only a tab of this project and only a
   * file main recorded for it (routeOpenFile checks both against its own registry and the window);
   * a refusal spends nothing, so a plugin with a stale list does not lock itself out.
   */
  private async sessionFile(params: unknown, meta?: RpcMeta): Promise<null> {
    this.alive()
    const { pluginId, tabId, path, via } = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(pluginId, 'sessions.openFile')
    this.ownTab(tabId, 'sessions.openFile')
    if (typeof path !== 'string' || path === '') throw new Error('sessions.openFile: path must be a non-empty string')
    // Before the budget: a malformed chain is refused whole and spends nothing.
    const requestedBy = this.requesterChain(plugin.id, via, 'sessions.openFile')
    if (!this.deps.openSessionFile) throw new Error('sessions.openFile: opening files is not available')
    if (!this.sessionFiles.take(plugin.id)) {
      throw new Error(
        `sessions.openFile: more than ${MAX_SESSION_FILES_PER_WINDOW} files in ${SESSION_FILE_WINDOW_MS / 1000} s`
      )
    }
    let opened: boolean
    try {
      // The view the plugin acted for goes to the plugin that opens the file (a browser's click opens there).
      // `requestedBy`: this plugin and the chain it called in, so a hidden plugin cannot have a tab's file shown to
      // guests through a taker they see (the taker attributes them all, D-4).
      const caller = { windowId: this.scope.windowId, projectId: this.scope.projectId }
      opened = await this.deps.openSessionFile(caller, tabId, path, this.originOf(meta), requestedBy)
    } catch (err) {
      this.sessionFiles.refund(plugin.id)
      throw withMethod('sessions.openFile', err)
    }
    if (!opened) {
      this.sessionFiles.refund(plugin.id)
      throw new Error('sessions.openFile: not a file of that tab')
    }
    return null
  }

  /**
   * ctx.sessions.rename: a tab of this project only (another project's id reads like an unknown one).
   * The rule for the name is shared/session-name.ts; a refusal spends nothing, so a plugin that
   * validates late does not lock itself out.
   */
  private rename(params: unknown): null {
    this.alive()
    const { pluginId, tabId, name } = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(pluginId, 'sessions.rename')
    this.ownTab(tabId, 'sessions.rename')
    const checked = checkSessionName(name)
    if (!checked.ok) throw new Error(`sessions.rename: ${checked.reason}`)
    if (!this.deps.renameTab) throw new Error('sessions.rename: renaming tabs is not available')
    if (!this.renames.take(plugin.id)) {
      throw new Error(`sessions.rename: more than ${MAX_RENAMES_PER_WINDOW} renames in ${RENAME_WINDOW_MS / 1000} s`)
    }
    try {
      this.deps.renameTab(this.scope.projectId, tabId, checked.value)
    } catch (err) {
      this.renames.refund(plugin.id)
      throw withMethod('sessions.rename', err)
    }
    return null
  }

  /**
   * The tab id of a Claude tab of this project, or the one refusal every sessions method gives: another
   * project's id (a guessed or leaked one) reads exactly like a tab that does not exist.
   */
  /**
   * ctx.tabToggles.setBusy: the marker of one of the plugin's own toggles pulses in a tab of THIS project, only while the
   * person has that toggle on there (false: ignored, never an error, so a plugin racing the person's switch-off does
   * not throw). The pulse is display only; nothing is delivered by it.
   */
  private setToggleBusy(params: unknown): boolean {
    this.alive()
    const { pluginId, tabId, toggleId, busy } = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(pluginId, 'tabToggles.setBusy')
    const decl = this.declaredToggle(plugin, toggleId, 'tabToggles.setBusy')
    if (typeof busy !== 'boolean') throw new Error('tabToggles.setBusy: busy must be true or false')
    this.ownTab(tabId, 'tabToggles.setBusy')
    // Server mode: no desktop page draws a marker and no switch can be turned on there, so nothing is kept.
    if (this.deps.server === true) return false
    const key = tabToggleKey(plugin.id, decl.id)
    const pair = `${tabId} ${key}`
    if (busy) {
      if (!this.toggleOnIn(tabId, key, decl.replies)) return false
      if (this.busy.has(pair)) return true
      this.busy.set(pair, { tabId, key })
    } else if (!this.busy.delete(pair)) {
      return false
    }
    this.togglesChanged()
    return true
  }

  /**
   * ctx.tabToggles.setUnavailable: one of the plugin's toggles cannot work yet in this window (its voices are not
   * installed, say), with the reason the menu shows; null clears it. Switching on is refused while it is set
   * (toggle-handlers.ts); switching off never is. Kept for this process only.
   */
  private setToggleUnavailable(params: unknown): null {
    this.alive()
    const { pluginId, toggleId, reason } = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(pluginId, 'tabToggles.setUnavailable')
    const decl = this.declaredToggle(plugin, toggleId, 'tabToggles.setUnavailable')
    const checked = checkUnavailableReason(reason)
    if (!checked.ok) throw new Error(`tabToggles.setUnavailable: ${checked.reason}`)
    // Server mode: no menu shows the reason (a no-op, checked like everywhere else).
    if (this.deps.server === true) return null
    const key = tabToggleKey(plugin.id, decl.id)
    if ((this.unavailable.get(key) ?? null) === checked.value) return null
    if (checked.value === null) this.unavailable.delete(key)
    else this.unavailable.set(key, checked.value)
    this.togglesChanged()
    return null
  }

  /** A toggle the plugin's manifest declares, or a throw (an id it did not declare is never its own). */
  private declaredToggle(plugin: HostApiPlugin, toggleId: unknown, what: string): { id: string; replies: boolean } {
    const decl = typeof toggleId === 'string' ? plugin.tabToggles?.find((t) => t.id === toggleId) : undefined
    if (!decl) throw new Error(`${what}: ${plugin.id} declares no such tab toggle`)
    return decl
  }

  /** The person has `key` on in that tab, under the `replies` bit the manifest declares now (main's mirror). */
  private toggleOnIn(tabId: string, key: string, replies: boolean): boolean {
    return (this.deps.session(tabId)?.toggles ?? []).some((t) => t.key === key && t.replies === replies)
  }

  /**
   * What this process said about its toggles (host-manager.ts builds the window's catalogue from it): the reasons, and
   * the pulses still standing for a switch that is on. A pulse whose switch went off (or whose tab went) is dropped here,
   * not only hidden: every switch change rebuilds the catalogue through this read (index.ts, TabLifecycle.togglesChanged),
   * and kept, it would pulse again the moment the person switched the toggle back on, with no word from the plugin.
   */
  toggleState(): { unavailable: ReadonlyMap<string, string>; busy: Array<{ tabId: string; key: string }> } {
    const busy: Array<{ tabId: string; key: string }> = []
    for (const [id, pair] of [...this.busy]) {
      const replies = this.scope.plugins
        .find((p) => p.id === splitTabToggleKey(pair.key)?.pluginId)
        ?.tabToggles?.find((t) => t.id === splitTabToggleKey(pair.key)?.toggleId)?.replies
      if (replies !== undefined && this.toggleOnIn(pair.tabId, pair.key, replies)) busy.push({ ...pair })
      else this.busy.delete(id)
    }
    return { unavailable: new Map(this.unavailable), busy }
  }

  /** Drop the reasons and pulses of the keys `which` picks; the catalogue hears it when anything went. */
  private clearToggleState(which: (key: string) => boolean): void {
    let changed = false
    for (const key of [...this.unavailable.keys()]) {
      if (which(key)) changed = this.unavailable.delete(key) || changed
    }
    for (const [pair, entry] of [...this.busy]) {
      if (which(entry.key)) changed = this.busy.delete(pair) || changed
    }
    if (changed) this.togglesChanged()
  }

  private togglesChanged(): void {
    try {
      this.deps.togglesChanged?.(this.scope.projectId)
    } catch (err) {
      this.log(`plugin host ${this.scope.projectId}: the tab toggle catalogue failed: ${errorText(err)}`)
    }
  }

  /**
   * Each of this host's plugins' switches that are on in the tab, by plugin: the `sessions` event carries this as
   * `togglesByPlugin` and the host's SessionsHub hands each plugin its own only (one list is cloned to every plugin of
   * the host). A switch turned on under another `replies` than the manifest declares now is nobody's.
   */
  private togglesByPlugin(e: SessionEntry): Record<string, string[]> | undefined {
    // Server mode delivers nothing for a switch (no reply sink there), so no plugin is told one is on.
    if (e.toggles === undefined || this.deps.server === true) return undefined
    const out: Record<string, string[]> = {}
    for (const t of e.toggles) {
      const split = splitTabToggleKey(t.key)
      if (!split) continue
      const decl = this.scope.plugins.find((p) => p.id === split.pluginId)?.tabToggles?.find((d) => d.id === split.toggleId)
      if (decl === undefined || decl.replies !== t.replies) continue
      ;(out[split.pluginId] ??= []).push(split.toggleId)
    }
    return Object.keys(out).length > 0 ? out : undefined
  }

  private ownTab(tabId: unknown, what: string): asserts tabId is string {
    if (typeof tabId !== 'string' || this.deps.session(tabId)?.projectId !== this.scope.projectId) {
      throw new Error(`${what}: unknown tab`)
    }
  }

  /** This project's tabs as plugins see them, the shown one marked (ctx.sessions.list and the event). */
  private sessionInfos(forPlugin?: string): SessionInfo[] {
    const active = this.deps.activeTab?.(this.scope.projectId)
    return this.deps.listSessions(this.scope.projectId).map((e) => {
      const info = sessionInfoOf(e, e.tabId === active) as SessionInfo & { toggles?: string[]; togglesByPlugin?: Record<string, string[]> }
      const byPlugin = this.togglesByPlugin(e)
      // A list call names its plugin: only that plugin's own ids. The event goes to every plugin of the host: the
      // host splits it (SessionsHub), so no plugin's listener sees another's switches.
      if (forPlugin !== undefined) {
        const own = byPlugin?.[forPlugin]
        if (own !== undefined) info.toggles = own
      } else if (byPlugin !== undefined) {
        info.togglesByPlugin = byPlugin
      }
      return info
    })
  }

  private send(params: unknown): SendResult {
    this.alive()
    const { pluginId, tabId, text } = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(pluginId, 'sessions.send')
    // Another project's tab (a guessed or leaked id) reads exactly like a tab that does not exist.
    this.ownTab(tabId, 'sessions.send')
    // Validated before the budget is spent: a refused text (a "/" command) costs nothing.
    const clean = prepareText(text)
    if (!this.sends.take(plugin.id)) {
      throw new Error(`sessions.send: ${capHit(this.sends.limit(plugin.id), 'texts', 'sendsPerMinute')}`)
    }
    // The gate is the only way in: typed now only while the tab waits for input, else queued.
    // It throws before queueing anything (an ended session, a full queue, a tab the person took
    // over: "the person is typing in this tab"): no text, no cost. Every text from here is a
    // plugin's, whatever the plugin says it is: the origin is main's to state, never the host's.
    let result: { id: string; delivered: boolean }
    try {
      result = this.deps.send(tabId, clean, 'plugin')
    } catch (err) {
      this.sends.refund(plugin.id)
      throw err
    }
    return result.delivered ? { delivered: true } : { queued: true, itemId: result.id }
  }

  private async open(params: unknown, meta?: RpcMeta): Promise<OpenResult> {
    this.alive()
    const { pluginId, ...options } = (params ?? {}) as Record<string, unknown>
    return this.openClaude('sessions.open', this.plugin(pluginId, 'sessions.open'), options, meta)
  }

  /**
   * A new Claude tab in this project (ctx.sessions.open, and ctx.rooms.open with `what` 'rooms.open'): every check
   * before the shared open budget is spent, then the spawn in the host's own window.
   */
  private async openClaude(what: string, plugin: HostApiPlugin, options: Record<string, unknown>, meta?: RpcMeta): Promise<OpenResult> {
    const { cwd, prompt, focus, model, effort, env, beside, side, into, groupName } = options
    if (cwd !== undefined && typeof cwd !== 'string') throw new Error(`${what}: cwd must be a string`)
    if (focus !== undefined && typeof focus !== 'boolean') throw new Error(`${what}: focus must be a boolean`)
    // Closed lists (shared/session-options.ts), checked before the budget is spent; the values end up
    // as `--model` / `--effort` argv elements, so nothing outside the lists gets that far.
    const checked = checkSessionOptions({ model, effort })
    if (!checked.ok) throw new Error(`${what}: ${checked.reason}`)
    // The tab's extra environment: a closed allowlist of names and values (SESSION_ENV), all or nothing,
    // before the budget is spent. Untrusted like every option here: a Claude tab can be talked into
    // running a plugin command that opens tabs, and a free env would let it point the new session at
    // another API or proxy, or run code through PATH / NODE_OPTIONS / LD_PRELOAD.
    const checkedEnv = checkSessionEnv(env)
    if (!checkedEnv.ok) throw new Error(`${what}: ${checkedEnv.reason}`)
    const envNames = checkedEnv.env === undefined ? undefined : Object.keys(checkedEnv.env)
    // Checked here too, before the budget is spent, so a bad cwd costs nothing; the tab manager
    // checks it again (same rule) when it spawns.
    try {
      resolveCwd(this.scope.projectDir, cwd || undefined)
    } catch (err) {
      throw new Error(`${what}: ${errorText(err)}`, { cause: err })
    }
    // The prompt is an argv element, never typed, so no paste framing is at stake; it gets the
    // gate's rules anyway: control bytes out, a size cap, and no leading "/", "!", "#" or "&" (Claude
    // would act on it as a slash command, bash-mode line, memory or background prompt, like typed
    // input). Empty means none.
    let text: string | undefined
    if (prompt !== undefined && prompt !== '') {
      try {
        text = prepareText(prompt)
      } catch (err) {
        throw new Error(`${what}: prompt: ${errorText(err)}`, { cause: err })
      }
    }
    const place = this.placement(what, plugin, { beside, side, into, groupName }, meta)
    // One budget for every open of the plugin (sessions.open, openShell, openCommand, rooms.open).
    if (!this.opens.take(plugin.id)) {
      throw new Error(`${what}: ${capHit(this.opens.limit(plugin.id), 'tabs', 'opensPerMinute')}`)
    }
    const tab = await this.deps.openTab(
      this.scope.projectId,
      {
        ...(cwd !== undefined && cwd !== '' ? { cwd } : {}),
        ...(text !== undefined ? { prompt: text } : {}),
        ...(checked.model ? { model: checked.model } : {}),
        ...(checked.effort ? { effort: checked.effort } : {}),
        // A plain copy: the checked object has a null prototype, and an empty one means none.
        ...(envNames !== undefined && envNames.length > 0 ? { env: { ...checkedEnv.env } } : {})
      },
      this.scope.windowId,
      // Only the host's own window, the one the tab opens in, is ever told to select it: a plugin
      // can move the selection there (as its Discuss click means to), never in another project.
      focus === true,
      place,
      ...this.focusView(focus, meta)
    )
    // `env` in the answer only when one was given and applied: a plugin cannot read the app's version,
    // and an older app ignores `env` and answers without it, so this is how the plugin tells the two apart.
    const out = opened(tab, place)
    return envNames === undefined ? out : { ...out, env: envNames }
  }

  /**
   * ctx.sessions.openShell: a plain shell tab, the same kind the person gets from "+" > shell (the
   * files tree's "Open terminal here"). Only `cwd` and `focus` are read: a `command`, `argv` or `env`
   * riding along is never looked at, so the shell starts as the person's own and nothing is typed
   * into it. The cwd rule is sessions.open's (resolveCwd: real paths on both sides, so a link out of
   * the project is refused too), and so is the budget: the same RateWindow, so a plugin cannot open
   * five Claude tabs and five shells a minute.
   */
  private async openShell(params: unknown, meta?: RpcMeta): Promise<OpenResult> {
    this.alive()
    const { pluginId, cwd, focus, beside, side, into, groupName } = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(pluginId, 'sessions.openShell')
    if (cwd !== undefined && typeof cwd !== 'string') throw new Error('sessions.openShell: cwd must be a string')
    if (focus !== undefined && typeof focus !== 'boolean') throw new Error('sessions.openShell: focus must be a boolean')
    if (!this.deps.openShellTab) throw new Error('sessions.openShell: shell tabs are not available')
    // Before the budget is spent, as for open; the tab manager checks it again when it spawns.
    try {
      resolveCwd(this.scope.projectDir, cwd || undefined)
    } catch (err) {
      throw new Error(`sessions.openShell: ${errorText(err)}`, { cause: err })
    }
    const place = this.placement('sessions.openShell', plugin, { beside, side, into, groupName }, meta)
    if (!this.opens.take(plugin.id)) {
      throw new Error(`sessions.openShell: ${capHit(this.opens.limit(plugin.id), 'tabs', 'opensPerMinute')}`)
    }
    const tab = await this.deps.openShellTab(
      this.scope.projectId,
      cwd !== undefined && cwd !== '' ? { cwd } : {},
      // The host's own window, never one the plugin names; only that window is told to select it.
      this.scope.windowId,
      focus === true,
      place,
      ...this.focusView(focus, meta)
    )
    return opened(tab, place)
  }

  /**
   * A plugin open's `beside` / `side` (split groups, design §1 "Plugin API", D6, D7), checked before
   * the open budget is spent: the anchor must be a terminal tab of the host's own window by main's
   * table, and an unknown id and another window's give the same error. Only the shape is settled
   * here; whether the new tab is placed (anchor gone meanwhile, group at the plugin's `panesPerGroup`
   * limit, a pane too small) is TabGroups' call when the tab exists, and a refusal there opens a plain
   * tab (`placed: false`). `pluginId` is the host's own plugin, so main reads that plugin's limit.
   */
  /**
   * The origin view an open's `focus` selects in (03f, design-guests §7): a guest's click selects the new tab in
   * that guest's view only. Passed only with `focus`, as a trailing argument main reads (announcePluginTab).
   */
  private focusView(focus: unknown, meta: RpcMeta | undefined): [] | [ViewId] {
    const view = focus === true ? this.originOf(meta) : undefined
    return view === undefined ? [] : [view]
  }

  private placement(
    method: string,
    plugin: HostApiPlugin,
    asked: { beside: unknown; side: unknown; into: unknown; groupName: unknown },
    meta: RpcMeta | undefined
  ): PluginPlacement | undefined {
    const { beside, side, into, groupName } = asked
    if (into !== undefined) {
      // A tab is in a tab group or in a split, never both: `into` goes alone. The anchor is checked as `beside`'s,
      // before the budget; whether the tab joins (the anchor closed meanwhile, is in a split, the group is full) is
      // TabGroups' call once it exists, and a refusal there opens a plain tab (`placed: false`).
      if (beside !== undefined || side !== undefined) throw new Error(`${method}: into cannot go with beside or side`)
      if (typeof into !== 'string' || into.length === 0 || into.length > 128) throw new Error(`${method}: into must be a tab id`)
      if (!this.deps.hasTab) throw new Error(`${method}: into is not available`)
      // The group name rule is the tab name rule (shared/tab-groups.ts checkGroupName is checkSessionName), checked
      // here before the budget; TabGroups uses it only when this open makes the group, never renaming one that exists.
      let name: string | undefined
      if (groupName !== undefined) {
        if (typeof groupName !== 'string') throw new Error(`${method}: groupName must be a string`)
        const checked = checkSessionName(groupName)
        if (!checked.ok || checked.value === null) throw new Error(`${method}: groupName: ${checked.ok ? 'name must not be empty' : checked.reason}`)
        name = checked.value
      }
      if (!this.deps.hasTab(this.scope.projectId, into)) throw new Error(`${method}: into: no such tab in this window`)
      return { into, pluginId: plugin.id, ...(name !== undefined ? { groupName: name } : {}) }
    }
    if (groupName !== undefined) throw new Error(`${method}: groupName needs into`)
    if (beside === undefined) {
      if (side !== undefined) throw new Error(`${method}: side needs beside`)
      return undefined
    }
    if (typeof beside !== 'string' || beside.length === 0 || beside.length > 128) throw new Error(`${method}: beside must be a tab id`)
    if (side !== undefined && side !== 'right' && side !== 'down') throw new Error(`${method}: side must be 'right' or 'down'`)
    if (!this.deps.hasTab) throw new Error(`${method}: beside is not available`)
    if (!this.deps.hasTab(this.scope.projectId, beside)) throw new Error(`${method}: beside: no such tab in this window`)
    const view = this.originOf(meta)
    return { beside, side: side ?? 'right', pluginId: plugin.id, ...(view === undefined ? {} : { view }) }
  }

  /**
   * ctx.tabs.openPage (design-editor.md §1): a page tab of one of the plugin's OWN declared types, in
   * the host's own project and window. The plugin is the host's (never one the request names
   * unchecked), the type its manifest's; params, title and icon are checked here (checkPageTabSpec)
   * before the budget is spent, and again by the tab manager. A refusal there (the per-plugin cap)
   * gives the token back: it opened nothing.
   */
  private async openPage(params: unknown, meta?: RpcMeta): Promise<{ tabId: string }> {
    this.alive()
    const { pluginId, type, params: tabParams, title, icon, focus } = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(pluginId, 'tabs.openPage')
    const pageType = this.declaredPageTab(plugin, type, 'tabs.openPage')
    if (focus !== undefined && typeof focus !== 'boolean') throw new Error('tabs.openPage: focus must be a boolean')
    if (!this.deps.openPageTab) throw new Error('tabs.openPage: page tabs are not available')
    let spec: PageTabSpec
    try {
      spec = checkPageTabSpec(
        { plugin: plugin.id, type: pageType, title, ...(tabParams !== undefined ? { params: tabParams } : {}), ...(icon !== undefined ? { icon } : {}) },
        (v) => v === plugin.id
      )
    } catch (err) {
      throw withMethod('tabs.openPage', err)
    }
    if (!this.pageTabOpens.take(plugin.id)) {
      throw new Error(`tabs.openPage: more than ${MAX_PAGE_TAB_OPENS_PER_WINDOW} tabs in ${PAGE_TAB_OPEN_WINDOW_MS / 1000} s`)
    }
    try {
      // The host's own window, never one the plugin names; only that window is told to select it.
      // `focus` selects it where the plugin acted (originOf): a guest's click never moves the owner's selection (03e).
      const view = this.originOf(meta)
      const tab = await (view === undefined
        ? this.deps.openPageTab(this.scope.projectId, spec, this.scope.windowId, focus === true)
        : this.deps.openPageTab(this.scope.projectId, spec, this.scope.windowId, focus === true, view))
      return { tabId: tab.id }
    } catch (err) {
      this.pageTabOpens.refund(plugin.id)
      throw withMethod('tabs.openPage', err)
    }
  }

  /** ctx.tabs.list: the plugin's own page tabs of one of its declared types in this project, in tab order. */
  private listPageTabs(params: unknown): PageTabInfo[] {
    this.alive()
    const { pluginId, type } = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(pluginId, 'tabs.list')
    const pageType = this.declaredPageTab(plugin, type, 'tabs.list')
    if (!this.deps.listTabs) throw new Error('tabs.list: page tabs are not available')
    return this.deps.listTabs(this.scope.projectId).flatMap((t) => {
      const page = t.kind === 'page' ? t.page : undefined
      if (!page || page.plugin !== plugin.id || page.type !== pageType) return []
      // Field by field: nothing else of the tab (flag, dirty, other views) goes to the plugin.
      const out: { id: string; type: string; params: PageTabInfo['params']; title: string; icon?: string } = {
        id: t.id,
        type: page.type,
        params: page.params === undefined ? undefined : structuredClone(page.params),
        title: page.title
      }
      if (page.icon !== undefined) out.icon = page.icon
      return [out]
    })
  }

  /**
   * A page tab's setTitle: only a page tab of THIS project that is the plugin's own (any type it
   * declares). The id is the plugin's text, only looked up. Checked before the budget is spent.
   */
  private setPageTabTitle(params: unknown): null {
    const { title, icon } = (params ?? {}) as Record<string, unknown>
    const { plugin, tabId } = this.ownPageTab(params, 'tabs.setTitle')
    if (!this.deps.setPageTabTitle) throw new Error('tabs.setTitle: page tabs are not available')
    if (pageTabTitleOf(title) === undefined) throw new Error('tabs.setTitle: title must be plain text')
    if (icon !== undefined && pageTabIconOf(icon) === undefined) throw new Error('tabs.setTitle: icon must be a glyph name')
    if (!this.pageTabTitles.take(plugin.id)) {
      throw new Error(`tabs.setTitle: more than ${MAX_PAGE_TAB_TITLES_PER_WINDOW} in ${PAGE_TAB_TITLE_WINDOW_MS / 1000} s`)
    }
    this.deps.setPageTabTitle(this.scope.projectId, tabId, title as string, icon as string | undefined)
    return null
  }

  /**
   * ctx.tabs.focus: select a page tab of THIS project that is the plugin's own (an editor asked to
   * open a file that already has a tab). The id is only looked up. A selection moves the person's
   * view, as an `openPage` with `focus` does, so it spends the same budget (a loop cannot keep
   * yanking the tab bar); checked before the budget is spent.
   */
  private focusPageTab(params: unknown, meta?: RpcMeta): null {
    const { plugin, tabId } = this.ownPageTab(params, 'tabs.focus')
    if (!this.deps.focusPageTab) throw new Error('tabs.focus: page tabs are not available')
    if (!this.pageTabOpens.take(plugin.id)) {
      throw new Error(`tabs.focus: more than ${MAX_PAGE_TAB_OPENS_PER_WINDOW} opens in ${PAGE_TAB_OPEN_WINDOW_MS / 1000} s`)
    }
    // The host's own window, never one the plugin names; the view it acted for, if any (a guest's: that view only).
    const view = this.originOf(meta)
    if (view === undefined) this.deps.focusPageTab(this.scope.projectId, tabId, this.scope.windowId)
    else this.deps.focusPageTab(this.scope.projectId, tabId, this.scope.windowId, view)
    return null
  }

  /**
   * ctx.tabs.markUnseen: the unseen dot again on a page tab of THIS project that is the plugin's own
   * (the editor's `ccc edit` on a file that already has a tab: pointed at, never selected, so the
   * person sees something changed without losing the terminal they type in). A dot draws the eye as
   * an open does, so it spends openPage's budget; checked before the budget is spent. `marked: false`
   * when the project shows the tab now or it has the dot already.
   */
  private markPageTabUnseen(params: unknown): { marked: boolean } {
    const { plugin, tabId } = this.ownPageTab(params, 'tabs.markUnseen')
    if (!this.deps.markPageTabUnseen) throw new Error('tabs.markUnseen: page tabs are not available')
    if (!this.pageTabOpens.take(plugin.id)) {
      throw new Error(`tabs.markUnseen: more than ${MAX_PAGE_TAB_OPENS_PER_WINDOW} opens in ${PAGE_TAB_OPEN_WINDOW_MS / 1000} s`)
    }
    return { marked: this.deps.markPageTabUnseen(this.scope.projectId, tabId) }
  }

  /**
   * ctx.tabs.close: close a page tab of THIS project that is the plugin's own (the editor's "Close" on
   * a file deleted on disk) exactly as ctx.sessions.close closes a Claude tab: the person's own close
   * path, so a tab holding unsaved changes in a view asks there first (core's close dialog) and the
   * answer can be `closed: false`. No bypass of that dialog: a plugin is not the person, and a dirty
   * buffer in another view is not the plugin's to drop. The same budget as ctx.sessions.close.
   */
  private async closePageTab(params: unknown): Promise<{ closed: boolean }> {
    const { plugin, tabId } = this.ownPageTab(params, 'tabs.close')
    if (!this.deps.closeTab) throw new Error('tabs.close: page tabs are not available')
    if (!this.closes.take(plugin.id)) {
      throw new Error(`tabs.close: more than ${MAX_CLOSES_PER_WINDOW} closes in ${CLOSE_WINDOW_MS / 1000} s`)
    }
    let closed: boolean
    try {
      closed = await this.deps.closeTab(this.scope.windowId, this.scope.projectId, tabId)
    } catch (err) {
      throw withMethod('tabs.close', err)
    }
    return { closed }
  }

  /**
   * The checks every call on one existing page tab starts with: the host is alive, the plugin is the
   * host's own, `tabId` is a string naming a page tab of THIS project that is the plugin's own (the id
   * is the plugin's text, only looked up). Throws naming `what`; nothing is spent before it returns.
   */
  private ownPageTab(params: unknown, what: string): { plugin: HostApiPlugin; tabId: string } {
    this.alive()
    const { pluginId, tabId } = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(pluginId, what)
    if (typeof tabId !== 'string') throw new Error(`${what}: tabId must be a string`)
    if (!this.deps.listTabs) throw new Error(`${what}: page tabs are not available`)
    const tab = this.deps.listTabs(this.scope.projectId).find((t) => t.id === tabId)
    if (tab?.kind !== 'page' || tab.page?.plugin !== plugin.id) throw new Error(`${what}: no such page tab of this plugin`)
    return { plugin, tabId }
  }

  /** `type` when it is one of the plugin's own `contributes.tabs` types, else a throw naming `what`. */
  private declaredPageTab(plugin: HostApiPlugin, type: unknown, what: string): string {
    if (typeof type !== 'string' || !(plugin.pageTabs ?? []).includes(type)) {
      throw new Error(`${what}: not a page tab type of this plugin`)
    }
    return type
  }

  /**
   * ctx.sessions.openCommand: a command tab running the plugin's `argv` as is, with no shell (design.md
   * §3 "Custom commands": a plugin already runs anything through ctx.exec and terminal overlays, and a
   * command the person wrote in a plugin's settings is their choice; the safeguard is that the tab
   * says which plugin opened it). Only argv, cwd, title and focus are read; an `env` or `command`
   * riding along is never looked at. Every check runs before the budget is spent, so a refusal costs
   * nothing; the budget is sessions.open's RateWindow, shared with openShell. The project and window
   * are the host's, and `openedBy` is the plugin this host runs, never anything the request says.
   */
  private async openCommand(params: unknown, meta?: RpcMeta): Promise<OpenResult> {
    this.alive()
    const { pluginId, argv, cwd, title, focus, beside, side, into, groupName } = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(pluginId, 'sessions.openCommand')
    const checked = checkCommandArgv(argv)
    if (!checked.ok) throw new Error(`sessions.openCommand: ${checked.reason}`)
    if (cwd !== undefined && typeof cwd !== 'string') throw new Error('sessions.openCommand: cwd must be a string')
    if (focus !== undefined && typeof focus !== 'boolean') throw new Error('sessions.openCommand: focus must be a boolean')
    let label: string
    if (title === undefined) {
      label = defaultCommandTitle(checked.value[0]!)
    } else {
      const t = checkTabCommandLabel(title)
      if (!t.ok) throw new Error(`sessions.openCommand: title must be 1-${TAB_COMMAND_LABEL_MAX} characters on one line`)
      label = t.value
    }
    if (!this.deps.openCommandTab) throw new Error('sessions.openCommand: command tabs are not available')
    // Before the budget is spent, as for open; the tab manager checks it again when it spawns.
    try {
      resolveCwd(this.scope.projectDir, cwd || undefined)
    } catch (err) {
      throw new Error(`sessions.openCommand: ${errorText(err)}`, { cause: err })
    }
    const place = this.placement('sessions.openCommand', plugin, { beside, side, into, groupName }, meta)
    if (!this.opens.take(plugin.id)) {
      throw new Error(`sessions.openCommand: ${capHit(this.opens.limit(plugin.id), 'tabs', 'opensPerMinute')}`)
    }
    const tab = await this.deps.openCommandTab(
      this.scope.projectId,
      { argv: checked.value, ...(cwd !== undefined && cwd !== '' ? { cwd } : {}), title: label, openedBy: plugin.id },
      // The host's own window, never one the plugin names; only that window is told to select it.
      this.scope.windowId,
      focus === true,
      place,
      ...this.focusView(focus, meta)
    )
    return opened(tab, place)
  }

  private badge(params: unknown): null {
    this.alive()
    const { pluginId, panelId, value } = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(pluginId, 'badge')
    // Only the plugin's own declared panels: a panel id of another plugin, or a core panel, is
    // not in this list whatever the request says.
    if (typeof panelId !== 'string' || !plugin.panels.includes(panelId)) {
      throw new Error(`badge: ${plugin.id} declares no panel "${String(panelId)}"`)
    }
    const badge = badgeOf(value)
    const key = `${plugin.id}/${panelId}`
    if (!this.deps.setBadge(this.scope.projectId, key, badge)) throw new Error(`badge: no panel ${key} in this window`)
    if (badge) this.badged.add(key)
    else this.badged.delete(key)
    return null
  }

  /**
   * ctx.panels.header: the title bar of one of the plugin's own declared panels (either kind), in
   * this host's project. The host checked the header already (ui.ts); it is checked again here
   * with the same rule (shared/panel-header.ts), because a host is not trusted to have used ctx.
   * No budget: an unchanged header publishes nothing (LayoutService.setHeader), and a changed one
   * is one small layout push, like a badge.
   */
  private panelHeader(params: unknown): null {
    this.alive()
    const { pluginId, panelId, header } = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(pluginId, 'panels.header')
    // Only the plugin's own declared panels, as for badge: never another plugin's or a core panel.
    if (typeof panelId !== 'string' || !plugin.panels.includes(panelId)) {
      throw new Error(`panels.header: ${plugin.id} declares no panel "${String(panelId)}"`)
    }
    if (!this.deps.setPanelHeader) throw new Error('panels.header: panel headers are not available')
    let clean: CleanPanelHeader | null
    try {
      clean = parsePanelHeader(header)
    } catch (err) {
      // The message already names panels.header and the limit; an Error like every refusal here.
      throw new Error(errorText(err), { cause: err })
    }
    const key = `${plugin.id}/${panelId}`
    const info = clean ? headerInfoOf(plugin.id, clean) : null
    if (!this.deps.setPanelHeader(this.scope.projectId, key, info)) throw new Error(`panels.header: no panel ${key} in this window`)
    if (clean) this.headers.set(key, clean)
    else this.headers.delete(key)
    return null
  }

  /**
   * ctx.panels.slots: placements in the column of one of the plugin's own declared panels, in this
   * host's project (design-next §2 "Main enforces"). The host checked them already (ui.ts); checked
   * again here with the same rule (shared/slots.ts parseSlotPlacements: the cap of 4, the height
   * clamp, `params` plain JSON of at most 4 KiB), and each type against the panel's manifest
   * `slots`, which never lists an app slot type (validate.ts) but is refused here by name all the
   * same: the top bar is the app's. Who draws each placement is the layout service's question,
   * asked at every view, so a pick made later needs no new call. The
   * same placements again publish nothing. A changed `params` is a new frame identity, though
   * (the provider's frame remounts), so the call has a per-plugin budget like panels.show.
   */
  private panelSlots(params: unknown): null {
    this.alive()
    const { pluginId, panelId, placements } = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(pluginId, 'panels.slots')
    // Only the plugin's own declared panels, as for headers: never another plugin's or a core panel.
    if (typeof panelId !== 'string' || !plugin.panels.includes(panelId)) {
      throw new Error(`panels.slots: ${plugin.id} declares no panel "${String(panelId)}"`)
    }
    if (!this.deps.setPanelSlots) throw new Error('panels.slots: slots are not available')
    const clean = parseSlotPlacements(placements)
    if (!this.panelSlotCalls.take(plugin.id)) {
      throw new Error(`panels.slots: more than ${MAX_PANEL_SLOTS_PER_WINDOW} calls in ${PANEL_SLOTS_WINDOW_MS / 1000} s`)
    }
    const declared = Object.hasOwn(plugin.panelSlots ?? {}, panelId) ? (plugin.panelSlots?.[panelId] ?? []) : []
    for (const p of clean ?? []) {
      if (isAppSlotType(p.type)) throw new Error(`panels.slots: "${p.type}" is placed by the app, not by a panel`)
      if (!declared.includes(p.type)) throw new Error(`panels.slots: panel ${panelId} of ${plugin.id} does not list slot "${p.type}" in its manifest`)
    }
    const key = `${plugin.id}/${panelId}`
    if (!this.deps.setPanelSlots(this.scope.projectId, key, clean)) throw new Error(`panels.slots: no panel ${key} in this window`)
    if (clean && clean.length > 0) this.slotted.add(key)
    else this.slotted.delete(key)
    return null
  }

  /** ctx.slots.available: whether a provider would draw a slot of `type` here now (the pick, and it runs). */
  private slotAvailable(params: unknown): boolean {
    this.alive()
    const { pluginId, type } = (params ?? {}) as Record<string, unknown>
    this.plugin(pluginId, 'slots.available')
    if (typeof type !== 'string' || !SLOT_TYPE_PATTERN.test(type)) throw new Error('slots.available: type is not a slot type')
    return this.deps.slotAvailable?.(this.scope.projectId, type) ?? false
  }

  /**
   * ctx.panels.show: one of the plugin's own declared panels, html or webview, in this host's
   * project (the layout is the project's; its window draws it). Budgeted like the other publishing calls
   * (a loop would fight the user's hide); showing a panel already shown changes nothing and
   * publishes nothing (LayoutService.show).
   */
  private showPanel(params: unknown, meta?: RpcMeta): null {
    this.alive()
    const { pluginId, panelId } = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(pluginId, 'panels.show')
    if (typeof panelId !== 'string' || !plugin.panels.includes(panelId)) {
      throw new Error(`panels.show: ${plugin.id} declares no panel "${String(panelId)}"`)
    }
    if (!this.deps.showPanel) throw new Error('panels.show: panels are not available')
    if (!this.panelShows.take(plugin.id)) {
      throw new Error(`panels.show: more than ${MAX_PANEL_SHOWS_PER_WINDOW} calls in ${PANEL_SHOW_WINDOW_MS / 1000} s`)
    }
    const key = `${plugin.id}/${panelId}`
    const view = this.originOf(meta)
    const shown = view === undefined ? this.deps.showPanel(this.scope.projectId, key) : this.deps.showPanel(this.scope.projectId, key, view)
    if (!shown) throw new Error(`panels.show: no panel ${key} in this window`)
    return null
  }

  /**
   * ctx.files.open: a file of THIS project, opened the way a Sessions panel click opens one (the
   * project's pick, else the built-in viewer). Any plugin of the host may call it; nothing in the
   * manifest is needed, since it shows the person a file of their own project and nothing more.
   * The shapes are checked before the budget is spent; a path refusal (open-file.ts) is not
   * refunded: each one costs fs lookups in main, and a loop of bad paths must stay bounded too.
   */
  private async filesOpen(params: unknown, meta?: RpcMeta): Promise<{ via: 'plugin' | 'builtin' }> {
    this.alive()
    const { pluginId, path, tabId, via: rawVia } = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(pluginId, 'files.open')
    if (typeof path !== 'string' || path === '') throw new Error('files.open: path must be a non-empty string')
    if (tabId !== undefined && typeof tabId !== 'string') throw new Error('files.open: tabId must be a string')
    // Before the budget: a malformed chain is refused whole and spends nothing.
    const requestedBy = this.requesterChain(plugin.id, rawVia, 'files.open')
    if (!this.deps.openFile) throw new Error('files.open: opening files is not available')
    if (!this.fileOpens.take(plugin.id)) {
      throw new Error(`files.open: more than ${MAX_FILE_OPENS_PER_WINDOW} files in ${FILE_OPEN_WINDOW_MS / 1000} s`)
    }
    let via: 'plugin' | 'builtin'
    try {
      // As for sessions.openFile: the taker's listeners run in the view the plugin acted for.
      // `requestedBy`: the chain the host sent, checked, then `plugin.id`, the plugin this request was checked for.
      via = await this.deps.openFile({ windowId: this.scope.windowId, projectId: this.scope.projectId }, path, tabId, this.originOf(meta), requestedBy)
    } catch (err) {
      throw withMethod('files.open', err)
    }
    return { via }
  }

  /**
   * ctx.openExternal: the system browser on a link of the plugin's. The host checked the shape;
   * main checks it all again (main is the authority, and a host is plain Node that can send
   * anything): http(s) only, no userinfo, MAX_PLUGIN_URL_LENGTH (checkWebUrl). Hosts get no
   * DISPLAY/DBUS env (host-manager.ts hostEnv), so `xdg-open` cannot do this from the host, and the
   * env stays narrow on purpose. A refused URL spends no budget (the check is cheap and opens
   * nothing); one handed to the OS does even when the OS then fails, since a tab may have opened.
   */
  private async openExternal(params: unknown, meta?: RpcMeta): Promise<null> {
    this.alive()
    const { pluginId, url, view } = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(pluginId, 'openExternal')
    const href = checkWebUrl(url, { method: 'openExternal', maxLength: MAX_PLUGIN_URL_LENGTH, noUserinfo: true })
    if (!this.deps.openExternal) throw new Error('openExternal: opening links is not available')
    // Before the budget: a refused view opens nothing, so it costs nothing.
    const named = view === undefined ? undefined : this.linkView(plugin.id, view)
    const viewId = named ?? this.originOf(meta)
    if (!this.externalOpens.take(this.externalOpenKey(plugin.id, viewId))) {
      throw new Error(
        `openExternal: more than ${MAX_EXTERNAL_OPENS_PER_WINDOW} links in ${EXTERNAL_OPEN_WINDOW_MS / 1000} s; try again in a moment`
      )
    }
    // This host's window and the view main knows the plugin acted for (originOf), never anything the
    // plugin sent: the adapter gives a browser view's click a clickable notice there (design-web.md
    // §6.1) and, in server mode, never opens the host's browser. Same budget either way.
    // A named view (linkView) replaces the hint: the adapter sends there alone or refuses (addressed).
    const target: OpenTarget =
      named === undefined ? { windowId: this.scope.windowId, viewId } : { windowId: this.scope.windowId, viewId: named, addressed: true }
    try {
      await this.deps.openExternal(href, target)
    } catch (err) {
      throw withMethod('openExternal', err)
    }
    return null
  }

  /**
   * Whose openExternal budget an open spends (review S-7): the owner's (the desktop page, an owner's browser view, no
   * view) is the plugin's; a guest's is its own per plugin and guest (all that guest's views), so a guest's clicks
   * never spend the owner's 3 per 10 s. A remote view that is no one's now (revoked, unknown, no lookup wired) gets one
   * per view: never the owner's by default.
   */
  private externalOpenKey(pluginId: string, viewId: ViewId | undefined): string {
    if (viewId === undefined || !isRemoteViewId(viewId)) return pluginId
    const access = this.deps.viewAccess?.(viewId)
    if (access?.kind === 'owner') return pluginId
    if (access?.kind === 'guest') return `${pluginId} guest ${access.id}`
    return `${pluginId} view ${viewId}`
  }

  /**
   * ctx.openExternal's `{ view }` (docs/design-overlay-views.md §3): the view the plugin names, an address, so
   * unlike originOf nothing degrades to "no view" (that would be the owner's system browser). Either `'desktop'`
   * (PLUGIN_DESKTOP_VIEW, the `from.view` of the desktop page): THIS host's window's own desktop page, never a
   * window the plugin names (the adapter opens it with the system opener; refused here in server mode, where
   * that page is the hidden one with no screen). Or a remote view id main minted, a live view of THIS host's
   * window, and someone the plugin may reach: the owner, or a guest of this project, live, to whom the plugin is
   * shown (read live, never cached). Anything else throws. Every refusal of a view id has one text (GONE): a
   * plugin hidden from guests must not tell a live guest's view from a gone one by stepping through `web:n`
   * ids (refusals cost no budget; Task 6 review). Plugins sharing a host can name each other's views (the
   * boundary is the project, the header says why); the visibility asked is the named plugin's.
   */
  private linkView(pluginId: string, raw: unknown): ViewId {
    const GONE = 'openExternal: that view is gone, or is not one of this window'
    if (raw === PLUGIN_DESKTOP_VIEW) {
      if (this.deps.server === true) throw new Error("openExternal: the server's own page has no screen; name a browser view")
      return desktopViewId(this.scope.windowId)
    }
    const view = viewIdOf(raw)
    if (view === undefined) throw new Error("openExternal: view must be a from.view ('desktop' or a browser view's id)")
    if (this.deps.viewWindow?.(view) !== this.scope.windowId) throw new Error(GONE)
    const access = this.deps.viewAccess?.(view)
    if (access?.kind === 'owner') return view
    if (access?.kind === 'guest' && access.projectId === this.scope.projectId && this.deps.guestPluginVisible?.(this.scope.projectId, pluginId) === true) {
      return view
    }
    // Revoked, another project's guest, a guest the plugin is hidden from, or no lookup wired: nobody (never the
    // owner by default), in the same words.
    throw new Error(GONE)
  }

  /**
   * The checked shape of a files.reveal / openWithSystem / trash request: the plugin (one of this
   * host's) and its path as given (system-files.ts checks the path itself), and main's handler.
   * The project is never read from the request: the host's own scope is the caller.
   */
  private systemFilesRequest(params: unknown, method: string): { pluginId: string; path: unknown; api: NonNullable<HostApiDeps['systemFiles']> } {
    this.alive()
    const { pluginId, path } = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(pluginId, method)
    if (typeof path !== 'string') throw new Error(`${method}: path must be a string`)
    const api = this.deps.systemFiles
    if (!api) throw new Error(`${method}: handing files to the system is not available`)
    return { pluginId: plugin.id, path, api }
  }

  /**
   * Refuses a request that came from a remote view (design-web.md §6.1): the file manager and the
   * default app open on the host's screen, which the person in a browser cannot see. Thrown before the
   * budget is spent. The view is the one main knows (originOf), never a payload field.
   *
   * In server mode (§9.9) refused by main's flag alone, whatever the origin: the origin view is a hint
   * that lapses after 10 s and is absent for a timer or a plugin command, so a check on it alone would
   * let such a call reach shell.showItemInFolder or shell.openPath on a server with no screen.
   */
  private desktopOnly(meta: RpcMeta | undefined, method: string, what: string): void {
    if (this.deps.server === true) throw new Error(`${method}: ${what} is not available in server mode (the server has no screen)`)
    if (this.originOf(meta) !== undefined) throw new Error(`${method}: ${what} happens on the host's screen; do it on the desktop`)
  }

  private get caller(): { windowId: number; projectId: string } {
    return { windowId: this.scope.windowId, projectId: this.scope.projectId }
  }

  /**
   * ctx.files.reveal: a project file or folder shown in the file manager. As for files.open, the
   * budget is spent before the path is resolved: a refused path costs fs lookups in main too.
   */
  private async filesReveal(params: unknown, meta?: RpcMeta): Promise<null> {
    const { pluginId, path, api } = this.systemFilesRequest(params, 'files.reveal')
    this.desktopOnly(meta, 'files.reveal', 'showing a file in the file manager')
    if (!this.reveals.take(pluginId)) {
      throw new Error(`files.reveal: more than ${MAX_REVEALS_PER_WINDOW} in ${SYSTEM_OPEN_WINDOW_MS / 1000} s; try again in a moment`)
    }
    try {
      await api.reveal(this.caller, path)
    } catch (err) {
      throw withMethod('files.reveal', err)
    }
    return null
  }

  /** ctx.files.openWithSystem: a project file with its default app; runnable files are refused there. */
  private async filesOpenWithSystem(params: unknown, meta?: RpcMeta): Promise<null> {
    const { pluginId, path, api } = this.systemFilesRequest(params, 'files.openWithSystem')
    this.desktopOnly(meta, 'files.openWithSystem', 'opening a file with its default app')
    if (!this.systemOpens.take(pluginId)) {
      throw new Error(
        `files.openWithSystem: more than ${MAX_SYSTEM_OPENS_PER_WINDOW} in ${SYSTEM_OPEN_WINDOW_MS / 1000} s; try again in a moment`
      )
    }
    try {
      await api.openWithSystem(this.caller, path)
    } catch (err) {
      throw withMethod('files.openWithSystem', err)
    }
    return null
  }

  /**
   * ctx.files.trash: the person confirms in this window, then the entry goes to the Trash. One
   * dialog at a time per host; the dialog closes when the host goes (`gone`). `{ trashed: false }`
   * is the person's no, which the host turns into its own rejection.
   */
  private async filesTrash(params: unknown): Promise<{ trashed: boolean }> {
    const { pluginId, path, api } = this.systemFilesRequest(params, 'files.trash')
    if (this.trashing) throw new Error('files.trash: a Move to Trash confirmation is already open in this window')
    if (!this.trashes.take(pluginId)) {
      throw new Error(`files.trash: more than ${MAX_TRASHES_PER_WINDOW} in ${TRASH_WINDOW_MS / 1000} s; try again in a moment`)
    }
    this.trashing = true
    try {
      return { trashed: await api.trash(this.caller, path, pluginId, this.gone.signal) }
    } catch (err) {
      throw withMethod('files.trash', err)
    } finally {
      this.trashing = false
    }
  }

  /**
   * ctx.files.download (design-download.md §2.1): a project file or folder to the browser view the
   * person clicked in. The view is the request's origin as main knows it (originOf: a live view of THIS
   * host's window, read before any await), never a payload field. It is a hint, not identity: a plugin
   * can name any live view of its window, so a download it starts without a click lands, unopened, in a
   * browser of the owner's own devices, at this budget (accepted in the design, §2.1). Refused:
   * - no origin at all (a timer, a plugin command, the 10 s lapse, a view of another window or one that
   *   is gone): "needs a click in a browser view". The desktop page's click carries no view either (the
   *   host carries remote ids only, shared/views.ts), so on the desktop with no browser view of the
   *   window attached the answer is the desktop's, "already on this computer" (design §3.4); with one
   *   attached, or in server mode (no desktop page anyone clicks), it is the click's.
   * - a path outside the project: Downloads takes a relative path only and resolves it inside
   *   (resolveProjectEntry), so the outside rule of `ccc download` is never reached from here.
   * The budget (10 a minute per plugin) is spent after the origin checks and before the path is
   * resolved: a refused path costs fs lookups and a folder count in main, so a loop of them stays bounded.
   */
  private async filesDownload(params: unknown, meta?: RpcMeta): Promise<null> {
    this.alive()
    const view = this.originOf(meta)
    const { pluginId, path, includeAll } = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(pluginId, 'files.download')
    if (typeof path !== 'string') throw new Error('files.download: path must be a string')
    if (includeAll !== undefined && typeof includeAll !== 'boolean') throw new Error('files.download: includeAll must be a boolean')
    const api = this.deps.downloads
    if (!api) throw new Error('files.download: downloads are not available')
    if (view === undefined) {
      const desktop = this.deps.server !== true && !api.hasBrowserView(this.scope.windowId)
      throw new Error(`files.download: ${desktop ? DOWNLOAD_DESKTOP_TEXT : DOWNLOAD_NO_ORIGIN_TEXT}`)
    }
    // originOf keeps only views main knows in this window; a desktop id never travels (viewIdOf), but
    // Downloads refuses one too, so both ends hold.
    if (!isRemoteViewId(view)) throw new Error(`files.download: ${DOWNLOAD_DESKTOP_TEXT}`)
    if (!this.downloadStarts.take(plugin.id)) {
      throw new Error(
        `files.download: more than ${DOWNLOAD_PLUGIN_MAX} in ${DOWNLOAD_PLUGIN_WINDOW_MS / 1000} s; try again in a moment`
      )
    }
    try {
      await api.start(this.caller, view, path, includeAll === true)
    } catch (err) {
      throw withMethod('files.download', err)
    }
    return null
  }

  /**
   * ctx.overlay.start, and with `part` ctx.overlay.part (design-parts.md §2): the plugin's own perView html overlay
   * drawn beside overlay `overlayId` of this window. The same link and channel either way, so every per-overlay rule
   * (copies, onConnect, hide, Discuss and Ask) works on the part's own id; a part carries no `via` (it never widens
   * who may see its parent) and the manager's attachPart decides whether it may attach.
   */
  private async overlay(params: unknown, meta?: RpcMeta, part = false): Promise<PluginOverlayResult> {
    this.alive()
    const what = part ? 'overlay.part' : 'overlay.open'
    // Read now, before any await: the view is checked against the window as it is at the request.
    const view = this.originOf(meta)
    const { pluginId, spec, handle, via: rawVia, overlayId: rawParent } = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(pluginId, what)
    let parentId: string | undefined
    if (part) {
      if (handle === undefined) throw new Error('overlay.part: needs a handle')
      if (typeof rawParent !== 'string' || rawParent === '' || rawParent.length > MAX_OVERLAY_ID_LENGTH) throw new Error('overlay.part: overlayId must be an overlay id')
      if (rawVia !== undefined) throw new Error('overlay.part: a part carries no via')
      if (plugin.overlaysPerView !== true) throw new Error('overlay.part: a part needs "overlays": { "perView": true } in plugin.json')
      if ((spec as { kind?: unknown } | null)?.kind !== 'html') throw new Error('overlay.part: a part is an html page')
      if (!this.deps.attachPart) throw new Error('overlay.part: parts are not available')
      parentId = rawParent
    }
    const via = new Set(this.overlaySources(rawVia, what))
    if (handle !== undefined && (typeof handle !== 'string' || !HANDLE_RE.test(handle))) {
      throw new Error('overlay: handle must be 1 to 64 letters, digits or dashes')
    }
    const linkKey = handle === undefined ? undefined : `${plugin.id}/${handle}`
    if (linkKey !== undefined && this.overlayLinks.has(linkKey)) throw new Error('overlay: that handle is already in use')
    const open = this.openOverlays.get(plugin.id) ?? 0
    if (open >= MAX_OPEN_OVERLAYS) throw new Error(`overlay: ${plugin.id} already has ${MAX_OPEN_OVERLAYS} overlays open`)
    // Taken before the first await, like the slot: this request came from the copy that is running
    // now, and a `plugin.disposed` for it arriving during the file check must still dismiss it.
    let copy = this.overlayCopies.get(plugin.id)
    if (!copy) {
      copy = new AbortController()
      this.overlayCopies.set(plugin.id, copy)
    }
    const peerGone = copy.signal
    // The slot is taken before the first await, so calls racing through the file read below
    // cannot get past the cap together.
    this.openOverlays.set(plugin.id, open + 1)
    // Registered before the first await too: the host sends its first posts right behind this
    // request, and they must find the handle (and wait in it) while the file is being checked.
    const perView = plugin.overlaysPerView === true
    let channel: OverlayChannel | undefined
    if (linkKey !== undefined) {
      const link: OverlayLink = { pending: new OverlayOutbox(), closing: false, perView, via, copies: new Map(), announceTimes: [] }
      this.overlayLinks.set(linkKey, link)
      const pid = plugin.id
      channel = {
        onCreated: (overlayId) => {
          link.overlayId = overlayId
          for (const text of link.pending.drain()) {
            try {
              this.deps.postOverlay?.(this.scope.windowId, overlayId, text)
            } catch (err) {
              this.log(`plugin ${pid}: a queued overlay post failed: ${errorText(err)}`)
            }
          }
          if (link.buttons) {
            try {
              this.deps.setOverlayButtons?.(this.scope.windowId, overlayId, link.buttons)
            } catch (err) {
              this.log(`plugin ${pid}: queued overlay buttons failed: ${errorText(err)}`)
            }
            link.buttons = undefined
          }
          if (link.discuss !== undefined) {
            this.deps.setOverlayDiscuss?.(this.scope.windowId, overlayId, link.discuss)
            link.discuss = undefined
          }
          if (link.discussPrimary !== undefined) {
            this.deps.setOverlayDiscussPrimary?.(this.scope.windowId, overlayId, link.discussPrimary)
            link.discussPrimary = undefined
          }
          if (link.announce !== undefined) {
            const { kind, refs } = link.announce
            link.announce = undefined
            this.applyAnnounce(link, pid, overlayId, kind, refs)
          }
          if (link.closing) this.deps.closeOverlay?.(this.scope.windowId, overlayId)
        },
        // A click on one of its own buttons: to this host, this plugin and this handle only.
        // `view`: the remote view whose toolbar was clicked (main's id): the handlers run in it.
        // `from`: who clicked, read now (a view that is gone or revoked clicks nothing).
        onButton: (buttonId, view) => {
          const from = this.overlayFrom(view)
          if (!from) return Promise.reject(new Error('overlay.buttonClick: the clicking view is gone'))
          return this.hostCall('overlay.buttonClick', { source: 'opener', pluginId: pid, handle, buttonId, ...remoteView(view), from })
        },
        // Discuss with Claude's context: to this host, this plugin and this handle only (the
        // manager bounds it to 5 s too and checks the answer's shape). `from`: whose Send it was.
        onDiscuss: (view) => {
          const from = this.overlayFrom(view)
          if (!from) return Promise.reject(new Error('the view that asked is gone'))
          return this.hostCall('overlay.discuss', { pluginId: pid, handle, ...remoteView(view), from }, DISCUSS_ASK_MS)
        },
        // Ask's document (shared/design.md §5): to this host, this plugin and this handle only, for the asking copy
        // (main's own record of it, never a page's word), bounded to ASK_CONTEXT_MS (the Ask service bounds it too).
        // `from`: who asked, read now (a view that is gone or revoked asks nothing).
        onAsk: (view, copy) => {
          const from = this.overlayFrom(view)
          if (!from) return Promise.reject(new Error('the view that asked is gone'))
          return this.hostCall('overlay.ask', { pluginId: pid, handle, ...remoteView(view), copy, from }, ASK_CONTEXT_MS)
        },
        // A dying host (revoked) gets nothing more; the overlay is dismissed when it is gone.
        // `view` (a remote view's page) only as main's own id: the host runs the listeners in it.
        // `copy`: the perView copy that posted (the manager checked it is that view's live one).
        onMessage: (message, view, copy) => {
          if (this.revoked) return
          const from = this.overlayFrom(view)
          if (!from) return
          this.emit('overlay.message', { pluginId: pid, handle, message, ...remoteView(view), ...(copy !== undefined ? { copy } : {}), from })
        },
        // perView: a view's copy is up (any view, the desktop's included: `from` says which). The plugin
        // answers with a post to that copy; one whose view is unknown or revoked is never announced, so
        // the plugin cannot address it and it never joins broadcasts.
        onConnect: (copy, view) => {
          if (this.revoked) return
          const from = this.overlayFrom(view)
          if (!from) return
          link.copies.set(copy, from)
          this.emit('overlay.connect', { pluginId: pid, handle, copy, ...remoteView(view), from })
        },
        // The `from` its connect carried: the view may already be out of the registry (viewGone).
        onDisconnect: (copy) => {
          const from = link.copies.get(copy)
          link.copies.delete(copy)
          if (this.revoked || !from) return
          this.emit('overlay.disconnect', { pluginId: pid, handle, copy, ...(from.view !== undefined ? { view: from.view } : {}), from })
        }
      }
    }
    try {
      // Built (and the html file checked) before the budget is spent, so a bad spec costs nothing.
      const managerSpec = await this.managerSpec(plugin, spec)
      this.alive()
      // The copy that asked was disposed during the file check (a reload): nothing to show it, and
      // no program started only to be ended.
      if (peerGone.aborted) return { kind: 'dismissed' }
      if (!this.overlayStarts.take(plugin.id)) {
        throw new Error(`overlay: more than ${MAX_OVERLAYS_PER_WINDOW} overlays in ${OVERLAY_WINDOW_MS / 1000} s`)
      }
      let result: OverlayResult
      try {
        result =
          parentId !== undefined && channel !== undefined && this.deps.attachPart
            ? await this.deps.attachPart(this.scope.windowId, parentId, plugin.id, managerSpec, channel, { perView, inHost: true }, peerGone)
            : await this.deps.openOverlay(
                this.scope.windowId,
                managerSpec,
                `plugin ${plugin.id}`,
                peerGone,
                channel,
                plugin.id,
                view,
                // The live set: posts and addSources that arrive during the awaits before the manager creates the
                // overlay land in it and are counted from its first listing.
                { perView, via }
              )
      } catch (err) {
        // The manager rejects only before it creates anything (a bad argv or url, a program that
        // cannot start, a closed window); a shown overlay always resolves. Nothing was shown.
        this.overlayStarts.refund(plugin.id)
        throw err
      }
      // The manager already copied an html value through JSON (bounded, plain data).
      return result as PluginOverlayResult
    } finally {
      const left = (this.openOverlays.get(plugin.id) ?? 1) - 1
      if (left > 0) this.openOverlays.set(plugin.id, left)
      else this.openOverlays.delete(plugin.id)
      // The overlay ended (or never opened): its handle names nothing from here on. Its announcement is void: the
      // window's listeners added later no longer hear it.
      if (linkKey !== undefined) {
        const link = this.overlayLinks.get(linkKey)
        if (link?.announced === true && link.overlayId !== undefined && !this.revoked) this.emit(HOST_OVERLAY_UNANNOUNCED, { id: link.overlayId })
        this.overlayLinks.delete(linkKey)
      }
    }
  }

  /**
   * The overlay a handle names: only one this host opened under that same plugin id (the key holds
   * both), and only while it is open. The window is this host's (the manager checks it again).
   */
  private overlayLink(params: unknown, what: string): { link: OverlayLink | undefined; rest: Record<string, unknown> } {
    this.alive()
    const rest = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(rest.pluginId, what)
    if (typeof rest.handle !== 'string' || !HANDLE_RE.test(rest.handle)) throw new Error(`${what}: bad handle`)
    return { link: this.overlayLinks.get(`${plugin.id}/${rest.handle}`), rest }
  }

  /**
   * ctx.overlay.start's post: to the html page of that overlay (queued until it exists and its page
   * has loaded). False, not an error, for an overlay that ended or that this plugin did not open:
   * a post racing the end is normal and the host makes it a no-op.
   */
  private overlayPost(params: unknown): boolean {
    const { link, rest } = this.overlayLink(params, 'overlay.post')
    const copy = rest.copy
    if (copy !== undefined && typeof copy !== 'string') throw new Error('overlay.post: copy must be a string')
    const via = this.overlaySources(rest.via, 'overlay.post')
    let text: string | undefined
    try {
      text = JSON.stringify(rest.message)
    } catch {
      text = undefined
    }
    if (text === undefined) throw new Error('overlay.post: the message is not JSON')
    // `$cc` is core's (shared/overlay-envelope.ts): a host's post carrying it would pass for main's notes or Ask on the
    // page. Refused here too, whatever the host checked (spec-review S1).
    if (hasEnvelopeKey(rest.message)) throw new Error('overlay.post: a message may not have a top-level "$cc" key (it is reserved for the app)')
    if (text.length > MAX_OVERLAY_MESSAGE_LENGTH) {
      throw new Error(`overlay.post: message of ${text.length} chars exceeds ${MAX_OVERLAY_MESSAGE_LENGTH}`)
    }
    if (!link) return false
    // A copy names one view's page of a perView overlay; any other overlay has none to name.
    if (copy !== undefined && !link.perView) throw new Error('overlay.post: copy is only for an overlay shown in every view (overlays.perView)')
    if (!this.deps.postOverlay) throw new Error('overlay.post: overlay messages are not available')
    if (link.overlayId === undefined) {
      // No copy exists before the overlay does, so a post to one names nothing: dropped, as for a gone copy.
      if (copy !== undefined) return false
      for (const id of via) link.via.add(id)
      link.pending.push(text)
      return true
    }
    // Before the post, in the same step: a guest copy that may not see the new source is gone first.
    this.growSources(link, link.overlayId, via, 'overlay.post')
    return copy === undefined
      ? this.deps.postOverlay(this.scope.windowId, link.overlayId, text)
      : this.deps.postOverlay(this.scope.windowId, link.overlayId, text, { copy })
  }

  /**
   * handle.hide({ copy }): that copy of a perView overlay leaves its own view (the Reviewer's read guest's
   * in-page Close, docs/design-overlay-views.md §3). Main releases it (the plugin hears its disconnect) and
   * sends `overlays.hide` to that copy's view only. False for an overlay that ended, one still being created
   * (no copy yet) or a copy that is gone; refused for an overlay that is not perView.
   */
  private overlayHide(params: unknown): boolean {
    const { link, rest } = this.overlayLink(params, 'overlay.hide')
    if (typeof rest.copy !== 'string') throw new Error('overlay.hide: copy must be a string')
    if (!link) return false
    if (!link.perView) throw new Error('overlay.hide: only an overlay shown in every view (overlays.perView) has copies to hide')
    if (!this.deps.hideOverlayCopy) throw new Error('overlay.hide: not available')
    if (link.overlayId === undefined) return false
    return this.deps.hideOverlayCopy(this.scope.windowId, link.overlayId, rest.copy)
  }

  /**
   * Who acted, for an overlay's opener (OverlayFrom): `view` main's own id, a remote one or absent / a
   * desktop id for the desktop page (always the owner). A remote view's access is read live from the guest
   * store; undefined (the event dropped, the call refused) for one that is unknown, revoked, or when main
   * wired no lookup: never the owner's by default.
   */
  private overlayFrom(view: ViewId | undefined): OverlayFrom | undefined {
    if (view === undefined || !isRemoteViewId(view)) return { access: 'owner' }
    const access = this.deps.viewAccess?.(view)
    if (access?.kind === 'owner') return { view, access: 'owner' }
    // A guest of another project has no business here (its views are bound to its own project's window).
    if (access?.kind === 'guest' && access.projectId === this.scope.projectId) return { view, access: access.role, person: access.name }
    return undefined
  }

  /** ctx.overlay.start's close: dismiss it (its result resolves as dismissed). */
  private overlayClose(params: unknown): boolean {
    const { link } = this.overlayLink(params, 'overlay.close')
    if (!link) return false
    if (!this.deps.closeOverlay) throw new Error('overlay.close: not available')
    if (link.overlayId === undefined) {
      link.closing = true
      return true
    }
    return this.deps.closeOverlay(this.scope.windowId, link.overlayId)
  }

  /**
   * ctx.overlay.start's focus: bring it to the top of the window's stack. One still being created
   * goes on top anyway, so that is true with nothing to do; false for one that ended.
   */
  private overlayFocus(params: unknown): boolean {
    const { link } = this.overlayLink(params, 'overlay.focus')
    if (!link) return false
    if (!this.deps.focusOverlay) throw new Error('overlay.focus: not available')
    if (link.overlayId === undefined) return true
    return this.deps.focusOverlay(this.scope.windowId, link.overlayId)
  }

  /**
   * handle.setButtons: the opener's buttons of that overlay, checked again (the host checked them
   * at the call). Held until the overlay exists, like a post. False for an overlay that ended or
   * that this plugin did not open.
   */
  private overlaySetButtons(params: unknown): boolean {
    const { link, rest } = this.overlayLink(params, 'overlay.setButtons')
    const buttons = parseOverlayButtons(rest.buttons)
    const via = this.overlaySources(rest.via, 'overlay.setButtons')
    if (!link) return false
    if (!this.deps.setOverlayButtons) throw new Error('overlay.setButtons: not available')
    if (link.overlayId === undefined) {
      for (const id of via) link.via.add(id)
      link.buttons = buttons
      return true
    }
    // Before the buttons: their labels are what the call shows for those plugins.
    this.growSources(link, link.overlayId, via, 'overlay.setButtons')
    return this.deps.setOverlayButtons(this.scope.windowId, link.overlayId, buttons)
  }

  /**
   * handle.addSources(ids): a deferred fill (docs/design-overlay-views.md §4): the overlay now also shows content
   * asked for by these plugins, recorded before that content leaves. Ids that are not this host's plugins are
   * dropped (they can only narrow who sees the overlay, never widen it, but a made-up id names nothing). Held
   * in the handle's set until the overlay exists. False for an overlay that ended or that this plugin did not open.
   */
  private overlayAddSources(params: unknown): boolean {
    const { link, rest } = this.overlayLink(params, 'overlay.addSources')
    if (!Array.isArray(rest.ids)) throw new Error('overlay.addSources: ids must be an array')
    const ids = this.overlaySources(rest.ids, 'overlay.addSources')
    if (!link) return false
    if (link.overlayId === undefined) {
      for (const id of ids) link.via.add(id)
      return true
    }
    this.growSources(link, link.overlayId, ids, 'overlay.addSources')
    return true
  }

  /**
   * The sources an overlay call names (`via`, addSources' `ids`): absent is none; anything but an array of at
   * most MAX_OVERLAY_SOURCES entries, or the host's plugin count when larger (the host filters to its plugins
   * and dedupes first, so a real list is never longer), is refused, never cut (a dropped source fails open); entries that are not one of this host's plugins are dropped
   * (main's own list, so nothing outside this project's host can be named), duplicates once.
   */
  private overlaySources(raw: unknown, what: string): string[] {
    if (raw === undefined) return []
    if (!Array.isArray(raw)) throw new Error(`${what}: via must be an array of plugin ids`)
    const bound = Math.max(MAX_OVERLAY_SOURCES, this.scope.plugins.length)
    if (raw.length > bound) throw new Error(`${what}: more than ${bound} sources`)
    const out = new Set<string>()
    for (const id of raw) if (typeof id === 'string' && this.scope.plugins.some((p) => p.id === id)) out.add(id)
    return [...out]
  }

  /**
   * A main-routed file open's `requestedBy` (ctx.files.open, ctx.sessions.openFile; docs/design-overlay-views.md §4
   * "Requests main routes"): the service caller chain the host sent as `via`, checked like an overlay's sources
   * (overlaySources: this host's plugins only, unknown ids dropped, refused whole past the bound, never cut), outermost
   * first, then the calling plugin main bound, always present and always last (an earlier mention of it, a chain
   * that came back into it, is dropped so the immediate requester ends the list). Hidden A -> shown B's service ->
   * B's open is [A, B]: the taker attributes both, so a guest who may not see A never gets what A asked for.
   */
  private requesterChain(pluginId: string, rawVia: unknown, what: string): string[] {
    return [...this.overlaySources(rawVia, what).filter((id) => id !== pluginId), pluginId]
  }

  /**
   * Grow an open overlay's sources in the manager, synchronously, before the caller delivers anything. Nothing
   * to add is a no-op; sources with no manager call wired refuse the call, since what follows is content for
   * those plugins and must never go out unattributed (fail closed).
   */
  private growSources(link: OverlayLink, overlayId: string, ids: string[], what: string): void {
    const fresh = ids.filter((id) => !link.via.has(id))
    if (fresh.length === 0) return
    if (!this.deps.addOverlaySources) throw new Error(`${what}: overlay sources are not available`)
    this.deps.addOverlaySources(this.scope.windowId, overlayId, fresh)
    for (const id of fresh) link.via.add(id)
  }

  /**
   * handle.onDiscuss: the opener of that overlay has a handler now (`on: true`) or disposed its last
   * one. Held until the overlay exists, like setButtons. False for an overlay that ended or that this
   * plugin did not open.
   */
  private overlayDiscussable(params: unknown): boolean {
    const { link, rest } = this.overlayLink(params, 'overlay.discussable')
    if (typeof rest.on !== 'boolean') throw new Error('overlay.discussable: on must be a boolean')
    if (!link) return false
    if (!this.deps.setOverlayDiscuss) throw new Error('overlay.discussable: not available')
    if (link.overlayId === undefined) {
      link.discuss = rest.on
      return true
    }
    return this.deps.setOverlayDiscuss(this.scope.windowId, link.overlayId, rest.on)
  }

  /**
   * handle.setDiscussPrimary: draw that overlay's Discuss as the primary button (`on`) or plain.
   * Held until the overlay exists, like setButtons. False for an overlay that ended or that this
   * plugin did not open.
   */
  private overlayDiscussPrimary(params: unknown): boolean {
    const { link, rest } = this.overlayLink(params, 'overlay.discussPrimary')
    if (typeof rest.on !== 'boolean') throw new Error('overlay.discussPrimary: on must be a boolean')
    if (!link) return false
    if (!this.deps.setOverlayDiscussPrimary) throw new Error('overlay.discussPrimary: not available')
    if (link.overlayId === undefined) {
      link.discussPrimary = rest.on
      return true
    }
    return this.deps.setOverlayDiscussPrimary(this.scope.windowId, link.overlayId, rest.on)
  }

  /**
   * handle.announce (design-parts.md §1): what the opener's overlay shows, for the window's onAnnounce listeners, and
   * the opener's consent to parts. Checked again here (the kind, the refs, main's own minute budget per overlay);
   * held until the overlay exists (the last one), like setButtons. False for an overlay that ended.
   */
  private overlayAnnounce(params: unknown): boolean {
    const { link, rest } = this.overlayLink(params, 'overlay.announce')
    const { kind } = rest
    if (!isAnnounceKind(kind)) throw new Error('overlay.announce: kind must be 1 to 40 characters of a-z, 0-9, . and -')
    const refs = checkAnnounceRefs(rest.refs, 'overlay.announce')
    if (!link) return false
    if (!this.deps.announceOverlay) throw new Error('overlay.announce: not available')
    if (!takeAnnounce(link.announceTimes)) throw new Error(`overlay.announce: more than ${MAX_ANNOUNCES_PER_MINUTE} a minute`)
    // overlayLink checked the plugin: it is one this host runs, and the opener of this handle.
    const pid = rest.pluginId as string
    if (link.overlayId === undefined) {
      link.announce = { kind, refs }
      return true
    }
    return this.applyAnnounce(link, pid, link.overlayId, kind, refs)
  }

  /**
   * Record the consent (the manager) and tell this window's host, whose registry runs every plugin's listeners of the
   * kind: `overlay.announced` with main's own record of the overlay (its id, the opener plugin, title and type),
   * never the opener's words. Nothing goes out for an overlay the manager does not know (gone, another window's).
   */
  private applyAnnounce(link: OverlayLink, pluginId: string, overlayId: string, kind: string, refs: string[]): boolean {
    if (this.revoked) return false
    let record: { title: string; type?: { name: string; data: unknown } } | undefined
    try {
      record = this.deps.announceOverlay?.(this.scope.windowId, overlayId)
    } catch (err) {
      this.log(`plugin ${pluginId}: overlay.announce failed: ${errorText(err)}`)
      return false
    }
    if (!record) return false
    link.announced = true
    this.emit(HOST_OVERLAY_ANNOUNCED, {
      overlay: {
        id: overlayId,
        opener: pluginId,
        title: record.title,
        ...(record.type !== undefined ? { type: { name: record.type.name, data: record.type.data } } : {})
      },
      kind,
      refs
    })
    return true
  }

  /**
   * ctx.notes(key) (shared/design.md §3, spec-review S2): the plugin's own notes in this project. The plugin is one
   * this host runs (`plugin()`), the project is the host's own scope: never a payload's. The key and the values are
   * checked here (the shared rules) and again by the service, which refuses past a cap and never cuts. A host's note
   * is marked as the plugin's (`{ plugin: true }`), main's word. Without the service every call is refused.
   */
  private async notesCall(params: unknown, method: 'notes.list' | 'notes.add' | 'notes.change' | 'notes.remove' | 'notes.setGlobal'): Promise<unknown> {
    this.alive()
    const p = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(p.pluginId, method)
    if (!isNotesKey(p.key)) throw new Error(`${method}: key must be 1 to 200 characters of A-Z a-z 0-9 . _ : @ # + = ~ / -`)
    const notes = this.deps.notes
    if (!notes) throw new Error(`${method}: notes are not available`)
    const { projectId } = this.scope
    const text = (value: unknown, max: number, what: string): string => {
      if (typeof value !== 'string') throw new Error(`${method}: ${what} must be a string`)
      if (value.length > max) throw new Error(`${method}: ${what} of ${value.length} characters exceeds ${max}`)
      return value
    }
    const id = (): string => {
      if (typeof p.id !== 'string' || p.id === '' || p.id.length > MAX_NOTE_ID_LENGTH) throw new Error(`${method}: id must be a note's id`)
      return p.id
    }
    switch (method) {
      case 'notes.list':
        return notes.list(projectId, plugin.id, p.key)
      case 'notes.add': {
        const anchor = p.anchor === undefined ? null : p.anchor
        let anchorText: string | undefined
        try {
          anchorText = JSON.stringify(anchor)
        } catch {
          anchorText = undefined
        }
        if (anchorText === undefined) throw new Error('notes.add: anchor is not JSON')
        if (anchorText.length > MAX_NOTE_ANCHOR_JSON) throw new Error(`notes.add: anchor of ${anchorText.length} characters of JSON exceeds ${MAX_NOTE_ANCHOR_JSON}`)
        const input = {
          quote: text(p.quote, MAX_NOTE_QUOTE, 'quote'),
          // A copy through JSON: plain data only, never an object the host could still hold.
          anchor: JSON.parse(anchorText) as unknown,
          text: text(p.text, MAX_NOTE_TEXT, 'text')
        }
        return notes.add(projectId, plugin.id, p.key, input, { plugin: true })
      }
      case 'notes.change':
        return notes.change(projectId, plugin.id, p.key, id(), text(p.text, MAX_NOTE_TEXT, 'text'))
      case 'notes.remove':
        return notes.remove(projectId, plugin.id, p.key, id())
      case 'notes.setGlobal':
        return notes.setGlobal(projectId, plugin.id, p.key, text(p.text, MAX_GLOBAL_NOTE, 'text'))
    }
  }

  /**
   * The Notes service changed a key: `notes.changed { pluginId, key }` to this host when the key is this project's and
   * the plugin is one this host runs (its ctx.notes onChange listeners list again). Nothing of the notes rides it.
   */
  private notesChanged(change: { projectId: string; pluginId: string; key: string }): void {
    if (this.revoked || change.projectId !== this.scope.projectId) return
    if (!this.scope.plugins.some((p) => p.id === change.pluginId)) return
    this.emit('notes.changed', { pluginId: change.pluginId, key: change.key })
  }

  /** A request to the host; refused once it is stopping, or when main wired no `call`. */
  private hostCall(method: string, params: unknown, timeoutMs = OVERLAY_CLICK_TIMEOUT_MS): Promise<unknown> {
    if (this.revoked || !this.call) return Promise.reject(new Error(`${method}: the plugin host is not available`))
    return this.call(method, params, { timeoutMs })
  }

  /**
   * The type buttons of this host's window (OverlayManager's typeButtons, design-next §3.3). The
   * host attributes each button to the plugin whose ctx registered it; main still refuses a
   * plugin id that is not one of this host's plugins, and checks each plugin's list with the
   * opener's rule (at most 4, plain labels, unique ids). A bad group is dropped and logged, the
   * rest shows.
   */
  get overlayButtons(): OverlayTypeButtons {
    return {
      list: async (key, query) => {
        // The host bounds each provider to 500 ms and asks them together; this bounds the whole.
        const raw = await this.hostCall('overlay.buttons', { key, info: query }, TYPE_BUTTONS_ASK_MS)
        return this.typeButtonsOf(raw, query)
      },
      click: async (key, pluginId, buttonId, query, view) => {
        const plugin = this.plugin(pluginId, 'overlay.buttonClick')
        // Who clicked (OverlayFrom), read now: a view that is gone or revoked clicks nothing.
        const from = this.overlayFrom(view)
        if (!from) throw new Error('overlay.buttonClick: the clicking view is gone')
        const answer = await this.hostCall('overlay.buttonClick', {
          source: 'type',
          key,
          pluginId: plugin.id,
          buttonId,
          info: query,
          ...remoteView(view),
          from
        })
        // Checked again (main never trusts a host): plain, one line, capped.
        const a = (answer ?? {}) as { close?: unknown; notice?: unknown; error?: unknown }
        const out: { close: boolean; notice?: string; error?: string } = { close: a.close === true }
        const notice = buttonNotice(a.notice)
        if (notice !== undefined) out.notice = notice
        const error = buttonNotice(a.error)
        if (error !== undefined) out.error = error
        return out
      },
      ended: (key) => {
        if (!this.revoked) this.emit('overlay.ended', { key })
      }
    }
  }

  private typeButtonsOf(raw: unknown, query: OverlayTypeQuery): TypeButtonsAnswer {
    const { buttons: list, partial } = (raw ?? {}) as { buttons?: unknown; partial?: unknown }
    if (!Array.isArray(list)) throw new Error('overlay.buttons: the host did not answer a list')
    const groups = new Map<string, unknown[]>()
    for (const item of list.slice(0, MAX_OVERLAY_BUTTONS * this.scope.plugins.length) as unknown[]) {
      const pluginId = (item as { pluginId?: unknown } | null)?.pluginId
      if (typeof pluginId !== 'string' || !this.scope.plugins.some((p) => p.id === pluginId)) {
        this.log(`plugin host ${this.scope.projectId}: an overlay type button of an unknown plugin is refused`)
        continue
      }
      const group = groups.get(pluginId) ?? []
      group.push(item)
      groups.set(pluginId, group)
    }
    const out: CleanTypeButton[] = []
    for (const [pluginId, group] of groups) {
      try {
        for (const button of parseOverlayButtons(group, `overlay.buttons(${query.type.name})`)) out.push({ ...button, pluginId })
      } catch (err) {
        this.log(`plugin ${pluginId}: its buttons for ${query.type.name} are refused: ${errorText(err)}`)
      }
    }
    // A group refused here is not partial: its plugin would answer the same again.
    return { buttons: out, partial: partial === true }
  }

  /**
   * The overlay manager's spec for a plugin's (SDK) spec. Only the known fields are copied; the
   * manager validates the rest (argv shape, an existing cwd, http/https only, title length).
   *   terminal  argv only, never a shell; cwd relative to the project folder and realpath'd inside
   *             it like a tab's (resolveCwd: `..`, an absolute path or a symlink out is refused),
   *             default the folder. The program could still `cd` anywhere, but the SDK promises
   *             the project folder and a plugin's path should not silently leave it.
   *   url       as given (the manager refuses anything but http and https)
   *   html      one of the plugin's own files, shown from its cc-plugin:// URL (pluginPageSrc)
   */
  private async managerSpec(plugin: HostApiPlugin, spec: unknown): Promise<unknown> {
    if (typeof spec !== 'object' || spec === null) throw new Error('overlay: spec must be an object')
    const s = spec as Record<string, unknown>
    const title = {
      ...(s.title === undefined ? {} : { title: s.title }),
      ...(s.size === undefined ? {} : { size: s.size }),
      // The extras (type, buttons, ready, discuss) go to the manager as sent: parseOverlaySpec
      // checks them and keeps only the known keys.
      ...(s.type === undefined ? {} : { type: s.type }),
      ...(s.buttons === undefined ? {} : { buttons: s.buttons }),
      ...(s.ready === undefined ? {} : { ready: s.ready }),
      ...(s.discuss === undefined ? {} : { discuss: s.discuss }),
      ...(s.titleStyle === undefined ? {} : { titleStyle: s.titleStyle }),
      ...(s.about === undefined ? {} : { about: s.about }),
      // As sent too: parseOverlaySpec checks it with the opener's perView (main's), shared/design.md §3.
      ...(s.notes === undefined ? {} : { notes: s.notes })
    }
    switch (s.kind) {
      case 'terminal': {
        if (s.cwd !== undefined && typeof s.cwd !== 'string') throw new Error('overlay: cwd must be a string')
        let cwd: string
        try {
          cwd = resolveCwd(this.scope.projectDir, s.cwd || undefined)
        } catch (err) {
          throw new Error(`overlay: ${errorText(err)}`, { cause: err })
        }
        return { kind: 'terminal', argv: s.argv, cwd, ...title }
      }
      case 'url':
        return { kind: 'url', url: s.url, ...title }
      case 'html':
        return { kind: 'html', src: await pluginPageSrc(plugin.id, plugin.dir, s.file), ...title }
      default:
        throw new Error('overlay: kind must be terminal, url or html')
    }
  }

  // Secrets: the store is app-wide per plugin, not per window, so these check `disposed` (the
  // process is gone) rather than `revoked`. revoke() keeps a dying host off a reopened window's
  // tabs and overlays; a plugin's deactivate() saving a refreshed token touches nothing of that
  // window, and refusing it would lose the token. The plugin check is the same as everywhere.

  /** The store, the checked plugin id and the rest of the params, for a `secrets.*` request. */
  private secretsFor(params: unknown, method: string): { secrets: PluginSecretsApi; id: string; rest: Record<string, unknown> } {
    const { pluginId, ...rest } = (params ?? {}) as Record<string, unknown>
    const secrets = this.secrets()
    return { secrets, id: this.plugin(pluginId, method).id, rest }
  }

  private async secretsGet(params: unknown): Promise<string | null> {
    const {
      secrets,
      id,
      rest: { key }
    } = this.secretsFor(params, 'secrets.get')
    // A project's secret settings reach only that project's host (ctx.settings hands this host its
    // own project's plaintext anyway). Not echoed, like every key plugin-secrets.ts refuses.
    if (typeof key === 'string' && key.startsWith(PROJECT_SETTING_PREFIX) && !key.startsWith(projectSettingKey(this.scope.projectId, ''))) {
      throw new Error("secrets.get: another project's secret settings are not readable here")
    }
    return secrets.get(id, key)
  }

  private async secretsSet(params: unknown): Promise<null> {
    const {
      secrets,
      id,
      rest: { key, value }
    } = this.secretsFor(params, 'secrets.set')
    this.takeSecretWrite(id, 'secrets.set')
    await secrets.set(id, key, value)
    return null
  }

  private async secretsDelete(params: unknown): Promise<null> {
    const {
      secrets,
      id,
      rest: { key }
    } = this.secretsFor(params, 'secrets.delete')
    this.takeSecretWrite(id, 'secrets.delete')
    await secrets.delete(id, key)
    return null
  }

  /**
   * One token per set or delete, never refunded (unlike sends): the checks run inside
   * plugin-secrets.ts, so a refusal that cost nothing cannot be told from a write that failed
   * after the full stringify and fsync, and refunding both would let a loop hammer a failing disk.
   * A plugin only reaches the budget in a loop, which is what this is for.
   */
  private takeSecretWrite(pluginId: string, what: string): void {
    if (!this.secretWrites.take(pluginId)) {
      throw new Error(`${what}: more than ${MAX_SECRET_WRITES_PER_WINDOW} writes in ${SECRET_WRITE_WINDOW_MS / 1000} s`)
    }
  }

  private async secretsKeys(params: unknown): Promise<string[]> {
    const { secrets, id } = this.secretsFor(params, 'secrets.keys')
    return secrets.keys(id)
  }

  // App storage: app-wide like secrets, so it too checks `disposed`, not `revoked` (a deactivate()
  // saving a counter touches nothing of the window). The store's methods are synchronous and the
  // handler awaits nothing before calling one: main's single thread applies each call whole, so
  // calls from the hosts of several windows never interleave inside a read-modify-write.

  private appStorageCall<T>(
    params: unknown,
    method: string,
    body: (store: AppStorageApi, pluginId: string, rest: Record<string, unknown>) => T
  ): T {
    if (this.disposed) throw new Error('the plugin host is gone')
    const { pluginId, ...rest } = (params ?? {}) as Record<string, unknown>
    const id = this.plugin(pluginId, method).id
    if (!this.deps.appStorage) throw new Error(`${method}: app storage is not available`)
    return body(this.deps.appStorage, id, rest)
  }

  // Themes. App-wide like app storage, but a repaint of every window: a host that is stopping has
  // no business re-theming the app, so it checks `revoked` like sessions and overlays. Synchronous,
  // like appStorage: the hosts of several windows sending the same update are applied one at a
  // time, and ThemeService.update makes every one after the first a no-op.

  private themesSet(params: unknown): null {
    this.alive()
    const { pluginId, themeId, theme } = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(pluginId, 'themes.set')
    if (!this.deps.updateTheme) throw new Error('themes.set: themes are not available')
    // Only the plugin's own declarations: the namespaced id below can then name nothing else (no
    // other plugin's theme, no built-in, no theme of a manifest this copy no longer declares).
    if (typeof themeId !== 'string' || !(plugin.themes ?? []).includes(themeId)) {
      throw new Error("themes.set: themeId is not one of this plugin's contributes.themes ids")
    }
    if (!isPlainObject(theme)) throw new Error('themes.set: theme must be an object')
    let json: string | undefined
    try {
      json = JSON.stringify(theme)
    } catch {
      // A cycle or a BigInt: structured clone carries both, JSON (and so no theme) does not.
      throw new Error('themes.set: theme must be JSON')
    }
    if (json === undefined || Buffer.byteLength(json, 'utf8') > MAX_THEME_SET_BYTES) {
      throw new Error(`themes.set: theme is over ${MAX_THEME_SET_BYTES} bytes as JSON`)
    }
    if (!this.themeSets.take(plugin.id)) {
      throw new Error(`themes.set: more than ${MAX_THEME_SETS_PER_WINDOW} in ${THEME_SET_WINDOW_MS / 1000} s; try again in a moment`)
    }
    try {
      // Any `id` in the payload is overridden by update(): the plugin names only its own theme.
      this.deps.updateTheme(contributedThemeId(plugin.id, themeId), theme)
    } catch (err) {
      // Refused (invalid colour, not registered): it changed nothing, so the budget comes back.
      this.themeSets.refund(plugin.id)
      throw withMethod('themes.set', err)
    }
    return null
  }

  // OAuth. authorize is a window thing (a browser tab the user is looking at for this window), so
  // it checks `revoked` like sessions and overlays; refresh touches no window and, like secrets,
  // works until the process is gone: a deactivate() refreshing a token to store it is not refused.

  private async oauthAuthorize(params: unknown, meta?: RpcMeta): Promise<OAuthTokens> {
    this.alive()
    const { pluginId, spec } = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(pluginId, 'oauth.authorize')
    // On the desktop the sign-in opens the host's browser and waits on a loopback redirect to the
    // host: a person in a browser view cannot complete it (design-web.md §6.1). Before the budget is
    // spent. In server mode (§9.9) every sign-in is a browser's: the auth URL is a link notice there
    // with a box for the failed redirect's address (plugin-oauth.ts), so a browser origin is allowed,
    // by main's flag, never anything the call carries.
    if (this.deps.server !== true && this.originOf(meta) !== undefined) {
      throw new Error('oauth.authorize: sign in on the desktop (this needs the host\'s browser)')
    }
    // Everything that can be refused is refused before the budget is spent and a browser opens.
    const checked = this.checked('oauth.authorize', () => checkOAuthSpec(spec))
    // Synchronous up to the authorize call below: the entry is set before the host's next message
    // (a `plugin.disposed` for this copy) can be handled.
    if (!this.authorizes.take(plugin.id)) {
      throw new Error(`oauth.authorize: more than ${MAX_AUTHORIZES_PER_WINDOW} sign-ins in ${AUTHORIZE_WINDOW_MS / 1000} s`)
    }
    // A new sign-in replaces a pending one of the same plugin (its call rejects as cancelled). A
    // provider's error page ("Access blocked", a closed tab) never redirects to the loopback, so
    // refusing here left the user stuck for the 5-minute timeout with no way to try again. Still one
    // at a time (one loopback, one browser tab), and the budget above bounds how often it can happen.
    this.signIns.get(plugin.id)?.abort()
    const controller = new AbortController()
    this.signIns.set(plugin.id, controller)
    try {
      // This host's window and origin view, for the openExternal adapter: in server mode the auth URL
      // is a link notice in that window's browsers, never this host's browser.
      return await this.deps.oauth.authorize(checked, controller.signal, { windowId: this.scope.windowId, viewId: this.originOf(meta) })
    } catch (err) {
      throw withMethod('oauth.authorize', err)
    } finally {
      // Only our own entry: contextDisposed() may have dropped it and a new copy set its own.
      if (this.signIns.get(plugin.id) === controller) this.signIns.delete(plugin.id)
    }
  }

  private async oauthRefresh(params: unknown): Promise<OAuthTokens> {
    if (this.disposed) throw new Error('the plugin host is gone')
    const { pluginId, spec, refreshToken } = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(pluginId, 'oauth.refresh')
    const checked = this.checked('oauth.refresh', () => checkOAuthSpec(spec))
    const token = this.checked('oauth.refresh', () => checkRefreshToken(refreshToken))
    let running = this.refreshes.get(plugin.id)
    if (running && running.size >= MAX_REFRESHES_IN_FLIGHT) {
      throw new Error(`oauth.refresh: ${plugin.id} already has ${MAX_REFRESHES_IN_FLIGHT} refreshes in flight`)
    }
    if (!running) {
      running = new Set()
      this.refreshes.set(plugin.id, running)
    }
    const controller = new AbortController()
    running.add(controller)
    try {
      // Dropped when the asking ctx is disposed or the process is gone: nobody is left to receive it.
      return await this.deps.oauth.refresh(checked, token, AbortSignal.any([controller.signal, this.gone.signal]))
    } catch (err) {
      throw withMethod('oauth.refresh', err)
    } finally {
      running.delete(controller)
      // Only our own set: contextDisposed() may have dropped it and a new copy started its own.
      if (running.size === 0 && this.refreshes.get(plugin.id) === running) this.refreshes.delete(plugin.id)
    }
  }

  // Webviews: a window thing (the view sits in this host's window), so `revoked` refuses them like
  // overlays. The panel must be one of the plugin's own declared webview panels; the target and the
  // page's later navigation are the manager's to judge.

  private async webviewNavigate(params: unknown): Promise<null> {
    this.alive()
    const { owner, plugin } = this.webviewOwner(params, 'webview.navigate')
    if (!this.navigates.take(plugin.id)) {
      throw new Error(`webview.navigate: more than ${MAX_NAVIGATES_PER_WINDOW} navigations in ${NAVIGATE_WINDOW_MS / 1000} s`)
    }
    const { target } = (params ?? {}) as Record<string, unknown>
    this.webviewPlugins.add(plugin.id)
    try {
      const now = this.scope.cliRunning?.(plugin.id) === true
      await this.webview('webview.navigate').navigate(owner, target, (page) => this.navigated(owner, page), { now })
    } catch (err) {
      // A refused target loaded nothing: a plugin retrying a bad path must not lock itself out. A
      // page that failed to load did load (an empty page, the network asked): it keeps its charge,
      // so a loop on a dead dev server stays within the rate.
      if (!(err instanceof WebviewLoadError)) this.navigates.refund(plugin.id)
      throw err
    }
    // A host stopping while the file system was read: its views are torn down by dispose, but one
    // created after revoke would wait for it; take it down now.
    if (this.revoked) {
      this.destroyWebviews(plugin.id)
      throw new Error('the plugin host is stopping')
    }
    return null
  }

  private webviewStep(params: unknown, step: 'back' | 'forward' | 'reload'): null {
    this.alive()
    const { owner } = this.webviewOwner(params, `webview.${step}`)
    this.webview(`webview.${step}`)[step](owner)
    return null
  }

  private webviewCurrent(params: unknown): WebviewPage {
    this.alive()
    const { owner } = this.webviewOwner(params, 'webview.current')
    return this.webview('webview.current').current(owner)
  }

  /** The view a webview request names: this host's window, a declared webview panel of the plugin. */
  private webviewOwner(params: unknown, what: string): { owner: WebviewOwner; plugin: HostApiPlugin } {
    const { pluginId, panelId } = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(pluginId, what)
    if (typeof panelId !== 'string' || !(plugin.webviewPanels ?? []).includes(panelId)) {
      throw new Error(`${what}: ${plugin.id} declares no webview panel "${String(panelId)}"`)
    }
    return { owner: { windowId: this.scope.windowId, projectId: this.scope.projectId, pluginId: plugin.id, panelId }, plugin }
  }

  private webview(what: string): NonNullable<HostApiDeps['webview']> {
    if (!this.deps.webview) throw new Error(`${what}: web views are not available`)
    return this.deps.webview
  }

  /** A view of this host committed a page: tell the host (ctx.webview.onNavigate), unless it is stopping. */
  private navigated(owner: WebviewOwner, page: WebviewPage): void {
    if (this.revoked) return
    try {
      this.emit('webview.navigated', {
        pluginId: owner.pluginId,
        panelId: owner.panelId,
        url: page.url,
        title: page.title,
        ...(page.error !== undefined ? { error: page.error } : {})
      })
    } catch (err) {
      this.log(`plugin host ${this.scope.projectId}: webview event failed: ${errorText(err)}`)
    }
  }

  private destroyWebviews(pluginId: string): void {
    // Not only the plugins that navigated: an opened, never-navigated panel has a placement in main.
    const declares = this.scope.plugins.some((p) => p.id === pluginId && (p.webviewPanels ?? []).length > 0)
    if (!this.webviewPlugins.delete(pluginId) && !declares) return
    try {
      this.deps.webview?.destroyPlugin(this.scope.windowId, pluginId)
    } catch (err) {
      this.log(`plugin host ${this.scope.projectId}: closing the web views of ${pluginId} failed: ${errorText(err)}`)
    }
  }

  /** `check()`'s value, or its error with the method in front (the messages hold no values). */
  private checked<T>(what: string, check: () => T): T {
    try {
      return check()
    } catch (err) {
      throw withMethod(what, err)
    }
  }

  private secrets(): PluginSecretsApi {
    if (this.disposed) throw new Error('the plugin host is gone')
    return this.deps.secrets
  }

  /**
   * One ctx.rooms call: the plugin is one this host runs and the owner is built here from it and the host's own
   * project, never from the request (another plugin's or window's room answers "no such room" in the registry). A
   * refusal comes back as an Error naming the method; the room service's messages name no other room or path.
   */
  private async roomsCall<T>(
    params: unknown,
    what: string,
    body: (rooms: HostRoomsApi, owner: RoomOwner, p: Record<string, unknown>) => T | Promise<T>
  ): Promise<T> {
    this.alive()
    const p = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(p.pluginId, what)
    if (!this.deps.rooms) throw new Error(`${what}: rooms are not available`)
    const owner: RoomOwner = { pluginId: plugin.id, projectId: this.scope.projectId }
    this.refuseIfOff(owner, what)
    try {
      return await body(this.deps.rooms, owner, p)
    } catch (err) {
      throw withMethod(what, err)
    }
  }

  /** roomsCall for a method that answers nothing: the RPC reply is `null`, whatever the room service returned. */
  private async roomsVoid(
    params: unknown,
    what: string,
    body: (rooms: HostRoomsApi, owner: RoomOwner, p: Record<string, unknown>) => unknown
  ): Promise<null> {
    await this.roomsCall(params, what, body)
    return null
  }

  /**
   * Every rooms call, reads included, while the plugin is not on in this project: the host is about to stop, and its
   * rooms have ended or are ending (rooms-plugin-gate.ts). Checked at call time, never cached at the host's start.
   */
  private refuseIfOff(owner: RoomOwner, what: string): void {
    const why = this.deps.roomsOff?.(owner)
    if (why !== undefined) throw new Error(`${what}: the plugin is not on in this project (${why})`)
  }

  /**
   * ctx.rooms.open: a new Claude tab that is a member of the plugin's room from the start (design-rooms.md §1). The
   * room and the name are checked first, then the tab opens as ctx.sessions.open would open it (its checks, the cwd
   * inside the project, the same open budget, and `beside` / `side` with sessions.open's placement and its checks
   * before the budget is spent; never focused), then it joins. Only the documented options are read: a `focus`
   * riding along is never looked at, so the new pane never takes the person's keys.
   */
  private async roomsOpen(params: unknown, meta?: RpcMeta): Promise<OpenResult> {
    this.alive()
    const { pluginId, id, name, coordinator, cwd, prompt, model, effort, env, beside, side, into, groupName } = (params ?? {}) as Record<string, unknown>
    const plugin = this.plugin(pluginId, 'rooms.open')
    const rooms = this.deps.rooms
    if (!rooms) throw new Error('rooms.open: rooms are not available')
    const owner: RoomOwner = { pluginId: plugin.id, projectId: this.scope.projectId }
    this.refuseIfOff(owner, 'rooms.open')
    let asCoordinator: boolean
    try {
      asCoordinator = optionalBoolean(coordinator, 'coordinator')
      // Before the budget is spent and a `claude` process starts: a tab that could not join is not opened.
      rooms.checkAdd(owner, id, name)
    } catch (err) {
      throw withMethod('rooms.open', err)
    }
    const tab = await this.openClaude('rooms.open', plugin, { cwd, prompt, model, effort, env, beside, side, into, groupName }, meta)
    try {
      // Again: the plugin may have been switched off while the tab was starting, and the sweep then found no member.
      const why = this.deps.roomsOff?.(owner)
      if (why !== undefined) throw new Error(`the plugin is not on in this project (${why})`)
      rooms.addMember(owner, id, { tabId: tab.tabId, name, coordinator: asCoordinator })
    } catch (err) {
      // Only a race gets here (the room ended, the plugin was switched off, or a tab redeemed an invite for the same
      // name, while the tab was starting). The tab stays, an ordinary Claude tab of the person's (closing it could raise the close dialog);
      // the plugin learns which one from the message.
      this.log(`plugin ${plugin.id}: rooms.open: tab ${tab.tabId} opened but did not join: ${errorText(err)}`)
      throw new Error(`rooms.open: tab ${tab.tabId} opened but did not join: ${errorText(err)}`, { cause: err })
    }
    // sessions.open's answer: `placed` only when `beside` or `into` was asked, `env` only when `env` was given.
    return tab
  }

  /** The plugin a request names, only if this host process runs it. */
  private plugin(pluginId: unknown, what: string): HostApiPlugin {
    const plugin = typeof pluginId === 'string' ? this.scope.plugins.find((p) => p.id === pluginId) : undefined
    if (!plugin) throw new Error(`${what}: unknown plugin`)
    return plugin
  }

  /** The person's caps for one of this host's plugins; the defaults when main has no store or it fails. */
  private limitsOf(pluginId: string): PluginLimits {
    try {
      return this.deps.limits?.(pluginId) ?? DEFAULT_PLUGIN_LIMITS
    } catch {
      return DEFAULT_PLUGIN_LIMITS
    }
  }

  private alive(): void {
    if (this.revoked) throw new Error('the plugin host is stopping')
  }

  /**
   * A tab changed. Only this project's tabs concern the host; their whole list goes out at most
   * once per interval (a burst of hooks is one event), built at send time so it is the latest.
   */
  private sessionsChanged(change: SessionChange): void {
    if (this.revoked) return
    this.allSessionsChanged()
    if (this.timer !== undefined) return
    const projectId = (change.entry ?? change.prev)?.projectId
    if (projectId !== this.scope.projectId) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      if (this.revoked) return
      try {
        this.emit('sessions', { sessions: this.sessionInfos() })
      } catch (err) {
        this.log(`plugin host ${this.scope.projectId}: sessions event failed: ${errorText(err)}`)
      }
    }, this.interval)
    // A pending event must not keep main alive at quit.
    this.timer.unref?.()
  }

  /**
   * Any window's tab changed: a host running a plugin with the `access` declaration hears the
   * summaries of all of them, at most once per interval. Other hosts get nothing, so another
   * window's activity is not even a timing signal to them.
   */
  private allSessionsChanged(): void {
    if (this.allTimer !== undefined || !this.deps.summaries) return
    if (!this.scope.plugins.some((p) => p.sessionsAll === true)) return
    this.allTimer = setTimeout(() => {
      this.allTimer = undefined
      if (this.revoked) return
      try {
        this.emit('sessions.all', { sessions: this.summaries() })
      } catch (err) {
        this.log(`plugin host ${this.scope.projectId}: sessions.all event failed: ${errorText(err)}`)
      }
    }, this.interval)
    this.allTimer.unref?.()
  }
}

/** What a plugin open answers: `placed` only when it asked for `beside` or `into` (absent from an older app too). */
/** `env`: the names of the variables applied, only for a Claude open that was given one (sessions.open, rooms.open). */
type OpenResult = { tabId: string; placed?: boolean; env?: string[] }

/** ctx.rooms.log answers at most this many events (a plugin polls with the `since` cursor and pages on `more`). */
export const MAX_ROOM_LOG_ENTRIES = 1000
/**
 * ...and at most this many bytes of them (their JSON lines, never fewer than one entry): the RPC cap less room for
 * the envelope. A UTF-8 byte count is never below the UTF-16 length the cap is counted in, so a page under it fits.
 * One entry is far below it (a 20,000-character message, escaped, and a delivery line per member).
 */
export const MAX_ROOM_LOG_PAGE_BYTES = MAX_RPC_MESSAGE_LENGTH - 64 * 1024

/** A room as its plugin sees it: no members' queues (their text reaches only `ccc room read` and the log). */
function roomInfoOf(r: RoomRecord): RoomInfo {
  return {
    id: r.id,
    title: r.title,
    createdAt: r.createdAt,
    paused: r.paused,
    members: Object.keys(r.members).length,
    ...(r.endedAt !== undefined ? { endedAt: r.endedAt } : {})
  }
}

/** An optional boolean field of a request: absent is false, anything but a boolean is refused. */
function optionalBoolean(value: unknown, field: string): boolean {
  if (value !== undefined && typeof value !== 'boolean') throw new Error(`${field} must be a boolean`)
  return value === true
}

function opened(tab: { id: string; placed?: boolean }, place: PluginPlacement | undefined): OpenResult {
  return place === undefined ? { tabId: tab.id } : { tabId: tab.id, placed: tab.placed === true }
}
