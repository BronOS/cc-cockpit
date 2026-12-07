// Electron main process entry.
//
// RULE: Electron-only or Electron-ABI modules (`node-pty`, `safeStorage`, `utilityProcess`,
// `BrowserWindow`, `protocol`, `Notification`, `shell`) are imported ONLY from thin adapter files (e.g.
// `pty/node-pty-backend.ts`, `plugins/host-process.ts`, `windows/create-window.ts`,
// `notifications/electron-notification.ts`, `files/electron-shell.ts` for the file calls of `shell`
// behind ctx.files.reveal / openWithSystem / trash; `safeStorage` is used only through
// `secrets/secret-store.ts`; `dialog` only in `dialogs/electron-dialog.ts`, and never called in server
// mode); `shell.openExternal` only in `external/electron-open-external.ts`, reached through the
// openExternal adapter (`external/open-external.ts`), never on the server in server mode;
// `powerSaveBlocker` only in `power/electron-power.ts` and the `systemd-inhibit` spawn only in
// `power/logind-inhibit.ts`, both reached through `power/power-holds.ts`), never
// from logic modules that unit tests load.
// Unit tests run in plain Node, where `node-pty` (built for the Electron ABI) does not even load;
// logic modules take these capabilities through interfaces and tests pass fakes. Only the
// Playwright e2e run exercises the real adapters.
import { DISCUSS_ASK_MS, effectiveDiscussPrompt } from '../shared/discuss'
import type { PageTabSpec } from '../shared/page-tabs'
import {
  app,
  BrowserWindow,
  ipcMain,
  MessageChannelMain,
  nativeTheme,
  safeStorage,
  session,
  type OpenDialogOptions
} from 'electron'
import { sweepDownloadTemps } from './remote/remote-downloads'
import { accessSync, constants as fsConstants, mkdirSync, realpathSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { homedir, hostname, tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { BUILD_VERSION } from '../shared/app-version'
import { errorText } from '../shared/error-text'
import { isPlainObject } from '../shared/guards'
import { PANEL_PORT_CHANNEL, type EventChannel, type TabCreateRequest, type TabInfo, type UpdateState } from '../shared/ipc'
import { notificationSoundOf } from '../shared/notify-sound'
import { chosenServerName } from '../shared/remote-servers'
import { liveChildren } from './child-registry'
import { ClaudePlugins, ClaudePluginsBuilds, type SkillSource } from './claude-plugins/claude-plugins'
import { CommandRegistry } from './commands/command-registry'
import { loadLoginEnv, type Env } from './env/login-env'
import { buildPtyEnv } from './env/pty-env'
import { CccCommandInstaller } from './hooks/ccc-install'
import { CccOffer } from './hooks/ccc-offer'
import {
  claudeCodeState,
  claudeCodeView,
  CLAUDE_FAST_EXIT_MS,
  CLAUDE_TAB_FAILED_NOTICE,
  claudeInstalledNotice,
  claudeInstallOverride,
  claudeInstallTab,
  claudeLauncherPath,
  claudeOfferAllowed,
  claudeStartNotice,
  claudeTabFailureNotice,
  ClaudeOffer
} from './hooks/claude-offer'
import { resolveWrapperTargets, writeCccWrapper } from './hooks/ccc-wrapper'
import { writeHooksFile } from './hooks/hooks-file'
import { RateLimitsStore } from './sessions/rate-limits-store'
import { statusLineHandler } from './sessions/statusline-handler'
import {
  appPageMatcher,
  IpcRouter,
  registerCoreHandlers,
  registerLayoutHandlers,
  registerOverlayHandlers,
  registerPanelHandlers,
  registerPageTabHandlers,
  registerSlotHandlers,
  registerSettingsPageHandlers,
  registerSessionHandlers,
  registerCccCommandHandlers,
  registerClaudeCodeHandlers,
  registerWebAccessHandlers,
  registerRemoteServerHandlers,
  registerProjectSettingsHandlers,
  registerNoticeHandlers,
  registerOAuthPasteHandlers,
  registerUpdateHandlers,
  registerSettingsHandlers,
  registerServiceHandlers,
  registerTabHandlers,
  registerGroupHandlers,
  registerWebviewHandlers,
  registerGuestHandlers,
  registerUploadHandlers,
  isOwner,
  summary
} from './ipc/router'
import { registerRoomStripHandlers, registerRoomViewHandlers } from './ipc/room-handlers'
import { registerToggleHandlers } from './ipc/toggle-handlers'
import { registerTerminalButtonHandlers } from './ipc/terminal-button-handlers'
import { registerNotesHandlers } from './ipc/notes-handlers'
import { registerAskHandlers } from './ipc/ask-handlers'
import { createNotesApi, type NotesApi } from './notes/notes-api'
import { createAskApi, type AskApi } from './ask/ask-api'
import { LayoutService, type PanelStatus, type PluginPanelDef, type SlotProviderInfo } from './layout/layout-service'
import { AppMenu, focusedProjectIdOf, openFolderKey } from './menu'
import { ElectronNoticeBackend } from './notifications/electron-notification'
import { CoreNotices } from './notifications/core-notices'
import { ChimeGate, chimeRinger, Notifier, NotifySounds, PageNoticeBackend, pluginNoticeSpec, RecordingNoticeBackend } from './notifications/notifier'
import { SystemSounds, systemSoundRoots } from './notifications/system-sounds'
import { ElectronUrlViewFactory } from './overlays/electron-url-view'
import { refuseClientCertificates } from './security/client-certificates'
import { ElectronWebviewFactory } from './webview/electron-webview'
import { isOffscreenWindow, OffscreenWebviewFactory } from './webview/electron-offscreen-webview'
import { ElectronRemoteWindowFactory, isRemoteWindow } from './remote/electron-remote-window'
import { RemoteServerStore } from './remote/remote-servers'
import { RemoteWindows } from './remote/remote-windows'
import { LocalAddressCheck, systemInterfaceAddresses, systemLookup } from './remote/local-address'
import { MachineStatus, type MachineInfo } from './remote/machine-status'
import { notifyingStore, RemoteService } from './remote/remote-service'
import { SshLink } from './remote/ssh-link'
import { probeTunnel, tunnelGate } from './remote/tunnel-probe'
import { FrameStream, streamView } from './webview/frame-stream'
import { cursorEvent, WebviewInput } from './webview/webview-input'
import { PreviewBudgets, servePreviewRequest } from './webview/preview-protocol'
import { webviewChord, WebviewManager, type WebviewViewFactory } from './webview/webview-manager'
import { WebviewViewers, type WebviewPanelOf } from './webview/webview-viewers'
import {
  chordOfInput,
  OverlayManager,
  type DiscussSessions,
  type OverlayChannel,
  type OverlayOrigin,
  type OverlayStartOptions,
  type OverlayResult,
  type OverlayTypeButtons
} from './overlays/overlay-manager'
import { handleOverlayScheme, handlePluginScheme, registerAppSchemes } from './overlays/overlay-protocol'
import { dataPaths, fallbackSocketDir, pluginAppDataDir, pluginDataDir, resolveDataDir, socketPath } from './paths'
import { createFolderWatcher, DevWatcher } from './plugins/dev-watch'
import { AppStorage } from './plugins/app-storage'
import { HostManager, hostPluginSource, type HostPlugin, type HostPluginSource, type HostSettings } from './plugins/host-manager'
import { ElectronHostProcessFactory } from './plugins/host-process'
import { bundledPluginSpecs, bundledRoot } from './plugins/bundled'
import { electronConfirmLink, QueuedLinkConfirm } from './plugins/link-dialog'
import { LINK_ASK_MS, LinkAsks } from './plugins/link-asks'
import { Downloads } from './files/downloads'
import { Uploads } from './files/uploads'
import { UploadWriter } from './files/upload-writer'
import { electronSystemShell } from './files/electron-shell'
import { SystemFiles } from './files/system-files'
import { electronConfirmTrash, QueuedTrashConfirm } from './files/trash-dialog'
import { TrashAsks } from './files/trash-asks'
import { chooseAsk } from './asks/shared-asks'
import { enabledPluginIds, pluginOnInRecord } from './plugins/enablement'
import { RoomsPluginGate } from './rooms/rooms-plugin-gate'
import { PluginInstaller, type InstalledPlugin } from './plugins/installer'
import { PanelPortHub } from './plugins/panel-ports'
import { pluginFileUrl, servePluginRequest } from './plugins/plugin-protocol'
import { PluginLogWriter } from './plugins/plugin-log'
import { PluginIndex } from './plugins/plugin-index'
import { ProjectRefusal, ProjectRegistry, realPathOf } from './projects/registry'
import { buildRestorePlan, forgetMissing, planLaunch, relinkMissing, TabRestorer } from './restore'
import { PluginOAuth } from './oauth/plugin-oauth'
import { PluginSecrets } from './secrets/plugin-secrets'
import { choosePasswordStore, execRunner } from './secrets/password-store'
import { keyFileSecretStore } from './secrets/key-file-store'
import {
  otherStoreLine,
  safeStorageSecretStore,
  selectSecretStore,
  storedSecretValues,
  unreadableCounts
} from './secrets/secret-store'
import {
  AppearanceService,
  claudeTabOnOpenOf,
  notificationSoundsOf,
  sessionGistOf,
  statusLineUsageOf,
  tabExitOf
} from './settings/appearance-service'
import { hostSettingsOf as pluginHostSettings } from './settings/plugin-settings'
import { ProjectSettingsService } from './settings/project-settings-service'
import { ServiceChoices } from './plugins/service-choices'
import { SettingsService } from './settings/settings-service'
import { migrateSessionFilesShown, needsSessionFilesMigration } from './settings/sessions-migration'
import { migrateProjectDefaults } from './settings/project-defaults-migration'
import { windowBackgroundOf } from './settings/window-background'
import { NodePtyBackend } from './pty/node-pty-backend'
import { hookAckHandler, hookHandler, hookTarget } from './sessions/hook-handler'
import { createReplySink } from './sessions/reply-sink'
import { createRoomRemoveAsks, settleGoneRemoveAsks } from './rooms/room-remove-asks'
import { RoomService } from './rooms/room-service'
import { execLsFiles, openDiff, openProjectFileDiff, type OpenDiffOptions } from './sessions/open-diff'
import { CloseAsks, closeWillAsk } from './sessions/close-asks'
import { routeOpenFile, routeProjectFile, type OpenFileRouteDeps } from './sessions/open-file'
import { runGist } from './sessions/gist-run'
import { SessionGist } from './sessions/session-gist'
import { electronPowerSaveBackend } from './power/electron-power'
import { KeepAwake, keepAwakeOf } from './power/keep-awake'
import { selectPowerBackend } from './power/logind-inhibit'
import { PowerHolds, type PowerHold } from './power/power-holds'
import { prepareText } from './sessions/send-gate'
import { SessionRegistry } from './sessions/session-registry'
import {
  registerCliHandlers,
  registerDownloadHandler,
  registerPanelShowHandler,
  registerRoomHandlers,
  registerPluginCliHandlers,
  registerPluginConfigHandler,
  registerPluginDevHandlers,
  registerPluginLimitsHandlers
} from './socket/handlers'
import { appJsonLimitsStorage, PluginLimitsStore } from './plugins/plugin-limits'
import { defaultsToApply, TabToggleDefaults } from './tabs/tab-toggle-defaults'
import type { TabToggleCatalog } from '../shared/tab-toggles'
import { registerWebHandlers, webHandlerDeps } from './socket/web-handlers'
import { pluginConfigView, setPluginConfig, useGlobalConfig, type PluginConfigDeps } from './settings/plugin-config'
import { SocketServer, type TokenOwner } from './socket/socket-server'
import { createReleaseFetcher, UpdateChecker } from './updates/update-check'
import { ThemeService } from './themes/theme-service'
import type { XtermTheme } from '../shared/theme'
import { FirstTab } from './tabs/first-tab'
import { commandOverlaySpec, loginShellOf } from './tabs/claude-argv'
import { menuWithKeys, openTabCommand, tabCommandsOf, TabCommandsService } from './tabs/tab-commands'
import { TabManager } from './tabs/tab-manager'
import { TabGroups } from './tabs/tab-groups'
import { dockTab } from './tabs/dock'
import type { PluginPlacement } from './plugins/host-api'
import { viewInputHandler } from './tabs/view-input'
import { createGuestCloseAsks, settleGoneCloseAsks, settleGuestCloseAsks } from './tabs/guest-close-asks'
import { PluginGuestAccessStore } from './settings/plugin-guest-access'
import {
  downloadViewAllowedOf,
  guestRouterDeps,
  guestSeesOf,
  guestTabDeps,
  guestUnsavedOf,
  offerTakerOf,
  guestMayDeliverOf,
  mayConnectCopyOf,
  overlayCopyPortOf,
  overlayVisibleOf,
  ownerViewOf,
  type OverlayCopySources,
  pageSelectTargetOf,
  pluginFocusSelectOf,
  pluginFocusViewOf,
  type PageSelectTarget
} from './guest-wiring'
import { focusTabInView, ViewSelections, viewSelectionsDeps } from './tabs/view-selections'
import { isTestRun } from './test-run'
import { electronDialogs } from './dialogs/electron-dialog'
import { serverDialogs, type Dialogs } from './dialogs/dialogs'
import { systemOpenExternal } from './external/electron-open-external'
import { createOpenExternal, type OpenExternal, type OpenTarget } from './external/open-external'
import { armParentWatch, decideServerMode, serverStart } from './server-mode'
import { applyBeforeReady, holdForRun, serverPlatform } from './server-platform'
import { handleSecondInstance, launchHasDisplay, loseLaunch, serverAddress, testBoxAnswer } from './second-launch'
import { createReopenNotice, type ReopenNotice } from './reopen-notice'
import { runStartOrder } from './server-start'
import { DEFAULT_MARKETPLACE_URL } from '../shared/marketplace'
import { selectOpenFile } from '../shared/services'
import { settingsGearOf } from '../shared/settings-gear'
import { createIndexFetcher, createPreviewFetcher, type IndexFetcher, type PreviewFetcher } from './marketplace/fetch-index'
import { MarketplaceService, marketplaceUrls } from './marketplace/marketplace-service'
import { revocationNotice, revocationNoticeLines } from './marketplace/marketplace-view'
import { rendererLocation } from './windows/create-window'
import { crashWindowPage, ElectronWindowFactory } from './windows/electron-window-factory'
import { electronAskClose, QueuedCloseAsk } from './windows/close-dialog'
import { electronAskUnsaved, QueuedUnsavedAsk, QuitGuard, type AskUnsaved } from './windows/unsaved-dialog'
import { PageTabFrameTabs, isShellPluginFrame, pageTabChord, panelChord } from './tabs/page-tab-keys'
import { PageTabDiscuss } from './tabs/page-tab-discuss'
import { CLOSE, type WebFoldersRequest, type WebOpenProjectRequest } from '../shared/web-protocol'
import type { WebSecretsStatus } from '../shared/web-access'
import { blurSupport } from './windows/window-chrome'
import { ViewRegistry } from './views/view-registry'
import { AccessLog } from './web/access-log'
import { WebAuth } from './web/auth'
import { DeviceStore } from './web/devices'
import { openProjectEntries, WebConnections, windowSnapshot } from './web/connection'
import { listFolders } from './web/list-folders'
import { openProjectFromWeb } from './web/open-project'
import { nodeMirrorWorker, TerminalMirror } from './terminals/mirror'
import { WebAccessService } from './web/access-service'
import { storedWebAccess, webAccessOf } from './web/settings'
import { WebGateway } from './web/gateway'
import { countSessions } from './web/session-counts'
import { PluginPages } from './web/plugin-pages'
import { GuestStore, type GuestTabInfo } from './web/guests'
import { guestContext, type GuestContextSources } from './web/guest-events'
import { Presence } from './web/presence'
import { ownerNameIn } from './web/settings'
import { askVisible, guestPresence } from '../shared/guest-filter'
import { peerCertificateSha256 } from './remote/peer-certificate'
import { desktopViewId, isRemoteViewId, type ViewId } from '../shared/views'
import { lockDownSession, lockDownWebContents, NO_APP_PAGE } from './windows/permissions'
import {
  asSecondInstanceData,
  projectPathFromArgv,
  WindowManager,
  type SecondInstanceData
} from './windows/window-manager'
import { warnLog } from './warn-log'
import { within } from '../shared/timeout'

/** Server mode's quit waits this long at most for the terminal mirror's worker to end (will-quit). */
const MIRROR_STOP_MS = 5000

// Apply the CC_COCKPIT_DATA_DIR override FIRST: before `requestSingleInstanceLock()` and before
// `ready`. The single-instance lock file and Electron's own state (caches, cookies, the Local
// Storage of every renderer) live under userData; set late, they would already have been created
// in the real profile, and an e2e run would collide with the user's running app.
const userData = app.getPath('userData')
const dataDir = resolveDataDir(userData, process.env)
if (dataDir !== userData) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  app.setPath('userData', dataDir)
}

// One instance per data dir. A second launch (`cc-cockpit ~/src/foo` from a terminal, a dock
// re-launch) hands its argv to the running instance through `second-instance` and exits.
// `app.quit()` does not stop this script, hence the `else`: nothing below may run in a loser.
// The loser also sends its own argv and cwd as `additionalData`: the argv Electron delivers to
// `second-instance` may be reordered and extended by Chromium (electron.d.ts), and its order is
// what tells the app path from a project folder under `electron .`.
//
// Server mode (design-web.md §9.1, server-mode.ts) decides here too, before `ready`: with no display
// (or `--server`) and no headless switch on argv, this process checks the lock, releases it and
// re-executes itself in place with the switches, so nothing below runs in this image. `server` is
// kept for the run and handed to start(); later modules take it as an option.
//
// A desktop launch meets a server (second-launch.ts): the data carries whether this launch has a
// display. A loser that has one (and finds web access on in app.json, which every server run writes)
// asks the holder's socket whether it is a server before it quits, and
// if so offers to stop it in a native box; any other answer, or none, quits as before. Such a loser
// first moves its own userData and sessionData to a private temp dir: it may now reach `ready`.
const decision = decideServerMode({
  platform: process.platform,
  env: process.env,
  argv: process.argv,
  execPath: process.execPath
})
const launchDisplay = launchHasDisplay(decision)
// A darwin `--server` that loses the lock exits 1 itself (decision 2 of the macOS plan); the flag
// tells a desktop primary to ignore its argv rather than open a window for a launch that asked for a server.
const launch: SecondInstanceData = {
  argv: process.argv,
  cwd: process.cwd(),
  display: launchDisplay,
  ...('server' in decision && decision.server && decision.refuseWhenHeld ? { serverLaunch: true } : {})
}
const serverRun = serverStart({
  decision,
  lock: () => app.requestSingleInstanceLock(launch),
  release: () => app.releaseSingleInstanceLock(),
  quit: () =>
    loseLaunch({
      platform: process.platform,
      display: launchDisplay,
      dataDir,
      env: process.env,
      uid: process.getuid?.(),
      pid: process.pid,
      tmpdir: tmpdir(),
      testRun: isTestRun(process.env, app.isPackaged),
      setPath: (name, path) => app.setPath(name, path),
      onExit: (fn) => process.once('exit', fn),
      showBox: async (options) => {
        await app.whenReady()
        return (await electronDialogs().showMessageBox(undefined, options)).response
      },
      quit: () => app.quit(),
      log: warnLog
    }),
  print: (line) => console.log(line),
  exit: (code) => process.exit(code),
  executable: (exe) => {
    try {
      accessSync(exe, fsConstants.X_OK)
      return true
    } catch {
      return false
    }
  },
  // CC_COCKPIT_NO_EXECVE=1 forces the fallback, in a test run only (scripts/server-mode-smoke.mjs).
  hasExecve:
    typeof process.execve === 'function' &&
    !(process.env.CC_COCKPIT_NO_EXECVE === '1' && isTestRun(process.env, app.isPackaged)),
  execve: (exe, argv, env) => process.execve?.(exe, argv, env),
  spawnSync: (exe, args) => spawnSync(exe, args, { stdio: 'inherit' }),
  env: process.env,
  pid: process.pid
})
if (serverRun.run) {
  // The fallback's second process quits with its first one (`--server-parent=<pid>`); never armed
  // without that marker. "Quit as SIGTERM does": the same signal, so the same shutdown path.
  if (serverRun.server) {
    armParentWatch({
      argv: process.argv,
      ppid: () => process.ppid,
      every: (fn, ms) => {
        const timer = setInterval(fn, ms)
        timer.unref()
        return { stop: () => clearInterval(timer) }
      },
      quit: quitLikeSigterm
    })
  }
  start(serverRun.server)
}

/** Quits as systemd's stop does: main sends itself SIGTERM, so it takes the one shutdown path. */
function quitLikeSigterm(): void {
  process.kill(process.pid, 'SIGTERM')
}

/**
 * In a test run the official default index (always fetched as an authority) is not requested: a spec
 * must not reach the network, and a blackholed one would stall every Refresh for the 15 s timeout.
 */
function testFetcher(inner: IndexFetcher, testRun: boolean): IndexFetcher {
  if (!testRun) return inner
  return (url) => (url === DEFAULT_MARKETPLACE_URL ? Promise.reject(new Error('not fetched in a test run')) : inner(url))
}

/** The same rule for previews: nothing from the default index's folder (the real network) in a test run. */
function testPreviewFetcher(inner: PreviewFetcher, testRun: boolean): PreviewFetcher {
  if (!testRun) return inner
  const folder = new URL('./', DEFAULT_MARKETPLACE_URL).href
  return (url) => (url.startsWith(folder) ? Promise.reject(new Error('not fetched in a test run')) : inner(url))
}

function start(server: boolean): void {
  // What the platform needs beyond the shared server rules (server-platform.ts): on a darwin server,
  // before `ready`, the accessory policy (no Dock icon), GPU off and the mock keychain; the power hold
  // is taken once `ready` is in (below). The desktop and a Linux server apply nothing here.
  const platformRow = serverPlatform(process.platform, server)
  applyBeforeReady(platformRow, {
    setActivationPolicy: (policy) => app.setActivationPolicy(policy),
    disableHardwareAcceleration: () => app.disableHardwareAcceleration(),
    appendSwitch: (name) => app.commandLine.appendSwitch(name)
  })
  // Native dialogs (dialogs/): in server mode nothing reaches Electron's `dialog`, which aborts main
  // under Ozone headless; a message box rejects, an open dialog is canceled, an error box is logged.
  const dialogs: Dialogs<BrowserWindow> = server ? serverDialogs() : electronDialogs()
  // Before `ready` (Electron's rule for privileged schemes): html overlay pages (cc-overlay:),
  // plugin panel files (cc-plugin:) and webview panels' local files (cc-preview:), in the one call
  // Electron allows.
  registerAppSchemes()
  // No TLS client certificate is ever presented, by any page or utility process: Electron's default
  // picks the person's first one with no prompt (security/client-certificates.ts).
  refuseClientCertificates(app)
  // Linux desktops Electron does not recognise (Hyprland, sway ...): safeStorage falls back to
  // `basic_text` and secrets are refused although a Secret Service keyring is running. Chromium reads
  // this switch at `ready`, so it goes before selectSecretStore and app.whenReady
  // (secrets/password-store.ts decides: only on an unrecognised desktop with a confirmed Secret
  // Service owner, never over an explicit --password-store).
  const passwordStore = choosePasswordStore({
    platform: process.platform,
    argv: process.argv,
    env: process.env,
    isPackaged: app.isPackaged,
    run: execRunner
  })
  if (passwordStore !== null) app.commandLine.appendSwitch('password-store', passwordStore)
  // ctx.secrets (plugin-secrets.ts, `<data>/secrets.json`): encrypted through the OS keychain
  // (safeStorage) on the desktop, through `<data>/secret.key` in server mode (key-file-store.ts,
  // design-web.md §9.5: the mode decides, never the keychain's state), or the marked fake store in
  // an unpackaged test run only (secret-store.ts). Built before `ready` on purpose: the keychain's
  // availability is asked at each use, never here (the key file is read, or made, here). First,
  // because the registry (forget drops secret project settings) and the installer (uninstall drops
  // the plugin's secrets) both clean up in it.
  const secretStore = selectSecretStore(process.env, app.isPackaged, {
    server,
    keychain: () => safeStorageSecretStore(safeStorage),
    keyFile: () =>
      keyFileSecretStore({ path: dataPaths(dataDir).secretKey, storedValues: () => storedSecretValues(dataDir), log: warnLog })
  })
  // One data dir run both ways: values of the other mode's store cannot be read here (§9.5).
  const otherStore = otherStoreLine(secretStore.kind, unreadableCounts(secretStore, storedSecretValues(dataDir)).otherMode)
  if (otherStore !== null) warnLog(otherStore)
  const pluginSecrets = new PluginSecrets({ dataDir, store: secretStore, log: warnLog })
  // ctx.oauth (plugin-oauth.ts). The auth URL goes through the openExternal adapter (defined below
  // with the view registry; a sign-in only starts once a host runs), for the window that asked. In
  // server mode a sign-in's end reaches the window's browsers (every one: the notice may be in any), so
  // its notice goes or says it is over; the desktop's browser views never get a sign-in notice.
  const pluginOAuth = new PluginOAuth({
    openExternal: (url, target, extra) => openExternal(url, target, extra),
    onEnded: server
      ? (signIn, target, finished) => {
          views.toBrowserViews(target === 'app' ? 'all' : target.windowId, 'oauth.signInEnded', { signIn, finished })
        }
      : undefined,
    log: warnLog
  })
  // A forgotten project ends its guests and drops its invites (GuestStore.projectRemoved, design-guests §4). Set
  // once the guest store exists (below); a forget before that (none at start) has no guests to end.
  const guestsForget: { project?: (id: string) => void } = {}
  // The uploads are made after the GuestStore, whose constructor already ends the guests that lapsed while the app
  // was off: that early `end()` must find nothing to drop (no upload can exist yet), not a `const` in its dead zone.
  const uploadsRef: { current?: Uploads } = {}
  // Notes and Ask (shared/design.md §3, §5; 00 contract): made once the overlay manager exists (below). A forget or an
  // uninstall before that (none at start) has nothing of theirs to drop. Undefined while a build has no service:
  // every caller then refuses (S2).
  const notesRef: { current?: NotesApi } = {}
  const asksRef: { current?: AskApi } = {}
  const registry = new ProjectRegistry({
    dataDir,
    onForget: (id) => {
      pluginSecrets.forgetProject(id)
      guestsForget.project?.(id)
      // A forgotten project's notes and stored Ask chats go with it (spec-review S4).
      notesRef.current?.dropProject(id)
      asksRef.current?.dropProject(id)
    }
  })
  // One-time data migration, before any plugin host reads its settings: the core "changed files
  // shown" setting became cockpit.sessions' own app setting (settings/sessions-migration.ts).
  if (needsSessionFilesMigration(registry.app.data)) registry.app.update(migrateSessionFilesShown)
  const paths = dataPaths(dataDir)
  // Test hooks and recorded notifications exist only in an unpackaged test run, like the fake
  // secret store (secrets/secret-store.ts): a shipped app never takes a test-only path, whatever its
  // environment says (the test-hooks chunk is still in app.asar, but nothing loads it).
  const testRun = isTestRun(process.env, app.isPackaged)
  // A test run's remote windows save downloads here (made on the first save), never to the
  // developer's own Downloads; the `remoteDownloadsDir` test hook reads the same folder.
  const testDownloadsDir = testRun ? join(dataDir, 'Downloads') : undefined
  // hooks.json and bin/ccc are rebuilt at every start (their paths change between dev and a
  // packaged build) and must exist before the first Claude tab can spawn: `claude --settings
  // <hooks.json>` names the wrapper. start() runs before `ready`, so no tab exists yet. A failure
  // here (read-only data dir) is logged and the app runs on: shell tabs do not need either file.
  try {
    // main is bundled to out/main/index.js, the CLI to out/cli/index.js (electron.vite.config.ts);
    // packaged, both sit in resources/app.asar (electron-builder.yml).
    writeCccWrapper(
      paths.cccWrapper,
      resolveWrapperTargets({
        isPackaged: app.isPackaged,
        execPath: process.execPath,
        resourcesPath: process.resourcesPath,
        mainDir: __dirname,
        dataDir
      })
    )
    writeHooksFile(paths.hooksJson, paths.cccWrapper, { statusLine: statusLineUsageOf(registry.app.data.statusLineUsage) })
  } catch (err) {
    console.error('cannot write hooks.json / bin/ccc; Claude tabs will not report their status', err)
  }
  // The setting "Rate limits from the status line" changed (Settings › General): the same file
  // again, with or without its `statusLine`, for the tabs that start from now on.
  const rewriteHooksFile = (): void => {
    try {
      writeHooksFile(paths.hooksJson, paths.cccWrapper, { statusLine: statusLineUsageOf(registry.app.data.statusLineUsage) })
    } catch (err) {
      console.error('cannot rewrite hooks.json', err)
    }
  }
  // `<data>/claude-plugins/` (the cc-cockpit skill every Claude tab loads with --plugin-dir, plus
  // one child per skill-bearing plugin), rebuilt at every start like hooks.json. build() never
  // throws: a failure is logged and the tabs start without the skill. The first build runs once
  // the installed plugins have loaded (`pluginsLoaded` below), so it already holds their skills;
  // tabs that spawn Claude wait for `claudePlugins.ready` (spawnReady below), so a restored tab
  // does not start before that. `plugins` and `registry` are read at build/spawn time only.
  // The plugin ids on for a project: its `enabledPlugins` plus the default-on bundled ones it has
  // not switched off (enablement.ts). Every "is this plugin on here" question goes through this, so
  // a bundled plugin and an installed one are never treated differently by accident. `plugins` is
  // read at call time only. A bundled plugin switched off in all projects (app.json
  // `disabledBundled`) is left out whatever the project record says.
  const enabledIds = (projectId: string): string[] =>
    enabledPluginIds(registry.get(projectId), plugins.list(), registry.app.data.disabledBundled)
  const skillPlugins = (): SkillSource[] =>
    plugins.list().flatMap((p): SkillSource[] => {
      const skills = p.manifest?.contributes?.skills ?? []
      return p.manifest && p.state.ok && p.dir !== '' && skills.length > 0
        ? [{ id: p.id, version: p.version, dir: p.dir, ...(p.commit !== undefined ? { commit: p.commit } : {}), skills }]
        : []
    })
  const claudePlugins: ClaudePlugins = new ClaudePlugins({
    dir: paths.claudePluginsDir,
    version: app.getVersion(),
    skillPlugins,
    enabledPlugins: enabledIds
  })
  // When the tree is rebuilt: first after the plugins load, then on installer changes and on dev
  // reloads that touch a plugin with skills (ClaudePluginsBuilds says why each is gated). It is
  // given the same listing the build reads, so it knows which set the tree holds.
  const claudePluginsBuilds = new ClaudePluginsBuilds(
    () => claudePlugins.build(),
    () => skillPlugins().map((p) => p.id)
  )
  // Until the login shell has been asked, tabs would start with the GUI app's minimal env.
  // Windows open right away (the capture can take seconds with a heavy rc file), so the spawn
  // path waits for it instead: tabs.create / tabs.restart await `spawnReady` (below). A second
  // instance or macOS `activate` can open a window before the capture finishes.
  let loginEnv: Env = process.env
  const loginEnvReady: Promise<void> = loadLoginEnv(process.env).then((env) => {
    loginEnv = env
  })
  // What a tab spawn waits for: the login env, and the generated Claude plugin tree (a Claude tab
  // reads its --plugin-dir list at spawn and keeps it for the whole session).
  const spawnReady: Promise<void> = Promise.all([loginEnvReady, claudePlugins.ready]).then(() => undefined)
  // Every event and port post to a page goes through the view registry (design-web.md §2.2): a
  // window's desktop page and, with web access on, its remote views. Nothing else here calls
  // webContents.send / postMessage or getAllWindows() (no-direct-webcontents-send.test.ts).
  // `windows` is defined below; the lookup runs only once an event is sent, after windows exist.
  const views: ViewRegistry<Electron.MessagePortMain> = new ViewRegistry({
    windowIdOf: (projectId): number | undefined => windows.windowIdOf(projectId)
  })
  // Whether a window has a live browser view (a remote view id): ctx.files.download's origin view check decides by it
  // (a write guest's view too, D-23); `ccc download` offers count takers only (offerTakerOf, at Downloads below).
  const hasRemoteView = (windowId: number): boolean => views.viewsOf(windowId).some((v) => isRemoteViewId(v))
  // The owner's own browsers only: `chooseAsk` (trash, plugin links) decides by it, so a guest joining never turns the
  // owner's native dialog into a shared ask (D-31).
  const hasOwnerRemoteView = (windowId: number): boolean => views.hasOwnerRemoteView(windowId)
  // A view is the owner's (the desktop page, the hidden page, owner browsers): close asks and html overlays leave
  // guests' views out by it (design-guests §9).
  const ownerView = ownerViewOf((viewId) => views.whoOf(viewId))
  // Every link main opens outside the app (external/open-external.ts): the OS browser on the desktop,
  // a clickable notice in a browser view, and in server mode never the host's browser. The OS opener
  // looks shell.openExternal up at each call, so the e2e's recorder that replaces it is what runs.
  const openExternal: OpenExternal = createOpenExternal({ server, system: systemOpenExternal, views, log: warnLog })
  // App-wide pick, resolved per view: the OS appearance only matters until the user picks one, and
  // then it is each view's own screen (a browser reports its `prefers-color-scheme`, design-web.md
  // §5.7). Each view is sent its own theme, and only a view whose theme moved (`toEach`).
  const themes = new ThemeService({
    settings: {
      get data() {
        return registry.app.data
      },
      save: () => registry.app.save()
    },
    isDark: () => nativeTheme.shouldUseDarkColors,
    onChange: (themeOf) => views.toEach('theme.changed', themeOf)
  })
  nativeTheme.on('updated', () => themes.refresh())
  // Installed plugins: their themes register now; the user's active plugin theme comes back as
  // soon as load() finishes (until then the OS-matching built-in shows). Install/update/uninstall
  // get their UI in the settings screen. An update or uninstall restarts every plugin host running that plugin
  // before the old folder goes (`hosts` is defined below; nothing installs before a window opens).
  const pluginIndex = new PluginIndex({ filePath: paths.pluginsJson })
  // Bundled plugins (plugins/<name> in dev, resources/plugins packaged): indexed at every start from
  // a fixed allowlist, never copied. CC_COCKPIT_NO_BUNDLED=1 turns them off, only with CC_COCKPIT_TEST=1 unpackaged (isTestRun).
  // The repo root comes from this file (out/main/index.js), not app.getAppPath(): launched as
  // `electron out/main/index.js` (the e2e way) that is out/main and `plugins/` would not be found.
  const bundledDir = bundledRoot(app.isPackaged, join(__dirname, '..', '..'), process.resourcesPath)
  // Marketplace indexes: the cache is read now, synchronously and before plugins.load(), so
  // revocations apply before anything activates; the network refresh runs in the background, and
  // whatever it brings is applied after the plugins have loaded (the installer's queue).
  const marketplace = new MarketplaceService({
    dataDir,
    urls: () => marketplaceUrls(registry.app.data.marketplaces, process.env, app.isPackaged),
    fetcher: testFetcher(createIndexFetcher(), testRun),
    previewFetcher: testPreviewFetcher(createPreviewFetcher(), testRun),
    // From the index, not the installer: loadCache below asks before the installer exists.
    authorities: () => pluginIndex.list().flatMap((p) => (p.marketplace !== undefined ? [p.marketplace] : [])),
    log: warnLog,
    onRefreshed: () => void plugins.applyRevocations().catch((err: unknown) => console.error('applying revocations failed', err))
  })
  marketplace.loadCache()
  // A room ends when its plugin is switched off in its project (or in all projects), uninstalled or revoked
  // (design-rooms.md §1; rooms-plugin-gate.ts has both halves: the sweep and the refusal of a ctx.rooms call). The
  // sweep runs whenever the plugin set may have changed: after the plugins load (`loaded`, below), on every installer
  // change (install, link, update, uninstall, a revocation) and after a switch on the Plugins page. Its deps are read
  // only once the plugins loaded, by when `plugins` and `rooms` exist.
  const roomsGate: RoomsPluginGate = new RoomsPluginGate({
    plugin: (pluginId) => {
      const plugin = plugins.get(pluginId)
      return plugin && { plugin, revoked: !plugin.state.ok && plugin.state.revoked !== undefined }
    },
    project: (projectId) => registry.enablementRecord(projectId),
    disabledBundled: () => registry.app.data.disabledBundled,
    endRoomsOfPluginsOff: (offWhy) => rooms.endRoomsOfPluginsOff(offWhy)
  })
  const plugins = new PluginInstaller({
    dataDir,
    bundled: bundledPluginSpecs(bundledDir, process.env, app.isPackaged),
    index: pluginIndex,
    themes,
    env: async () => {
      await loginEnvReady
      return loginEnv
    },
    reloadHosts: (id) => hosts.reloadPlugin(id),
    beforeLink: (id) => registry.forgetPluginRepo(id),
    secrets: pluginSecrets,
    // `pluginLimits` is defined further down: this only runs on an uninstall, long after.
    limits: { forget: (pluginId) => pluginLimits.forget(pluginId) },
    // The same for its notes and Ask chats (made further down, with the overlay manager).
    notes: { removePlugin: (pluginId) => notesRef.current?.removePlugin(pluginId) },
    asks: { removePlugin: (pluginId) => asksRef.current?.removePlugin(pluginId) },
    // Its tab switches leave every open tab, every plan still queued for restore and every project record, open or not
    // (`tabs`, `restorer` and `toggleDefaults` are defined further down; this only runs on an uninstall).
    tabToggles: {
      removePlugin: (pluginId) => {
        tabs.dropPluginToggles(pluginId)
        restorer.dropPluginToggles(pluginId)
        registry.dropPluginToggles(pluginId)
        // Its "Turn on in new tabs" defaults too (app.json), and every window's menu then.
        if (toggleDefaults.removePlugin(pluginId)) sendToggleCatalogs()
      }
    },
    revocation: (plugin) => marketplace.revocationFor(plugin),
    // A plugin revoked at load is seen before `ready`, when a Notification cannot be shown yet.
    // `coreNotices` is declared further down: this only runs after load() has started, i.e. after it exists.
    onRevoked: (revoked) =>
      void app.whenReady().then(() => {
        if (!server) return coreNotices.show({ kind: 'revoked', text: revocationNotice(revoked) })
        // One line per plugin, with no index text (the reason stays on the Plugins page).
        for (const line of revocationNoticeLines(revoked)) coreNotices.show({ kind: 'revoked', text: line })
      }),
    // The linked folders to watch follow the plugin set (`devWatch` is defined below; the
    // installer calls this only after load() has started, i.e. after start() has run through).
    // The generated Claude plugin tree too: an installed or linked plugin's skills are copied, an
    // uninstalled one's removed, before the install call resolves (a tab opened next has them).
    onChange: () => {
      devWatch.sync()
      claudePluginsBuilds.changed()
      // An uninstalled or revoked plugin's rooms end (a no-op until the plugins loaded).
      roomsGate.sweep()
      // Remote views get a prefix per installed plugin (web/plugin-pages.ts); a new one needs its own.
      webConnections.pathsChanged()
    }
  })
  /**
   * restore.ts PluginAvailable: a plugin's saved command tab comes back only while the plugin is
   * installed (in the index; bundled ones included) and not revoked. `get` computes the revocation
   * from the cached marketplace indexes on every call (installer.ts view), so it is right already
   * before load() has finished and after a background refresh revoked something. A plugin that is
   * merely off in this project, or whose manifest fails, keeps its tab: it is still the person's
   * plugin, and Restart only runs the argv the tab already shows.
   */
  const pluginAvailable = (pluginId: string): boolean => {
    const plugin = plugins.get(pluginId)
    return plugin !== undefined && (plugin.state.ok || plugin.state.revoked === undefined)
  }
  // Plugin hosts wait for this: before it, every plugin looks uninstalled.
  let pluginsLoadFailed = false
  const pluginsLoaded: Promise<void> = plugins.load().catch((err: unknown) => {
    pluginsLoadFailed = true
    console.error('loading plugins failed', err)
  })
  void pluginsLoaded.then(() => claudePluginsBuilds.start())
  // Once: stored project values equal to their schema default become "use global" (design-next
  // §5.2, settings/project-defaults-migration.ts). After the load, as it needs the manifests; a host
  // started before it sees the same values (the global value starts as that default).
  void pluginsLoaded.then(() => {
    // A failed load leaves no manifest to read a default from: not marked done, so the next start retries.
    if (pluginsLoadFailed) return
    try {
      migrateProjectDefaults({
        app: registry.app,
        projects: registry,
        projectSchemaOf: (pluginId) => {
          const p = plugins.get(pluginId)
          return p?.state.ok === true ? p.manifest?.contributes?.settings?.project : undefined
        }
      })
    } catch (err) {
      console.error('migrating project settings to global values failed', err)
    }
  })
  void marketplace.refresh()
  marketplace.startPeriodicRefresh()
  const commands = new CommandRegistry(
    process.platform === 'darwin' || process.platform === 'win32' ? process.platform : 'linux',
    () => registry.app.data.keyOverrides,
    // The new-tab menu entries as key-table commands, straight from the stores rather than through
    // TabCommandsService.list: that throws for a project with no record, and the table is also
    // asked for '' (AppMenu with the picker or nothing focused), where the app-wide ones still count.
    (projectId) => ({
      app: tabCommandsOf(registry.app.data.tabCommands),
      project: tabCommandsOf(registry.get(projectId)?.tabCommands)
    }),
    // Page tab keys of the project's plugins, for Settings › Keybindings' clashes only (the app's
    // command wins there, page-tab-keys.ts). `enabledIds` and `plugins` exist by the time anyone asks.
    (projectId) => {
      if (projectId === '') return []
      const out: Array<{ label: string; keys: readonly string[] }> = []
      for (const id of enabledIds(projectId)) {
        const manifest = plugins.get(id)?.manifest
        for (const t of manifest?.contributes?.tabs ?? []) {
          if (t.keys && t.keys.length > 0) out.push({ label: `${manifest?.name ?? id} ${t.type} tabs`, keys: t.keys })
        }
      }
      return out
    }
  )
  // Set on before-quit: from then on closing windows is not the user ending their tabs.
  let quitting = false
  /** The Downloads folder's stale save temps are swept once, before the first remote download. */
  let sweptDownloads = false
  // Set when server mode's start order failed (server-start.ts): will-quit ends the run with status 1.
  let startFailed = false
  // ctx.files.reveal / openWithSystem / trash (files/system-files.ts): `shell` through its adapter.
  // The Move to Trash confirm (asks/shared-asks.ts chooseAsk): in server mode, or on the
  // desktop while a browser view is attached, an in-page shared ask on every view of the window
  // (first answer wins, `trash.settled` to the others, 5 min then not moved); otherwise the native
  // box as a sheet on the project's window, which in a test run is QueuedTrashConfirm, driven by the
  // `answerTrash` and `trashDialogs` hooks (never in server mode: the queued fake would answer what
  // the browser should). The e2e replaces the three `shell` calls with recorders. Lambdas: `windows`
  // is defined just below.
  const testTrashConfirm = testRun ? new QueuedTrashConfirm() : undefined
  const trashAsks = new TrashAsks({
    send: (windowId, ask) => views.toWindow(windowId, 'trash.ask', ask),
    settled: (windowId, requestId) => views.toWindow(windowId, 'trash.settled', { requestId })
  })
  // A server's browser asking to remove a room member (design-rooms.md §5): the same shared ask on every view of the
  // window (first answer wins, `rooms.removeSettled` to the others, replayed in `ready`, 5 min then not removed).
  const roomRemoveAsks = createRoomRemoveAsks(views)
  const systemFiles = new SystemFiles({
    projectPath: (projectId) => registry.get(projectId)?.path,
    windowOf: (projectId) => windows.windowIdOf(projectId),
    shell: electronSystemShell,
    confirmTrash: chooseAsk({
      server,
      hasRemoteView: hasOwnerRemoteView,
      shared: trashAsks.ask,
      native:
        testTrashConfirm?.confirm ??
        electronConfirmTrash({
          windowOf: (windowId) => BrowserWindow.fromId(windowId) ?? undefined,
          showMessageBox: (parent, options) => dialogs.showMessageBox(parent, options)
        })
    })
  })
  // Closing a window that browsers have open asks first (design-web.md §5.6, windows/close-dialog.ts):
  // close for everyone, or keep it running hidden for them. In a test run the dialog is
  // QueuedCloseAsk, driven by the `answerWindowClose` and `windowCloseAsks` hooks.
  const testCloseAsk = testRun ? new QueuedCloseAsk() : undefined
  // Unsaved page tab changes at a window close or a quit (windows/unsaved-dialog.ts, design-editor.md
  // §1): a native box on the desktop, none in server mode (no close button; its quit is a stop
  // signal; a browser's Close project asks in the page). A test run answers with QueuedUnsavedAsk,
  // driven by the `answerUnsaved` and `unsavedAsks` hooks.
  const testUnsavedAsk = testRun ? new QueuedUnsavedAsk() : undefined
  const askUnsaved: AskUnsaved | undefined = server
    ? undefined
    : (testUnsavedAsk?.ask ??
      electronAskUnsaved({
        windowOf: (windowId) => BrowserWindow.fromId(windowId) ?? undefined,
        showMessageBox: (parent, options) => dialogs.showMessageBox(parent, options)
      }))
  /** The titles of a project window's page tabs with unsaved changes in any view. */
  const unsavedOfWindow = (windowId: number): string[] => {
    const projectId = windows.projectWindows().find((w) => w.windowId === windowId)?.projectId
    return projectId === undefined ? [] : tabs.unsavedTitles(projectId)
  }
  // Desktop views of windows kept running hidden: their own `tabs.visibility` cannot mark them
  // visible again (a hidden renderer is throttled and must never size a tab, terminal-sizes.ts);
  // only the window being shown again does.
  const hiddenDesktopViews = new Set<ViewId>()
  // Remote desktop (design-remote-desktop.md): the picker's saved servers, each built-in SSH server's
  // link (the app's own `ssh2` connection and loopback listener; no `ssh` is spawned) and the
  // sandboxed windows on a server's web client. Desktop only: a server has no screen to open
  // them on, so in server mode none of it exists and the `remote.*` handlers refuse. A remote window
  // is no project window: WindowManager only counts it (its lifecycle rules), it is never a sender,
  // never restored and never in the open list. The lambdas reach `windows` and `sendToWindow`
  // (defined below) only from window events and IPC calls, after start.
  const remote = server
    ? undefined
    : (() => {
        const store = new RemoteServerStore({ app: registry.app, secrets: secretStore })
        // A test run saves remote downloads under the data dir (`testDownloadsDir`).
        const factory = new ElectronRemoteWindowFactory({
          version: app.isPackaged ? app.getVersion() : BUILD_VERSION,
          ...(testDownloadsDir !== undefined ? { downloadsDir: testDownloadsDir } : {}),
          log: warnLog
        })
        // `remote.changed` goes to the open picker only, through the view registry like `projects.changed`.
        const changed = (): void => {
          const picker = windows.pickerWindowId
          if (picker !== undefined) sendToWindow(picker, 'remote.changed', undefined)
        }
        const probe = (port: number): ReturnType<typeof probeTunnel> => probeTunnel(port)
        const service: RemoteService = new RemoteService({
          store,
          windows: {
            open: (serverId, request) => remoteWindows.open(serverId, request),
            countOf: (serverId) => remoteWindows.countOf(serverId),
            // A rename: the window titles and the machine chips' names follow.
            refreshTitles: (serverId) => {
              remoteWindows.refreshTitles(serverId)
              machineStatus.refresh()
            },
            forget: (serverId) => remoteWindows.forget(serverId)
          },
          // One link per server. The login env carries the person's SSH_AUTH_SOCK (a GUI start may have
          // none in process.env); the service awaits it before a link's first call.
          link: (serverId, view) => new SshLink({ serverId, store: view, home: homedir(), env: () => loginEnv }),
          probe,
          ready: () => loginEnvReady,
          clearSession: (serverId) => factory.clearSession(serverId),
          // A guest invite's pin is checked against what the host presents now (D-29).
          peerCertificate: (origin) => peerCertificateSha256(origin),
          // The key file Browse button: the native dialog as a sheet on the picker.
          pickFile: async (windowId, defaultPath) => {
            const options: OpenDialogOptions = { title: 'Choose a private key file', defaultPath, properties: ['openFile', 'showHiddenFiles'] }
            const result = await dialogs.showOpenDialog(BrowserWindow.fromId(windowId) ?? undefined, options)
            const path = result.filePaths[0]
            return result.canceled || !path ? undefined : path
          },
          home: homedir(),
          opened: () => windows.remoteWindowOpened(),
          onChanged: changed,
          log: warnLog
        })
        // The machine chips' data (design-remote-desktop.md §4.1, machine-status.ts): each server with a
        // remote window open is asked its session counts through its partition, every 5 s. Plugins
        // read it through ctx.sessions.machines (host-api.ts; the hosts' deps below).
        const machineStatus: MachineStatus = new MachineStatus({
          servers: () => remoteWindows.serverIds(),
          // The person's own name only: a default name is the server's address (machine-status.ts).
          name: (serverId) => {
            const record = store.get(serverId)
            return record === undefined ? undefined : (chosenServerName(record) ?? null)
          },
          fetch: (serverId, path) => remoteWindows.fetchFromServer(serverId, path),
          log: warnLog
        })
        const remoteWindows: RemoteWindows = new RemoteWindows({
          factory,
          store: notifyingStore(store, changed),
          // The loopback block by address: a name a server's page names is resolved here first.
          localAddresses: new LocalAddressCheck({ lookup: systemLookup, interfaceAddresses: systemInterfaceAddresses }),
          // A link the server's page opens: the person's own browser, for no window of ours ('app').
          openExternal: (url) => openExternal(url, 'app'),
          mintToken: (record) => service.mintToken(record),
          onAllClosed: (serverId) => service.allClosed(serverId),
          // My own tunnel: each load main makes probes the local port first (tunnel-probe.ts).
          gate: tunnelGate(probe),
          onChanged: () => {
            windows.remoteWindowsChanged()
            changed()
            // A server's first window starts its polling, its last one stops it.
            machineStatus.sync()
          },
          // A remote project page going back to the server's picker: the desktop picker instead.
          showPicker: () => windows.showPicker(),
          // The web client's "This computer" chip: the last focused local project window.
          focusLocal: () => windows.focusLastLocal(),
          // The person closing a remote window whose page holds unsaved page tab text: the unsaved
          // box, naming the window (remote-windows.ts "Unsaved page tabs"); desktop only, as `remote`.
          ...(askUnsaved ? { askUnsaved: (windowId: number, title: string) => askUnsaved(windowId, [title], 'remote') } : {}),
          // A server's download saved to the desktop's Downloads (remote-windows.ts "Downloads",
          // design-download.md §3.3): a native notice in main's own words, whose action shows the file in
          // the file manager (electron-shell.ts), never opens it. `notifier` is defined below; this runs
          // only once a download ends.
          downloads: {
            dir: () => {
              const dir = factory.downloadsDir()
              // Neither the test run's folder nor, on Linux, the desktop's own is sure to exist.
              mkdirSync(dir, { recursive: true })
              if (!sweptDownloads) {
                sweptDownloads = true
                void sweepDownloadTemps(dir)
              }
              return dir
            },
            notice: (text, saved) => {
              if (saved === undefined) {
                showNotification(text)
                return
              }
              const actionLabel = process.platform === 'darwin' ? 'Show in Finder' : 'Show in folder'
              void notifier.wait({ title: 'cc-cockpit', body: text, actionLabel }).then((clicked) => {
                if (clicked) electronSystemShell.showItemInFolder(saved)
              })
            }
          },
          log: warnLog
        })
        return { service, windows: remoteWindows, machines: machineStatus }
      })()
  const windows = new WindowManager({
    // A link a window's page asks to open (the reviewer's mail frame) comes from its desktop page.
    // A mail's own link (`page`): in server mode only a notice to click, never opened at once.
    // `server`: the factory never shows a window (the hidden page) and unthrottles its page (create-window.ts).
    factory: new ElectronWindowFactory(
      (url, windowId) => openExternal(url, { windowId, viewId: desktopViewId(windowId) }, { page: true }),
      server,
      // The mail-frame rule (mail-frame-links.ts): a srcdoc child of an open html overlay's page. `overlays` is made
      // further down; this runs only when a page opens a link.
      (windowId, url) => overlays.isOverlayPage(windowId, url)
    ),
    registry,
    platform: process.platform,
    quit: () => app.quit(),
    views,
    // One name per device with a live browser view of the window. `webConnections` is defined
    // further down; this runs on a window's close, long after startup.
    remoteDevices: (windowId) => {
      const names = new Set<string>()
      for (const viewId of views.viewsOf(windowId)) {
        if (isRemoteViewId(viewId)) names.add(webConnections.deviceName(viewId) ?? 'a browser')
      }
      return [...names]
    },
    // Server mode (design-web.md §9.8): the hidden page is a state of its own; the manager never
    // focuses, shows or hides it, makes no picker, reloads a crashed page, and asks no close (nobody
    // can press the close button), so no askClose is wired there at all.
    server,
    askClose: server
      ? undefined
      : (testCloseAsk?.ask ??
        electronAskClose({
          windowOf: (windowId) => BrowserWindow.fromId(windowId) ?? undefined,
          showMessageBox: (parent, options) => dialogs.showMessageBox(parent, options)
        })),
    // Page tabs with unsaved changes ask before the window closes (design-editor.md §1).
    unsavedTabs: unsavedOfWindow,
    ...(askUnsaved ? { askUnsaved } : {}),
    // Remote desktop windows count for the picker and quit rules and for focusAny (design-remote-desktop.md §4).
    remoteWindowCount: () => remote?.windows.count() ?? 0,
    focusRemoteWindow: () => remote?.windows.focusAny() ?? false,
    onWindowVisibility: (windowId, visible) => {
      const viewId = desktopViewId(windowId)
      if (visible) hiddenDesktopViews.delete(viewId)
      else hiddenDesktopViews.add(viewId)
      tabs.viewVisible(viewId, visible)
      // Terminal overlays follow the same marks: a hidden view never answers their queries.
      overlays.viewVisible(viewId, visible)
    },
    // The window's plugin host (host-manager.ts); `hosts` is defined below, windows open after ready.
    // Runs after startup only (a window event), by which time sendToWindow below exists.
    onFullScreenChanged: (windowId, fullScreen) => sendToWindow(windowId, 'window.state', { fullScreen }),
    // Read at each project window's creation (transparency is creation-only in Electron), straight
    // from app.json with the defaults applied, like the key overrides above.
    projectWindowLook: () => {
      const { transparent, blur } = windowBackgroundOf(registry.app.data.windowBackground)
      return { transparent, blur }
    },
    onProjectOpened: (projectId, windowId) => {
      hosts.open(projectId, windowId).catch((err: unknown) => console.error('plugin host start failed', err))
      // The desktop page is the owner at this computer (presence.ts): its selection and typing count from now on.
      // Not in server mode, where the window is the hidden page and nobody sits at it.
      if (!server) presence.viewJoined(desktopViewId(windowId), projectId, 'owner')
      // The first Claude tab (first-tab.ts) is for a window with nothing to bring back. Launch
      // queues the restore plan before opening the window, so hasPending is already accurate. The
      // saved record counts too: a project whose folder was missing at launch keeps its tabs (and
      // their Claude session ids) in the record, and opening it later starts it empty; a tab
      // started on its own would rewrite that record (tabsChanged) and drop them unasked.
      const saved = registry.get(projectId)
      firstTab.arm(
        projectId,
        windowId,
        restorer.hasPending(projectId) || (saved !== undefined && buildRestorePlan(saved, pluginAvailable).length > 0)
      )
    },
    onProjectClosed: (projectId, windowId, reopening) => {
      // A reopen (window.reopen: Settings › Window's "Reopen window") closes the window to make it
      // again from the current settings. Its tabs come back in the new one as after a restart, so
      // they are saved and queued here, while still live and before tabs.closeProject kills them;
      // WindowManager opens the new window right after this returns, so onProjectOpened below
      // already sees the plan (no first Claude tab), as at launch. The kills that follow never
      // rewrite the record: closeProject drops each tab before terminating it, and an exit of a
      // tab TabManager no longer knows is ignored (no tabsChanged, no close-on-exit).
      if (reopening) restorer.requeue(projectId)
      // Its groups die with its tabs (after the requeue, which saved and queued them): no snapshot
      // for each tab the close below kills.
      tabGroups.closeProject(projectId)
      // Deactivate (5 s cap), then kill. While quitting this is best effort: the app may exit
      // first, so hosts.disposeAll() (will-quit) also kills hosts still deactivating here.
      hosts.close(projectId).catch((err: unknown) => console.error('plugin host stop failed', err))
      // Its secret settings need not stay decrypted while the project is closed (a reopen
      // decrypts them again before the new host starts, hostPlugins).
      pluginSecrets.evictProject(projectId)
      firstTab.disarm(projectId)
      tabs.closeProject(projectId)
      // Its view's hidden mark (terminal sizes) goes with it; its tabs' sizes went with the tabs.
      // So do the desktop page's slot instances and the settings page it held (panel-ports.ts).
      tabs.viewGone(desktopViewId(windowId))
      tabGroups.viewGone(desktopViewId(windowId))
      panelPorts.viewGone(desktopViewId(windowId))
      hiddenDesktopViews.delete(desktopViewId(windowId))
      overlays.viewGone(desktopViewId(windowId))
      // No window, no selection: a reopened window reports its own once its page loads. Every
      // view's selection of it goes first, so a remote view closing after this hands nothing back.
      selections.closeProject(projectId)
      // Its presence goes, the desktop page's view first (browser views leave with their sockets), on a quit and a
      // reopen too.
      presence.viewLeft(desktopViewId(windowId))
      presence.projectClosed(projectId)
      sessions.setActive(projectId, undefined)
      // The user closed the window: its tabs are over, so is their record. While quitting the
      // same callback runs for every window and the saved tabs are exactly what must stay; on a
      // reopen they were just queued for the new window.
      if (!quitting && !reopening) {
        restorer.clear(projectId)
        // With the records gone nothing can rebind the project's room members (their tabs went `gone` above, members
        // kept as for a quit): they leave as on the person's close (design-rooms.md §1). A reopen's members rebind in the
        // new window and their room comes back paused (RoomRegistry.rebind).
        rooms.projectClosed(projectId)
      }
      commands.closeProject(projectId)
      appMenu.refresh()
      layouts.closeProject(projectId)
      // Every overlay of the window is dismissed (its opener gets that result), its programs
      // killed and its views closed.
      overlays.closeWindow(windowId)
      pageTabDiscuss.forget(windowId)
      // Its webview panels' views close too, and their preview tokens stop serving.
      webviews.closeWindow(windowId)
      webviewViewers.closeWindow(windowId)
      // A plugin's close waiting on this window's dialog is answered: not closed by it.
      closeAsks.windowClosed(windowId)
      guestCloseAsks.windowClosed(windowId)
      linkAsks.windowClosed(windowId)
      trashAsks.windowClosed(windowId)
      // Its `ccc download` offers end (settled for every view) and an accepted one's Try again with them.
      downloads.windowClosed(windowId)
      // Its uploads end (design-upload.md §3.4): the live request cut, every temp deleted (by the writer's own
      // descriptors and paths, not through the project folder, which this window no longer has).
      void uploads.dropWindow(windowId).catch((err: unknown) => warnLog(`uploads: ending a closed window's uploads failed: ${errorText(err)}`))
      roomRemoveAsks.windowClosed(windowId)
      // Its in-page notices end as dismissed (server mode; a plugin waiting on one is told now).
      pageNotices?.windowClosed(windowId)
    },
    // The folder went missing between the close and the new window (WindowManager logs it): the
    // project is closed after all. Its queued plan goes, as when a launch cannot open a window;
    // the saved record stays, so the tabs come back when the project is opened again (relink
    // drops them, restore.ts says why).
    onReopenFailed: (projectId) => restorer.discard(projectId)
  })
  // File > Open Folder's accelerator follows the focused window's key table (AppMenu says why);
  // refreshed on focus and blur (below), on key overrides (keysChanged), on plugin commands coming
  // and going, and when a project closes. A menu accelerator wins over the renderer, so a stale
  // one would keep a rebound Cmd+O opening the dialog (and the command moved onto it never fire).
  const appMenu = new AppMenu({
    // A remote desktop window has no sender here, so it gets the core table '' (focusedProjectIdOf).
    focusedProjectId: (leaving) => focusedProjectIdOf(BrowserWindow.getFocusedWindow(), leaving, (id) => windows.resolveSender(id)),
    view: (projectId) => commands.view(projectId),
    openFolder: () => {
      openFolderDialog(BrowserWindow.getFocusedWindow() ?? undefined).catch((err: unknown) =>
        console.error('open folder failed', err)
      )
    },
    // The focused project window is the caller (a modal parent); none focused (the picker itself,
    // another app): a standalone picker, as at start.
    openProject: () => {
      const win = BrowserWindow.getFocusedWindow()
      const sender = win && !win.isDestroyed() ? windows.resolveSender(win.webContents.id) : undefined
      windows.showPicker(sender?.kind === 'project' ? sender.windowId : undefined)
    }
  })
  // Computed once: the path the server binds and the path exported to tabs (CC_COCKPIT_SOCK)
  // must be the same string, and the CLI recomputes it from the same inputs (paths.ts).
  const uid = process.getuid?.() ?? 'nouid'
  const sock = socketPath(dataDir, process.env, uid, tmpdir())
  /**
   * Send an event to every view of the window that shows a project (none, or one mid-close, is
   * skipped: a window mid-close has left the registry; its tabs are being killed anyway).
   */
  const sendToProject = (projectId: string, channel: EventChannel, payload: unknown): void =>
    views.toProject(projectId, channel, payload)
  /** Send an event to every view of a window by id (a closed or closing one is skipped). */
  const sendToWindow = (windowId: number, channel: EventChannel, payload: unknown): void => {
    views.toWindow(windowId, channel, payload)
  }
  /**
   * A view's device name as pages show it (TabInfo.typedBy, an html overlay's or settings page's
   * holder): a browser by its device's name (`webConnections` exists by the time anyone asks). A
   * browser may name its device "Desktop": the label is all a page shows, so a browser never reads
   * as the desktop.
   */
  const viewDevice = (viewId: ViewId): string => {
    if (!isRemoteViewId(viewId)) return 'Desktop'
    const name = webConnections.deviceName(viewId) ?? 'a browser'
    return name.trim().toLowerCase() === 'desktop' ? 'Desktop (browser)' : name
  }
  // ctx.sessions.close's asks to a window's tab pane (close-asks.ts): shown on every view of the
  // window, settled by the first `sessions.closeAnswer` from any of them (then every view hears
  // `sessions.closeSettled`), or false when it closes or the wait runs out. False at once when no
  // view of the window took the ask (nobody could answer it).
  // A guest's close of a tab it did not open, asked of the owner's views (D-9, tabs/guest-close-asks.ts): every view
  // of the window gets it (guests' sinks drop it), the first owner answer wins; the router sends the answers. The
  // outcome goes to the asking guest's own views of the window, matched by the view's bound guest id.
  const guestCloseAsks = createGuestCloseAsks({
    toWindow: (windowId, channel, payload) => views.toWindow(windowId, channel, payload),
    toGuest: (windowId, guestId, channel, payload) => {
      for (const viewId of views.viewsOf(windowId)) {
        const who = views.whoOf(viewId)
        if (who !== undefined && who !== 'owner' && who.guest === guestId) views.toView(viewId, channel, payload)
      }
    }
  })
  const closeAsks = new CloseAsks({
    send: (windowId, ask) => views.toWindow(windowId, 'sessions.closeAsk', ask),
    settled: (windowId, requestId) => views.toWindow(windowId, 'sessions.closeSettled', { requestId }),
    // Guests' views are left out of the "every live view declined" count (design-guests §9).
    ownerView,
    // A view's Close won the ask: main closes the tab (a view only answers), as `tabs.close` does,
    // and the window's other views hear `tabs.removed`; the answering view drops it on the reply.
    close: (windowId, viewId, tabId) => {
      const projectId = windows.projectWindows().find((w) => w.windowId === windowId)?.projectId
      if (projectId === undefined) return false
      const gen = tabs.list(projectId).find((t) => t.id === tabId)?.gen
      // Already gone (its process ended cleanly with the dialog up, tabs.removed): what the plugin asked for.
      if (gen === undefined) return true
      tabs.close(projectId, tabId)
      views.toOthers(windowId, viewId, 'tabs.removed', { tabId, gen })
      return true
    },
    unsaved: (windowId, tabId) => {
      const projectId = windows.projectWindows().find((w) => w.windowId === windowId)?.projectId
      return projectId !== undefined && tabs.pageUnsaved(projectId, tabId)
    },
    viewsOf: (windowId) => views.viewsOf(windowId)
  })
  // `ccc plugin link`'s confirm while a browser view is attached (link-asks.ts): an in-page dialog on
  // every view of the window, first `links.answer` wins, but on the desktop only the desktop view can
  // Allow (a browser may Deny). With no browser view the native dialog is used. In server mode always
  // this ask, and any signed-in view is the owner and may Allow (design-web.md §9.6); the hidden page
  // is a view too, so with no browser attached the ask waits for one (5 min).
  const linkAsks = new LinkAsks(
    {
      send: (windowId, ask) => views.toWindow(windowId, 'links.ask', ask),
      settled: (windowId, requestId) => views.toWindow(windowId, 'links.settled', { requestId })
    },
    LINK_ASK_MS,
    { server }
  )
  // ctx.sessions.close's body (HostApi checked the tab is the project's); a function so the test
  // hook `pluginCloseTab` runs the very same path.
  const closeTabForPlugin = (windowId: number, projectId: string, tabId: string): Promise<boolean> => {
    const tab = tabs.list(projectId).find((t) => t.id === tabId)
    if (!tab) return Promise.resolve(false)
    if (closeWillAsk(tab, appearance.confirmTabClose())) windows.focusProject(projectId)
    return closeAsks.ask(windowId, tabId)
  }
  /** The command a chord fires in a project window (main's registry, the user's overrides applied). */
  const commandForChord = (windowId: number, chord: string): string | undefined => {
    const projectId = windows.projectWindows().find((w) => w.windowId === windowId)?.projectId
    if (projectId === undefined) return undefined
    return commands.view(projectId).commands.find((c) => c.key === chord)?.id
  }
  // The overlay stack of every project window. Terminal overlays get the login env like tabs do,
  // with the overlay's own window token (minted by the manager; never a session token: an
  // overlay's program is not a Claude tab) and the socket while main listens on it.
  // Native views main made (url overlays, webview panels), for the test hook `nativeViewsMade`: in
  // server mode `urlOverlays` and `webviews` (views placed on a screen) stay 0 (design-web.md §9.9);
  // its webview panels are off-screen pages instead, counted apart. Counted at the factories, so no
  // path is missed.
  const nativeViewsMade = { urlOverlays: 0, webviews: 0, offscreenWebviews: 0 }
  // The overlay page's own window.open or cross-site navigation (`page`: a notice, never opened at once).
  const urlViewFactory = new ElectronUrlViewFactory((url, windowId) => openExternal(url, { windowId }, { page: true }))
  // Discuss with Claude (design-next §3.5) and Ask Claude from a page tab (design-editor.md §4): the
  // window's own project's Claude tabs only, the send gate, and main's own new-tab path (`sessions`,
  // `tabs` are defined below; these run on a click).
  const discussSessions: DiscussSessions = {
    isClaudeTab: (windowId, tabId) => {
      const projectId = projectOfWindow(windowId)
      const entry = sessions.get(tabId)
      return projectId !== undefined && entry?.projectId === projectId && entry.status !== 'ended'
    },
    notReady: (tabId) => sessions.get(tabId)?.status === 'idle',
    // Discuss names its origin (`core`, overlay-manager.ts, page-tab-discuss.ts): passed through, not chosen here.
    // A guest's text carries its id, so the registry checks its access again when the gate dequeues it (03e A).
    send: (tabId, text, origin, guestId) => (guestId === undefined ? sessions.send(tabId, text, origin) : sessions.send(tabId, text, origin, guestId)),
    // A queued Discuss text settled (spec-review S12): Discuss removes the notes it sent only once it was typed in.
    onSettled: (itemId, fn) => sessions.onSettled(itemId, fn),
    openSession: async (windowId, prompt, guestId) => {
      const projectId = projectOfWindow(windowId)
      if (projectId === undefined) throw new Error('the window is gone')
      // The ctx.sessions.open prompt rule: control bytes out, capped, no leading / ! # &. A guest's is tagged as
      // its tab (D-21); the router's openGuestTab around this call keeps the cap and notes it.
      const options = { prompt: prepareText(prompt), ...(guestId === undefined ? {} : { openedByGuest: guestId }) }
      const tab = await openClaudeTab(projectId, options, windowId, false)
      return { tabId: tab.id }
    },
    liveTabs: (windowId) => {
      const projectId = projectOfWindow(windowId)
      return projectId === undefined ? [] : tabs.list(projectId).map((t) => t.id)
    },
    // A guest's new session whose access ended while it opened: it was announced, so every view hears it go too.
    closeTab: (windowId, tabId) => {
      const projectId = projectOfWindow(windowId)
      if (projectId === undefined) return
      const gen = tabs.list(projectId).find((t) => t.id === tabId)?.gen
      tabs.close(projectId, tabId)
      if (gen !== undefined) sendToProject(projectId, 'tabs.removed', { tabId, gen })
    },
    // A guest's Discuss selects in its own view only (design-guests §7): never the owner's selection. The tab is told
    // to that view first: a guest with a selected-tabs scope had its `tabs.added` dropped (announced before the
    // router noted the new session as the guest's, D-21), and a page selects only a tab it has.
    selectTab: (windowId, tabId, view) => {
      if (view === undefined) return sendToWindow(windowId, 'tabs.select', { tabId })
      const projectId = projectOfWindow(windowId)
      const tab = projectId === undefined ? undefined : tabs.list(projectId).find((t) => t.id === tabId)
      if (tab) views.toView(view, 'tabs.added', tab)
      views.toView(view, 'tabs.select', { tabId })
    },
    // The window's own project's override, else the global one; read now, at send time.
    prompt: (windowId) => {
      const projectId = projectOfWindow(windowId)
      return effectiveDiscussPrompt(
        projectId === undefined ? undefined : registry.get(projectId)?.discussPrompt,
        registry.app.data.discussPrompt
      )
    }
  }
  // A guest's copies of perView overlays read the guest services, built further down (they need `overlays`);
  // set there before any view can connect. Until then no guest copy is admitted (fail closed).
  const overlayCopyWiring: { sources?: () => OverlayCopySources } = {}
  const overlays: OverlayManager = new OverlayManager({
    backend: new NodePtyBackend(),
    // Server mode: the hidden page never sizes a terminal overlay nor answers it (design-web.md §9.8),
    // and a url overlay is refused at its open (§9.9).
    server,
    // A guest's view never holds an html overlay's page (design-guests §9); it sees an overlay by its origin.
    ownerView,
    views: {
      create: (windowId, url, onChord, onGone, onLoaded) => {
        nativeViewsMade.urlOverlays++
        return urlViewFactory.create(windowId, url, onChord, onGone, onLoaded)
      },
      focusWindow: (windowId) => urlViewFactory.focusWindow(windowId)
    },
    // main's own table, not BrowserWindow.fromId: the picker is a window too, and a closing
    // project window leaves this table before onProjectClosed runs closeWindow.
    isWindowOpen: (windowId) => windows.projectWindows().some((w) => w.windowId === windowId),
    // `socket` is defined below; this runs at spawn time only (as the tabs' sock()).
    env: (token): Record<string, string> =>
      buildPtyEnv(loginEnv, { binDir: paths.binDir, tab: { token, sock: socket.listening ? sock : undefined } }),
    emit: (windowId, channel, payload) => {
      // A webview panel's native view would paint over the overlay (and over a url overlay's own
      // view): the window's views hide while its stack is not empty, before the page draws it.
      // An overlay the opener hid from the desktop's copy is off that stack, so it does not count (coversDesktop).
      if (channel === 'overlays.updated') webviews.setWindowCovered(windowId, overlays.coversDesktop(windowId))
      sendToWindow(windowId, channel, payload)
    },
    // An html overlay's page lives in one view (design-web.md §5.4): its messages go there only.
    emitToView: (viewId, channel, payload) => {
      return views.toView(viewId, channel, payload)
    },
    isViewLive: (viewId, windowId) => views.windowOf(viewId) === windowId,
    // Server mode: who holds an html overlay with no browser origin (design-web.md §9.8): the
    // window's browser that acted last (`selections`, defined below; this runs at an open or a
    // view's leaving), then the others in attach order. Never the hidden page.
    browserViews: (windowId) => {
      const live = views.viewsOf(windowId).filter((v) => isRemoteViewId(v))
      const last = selections.lastActing(live)
      return last === undefined ? live : [last, ...live.filter((v) => v !== last)]
    },
    deviceOf: (viewId) => viewDevice(viewId),
    lineageOf: (viewId) => webConnections.lineageOf(viewId),
    commandForChord,
    // `hosts` is defined below; these run once a typed overlay is open (design-next §3.3).
    typeButtons: (windowId): OverlayTypeButtons | undefined => hosts.overlayButtons(windowId),
    pluginTitle: (pluginId) => plugins.get(pluginId)?.manifest?.name ?? pluginId,
    discuss: discussSessions,
    // perView copies (docs/design-overlay-views.md §5): owner views always get one (D-1, the manager never
    // asks for them); a guest's view by the §4 rule, read live on every connect and every page message
    // (`guestStore`, `pluginGuestAccess`, defined below): the opener and every plugin it was opened for
    // visible to that guest, not hidden by it, and the opener's guest port not `none` (one-way for a read
    // guest of a plugin that is not guests.aware, D-17). The hidden page is refused by the manager itself.
    mayConnectCopy: (windowId, overlayId, viewId) => {
      const sources = overlayCopyWiring.sources
      return sources !== undefined && mayConnectCopyOf(sources())(windowId, overlayId, viewId)
    },
    copyPort: (windowId, overlayId, viewId) => {
      const sources = overlayCopyWiring.sources
      return sources === undefined ? 'none' : overlayCopyPortOf(sources())(windowId, overlayId, viewId)
    },
    // A guest's hide is kept under the guest (a reconnect is a new view), main's own record of the view.
    guestOf: (viewId) => {
      const who = views.whoOf(viewId)
      return who === undefined || who === 'owner' ? undefined : who.guest
    },
    // A not-ready copy dropped for an overflowing queue: that view's shell reloads its page as a new copy (Task 8).
    reloadCopy: (viewId, _windowId, overlayId, copy) => {
      views.toView(viewId, 'overlays.reload', { overlayId, copy })
    },
    // Discuss sends an overlay's notes as their own part (task 03); read at each Send, with the window's project.
    notes: (windowId) => {
      const api = notesRef.current
      const projectId = projectOfWindow(windowId)
      return api && projectId !== undefined ? { api, projectId } : undefined
    }
  })
  // Notes and Ask in main (shared/design.md §3, §5; 00 contract: the services are tasks 03 and 02). Main's own tables
  // only: a project's window and folder, never a payload's.
  const windowOfProject = (projectId: string): number | undefined =>
    windows.projectWindows().find((w) => w.projectId === projectId)?.windowId
  notesRef.current = createNotesApi({ dataDir, log: warnLog, overlays, windowOfProject })
  asksRef.current = createAskApi({
    dataDir,
    log: warnLog,
    overlays,
    projectRoot: (projectId) => registry.get(projectId)?.path,
    projectOfWindow: (windowId) => windows.projectWindows().find((w) => w.windowId === windowId)?.projectId,
    loginEnv: async () => {
      await loginEnvReady
      return loginEnv
    },
    // D1: the owner, or a guest whose live access is write; a read guest, a revoked one or an unknown view may not Ask.
    askerOf: (view) => {
      const who = views.whoOf(view)
      if (who === 'owner') return 'owner'
      if (who === undefined) return undefined
      const access = guestStore.access(who)
      return access.kind === 'guest' && access.role === 'write' ? { guest: access.id } : undefined
    },
    // D14 Continue in a tab: a Claude tab resuming the Ask's session, in the project folder (where `-p` wrote it).
    // The window closes and the tab is selected in the clicking view (announcePluginTab is defined further down;
    // this runs on a click, long after start).
    openResumeTab: (projectId, sessionId, at) => {
      // A part's Ask (Jira beside a mail) closes the whole window: the part's parent, which holds it.
      const part = overlays.infos(at.windowId).find((i) => i.id === at.overlayId)?.partOf
      overlays.close(at.windowId, part ?? at.overlayId)
      // Announced to its window and then selected in the clicking view, as a plugin's `focus: true` tab: a bare
      // tabs.select sent before the page knew the tab was dropped by its reducer (an unknown id).
      return announcePluginTab(projectId, at.windowId, true, undefined, () => tabs.create(projectId, { kind: 'claude', resumeId: sessionId }), at.view).id
    }
  })
  // Ask Claude from a page tab (design-editor.md §4): the tab from main's own list, the context from
  // its plugin's instance in the asking view (`hosts`, defined below; this runs on a click).
  const pageTabDiscuss = new PageTabDiscuss({
    pageTab: (projectId, tabId) => {
      const tab = tabs.list(projectId).find((t) => t.id === tabId && t.kind === 'page')
      if (!tab?.page) return undefined
      return {
        id: tab.id,
        pluginId: tab.page.plugin,
        type: tab.page.type,
        title: tab.page.title,
        ...(tab.page.params !== undefined ? { params: tab.page.params } : {})
      }
    },
    askContext: (projectId, tab, view) => hosts.pageTabDiscuss(projectId, tab, view, DISCUSS_ASK_MS),
    sessions: discussSessions,
    pluginTitle: (pluginId) => plugins.get(pluginId)?.manifest?.name ?? pluginId,
    log: (m) => console.warn(m)
  })
  /** The project a project window shows, from main's own table. */
  const projectOfWindow = (windowId: number): string | undefined =>
    windows.projectWindows().find((w) => w.windowId === windowId)?.projectId
  /**
   * After awaiting the login env (seconds at launch), check that the window that asked is still
   * the project's window. Closing it already ran tabs.closeProject, so a tab spawned now would be
   * a terminal process no window shows and nothing closes until quit; a window reopened for the
   * project meanwhile has another id and did not ask for it either.
   */
  const requireWindow = (projectId: string, windowId: number): void => {
    if (windows.windowIdOf(projectId) !== windowId) throw new Error('the project window was closed')
  }
  /**
   * Start a Claude tab main was asked for (a plugin's ctx.sessions.open, Discuss's New session) and
   * tell its window, which did not ask for it. The tab manager realpaths `cwd` inside the project
   * and passes `prompt` as one argv element after `--`. `focus`: select it in the window too.
   */
  const openClaudeTab = async (
    projectId: string,
    options: { cwd?: string; prompt?: string; model?: string; effort?: string; env?: Record<string, string>; openedByGuest?: string },
    windowId: number,
    focus: boolean,
    place?: PluginPlacement,
    view?: ViewId
  ): Promise<TabInfo & { placed?: boolean }> => {
    await spawnReady
    requireWindow(projectId, windowId)
    return announcePluginTab(projectId, windowId, focus, place, () => tabs.create(projectId, { kind: 'claude', ...options }), view)
  }
  /**
   * A tab main opened for a plugin (or Discuss), told to its window, which did not ask for it: create
   * it (placed beside `place.beside` under one groups snapshot when asked, as a plugin may: fewer panes than the
   * plugin's `panesPerGroup` limit already, every pane it leaves above the minimum, else plain), then `tabs.added`, then the
   * focus. A plugin-opened pane never takes focus (D4): with `focus` and a placed tab, the origin view
   * (else the desktop page) selects the anchor, unless it shows that group already; a plain tab is
   * selected in the window as before groups.
   */
  const announcePluginTab = (
    projectId: string,
    windowId: number,
    focus: boolean,
    place: PluginPlacement | undefined,
    create: () => TabInfo,
    view?: ViewId
  ): TabInfo & { placed?: boolean } => {
    // `into`: the new tab joins a tab group, hidden; pluginFocus selects it nowhere (every view keeps showing what it
    // showed, `focus: true` included), unless it stayed plain.
    const into = place !== undefined && 'into' in place ? place.into : undefined
    // HostApi checked it; TabGroups uses it only when this open makes the group (a plain anchor), never renaming one.
    const groupName = place !== undefined && 'into' in place ? place.groupName : undefined
    const besidePlace = place !== undefined && 'beside' in place ? place : undefined
    const beside = besidePlace === undefined ? undefined : { tabId: besidePlace.beside, edge: besidePlace.side }
    const { tab, placed } =
      into !== undefined
        ? tabGroups.createInto(projectId, into, create, { plugin: true, pluginId: place?.pluginId, groupName })
        : tabGroups.createBeside(projectId, beside, create, { plugin: true, pluginId: place?.pluginId })
    // The window did not ask for it: tell it, or the tab gets no view and no output acks.
    sendToProject(projectId, 'tabs.added', tab)
    // Sent after `tabs.added` on the same webContents, so the page already has the tab when it
    // selects it.
    if (focus) {
      // Where the plugin acted (03f, design-guests §7): a guest's click selects in that guest's view only, a plain
      // tab included; a remote view main no longer has selects nowhere. The owner's path: the origin view only if it
      // is one of this window's (HostApi checked; checked again), else the desktop page, and a plain tab in every view.
      const origin = besidePlace?.view ?? view
      const target = pageSelectTarget(origin)
      const selectIn = pluginFocusViewOf(target, origin, windowId, (v) => views.windowOf(v))
      const to =
        selectIn === undefined
          ? undefined
          : pluginFocusSelectOf(
              target,
              tabGroups.pluginFocus(projectId, { tabId: tab.id, placed, ...(besidePlace ? { anchor: besidePlace.beside } : {}), ...(into !== undefined ? { into: true } : {}) }, selectIn, (v) =>
                selections.selectionOf(v as ViewId)
              )
            )
      if (to?.to === 'project') sendToProject(projectId, 'tabs.select', { tabId: to.tabId })
      else if (to?.to === 'view') views.toView(to.view, 'tabs.select', { tabId: to.tabId })
    }
    return place === undefined ? tab : { ...tab, placed }
  }
  /**
   * Start a shell tab a plugin asked for (ctx.sessions.openShell, the files tree's "Open terminal
   * here"), the way openClaudeTab does: the same kind as the person's "+" > shell, so the tab manager
   * starts their login shell with nothing typed; only `cwd` is the plugin's, realpath'd inside the project.
   */
  const openShellTab = async (
    projectId: string,
    options: { cwd?: string },
    windowId: number,
    focus: boolean,
    place?: PluginPlacement,
    view?: ViewId
  ): Promise<TabInfo & { placed?: boolean }> => {
    await spawnReady
    requireWindow(projectId, windowId)
    return announcePluginTab(
      projectId,
      windowId,
      focus,
      place,
      () => tabs.create(projectId, { kind: 'shell', ...(options.cwd === undefined ? {} : { cwd: options.cwd }) }),
      view
    )
  }
  /**
   * Start a command tab a plugin asked for (ctx.sessions.openCommand), the way openShellTab does: HostApi
   * checked the argv, title and cwd, took the project from the host and spent the open budget; the tab
   * manager checks them again and runs the argv with no shell. The plugin's manifest name is looked up
   * here, by the id HostApi resolved from the host's own plugin list, for the tab's "Opened by" line.
   */
  const openCommandTab = async (
    projectId: string,
    options: { argv: string[]; cwd?: string; title: string; openedBy: string },
    windowId: number,
    focus: boolean,
    place?: PluginPlacement,
    view?: ViewId
  ): Promise<TabInfo & { placed?: boolean }> => {
    await spawnReady
    requireWindow(projectId, windowId)
    const name = plugins.get(options.openedBy)?.manifest?.name
    return announcePluginTab(projectId, windowId, focus, place, () =>
      tabs.createPluginCommand(projectId, {
        argv: options.argv,
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        title: options.title,
        openedBy: options.openedBy,
        ...(typeof name === 'string' ? { openedByName: name } : {})
      }),
      view
    )
  }
  /**
   * Open a page tab a plugin asked for (ctx.tabs.openPage) and tell its window, as openShellTab does:
   * HostApi took the plugin from the host and checked the type and the spec; the tab manager checks
   * the spec again and holds the per-plugin cap. Not unseen when focused: the window selects it now.
   */
  // A plugin's `focus` selects where it acted (guest-wiring.ts pageSelectTargetOf): a guest's click selects in that
  // guest's view only, never the owner's selection or active tab (03e); the tab still gets the unseen dot then.
  const pageSelectTarget = pageSelectTargetOf((viewId) => views.whoOf(viewId))
  const selectPageTab = (projectId: string, tabId: string, target: PageSelectTarget): void => {
    if (target === 'project') sendToProject(projectId, 'tabs.select', { tabId })
    else if (target !== 'none') views.toView(target.viewId, 'tabs.select', { tabId })
  }
  const openPageTab = async (projectId: string, spec: PageTabSpec, windowId: number, focus: boolean, view?: ViewId): Promise<TabInfo> => {
    await spawnReady
    requireWindow(projectId, windowId)
    const target: PageSelectTarget = focus ? pageSelectTarget(view) : 'none'
    const tab = tabs.createPage(projectId, spec, { focus: target === 'project' })
    sendToProject(projectId, 'tabs.added', tab)
    selectPageTab(projectId, tab.id, target)
    return tab
  }
  /** Open an overlay once the login env is known (a terminal overlay's PATH depends on it). */
  const openOverlay = async (
    windowId: number,
    spec: unknown,
    opener: string,
    peerGone?: AbortSignal,
    channel?: OverlayChannel,
    pluginId?: string,
    view?: ViewId,
    origin?: OverlayOrigin,
    options?: OverlayStartOptions
  ): Promise<OverlayResult> => {
    await loginEnvReady
    return overlays.open(windowId, spec, opener, peerGone, channel, pluginId, view, origin, options)
  }
  // Webview panels (`"kind": "webview"`, ctx.webview): one native view per panel per window, made
  // and judged in main (webview-manager.ts). Local files go through cc-preview://, answered on each
  // webview partition's own session with that session's tokens only (webview-hardening.ts).
  // Chords typed into a view never reach the shell page: main resolves them (webviewChord: the
  // overlay keys first, then an app command sent to the owning window's page only, which runs it
  // through its own modal rules, with the keyboard handed back to it).
  // One budget of bodies held in main per session (preview-protocol.ts): a page piling up unread
  // requests gets 503s, other projects' and plugins' pages are not affected. Per partition
  // (project x webview plugin), forgotten when the partition's last view goes (partitionClosed).
  const previewBudgets = new PreviewBudgets()
  const servePreview = (partition: string, url: string, method: string): Promise<Response> =>
    servePreviewRequest(url, method, {
      folderOf: (token) => webviews.previewFolder(partition, token),
      budget: previewBudgets.of(partition),
      log: warnLog
    })
  // Server mode (design-web-browser.md §3.1): the same manager over off-screen pages, one hidden
  // BrowserWindow each, whose frames go to the browsers; chosen by `server`, decided once at start.
  // The desktop keeps its WebContentsView in the project window.
  const offscreenWebviews = server ? new OffscreenWebviewFactory(servePreview, warnLog) : undefined
  const webviewFactory: WebviewViewFactory = offscreenWebviews ?? new ElectronWebviewFactory(servePreview)
  const webviews: WebviewManager = new WebviewManager({
    // Counted for the test hook `nativeViewsMade` (server mode must place none on a screen).
    views: {
      create: (windowId, partition, events, owner) => {
        if (offscreenWebviews) {
          const view = offscreenWebviews.create(windowId, partition, events)
          nativeViewsMade.offscreenWebviews++
          // Its paints go to the panel's viewers (frame-stream.ts); its destroy detaches it.
          // Its cursor goes to the same viewers, as a CSS cursor from a fixed table (webviews.cursor).
          return frameStream ? streamView(frameStream, owner, view, (type) => sendWebviewCursor(owner, type)) : view
        }
        nativeViewsMade.webviews++
        return webviewFactory.create(windowId, partition, events, owner)
      }
    },
    // Off-screen views: their limits, deferred loads and the hidden page's ignored reports are the
    // manager's (webview-manager.ts, top of the file).
    server,
    partitionClosed: (partition) => previewBudgets.drop(partition),
    // Server mode: a streamed page that answered nothing while a reload or navigation waited was
    // killed and loaded again (hung-navigation.ts). An in-page notice in the window's browsers, in
    // main's own words only: no plugin name (a guest may not be shown the plugin; core notices carry
    // no plugin text), never the page's title or URL. Window-wide: notices have no per-view target.
    pageRestarted: (owner) => showNotification('A page stopped answering, so cc-cockpit restarted it.', 'cc-cockpit', owner.windowId),
    // A page's window.open, for the view's window (no browser view asked: a page did). `page`: the
    // browsers show it as a notice to click and never open it at once, as the page's open is no
    // click of the person's (open-external.ts OpenExtra).
    openExternal: (url, windowId) => {
      openExternal(url, { windowId }, { page: true }).catch((err: unknown) => console.warn('open external failed', err))
    },
    // Desktop only. Server mode gets neither a chord path nor a keyboard hand-back: shell chords
    // never reach an off-screen page (a browser's shell keeps them), and both would focus the
    // hidden page and run a command only it runs (design-web-browser.md §3.1; WindowManager
    // {server} never focuses it).
    ...(server
      ? {}
      : {
          chord: (windowId: number, chord: string, code?: string) =>
            webviewChord(
              {
                overlayChord: (w, c) => overlays.handleChord(w, c),
                commandFor: (w, c) => commandForChord(w, c),
                shell: (w) => {
                  const win = BrowserWindow.fromId(w)
                  if (!win || win.isDestroyed()) return undefined
                  return {
                    focus: () => win.webContents.focus(),
                    trigger: (id, chord, code) =>
                      sendToWindow(w, 'commands.trigger', { id, chord, ...(code !== undefined ? { code } : {}), from: 'webview' })
                  }
                }
              },
              windowId,
              chord,
              code
            ),
          // A hidden view must not keep the keyboard: the shell page takes it back. Only in the focused
          // window (the manager asks isWindowFocused first): on macOS webContents.focus() also brings
          // its window to the front, over the project the user is typing in (checked at runtime).
          focusShell: (windowId: number) => {
            const win = BrowserWindow.fromId(windowId)
            if (win && !win.isDestroyed()) win.webContents.focus()
          },
          isWindowFocused: (windowId: number) => {
            const win = BrowserWindow.fromId(windowId)
            return win !== null && !win.isDestroyed() && win.isFocused()
          }
        }),
    // The panel's toolbar follows the page (coalesced in the manager like onNavigate).
    pageChanged: (owner, page) =>
      sendToWindow(owner.windowId, 'webviews.navigated', { panelKey: `${owner.pluginId}/${owner.panelId}`, ...page }),
    isWindowOpen: (windowId) => windows.projectWindows().some((w) => w.windowId === windowId),
    homeDir: () => homedir(),
    log: warnLog
  })
  // Server mode: which browser views show each webview panel and whose size its page has
  // (webview-viewers.ts, design-web-browser.md §3.2), from the browsers' `webviews.place` reports
  // (router.ts). It drives the manager: a first viewer shows the view (a deferred load runs), the
  // last one leaving hides it, the size owner sizes it. Fed only in server mode; a view leaves with
  // its socket (webConnections viewGone) and a panel with its window (onWindowClosed).
  const webviewViewers = new WebviewViewers({
    setViewed: (windowId, pluginId, panelId, viewed) => webviews.setViewed(windowId, pluginId, panelId, viewed),
    setSize: (windowId, pluginId, panelId, size) => webviews.setViewSize(windowId, pluginId, panelId, size),
    log: warnLog
  })
  // Server mode: the off-screen pages' paints, JPEG-encoded under one app-wide budget, to each viewer
  // with one frame in flight (frame-stream.ts, design-web-browser.md §3.3). Frames go only to the
  // panel's viewers (browser views of its own window) through frameToView, which refuses the desktop
  // and the hidden page besides.
  const frameStream = server
    ? new FrameStream({
        viewers: webviewViewers,
        sendFrame: (viewId, frame) => views.frameToView(viewId, frame),
        drained: (viewId) => views.frameDrained(viewId),
        now: () => performance.now(),
        log: warnLog
      })
    : undefined
  // Server mode: a browser viewer's pointer, wheel, keys and text into the panel's off-screen page
  // (webviews.input / webviews.insertText, webview-input.ts, design-web-browser.md §4.1, §4.2): from
  // a current viewer only, checked, rate-capped per view, a press making it the size owner. The
  // page's selection after that input goes back to the acting view only (webviews.selection).
  const webviewInput = new WebviewInput({
    isViewer: (panel, viewId) => webviewViewers.isViewer(panel, viewId),
    claimOwner: (panel, viewId) => webviewViewers.claimOwner(panel, viewId),
    target: (panel) => webviews.inputTarget(panel.windowId, panel.pluginId, panel.panelId),
    pushSelection: (viewId, event) => views.toView(viewId, 'webviews.selection', event),
    // A press on a <select> (whose popup the page does not paint): the popup to that view only.
    pushSelect: (viewId, event) => views.toView(viewId, 'webviews.select', event)
  })
  // The page's cursor, to the panel's viewers only (browser views of its own window that show it):
  // never toWindow, whose desktop page is the hidden page in server mode.
  const sendWebviewCursor = (owner: WebviewPanelOf, type: string): void => {
    const event = cursorEvent(owner, type)
    for (const viewId of webviewViewers.viewers(owner)) views.toView(viewId, 'webviews.cursor', event)
  }
  // Keys typed into a window's own page can come from an html overlay's iframe, which the shell
  // UI's key handler never sees (a sandboxed frame's events stay in the frame). So main resolves
  // the overlay keys of a window that shows an overlay before the page gets them; Esc over a
  // terminal overlay is not taken (pop refuses) and reaches the program. Url views have their
  // own listener (electron-url-view.ts).
  // Every WebContents the app ever makes: Web Bluetooth's chooser is a WebContents event (without
  // a listener Electron picks the first device for the page), and a WebContents in any session but
  // the default one (today the url overlays' partitions, which electron-url-view.ts already locks
  // down) is denied everything, so a session added later cannot fall back to Electron's grant-all.
  // Only after ready (no WebContents exists before), when session.defaultSession is safe to read.
  app.on('web-contents-created', (_event, wc) => {
    lockDownWebContents(wc)
    if (wc.session !== session.defaultSession) lockDownSession(wc.session, NO_APP_PAGE)
  })
  app.on('browser-window-created', (_event, win) => {
    // A webview panel's off-screen page (server mode) is a BrowserWindow too, but never a project
    // window, the picker or the hidden page: it has no overlays and no shell page (its own
    // navigations are the manager's), so neither listener is for it. Nor is a remote desktop window:
    // the server's page in it has its own overlays and keys, and no shell page of ours.
    if (isOffscreenWindow(win) || isRemoteWindow(win)) return
    const windowId = win.id
    // Which page tab each page tab frame of this window shows, recorded as the shell page sets the
    // frame's src (page-tab-keys.ts PageTabFrameTabs): a chord names the tab main saw it typed in.
    // Not in server mode: the hidden page mounts no page tab. A record goes once its frame left the
    // window's frame tree (read at each new record), so a frame in use all day is never forgotten.
    // A read that throws (the contents going away) prunes nothing (PageTabFrameTabs.prune).
    const pageTabFrames = new PageTabFrameTabs(() => win.webContents.mainFrame.framesInSubtree.map((f) => f.frameTreeNodeId))
    if (!server) {
      win.webContents.on('will-frame-navigate', (event) => {
        if (!event.isMainFrame) pageTabFrames.navigating(event.frame, event.url, event.initiator)
      })
    }
    win.webContents.on('before-input-event', (event, input) => {
      if (overlays.topKind(windowId) !== undefined && overlays.handleChord(windowId, chordOfInput(input))) {
        event.preventDefault()
        return
      }
      // A page tab's frame has the keyboard: the app's chords go to the shell (page-tab-keys.ts,
      // design-editor.md §1 "Keyboard"), naming that frame's tab and the key's physical code.
      if (server) return
      const focused = win.webContents.focusedFrame
      const tab = pageTabFrames.tabOf(focused)
      if (tab === undefined) {
        // A plugin panel's frame (not a page tab): the app's chords reach the shell too, as for a
        // webview panel's page (page-tab-keys.ts panelChord). Overlays took theirs above.
        if (!isShellPluginFrame(focused)) return
        const taken = panelChord(
          {
            commandFor: (w, c) => commandForChord(w, c),
            triggerInShell: (w, id, chord, code) => {
              const target = BrowserWindow.fromId(w)
              if (!target || target.isDestroyed()) return false
              target.webContents.focus()
              return views.toWindow(w, 'commands.trigger', { id, chord, code, from: 'webview' })
            }
          },
          windowId,
          chordOfInput(input.type === 'keyDown' && input.isAutoRepeat ? { ...input, isAutoRepeat: false } : input),
          input.code,
          input.type === 'keyDown' && input.isAutoRepeat
        )
        if (taken) event.preventDefault()
        return
      }
      const handled = pageTabChord(
        {
          commandFor: (w, c) => commandForChord(w, c),
          trigger: (w, id, chord, origin) => views.toWindow(w, 'commands.trigger', { id, chord, code: origin.code, from: 'page-tab', tab: origin.tab })
        },
        windowId,
        chordOfInput(input.type === 'keyDown' && input.isAutoRepeat ? { ...input, isAutoRepeat: false } : input),
        { tab, code: input.code },
        input.type === 'keyDown' && input.isAutoRepeat
      )
      if (handled) event.preventDefault()
    })
    // The shell page (re)loaded: the placeholders its webview panels reported are gone with it.
    // Not in server mode: the page is the hidden page, reloaded after a crash or a failed load
    // (WindowManager {server}), whose reports the manager ignores; a reset would hide every view
    // and nothing re-reports it (the browsers' reports are separate, design-web-browser.md §3.1).
    // Its page tab frames went too: what they said about unsaved changes is void (TabManager).
    if (!server) {
      win.webContents.on('did-navigate', () => {
        webviews.resetWindow(windowId)
        tabs.clearViewDirty(desktopViewId(windowId))
        pageTabFrames.clear()
      })
    }
  })

  // Zone layout: the project's stored layout reconciled with the panels that exist (core ones now,
  // plugin ones from Task 25). Changes reach the project's window as `layout.updated`.
  const layouts: LayoutService = new LayoutService({
    // Server mode: no page edit writes zone sizes, so a later desktop start finds the person's own.
    server,
    getLayout: (projectId) => registry.get(projectId)?.layout,
    setLayout: (projectId, next) => registry.setLayout(projectId, next),
    publish: (projectId, view) => sendToProject(projectId, 'layout.updated', view),
    publishTo: (viewId, view) => {
      views.toView(viewId, 'layout.updated', view)
    },
    enabledPlugins: enabledIds,
    // Slots (design-next §2): who draws a type is the project's pick among the plugins its host
    // runs now; a frame that goes is closed in its provider's host; a placement over the frame cap
    // is a line in the host plugin's own log. Functions: `hosts`, `panelPorts` and `pluginLogs`
    // are defined below, and these run only once a window has a layout.
    slotProvider: (projectId, type): SlotProviderInfo | undefined => hosts.slotProvider(projectId, type),
    framesChanged: (projectId, ids) => panelPorts.slotFramesChanged(projectId, ids),
    slotLog: (projectId, pluginId, text) => {
      console.warn(`plugin ${pluginId} (${projectId}) warn: ${text}`)
      pluginLogs.write({ pluginId, projectId, level: 'warn', text })
    }
  })
  /**
   * The project's enabled plugins that loaded and validated. Ids come from main's own project
   * record and the plugin index; the paths a host gets are the installer's, never a plugin's.
   */
  const hostSourceOf = (projectId: string, id: string): HostPluginSource | undefined =>
    hostPluginSource(plugins.get(id), enabledIds(projectId).includes(id))
  const hostPlugins = async (projectId: string): Promise<HostPlugin[]> => {
    // Taken before the wait: a window closed while the plugin index loads has evicted its cache
    // already, and the loadSettings below must not fill it again (no host starts to evict it).
    const evictionMark = pluginSecrets.evictionMark(projectId)
    await pluginsLoaded
    const out: HostPlugin[] = []
    for (const id of enabledIds(projectId)) {
      const plugin = plugins.get(id)
      const source = hostSourceOf(projectId, id)
      if (!plugin?.manifest || !source) continue
      // The panel gear's target (design-next §5.3), the same for every panel of the plugin.
      const gear = settingsGearOf(plugin.manifest)
      out.push({
        id,
        ...source,
        ...(plugin.manifest.main ? { main: plugin.manifest.main } : {}),
        commands: (plugin.manifest.contributes?.commands ?? []).map((c) => ({
          id: c.id,
          title: c.title,
          ...(c.key !== undefined ? { key: c.key } : {})
        })),
        cli: plugin.manifest.contributes?.cli ?? [],
        ...(plugin.manifest.services !== undefined ? { services: plugin.manifest.services } : {}),
        ...(plugin.manifest.contributes?.openFile !== undefined
          ? {
              openFile: {
                title: plugin.manifest.contributes.openFile.title,
                // Only a strict true: the open-file rule leaves such a plugin out until the project picks it.
                ...(plugin.manifest.contributes.openFile.whenPicked === true ? { whenPicked: true } : {})
              }
            }
          : {}),
        ...(plugin.manifest.contributes?.slots !== undefined ? { slots: plugin.manifest.contributes.slots } : {}),
        ...(plugin.manifest.contributes?.settings?.page !== undefined ? { settingsPage: plugin.manifest.contributes.settings.page } : {}),
        // Page-tab types: a frame's port goes only to a plugin the launch saw declare the type.
        ...(plugin.manifest.contributes?.tabs !== undefined ? { pageTabs: plugin.manifest.contributes.tabs } : {}),
        ...(plugin.manifest.access !== undefined ? { access: plugin.manifest.access } : {}),
        // ctx.themes.set may replace only these (HostApi namespaces them by the plugin id).
        themes: (plugin.manifest.contributes?.themes ?? []).map((t) => t.id),
        // Its html overlays get one copy per view (docs/design-overlay-views.md §2); only a strict true.
        ...(plugin.manifest.overlays?.perView === true ? { overlaysPerView: true } : {}),
        // The tab menu's switches (design.md §3 "Plugin tab toggles"), under the plugin's name.
        name: plugin.manifest.name,
        ...(plugin.manifest.contributes?.tabToggles !== undefined ? { tabToggles: plugin.manifest.contributes.tabToggles } : {}),
        // The terminal buttons (design.md §3 "Plugin terminal buttons"), drawn over Claude terminals under the same name.
        ...(plugin.manifest.contributes?.terminalButtons !== undefined ? { terminalButtons: plugin.manifest.contributes.terminalButtons } : {}),
        // The icon is a plugin file (validate.ts checked it is inside the folder); the strip loads
        // it from cc-plugin:// like the panel page.
        panels: (plugin.manifest.contributes?.panels ?? []).map((p) => ({
          id: p.id,
          title: p.title,
          defaultZone: p.defaultZone ?? 'left',
          ...(p.entry !== undefined ? { entry: p.entry } : {}),
          ...(p.kind !== undefined ? { kind: p.kind } : {}),
          ...(p.icon !== undefined ? { icon: p.icon } : {}),
          ...(p.slots !== undefined ? { slots: p.slots } : {}),
          ...(gear !== undefined ? { settings: gear } : {})
        }))
      })
    }
    // Secret settings fields reach the host in plaintext through the synchronous settings read
    // below; decrypting is async, so it happens here, awaited by every launch and dev reload
    // before they build a spec (HostManager reads `plugins` first). Already-cached values cost
    // nothing; one that will not decrypt is logged and left out (plugin-secrets.ts loadSettings).
    await Promise.all(out.map((p) => pluginSecrets.loadSettings(p.id, projectId, evictionMark)))
    return out
  }
  /** `app.json` › `pluginProjectDefaults[pluginId]` as stored (user-writable: own property only, anything). */
  const projectDefaultsOf = (pluginId: string): unknown => {
    const all: unknown = registry.app.data.pluginProjectDefaults
    return isPlainObject(all) && Object.hasOwn(all, pluginId) ? all[pluginId] : undefined
  }
  /**
   * A plugin's stored app and project settings against its manifest (also shown in Settings), with
   * its secret fields merged in from the decrypted cache (plugin-settings.ts hostSettingsOf).
   */
  const hostSettingsOf = (projectId: string, pluginId: string): HostSettings => {
    const manifest = plugins.get(pluginId)?.manifest
    if (!manifest) return { ok: false, reason: 'the plugin is not installed' }
    const check = pluginHostSettings(
      manifest,
      { app: registry.app.data.pluginSettings[pluginId], project: registry.get(projectId)?.pluginSettings[pluginId], projectDefaults: projectDefaultsOf(pluginId) },
      pluginSecrets,
      projectId
    )
    return check.ok ? { ok: true, project: check.project, app: check.app } : check
  }
  // `ccc notify`, ctx.notify and the revocation notice (notifications/notifier.ts). In server mode
  // an in-page notice in the browsers (design-web.md §9.9), in a test run too, so the e2e drives the
  // real one; on the desktop the OS's, recorded in a test run instead of put on the developer's
  // screen, and clicked through the test hooks.
  const pageNotices = server ? new PageNoticeBackend({ views }) : undefined
  const recordedNotices = testRun && !server ? new RecordingNoticeBackend() : undefined
  const notifier = new Notifier(pageNotices ?? recordedNotices ?? new ElectronNoticeBackend())
  /** A core or `ccc notify` notice; `windowId` places an in-page one (server mode), the OS ignores it. */
  const showNotification = (text: string, title = 'cc-cockpit', windowId?: number): void =>
    notifier.show({ title, body: text, ...(windowId !== undefined ? { windowId } : {}) })
  // The app's own notices (a new device, a revoked plugin, a newer release, failed sign-ins, a `ccc web`
  // change): the OS's on the desktop, one stdout line each in server mode, kept for `ccc web status`
  // (notifications/core-notices.ts, design-web.md §9.9); the ones about access also an in-page notice
  // in every browser view there (`page`: the notifier's in-page backend, app-wide).
  const coreNotices = new CoreNotices({
    server,
    desktop: (text, title) => showNotification(text, title),
    ...(server ? { page: (text: string, title: string) => showNotification(text, title) } : {}),
    out: (line) => console.log(line)
  })
  /** Windows a chime was sent to and the sound id it rang, oldest first, in a test run only. */
  const chimesRung: { windowId: number; sound: string }[] = []
  // The OS sound folders the "Sound" setting can pick from (system-sounds.ts): fixed per platform,
  // listed again at every pick and every read of a system sound's bytes.
  const systemSounds = new SystemSounds(systemSoundRoots(process.platform, process.env, homedir()))
  // ctx.notify's `sound`: the window's renderer plays it (renderer/notify/chime.ts), gated by the
  // app setting and to one per window per NOTIFY_CHIME_INTERVAL_MS. The window is the host's (main's
  // record), never one a plugin named.
  const chimeEnabled = (): boolean => notificationSoundsOf(registry.app.data.notificationSounds)
  const ringChime = chimeRinger(server, views)
  const chimes = new ChimeGate({
    enabled: chimeEnabled,
    ring: (windowId, sound) => {
      if (testRun) chimesRung.push({ windowId, sound })
      // A checked id (NotifySounds); a system one's bytes the page asks for (`notify.soundData`).
      // In server mode the browsers ring it, never the hidden page (design-web.md §9.9).
      ringChime(windowId, sound)
    }
  })
  // Which sound: the picked one for `sound: true`, a plugin's own id only when the app offers it now.
  const notifySounds = new NotifySounds({
    appSound: () => notificationSoundOf(registry.app.data.notificationSound),
    systemHas: (id) => systemSounds.has(id)
  })
  const pluginLogs = new PluginLogWriter({ dir: paths.logsDir, log: warnLog })
  // ctx.appStorage (app-storage.ts): one store for the whole app, so the hosts of every window
  // share it and main applies their calls one at a time. Flushed on quit (will-quit).
  const appStorage = new AppStorage({ dataDir, log: warnLog })
  // The account's plan usage from the Claude tabs' status lines (`statusline` socket command below),
  // for ctx.sessions.rateLimits; every host hears a change, at most one per 2 s.
  const rateLimits = new RateLimitsStore({ log: warnLog })
  // One plugin host (utilityProcess) per project window.
  const hosts = new HostManager({
    // ctx.serverMode: a plugin that makes sound (Speak) starts nothing there, the speakers being the server's.
    server,
    factory: new ElectronHostProcessFactory(),
    plugins: hostPlugins,
    env: async () => {
      await loginEnvReady
      return loginEnv
    },
    projectPath: (projectId) => registry.get(projectId)?.path,
    projectName: (projectId) => registry.get(projectId)?.name,
    layouts,
    pluginDataDir: (projectId, pluginId) => pluginDataDir(dataDir, projectId, pluginId),
    pluginAppDataDir: (pluginId) => pluginAppDataDir(dataDir, pluginId),
    // The stored values (app.json, the project's record) against the manifest's schemas; a failure
    // disables the plugin for this launch (host-manager.ts).
    settings: (projectId, pluginId) => hostSettingsOf(projectId, pluginId),
    // On hostPlugins' own terms: revoked, replaced or switched off during the wait, no.
    pluginSource: hostSourceOf,
    // The project record's picks, read at each activate (a stale pick counts as none there).
    serviceProviders: (projectId) => registry.serviceProviders(projectId),
    // Every change goes to the project's window too: its key table and palette were read at
    // window open, before any plugin registered a command (`commands.updated`).
    commands: {
      add: (projectId, pluginId, def) => {
        commands.addPluginCommand(projectId, pluginId, def)
        sendToProject(projectId, 'commands.updated', commands.view(projectId))
        appMenu.refresh()
      },
      remove: (projectId, pluginId, id) => {
        commands.removePluginCommand(projectId, pluginId, id)
        sendToProject(projectId, 'commands.updated', commands.view(projectId))
        appMenu.refresh()
      },
      clear: (projectId, pluginId) => {
        commands.unregisterPlugin(projectId, pluginId)
        sendToProject(projectId, 'commands.updated', commands.view(projectId))
        appMenu.refresh()
      }
    },
    // The plugins' panel pages reload and connect to the host that just started (panel-ports.ts).
    onPluginsReady: (projectId, pluginIds) => panelPorts.hostReady(projectId, pluginIds),
    onHostReady: (windowId) => overlays.refreshTypeButtons(windowId),
    // A provider started, reloaded or stopped: the window's slot frames follow (layout-service.ts).
    onSlotsChanged: (projectId) => layouts.refreshSlots(projectId),
    // The same moments for the tab menu's plugin switches (`sendToggleCatalog` is defined below; it runs once a host does).
    // First the tabs drop a switch the running manifest no longer declares as it was turned on (another `replies`, or
    // the toggle gone): kept, it would come back on by itself when a later update restored the bit or the id.
    onTogglesChanged: (projectId) => {
      const declared = hosts.declaredToggles(projectId)
      tabs.setDeclaredToggles(projectId, declared)
      // The person's defaults for new tabs by the same rule (app-wide: any window's running host may drop one, and
      // then every window's menu changes; that send includes this window's).
      if (toggleDefaults.dropUndeclared(declared)) sendToggleCatalogs()
      else sendToggleCatalog(projectId)
    },
    // The same moments for the terminal buttons (`sendTerminalButtonCatalog` is defined below; it runs once a host does).
    onTerminalButtonsChanged: (projectId) => sendTerminalButtonCatalog(projectId),
    notify: (notice, source, signal) => {
      // Sounds off: not even the folder listing a plugin's system id would cost. The gate reads
      // the setting again at the ring.
      if (notice.sound !== false && chimeEnabled()) {
        void notifySounds.resolve(notice.sound, source.pluginId).then((sound) => chimes.ring(source.windowId, sound))
      }
      const spec = pluginNoticeSpec(notice, `cc-cockpit: ${source.pluginId}`, source.windowId)
      if (!notice.action) notifier.show(spec)
      else return notifier.wait(spec, signal)
    },
    pluginLog: (entry) => pluginLogs.write(entry),
    // ctx.sessions, ctx.badge, ctx.panels.header, ctx.overlay, ctx.secrets, ctx.oauth, ctx.appStorage,
    // ctx.files.open, ctx.openExternal (host-api.ts).
    // Functions, not objects: `sessions` and `tabs` are defined below; these only run once a host exists.
    api: {
      // ctx.notes (task 05's host RPC `notes.*`): the same store the pages edit; absent: refused.
      notes: notesRef.current,
      listSessions: (projectId) => sessions.listByProject(projectId),
      session: (tabId) => sessions.get(tabId),
      // A reason or a marker's pulse changed (ctx.tabToggles): the desktop page's menu and markers follow.
      togglesChanged: (projectId) => sendToggleCatalog(projectId),
      activeTab: (projectId) => sessions.activeTab(projectId),
      // The send gate, as for every programmatic text (send-gate.ts); HostApi passes `plugin`.
      send: (tabId, text, origin) => sessions.send(tabId, text, origin),
      onSessionsChange: (listener) => sessions.onChange(listener),
      // ctx.sessions.rateLimits / onRateLimits: account-wide, the same for every host.
      rateLimits: () => rateLimits.get(),
      onRateLimitsChange: (listener) => rateLimits.onChange(listener),
      // ctx.sessions scope 'all' (HostApi checks the manifest's `access` declaration first).
      summaries: (projectId) => sessions.summariesFor(projectId),
      // ctx.sessions.focus: any window's Claude tab (the cockpit.sessions strip's click).
      // With the view the plugin acted for (HostApi checked it is a view of this host's window).
      focusTab: (tabId, view) => focusClaudeTab(tabId, view),
      // ctx.sessions.machines / onMachinesChange / focusMachine (HostApi checks the `access`
      // declaration). Absent in server mode: no remote windows there, so the list is empty and
      // focusMachine is refused.
      ...(remote
        ? {
            machines: () => remote.machines.machines(),
            onMachinesChange: (listener: (machines: MachineInfo[]) => void) => remote.machines.onChange(listener),
            // The id resolves only through main's own table, to a server with a window open now.
            focusMachine: (id: string) => {
              const serverId = remote.machines.serverOf(id)
              return serverId !== undefined && remote.windows.focusServer(serverId)
            }
          }
        : {}),
      // ctx.sessions.close: HostApi checked the tab is this project's. A running tab asks in its
      // window, so that window is raised first when it will (the dialog is the person's, they must
      // see it); an idle tab closes without moving their focus. The renderer decides the rest
      // exactly as for its own × (close-confirm.ts) and answers through CloseAsks.
      closeTab: (windowId, projectId, tabId) => closeTabForPlugin(windowId, projectId, tabId),
      // ctx.sessions.rename: HostApi checked the tab is this project's and the name.
      renameTab: (projectId, tabId, name) => tabs.rename(projectId, tabId, name),
      // ctx.sessions.openFile: a session card's file click (the recorded-file check is routeOpenFile's).
      // `requestedBy`: the plugins HostApi checked the request for, the taker's provenance (never a payload's).
      openSessionFile: (caller, tabId, file, view, requestedBy) => routeOpenFile(openFileRoute, caller, tabId, file, view, requestedBy),
      // ctx.sessions.open({ focus: true }): the plugin opened it for a click the person made (a
      // "new session" button), so the window shows it.
      openTab: (projectId, options, windowId, focus, place, view) => openClaudeTab(projectId, options, windowId, focus === true, place, view),
      // A `beside` anchor: any tab of that project by TabManager's table (an overlay is never one). A
      // page anchor has no `sizeOf`, so the halves check is skipped as for any anchor of unknown size.
      hasTab: (projectId, tabId) => tabs.kindOf(projectId, tabId) !== undefined,
      // ctx.sessions.openShell: a plain shell tab (HostApi checked the cwd and spent the open budget).
      openShellTab: (projectId, options, windowId, focus, place, view) => openShellTab(projectId, options, windowId, focus === true, place, view),
      // ctx.sessions.openCommand: a plugin's argv tab, marked with the plugin (HostApi checked it all).
      openCommandTab: (projectId, options, windowId, focus, place, view) => openCommandTab(projectId, options, windowId, focus === true, place, view),
      // ctx.tabs (design-editor.md §1): HostApi checked the plugin, its declared type and the spec.
      openPageTab: (projectId, spec, windowId, focus, view) => openPageTab(projectId, spec, windowId, focus, view),
      listTabs: (projectId) => tabs.list(projectId),
      setPageTabTitle: (projectId, tabId, title, icon) => tabs.setPageTitle(projectId, tabId, title, icon),
      // As openPage's `focus`: the project's views are told to select it (only the host's own window).
      focusPageTab: (projectId, tabId, windowId, view) => {
        requireWindow(projectId, windowId)
        selectPageTab(projectId, tabId, pageSelectTarget(view))
      },
      // The unseen dot again (ctx.tabs.markUnseen), told to every view as markSeen's clearing is.
      markPageTabUnseen: (projectId, tabId) => {
        const marked = tabs.markUnseen(projectId, tabId)
        if (marked) sendToProject(projectId, 'tabs.added', marked)
        return marked !== undefined
      },
      setBadge: (projectId, panelKey, badge) => layouts.setBadge(projectId, panelKey, badge),
      setPanelHeader: (projectId, panelKey, header) => layouts.setHeader(projectId, panelKey, header),
      setPanelSlots: (projectId, panelKey, placements) => layouts.setSlots(projectId, panelKey, placements),
      slotAvailable: (projectId, type): boolean => hosts.slotProvider(projectId, type) !== undefined,
      // Revealed in the view the plugin acted for, else the desktop's (design-web.md §5.1): the stored
      // layout is shared, the reveal is one screen's.
      showPanel: (projectId, panelKey, view) => {
        const windowId = windows.windowIdOf(projectId)
        const target = view ?? (windowId === undefined ? undefined : desktopViewId(windowId))
        // The window's only view (web access off): the project-wide send already reaches it, so one
        // publish with `reveal` rather than a plain one plus a targeted one.
        const only = target !== undefined && windowId !== undefined && views.viewsOf(windowId).length <= 1
        return layouts.show(projectId, panelKey, only ? undefined : target)
      },
      // The check behind a request's view hint (HostApi originOf).
      viewWindow: (viewId) => views.windowOf(viewId),
      // A plugin's open has no CLI origin (the manager takes the plugin itself); `options.perView` is the
      // opener's manifest as the host's launch saw it (HostApiPlugin.overlaysPerView).
      openOverlay: (windowId, spec, opener, peerGone, channel, pluginId, view, options) =>
        openOverlay(windowId, spec, opener, peerGone, channel, pluginId, view, undefined, options),
      postOverlay: (windowId, overlayId, text, options) => overlays.post(windowId, overlayId, text, options),
      // Parts (design-parts.md §1-§2): an announce is the opener's consent (markAnnounced), heard with main's own record
      // of the overlay; a part is the manager's to attach or refuse.
      announceOverlay: (windowId, overlayId) =>
        overlays.markAnnounced(windowId, overlayId) ? overlays.announceRecord(windowId, overlayId) : undefined,
      attachPart: (windowId, parentId, pluginId, spec, channel, options, peerGone) =>
        overlays.attachPart(windowId, parentId, pluginId, spec, channel, options, peerGone),
      hideOverlayCopy: (windowId, overlayId, copy) => overlays.hideCopy(windowId, overlayId, copy),
      // Provenance (docs/design-overlay-views.md §4): HostApi checked the ids; the manager grows `via` and
      // releases guest copies that may no longer see the overlay before the call's content is delivered.
      addOverlaySources: (windowId, overlayId, ids) => overlays.addSources(windowId, overlayId, ids),
      // Who is behind a view, read live on every overlay event (`from`: access and a guest's name). `guestStore`
      // is defined below; this runs only once an overlay is open.
      viewAccess: (viewId) => guestStore.whoAccess(viewId),
      closeOverlay: (windowId, overlayId) => overlays.close(windowId, overlayId),
      focusOverlay: (windowId, overlayId) => overlays.focus(windowId, overlayId),
      setOverlayButtons: (windowId, overlayId, buttons) => overlays.setButtons(windowId, overlayId, buttons),
      setOverlayDiscuss: (windowId, overlayId, on) => overlays.setDiscussHandler(windowId, overlayId, on),
      setOverlayDiscussPrimary: (windowId, overlayId, on) => overlays.setDiscussPrimary(windowId, overlayId, on),
      refreshOverlayButtons: (windowId) => overlays.refreshTypeButtons(windowId),
      secrets: pluginSecrets,
      oauth: pluginOAuth,
      appStorage,
      // ctx.themes.set: HostApi checked the plugin, the declared id, the size and the budget.
      updateTheme: (id, theme) => themes.update(id, theme),
      webview: webviews,
      // ctx.files.open: the click's route below (defined later; this runs only once a host exists).
      // `requestedBy`: the plugins HostApi checked the request for, the taker's provenance (never a payload's).
      openFile: (caller, path, tabId, view, requestedBy) => routeProjectFile(openFileRoute, caller, path, tabId, view, requestedBy),
      // ctx.openExternal: HostApi checked the URL (shared/web-url.ts) and the plugin's budget, and
      // names its own window and the view main knows the plugin acted for (or the one it named, checked).
      openExternal,
      // ctx.openExternal `{ view }` to a guest's view: only while the plugin is shown to guests, read live.
      // `guestStore` is defined below; this runs only once a host exists.
      guestPluginVisible: (projectId, pluginId) => guestStore.pluginVisible(projectId, pluginId),
      // ctx.files.reveal / openWithSystem / trash: HostApi checked the plugin and its budget and
      // passes its own scope as the caller; SystemFiles checks the path (files/system-files.ts).
      systemFiles,
      // ctx.files.download: HostApi checked the plugin, the origin view (a live browser view of its
      // window) and the budget. The view's device is main's own (the connection's sign-in), so the
      // token's GET must come with that device's cookie. `downloads` is defined below; these run only
      // once a host exists.
      downloads: {
        hasBrowserView: hasRemoteView,
        start: async (caller, viewId, path, includeAll) => {
          // D-23: never to a read guest's device, whatever the plugin decided.
          if (!downloadViewAllowedOf((v) => views.whoOf(v), guestStore)(viewId)) throw new Error('a read-only guest cannot download')
          const deviceId = webConnections.deviceIdOf(viewId, caller.windowId)
          if (deviceId === undefined) throw new Error('the browser view is gone')
          await downloads.start({ viewId, windowId: caller.windowId, deviceId }, { projectId: caller.projectId, rel: path }, includeAll)
        }
      },
      // In server mode reveal and openWithSystem are refused whatever the origin (design-web.md §9.9).
      server,
      // ctx.rooms (design-rooms.md §4): HostApi builds the owner from the host's own plugin and project. A getter:
      // the room service is made below, and HostApi reads this only when a rooms request comes.
      get rooms() {
        return rooms
      },
      // Checked on every ctx.rooms call: a host still running a plugin that was just switched off or removed is
      // refused, by the sweep's own rule (rooms-plugin-gate.ts).
      roomsOff: (owner) => roomsGate.offWhy(owner),
      // The person's caps on opens and sends (design-rooms.md §6), read on every call. A getter: the store is made
      // below, and HostApi reads it only when an open or a send comes.
      limits: (pluginId) => pluginLimits.limits(pluginId)
    }
  })
  // Linked dev plugins: a change in the folder re-validates the manifest and reloads that one plugin
  // inside every open host (dev-watch.ts). Closed on quit (will-quit).
  const devWatch = new DevWatcher({
    linked: () =>
      plugins.list().flatMap((p) => (p.source.kind === 'linked' ? [{ id: p.id, dir: p.source.path }] : [])),
    // A dev reload can change a linked plugin's skills (or make it invalid), and through the
    // CLI-name reconciliation demote or recover another plugin: rebuild the Claude plugin children
    // when any of that touches a plugin with skills (ClaudePluginsBuilds.revalidated). Not through
    // the installer's onChange, which would re-sync this watcher from inside its own callback. An
    // invalid plugin has no manifest in the list, so it drops out of the skill plugins.
    revalidate: (id) => claudePluginsBuilds.revalidated(id, () => plugins.revalidate(id)),
    reload: (id, problem) => hosts.devReload(id, problem),
    watch: createFolderWatcher(),
    log: warnLog
  })
  // Panel MessagePorts: one channel per panel page, host end to the project's host (tagged from
  // main's records), renderer end to the window that asked. Electron's MessageChannelMain is only
  // touched here; the hub is plain code (panel-ports.ts).
  const panelPorts = new PanelPortHub<Electron.MessagePortMain>({
    // Who is behind a view (design-guests §6): required, so the hub fails closed. A guest's role is read live on
    // every connect, and its port is the one the project's plugin visibility gives that role (D-17).
    whoOf: (viewId) => views.whoOf(viewId),
    guestAccess: (viewId) => guestStore.whoAccess(viewId),
    guestPort: (projectId, pluginId, role) => pluginGuestAccess.port(projectId, pluginId, role),
    createChannel: () => {
      const { port1, port2 } = new MessageChannelMain()
      return { host: port1, renderer: port2 }
    },
    runningPanels: (projectId, pluginId) => hosts.runningPanels(projectId, pluginId),
    toHost: (projectId, pluginId, panelId, port, view) => hosts.sendPanelPort(projectId, pluginId, panelId, port, view),
    // The view that asked (design-web.md §5.3): a desktop page gets it posted into its webContents,
    // a remote view's connection keeps it and relays it over the socket (main/web/port-relay.ts).
    toRenderer: (viewId, payload, port) => views.postPort(viewId, PANEL_PORT_CHANNEL, payload, port),
    reload: (projectId, pluginIds) => sendToProject(projectId, 'panels.reload', { pluginIds }),
    close: (port) => port.close(),
    // Slot frames: looked up in the layout's own records, the port to the provider's host only.
    slotFrame: (projectId, frameId) => layouts.slotFrame(projectId, frameId),
    slotToHost: (projectId, open, port) => hosts.sendSlotPort(projectId, open, port),
    slotClosed: (projectId, pluginId, frameId, view) => hosts.closeSlot(projectId, pluginId, frameId, view),
    // Settings pages (design-next §5.4): the plugin's backend in the sender window's host only.
    settingsPageScopes: (projectId, pluginId) => hosts.runningSettingsPage(projectId, pluginId),
    settingsPageToHost: (projectId, open, port) => hosts.sendSettingsPagePort(projectId, open, port),
    settingsPageClosed: (projectId, pluginId, id) => hosts.closeSettingsPage(projectId, pluginId, id),
    // Page tabs (design-editor.md §1): the tab's own plugin, from TabManager's record, never the renderer's word.
    pageTab: (projectId, tabId) => {
      const page = tabs.list(projectId).find((t) => t.id === tabId && t.kind === 'page')?.page
      return page ? { id: tabId, pluginId: page.plugin, type: page.type, ...(page.params !== undefined ? { params: page.params } : {}) } : undefined
    },
    pageTabToHost: (projectId, open, port) => hosts.sendPageTabPort(projectId, open, port),
    pageTabClosed: (projectId, pluginId, tabId, view) => hosts.closePageTab(projectId, pluginId, tabId, view),
    // Who holds a settings page now (design-web.md §5.4): every view of the project hears it, the
    // ones it is not theirs any more show "Open on <device> — Take over".
    settingsPageHeld: (projectId, pluginId, viewId) =>
      sendToProject(projectId, 'settingsPage.held', { pluginId, viewId, device: viewId === null ? null : viewDevice(viewId) })
  })
  /**
   * The folder `cc-plugin://<pluginId>/` serves from: an installed, valid plugin enabled in at
   * least one open project window. The protocol handler is not told which window asks (see
   * plugin-protocol.ts), so this is as narrow as it can be made.
   */
  const servedPluginDir = (pluginId: string): string | undefined => {
    const enabled = windows
      .projectWindows()
      .some(({ projectId }) => enabledIds(projectId).includes(pluginId))
    const plugin = enabled ? plugins.get(pluginId) : undefined
    return plugin?.manifest && plugin.state.ok && plugin.dir !== '' ? plugin.dir : undefined
  }
  // Claude tab status. Fed by the tab lifecycle below and by the `hook` socket command; its
  // snapshot goes out throttled, and each project window gets ITS OWN view: the strip fields of
  // every tab plus the full entries of its own project's tabs (never another project's prompts,
  // notes, files or queue). A picker window shows no strip and gets nothing.
  const sessions: SessionRegistry = new SessionRegistry({
    projectName: (projectId) => registry.get(projectId)?.name,
    projectColor: (projectId) => registry.get(projectId)?.color,
    broadcast: (snapshotFor) => {
      for (const { projectId } of windows.projectWindows()) {
        sendToProject(projectId, 'sessions.snapshot', snapshotFor(projectId))
      }
    },
    // The send gate's only way into a terminal (send-gate.ts decides when). Through TabManager
    // with the entry's own project, so the write cannot land in another project's tab; `tabs` is
    // defined below and is only reached once a tab exists. Never through `sessions.userInput`: a
    // delivery must not set SessionInfo.typed (the person's takeover flag).
    write: ({ tabId, projectId }, data) => tabs.input(projectId, tabId, data),
    // A guest's queued Discuss text is checked again as the gate dequeues it (03e A); `guestStore` is made below
    // and only read once a guest's text is queued.
    guestMayDeliver: (guestId: string, tabId: string): boolean => guestMayDeliverOf(guestStore, (t) => sessions.get(t)?.projectId)(guestId, tabId)
  })
  // The person's per-plugin caps (design-rooms.md §6, plugins/plugin-limits.ts): `app.json` › `pluginLimits[id]` over
  // the global values in `pluginLimitsGlobal`, read with every value clamped on each open and send (HostApi, the room
  // delivery) and each room create and join (the room registry), written only by Settings › Plugins and › General and
  // the shell-only `ccc plugin limits` write.
  const pluginLimits: PluginLimitsStore = new PluginLimitsStore({
    storage: appJsonLimitsStorage(registry.app),
    known: (pluginId) => plugins.get(pluginId) !== undefined
  })
  // The person's "Turn on in new tabs" plugin switches (design.md §3 "Plugin tab toggles", tabs/tab-toggle-defaults.ts):
  // `app.json` › `tabToggleDefaults`, written only by the desktop page's `tabToggles.setDefault` (registerToggleHandlers
  // below) and swept on uninstall; read at each of the person's desktop `tabs.create` (createTab below).
  const toggleDefaults = new TabToggleDefaults(registry.app)
  // Rooms (design-rooms.md, rooms/room-service.ts): messages and shared docs between Claude tabs. The service owns the
  // room registry, the doc store, the delivery and the Stop decision; the tab manager (`tabs`, defined below, reached
  // only once a tab exists) keeps the saved membership and the person's mark. Loaded now, before any window restores
  // its tabs, so a restored member can rebind (each room comes back paused). The room send caps and the room and member
  // caps are the person's per-plugin limits, read on every send, create and join (never on restore).
  const rooms: RoomService = new RoomService({
    dir: join(dataDir, 'rooms'),
    tabs: {
      setRoom: (projectId, tabId, room) => tabs.setRoom(projectId, tabId, room),
      clearRoom: (projectId, tabId) => tabs.clearRoom(projectId, tabId),
      roomOf: (projectId, tabId) => tabs.roomOf(projectId, tabId),
      kindOf: (projectId, tabId) => tabs.kindOf(projectId, tabId),
      // A main-initiated close (closeAsks.close): the tab's gen is read first, and every view hears `tabs.removed`.
      close: (projectId, tabId) => {
        const gen = tabs.list(projectId).find((t) => t.id === tabId)?.gen
        if (gen === undefined) return
        tabs.close(projectId, tabId)
        views.toProject(projectId, 'tabs.removed', { tabId, gen })
      }
    },
    sessions,
    limits: (pluginId) => pluginLimits.limits(pluginId),
    // An open room view (any view of the project's window) reads the room again.
    changed: (room) => views.toProject(room.projectId, 'rooms.changed', { roomId: room.id }),
    // A Remove ask whose member left, was removed, or whose room ended or was deleted is over: the dialogs close now.
    anyChange: (roomId) => settleGoneRemoveAsks(roomRemoveAsks, roomId, (name) => rooms.hasLiveMember(roomId, name))
  })
  rooms.load()
  // Never before the load finished, nor after a failed one: every plugin would look removed then and every room would end.
  void pluginsLoaded.then(() => roomsGate.loaded(pluginsLoadFailed))
  // The session gist (app setting, off by default): Haiku summarises a tab's last prompts after a
  // turn. The run gets the env a tab gets with no tab variables (no token, no socket), so `claude`
  // resolves on the same PATH as a tab's and nothing it starts can act as a tab (gist-run.ts).
  const sessionGist = new SessionGist({
    enabled: () => sessionGistOf(registry.app.data.sessionGist),
    sessions,
    run: async (prompts, signal) => {
      await loginEnvReady
      return runGist(prompts, signal, {
        env: buildPtyEnv(loginEnv, { binDir: paths.binDir }),
        track: (child) => liveChildren.track(child)
      })
    }
  })
  // Keep the computer from idle sleep while any Claude tab of any window works (app setting, on by
  // default; main/power/keep-awake.ts). `powerHolds` is the one way to a power save blocker
  // (power-holds.ts): macOS server mode's whole-run hold (docs/plans/20261119-server-mode-mac.md,
  // decision 4) takes its own `powerHolds.hold('server-mode')`, so neither can release the other's.
  // On Linux with `systemd-inhibit` on PATH each hold also takes a logind sleep lock (logind-inhibit.ts):
  // Electron's blocker reaches nothing there but GNOME's session manager. Chosen once, here.
  const power = selectPowerBackend({
    platform: process.platform,
    pathEnv: process.env.PATH,
    electron: electronPowerSaveBackend,
    log: warnLog
  })
  const powerHolds = new PowerHolds(power.backend, warnLog)
  const keepAwake = new KeepAwake({
    sessions,
    holds: powerHolds,
    enabled: () => keepAwakeOf(registry.app.data.keepAwake)
  })
  // Web access's headless terminals (design-web.md §5.2): a worker thread holding a copy of every
  // tab's terminal, started only while web access is on (webAccess below), so off costs nothing.
  // The worker is the build's out/main/mirror-worker.js, next to this file (electron.vite.config.ts).
  const terminalMirror = new TerminalMirror({
    createWorker: nodeMirrorWorker(join(__dirname, 'mirror-worker.js')),
    // OSC 10/11/12 colour queries are answered from the terminal palette of the view the person
    // typed in last there, else the view sizing it, else the OS rule (ThemeService.forTerminal):
    // with views on different appearances one view's theme has to answer. `tabs` is defined below;
    // a query comes only once a tab runs.
    colors: (tabId): XtermTheme => themes.forTerminal(tabs.typedByView(tabId), tabs.sizerOf(tabId)).xterm,
    log: warnLog
  })
  // Each view's selected tab and the project's active tab, the selection of the view that acted
  // last (design-web.md §5.1). Functions: `tabs` is defined just below.
  // Lazy: `tabs` is made below, and the deps are read only on a call (as the inline arrows were).
  const selections = new ViewSelections(
    viewSelectionsDeps(
      { list: (projectId) => tabs.list(projectId), dockOf: (projectId, tabId) => tabs.dockOf(projectId, tabId) },
      { setActive: (projectId, tabId) => sessions.setActive(projectId, tabId), selectedTab: (projectId) => sessions.selectedTab(projectId) }
    )
  )
  const tabs = new TabManager({
    backend: new NodePtyBackend(),
    // A page tab opened while the window shows another tab gets the unseen dot (design-editor.md §1).
    selectedTab: (projectId) => sessions.selectedTab(projectId),
    // A page tab's pane header names its plugin (design-split-pages.md D8), as a command tab's does.
    pluginName: (pluginId: string): string | undefined => {
      const name: unknown = plugins.get(pluginId)?.manifest?.name
      return typeof name === 'string' ? name : undefined
    },
    // Server mode: only browsers size a pty; a tab nobody sized starts at 120x40 (design-web.md §9.8).
    server,
    terminalTap: terminalMirror,
    projectPath: (projectId) => registry.get(projectId)?.path,
    loginEnv: () => loginEnv,
    hooksPath: paths.hooksJson,
    pluginDirsFor: (projectId) => claudePlugins.pluginDirsFor(projectId),
    binDir: paths.binDir,
    // Only a path main is listening on reaches a tab (of any kind). When start() refused (a live
    // foreign owner, an unsafe fallback dir), the path may belong to someone else, and the tab's
    // hooks would hand them its token and every prompt. `socket` is defined below; this runs at
    // spawn time only.
    sock: (): string | undefined => (socket.listening ? sock : undefined),
    // A member tab's restore (rebind), the person's close (the membership ends) and a window or quit (unbound only).
    rooms: rooms.tabHooks,
    lifecycle: {
      started: (tab) => {
        sessions.tabStarted(tab)
        // For the "claude not found" notice on an early exit (claudeTabExited, defined below; runs only at a start).
        claudeTabStarted(tab.tabId, tab.kind, tab.projectId)
        // A member (restored and rebound, or restarted): its SessionInfo room fields, and an offer of what waits.
        rooms.tabStarted(tab.tabId)
        // A browser that selected the tab before it had a process joins its terminal now
        // (web/view-terminals.ts `started`). Only called once a window attached, after
        // `webConnections` below is defined.
        webConnections.tabStarted(tab.tabId)
      },
      // The signal too: a signal death can arrive as code 0 (tabExited maps it to 128 + n).
      exited: (tabId, code, signal) => {
        sessions.tabExited(tabId, code, signal)
        // The Claude Code installer tab: re-check and say what new Claude tabs will find. Defined below; runs at an exit only.
        claudeInstallExited(tabId, code, signal)
        claudeTabExited(tabId)
      },
      closed: (tabId, gone) => {
        sessions.tabClosed(tabId)
        rooms.tabClosed(tabId)
        // Read before its pane goes: a split's pane closed in a view is replaced there by the pane that took its space.
        const pane = tabGroups.paneCloseOf(tabId)
        // Its pane goes (the group may dissolve); TabManager's own change right after saves it. First, so a stack
        // successor moves the browser views that showed it before they are told the tab is gone.
        tabGroups.tabClosed(tabId)
        // A browser that selected the tab before it ever started stops waiting for it; one still on it (no successor:
        // a plain tab, or the last of a group closed by Close all) joins the neighbour its page shows.
        // Not while the window closes (`gone`): its tabs all go, and a view would only hop through dying ones.
        webConnections.tabClosed(tabId, { pane, gone: gone === 'gone' })
        // Nobody shows it or types in it any more; a guest's ask to close it is moot (every dialog goes).
        presence.tabClosed(tabId)
        settleGoneCloseAsks(guestCloseAsks, (t) => t !== tabId)
        claudeInstallTabs.delete(tabId)
        claudeTabStarts.delete(tabId)
      },
      renamed: (tabId, name) => void sessions.setName(tabId, name),
      flagged: (tabId, flag) => void sessions.setFlag(tabId, flag),
      // The person's plugin switches (TabManager.setPluginToggle, the only writer): SessionInfo.toggles and the reply
      // sink read the registry's mirror; the catalogue goes again so a marker's pulse follows its switch.
      togglesChanged: (tabId, toggles) => {
        sessions.setToggles(tabId, toggles)
        const projectId = sessions.get(tabId)?.projectId
        if (projectId !== undefined) sendToggleCatalog(projectId)
      },
      output: (tabId, chunk) => sessions.tabOutput(tabId, chunk)
    },
    // A pane ended by the person's own keys in a view (Ctrl+D, `exit`) hands that view's keys to its
    // most recently used remaining pane of the group (design.md §3 "Split groups", the D3 exception);
    // after the group's snapshot and `tabs.removed`, so the page has already dropped the pane.
    // `tabGroups` is defined below; this runs only at an exit.
    exitClosed: (projectId, tabId, closed) => {
      // A Terminal panel tab (D9, design-terminal-panel.md §13.4): only by the same rule, only to the panel's next
      // tab (the one that took its place in the strip, else the one before it); never to the main area.
      if (closed?.dock !== undefined) {
        const order = tabs.list(projectId)
        const docked = order.filter((t) => t.dock !== undefined).map((t) => t.id)
        const after = order.slice(closed.index).find((t) => t.dock !== undefined)?.id
        const next = after !== undefined ? [after, ...docked.filter((t) => t !== after)] : docked.slice().reverse()
        for (const to of selections.panelExitFocus(projectId, tabId, next)) {
          views.toView(to.viewId, 'tabs.exitFocus', { tabId: to.tabId, closed: tabId })
        }
        return
      }
      const departed = tabGroups.departure(tabId)
      if (!departed) return
      const { panes, ordered, fallback } = departed
      // A guest's view is handed only a pane it sees (design-guests §7); a tab group's member, the first it sees.
      for (const to of selections.exitFocus(projectId, tabId, panes, guestSeesOf((viewId) => views.whoOf(viewId), guestStore), ordered, fallback)) {
        views.toView(to.viewId, 'tabs.exitFocus', { tabId: to.tabId, closed: tabId })
      }
    },
    // Every create / close / reorder / restart / new session id: save the project's tabs.
    // The split groups first: a changed order is published, a dead leaf pruned, before the save.
    onTabsChanged: (projectId) => {
      tabGroups.sync(projectId)
      restorer.tabsChanged(projectId)
    },
    // Read at each exit, so a settings change applies to open tabs. Never while quitting: a tab
    // that ends because the app is going (or just as it goes) must stay in the saved record and
    // come back next launch. restorer.freeze() already keeps the record; this keeps the intent
    // explicit and the tab out of a pointless close.
    // e2e only: the fake shell exits within the real threshold, so the harness shortens it.
    ...(process.env.CC_COCKPIT_TEST === '1' && process.env.CC_COCKPIT_SHELL_MIN_LIFE_MS !== undefined
      ? { shellMinLifeMs: Number(process.env.CC_COCKPIT_SHELL_MIN_LIFE_MS) || 0 }
      : {}),
    closeOnCleanExit: () => !quitting && tabExitOf(registry.app.data.tabExit) === 'close-clean',
    // TabInfo.typedBy: the typing view's device (viewDevice).
    deviceOf: (viewId) => viewDevice(viewId),
    // A browser that reconnects (a fresh view id) gets back the tabs whose size fell from it.
    lineageOf: (viewId) => webConnections.lineageOf(viewId),
    emit: sendToProject,
    // The desktop page alone: a tab's screen is asked of it to seed web access's copy (mirror.ts
    // "Seeding"). The same view sink `tabs.data` goes through, so the ask follows that output.
    emitDesktop: (projectId, channel, payload) => {
      const windowId = windows.windowIdOf(projectId)
      return windowId !== undefined && views.toView(desktopViewId(windowId), channel, payload)
    }
  })
  // Saved tabs follow the live ones (restore.ts); the saves go through the record's debounced
  // writer and registry.flushAll() on quit writes the last ones.
  const restorer = new TabRestorer({
    listTabs: (projectId) => tabs.list(projectId),
    // The split groups in the same write as the tabs: a group on disk always names tabs of its own save.
    listGroups: (projectId) => tabGroups.groupsOf(projectId),
    saveTabs: (projectId, records, groups) =>
      registry.update(projectId, (r) => {
        r.tabs = records
        r.tabGroups = groups
      }),
    restoreGroups: (projectId, saved, idMap) => tabGroups.restore(projectId, saved, idMap),
    // Restored tabs get new ids: a selected-tabs guest's scope and every guest's opened tabs follow them.
    onRestored: (projectId, idMap) => guestStore.remap(projectId, idMap),
    projectPath: (projectId) => registry.get(projectId)?.path,
    pluginAvailable: (pluginId) => pluginAvailable(pluginId),
    // A page tab comes back only while its plugin loaded, is on in the project and still declares
    // the type: main loads the page the manifest names for it, and only an enabled plugin's host
    // can answer it (design-editor.md §1). Asked after pluginsLoaded (the attach below waits). A
    // plugin that is installed but failed to load (a manifest caught mid-update) or is off in the
    // project now is `'later'`: its tabs stay in the record for the next launch, never dropped for
    // a passing state. Only a plugin that is gone, or loaded and no longer declaring the type, drops them.
    pageTabAvailable: (projectId, pluginId, type) => {
      const plugin = plugins.get(pluginId)
      if (!plugin) return false
      if (!plugin.manifest || !plugin.state.ok || !enabledIds(projectId).includes(pluginId)) return 'later'
      return (plugin.manifest.contributes?.tabs ?? []).some((t) => t.type === type)
    }
  })
  // Split groups (main/tabs/tab-groups.ts): main is their one writer. The order lives in TabManager;
  // snapshots go to every view of the project, browsers re-join the panes of their selected group.
  const tabGroups = new TabGroups({
    order: (projectId) => tabs.list(projectId).map((t) => t.id),
    // Every tab kind may be a pane (shared/tab-groups.ts isPaneKind); a kind outside it is refused and pruned.
    kindOf: (projectId, tabId) => tabs.kindOf(projectId, tabId),
    // A Terminal panel tab never is (design-terminal-panel.md §13.8): refused (`docked`), pruned, never joined.
    dockedOf: (projectId, tabId) => tabs.dockOf(projectId, tabId) !== undefined,
    setOrder: (projectId, ids) => tabs.setOrder(projectId, ids),
    publish: (projectId, snapshot) => sendToProject(projectId, 'groups.changed', snapshot),
    changed: (projectId) => restorer.tabsChanged(projectId),
    // `webConnections` is defined below; a group can change only once a window has attached.
    groupsChanged: (projectId, successors) => webConnections.groupsChanged(projectId, successors),
    // A plugin's `beside` never makes a pane smaller than the minimum (D5).
    sizeOf: (projectId, tabId) => tabs.sizeOf(projectId, tabId),
    // The person's `panesPerGroup` limit, read at each placement (`pluginLimits` is defined above; only a plugin open
    // places with a plugin id, and the id is HostApi's own host plugin, never a payload's).
    pluginPanes: (pluginId) => pluginLimits.limits(pluginId).panesPerGroup,
    // Server mode's hidden page reports no geometry that counts (nobody looks at it), as with terminal sizes.
    ...(server ? { measured: (viewId: ViewId) => isRemoteViewId(viewId) } : {})
  })
  // A project window that opens with nothing to restore gets one Claude tab when its renderer
  // first attaches (first-tab.ts; the attach handler below). The setting is read then.
  const firstTab = new FirstTab({
    enabled: () => claudeTabOnOpenOf(registry.app.data.claudeTabOnOpen),
    tabCount: (projectId) => tabs.list(projectId).length,
    windowIdOf: (projectId) => windows.windowIdOf(projectId),
    open: (projectId) => {
      tabs.create(projectId, { kind: 'claude' })
    }
  })

  // Notice-only update check (updates/update-check.ts). A test run never reaches the real network:
  // its fetcher answers only what the `fakeRelease` test hook set, and fails otherwise.
  // Started as `electron out/main/index.js` (e2e), app.getVersion() is Electron's own version and every
  // `ccc` would warn. A checkout has no upgrade to warn about, so it reports what it was built from.
  const appVersion = app.isPackaged ? app.getVersion() : BUILD_VERSION
  let fakeReleaseTag: string | undefined
  /** The release a server mode run last printed a line for. */
  let announcedUpdate: string | undefined
  // Reads `updateChecker` (declared below): only ever called after it exists (a window event or an IPC call).
  const updateState = (): UpdateState => {
    const release = updateChecker.available()
    return {
      current: appVersion,
      enabled: registry.app.data.updateCheck !== false,
      available: release ? { version: release.version } : null
    }
  }
  // Every window shows the bar, so every window hears (the picker ignores it).
  const broadcastUpdateState = (): void => {
    views.toAll('updates.changed', updateState())
  }
  const updateChecker: UpdateChecker = new UpdateChecker({
    current: appVersion,
    fetchRelease: testRun
      ? () =>
          fakeReleaseTag === undefined
            ? Promise.reject(new Error('no network in a test run'))
            : Promise.resolve(JSON.stringify({ tag_name: fakeReleaseTag }))
      : createReleaseFetcher(),
    enabled: () => registry.app.data.updateCheck !== false,
    dismissed: () => registry.app.data.updateDismissed,
    setDismissed: (version) => {
      registry.app.update((a) => {
        a.updateDismissed = version
      })
    },
    onChange: (update) => {
      broadcastUpdateState()
      // A server has no bar anyone looks at: one stdout line the first time a version is offered
      // (a dismissal hides it again, a newer one is announced as it comes).
      if (server && update !== undefined && update.version !== announcedUpdate) {
        announcedUpdate = update.version
        coreNotices.show({ kind: 'update', text: `A new cc-cockpit version is available: ${update.version} (running ${appVersion})` })
      }
    },
    log: (message) => console.warn(message)
  })
  // The CLI socket. Identity comes from main's own tables: a token through the tab manager (a
  // Claude tab's is a session token, a shell or command tab's a window token) and then the
  // overlay manager (a terminal overlay's window token, mapped to the project its window shows),
  // `--project <path>` through the registry (a lookup only, never a new record). Handlers arrive
  // with the commands that use them (hook: Task 14, below; the user commands: Task 21, below).
  // Web access (design-web.md): on by default, loopback only. Constructing it costs nothing (no listener,
  // `ws` not loaded); apply() below starts it unless `app.json` › `webAccess.enabled` is false (a taken
  // port leaves the gateway `failed` and the app running).
  // The device file is read here (a missing one stays missing: nothing is written until a device
  // signs in or a token is made).
  const webAccessLog = new AccessLog({ filePath: join(paths.logsDir, 'web-access.log') })
  const webDevices = new DeviceStore({
    filePath: paths.webAccessJson,
    accessLog: webAccessLog,
    // A new device: an OS notification on the desktop, a stdout line and a `ccc web status` entry in
    // server mode, beside the sign-in `web-access.log` has just got.
    notify: (text, device) => coreNotices.show({ kind: 'new-device', text, title: 'cc-cockpit web access', device })
  })
  const webAuth = new WebAuth({
    devices: webDevices,
    secrets: secretStore,
    accessLog: webAccessLog,
    // A browser asking for a desktop confirm: the person may be in another app.
    notify: (text) => showNotification(text, 'cc-cockpit web access'),
    // Many failed sign-ins in a short time: a core notice (the desktop's, or server mode's line and in-page notice).
    alarm: (text) => coreNotices.show({ kind: 'sign-in-failures', text, title: 'cc-cockpit web access' })
  })
  // Guests (design-guests, task 02): invites, the guest list, kicks, role and scope changes, lifetimes. Rights are
  // read live through `access`; `who` is frozen at `hello` and kept by ViewRegistry (the one whoOf). The views it
  // closes and the live check are the web connections' (made below: these closures run only after start).
  // Which plugins guests see, app-wide and per project (task 04, D-17): the store the guest store, the router, the
  // Plugins page and the panel ports all read. A change reconnects the guests it touches to a fresh `ready` (D-30).
  const pluginGuestAccess = new PluginGuestAccessStore({
    records: registry,
    installed: (pluginId) => plugins.get(pluginId),
    knownProject: (projectId) => registry.get(projectId) !== undefined
  })
  const guestTabOf = (tabId: string): GuestTabInfo | undefined => {
    for (const p of registry.list()) {
      if (windows.windowIdOf(p.id) === undefined) continue
      const t = tabs.list(p.id).find((x) => x.id === tabId)
      if (t === undefined) continue
      return {
        projectId: p.id,
        ...(t.openedBy !== undefined ? { openedBy: t.openedBy } : {}),
        ...(t.page !== undefined ? { page: { plugin: t.page.plugin } } : {}),
        // A Terminal panel tab is no guest's (design-terminal-panel.md §13.2): the one visibility rule hides it.
        ...(t.dock !== undefined ? { dock: t.dock } : {})
      }
    }
    return undefined
  }
  const guestStore: GuestStore = new GuestStore({
    devices: webDevices,
    accessLog: webAccessLog,
    mode: () => webAuth.mode,
    target: () => webAccess.inviteTarget(),
    pluginEnabled: (projectId, pluginId) => enabledIds(projectId).includes(pluginId),
    tabOf: guestTabOf,
    whoOfView: (viewId) => views.whoOf(viewId),
    closeGuestViews: (guestId, code, reason) => webConnections.closeGuest(guestId, code, reason),
    guestLive: (guestId) => webConnections.guestLive(guestId),
    dropPageTokens: (deviceId) => pluginPages.tokens.dropDevice(deviceId),
    // Created further down (it needs the gateway's view lookups); only called once guests act, long after.
    dropDownloads: (deviceId) => downloads.dropDevice(deviceId),
    // The same for uploads (design-upload.md §3.4); never a rejection in main.
    dropUploads: (deviceId) => void uploadsRef.current?.dropDevice(deviceId).catch((err: unknown) => warnLog(`guests: ending uploads failed: ${errorText(err)}`)),
    // A guest's Ask chats end at once on any access change and at its end (spec-review S5).
    dropAsks: (guestId) => asksRef.current?.dropGuest(guestId),
    pluginShown: (projectId, pluginId) => pluginGuestAccess.visible(projectId, pluginId),
    // A role downgrade warns about the guest's own unsaved pages only.
    unsavedOf: guestUnsavedOf((viewId) => views.whoOf(viewId), { access: (who) => guestStore.access(who) }, (projectId, inView) =>
      tabs.unsavedTitlesIn(projectId, inView)
    ),
    // "Bob joined": a new device signed in. Guests' views drop core notices (guest-events.ts `notices.show`).
    notify: (text) => coreNotices.show({ kind: 'new-device', text, title: 'cc-cockpit web access' }),
    // An ended guest's close asks leave the owner's screens at once (D-9).
    ended: (guestId) => settleGuestCloseAsks(guestCloseAsks, guestId),
    log: warnLog
  })
  guestsForget.project = (id) => guestStore.projectRemoved(id)
  pluginGuestAccess.onChange(() => guestStore.pluginAccessChanged())
  /** What a guest view's filters read (guest-events.ts guestContext): main's live tables, never the payload. */
  // The one overlay rule (guest-wiring.ts overlayVisibleOf): the router's target check, these filters and a
  // copy's connect all read it, so the guest's hides and `via` hold on every route.
  const overlayVisible = overlayVisibleOf({ guests: guestStore, windowIdOf: (projectId) => windows.windowIdOf(projectId), overlays })
  overlayCopyWiring.sources = () => ({
    whoOf: (viewId) => views.whoOf(viewId),
    guests: guestStore,
    windowIdOf: (projectId) => windows.windowIdOf(projectId),
    overlayVisible,
    overlays,
    port: (projectId, pluginId, role) => pluginGuestAccess.port(projectId, pluginId, role)
  })
  const guestSources: GuestContextSources = {
    guests: guestStore,
    overlayVisible: (guestId, overlayId) => {
      const access = guestStore.access({ guest: guestId })
      return access.kind === 'guest' && overlayVisible(access.projectId, overlayId, access)
    },
    // The guest sink's per-copy events (overlays.message, .hide, .reload): the receiving view's own copy only,
    // by the manager's record of which view each copy is (or was) for, never the payload's word.
    ownCopy: (viewId, overlayId, copy) => {
      const windowId = views.windowOf(viewId as ViewId)
      return windowId !== undefined && overlays.copyViewOf(windowId, overlayId, copy) === viewId
    },
    personOf: (viewId) => presence.personOf(viewId),
    tabOrder: (projectId) => tabs.list(projectId).map((t) => t.id),
    // 03b's offer origin, for the offer's window as the view sees it.
    downloadOrigin: (viewId, requestId) => {
      const windowId = views.windowOf(viewId as ViewId)
      return windowId === undefined ? undefined : downloads.offerOrigin(windowId, requestId)?.originTab
    },
    ownerName: () => ownerNameIn(webAccessOf(registry.app.data.webAccess)),
    // Only to make a session's files project-relative for the guest (guestSessions); the path itself is never sent.
    projectPath: (projectId) => registry.get(projectId)?.path
  }
  // Who is here and where (design-guests §10, presence.ts): joins and leaves from the web connections below;
  // selections and typing from the tab handlers, tab closes from TabManager's `closed`, a window's close below.
  const presence: Presence = new Presence({
    ownerName: () => ownerNameIn(webAccessOf(registry.app.data.webAccess)),
    guestsOf: (projectId) => guestStore.guestsOf(projectId),
    emit: (projectId, snapshot) => views.toProject(projectId, 'presence.changed', snapshot),
    filterFor: (viewId, who) => {
      if (who === 'owner') return undefined
      const access = guestStore.access(who)
      if (access.kind !== 'guest') return 'revoked'
      const ctx = guestContext(guestSources, viewId, access)
      return (s) => guestPresence(s, ctx)
    },
    log: warnLog
  })
  guestStore.onChange(() => presence.peopleChanged())
  // The owner's chip and guest list (05's use-guests.ts read guests.list once, then this): every view, guest views
  // drop it at their sink (GUEST_EVENT 'drop'), and the page keeps its own project's rows.
  guestStore.onChange(() => views.toAll('guests.changed', guestStore.list()))
  // Plugin files and inline overlays for remote views (design-web.md §5.5): a token per (device,
  // plugin), served only while the device has a view bound to a project the plugin is enabled in
  // (the same folder rule as `cc-plugin:`, servedPluginDir below, narrowed to that project) and an
  // overlay only in a window the device has a view of. `webConnections` exists before any request.
  const pluginPages: PluginPages = new PluginPages({
    pluginIds: () => plugins.list().map((p) => p.id),
    deviceViews: (deviceId) => webConnections.deviceViews(deviceId),
    pluginDir: (projectId, pluginId) => {
      if (windows.windowIdOf(projectId) === undefined || !enabledIds(projectId).includes(pluginId)) return undefined
      const plugin = plugins.get(pluginId)
      return plugin?.manifest && plugin.state.ok && plugin.dir !== '' ? plugin.dir : undefined
    },
    overlayPage: (overlayId) => overlays.inlinePage(overlayId),
    // out/sdk/panel.js, as the cc-plugin: handler serves it.
    sdkFile: join(__dirname, '../sdk/panel.js'),
    log: warnLog,
    // A guest device's pages: its own project, visible plugins only, no inline overlays (design-guests §5, §6).
    guestProject: (deviceId) => {
      const device = webDevices.list().find((d) => d.id === deviceId)
      if (device === undefined || device.mode !== 'guest') return undefined
      if (device.guestId === undefined) return null
      const access = guestStore.access({ guest: device.guestId })
      return access.kind === 'guest' ? access.projectId : null
    },
    guestPluginVisible: (projectId, pluginId) => guestStore.pluginVisible(projectId, pluginId)
  })
  /**
   * The home folder's real path: project paths are stored resolved, so a symlinked home (or macOS
   * /var -> /private/var in a test HOME) would otherwise never prefix them and no picker row would
   * show `~`; the server's folder browser starts there too.
   */
  const realHome = (): string => {
    try {
      return realpathSync(homedir())
    } catch {
      return homedir()
    }
  }
  /** The pickers' relink of a missing project (desktop dialog, server browser): restore.ts's checks, then open it there. */
  const relinkAndOpen = (id: string, path: string): { id: string } => windows.openPath(relinkMissing(registry, id, path).path)
  // Downloads to a browser view's device (design-download.md): the paths, the one-use tokens of
  // `/d/<token>` and the live responses; the gateway routes `/d/` to it and drops a device's streams on
  // revoke, disconnect, None mode ending and its stop. The hooks reach one browser view each
  // (ViewRegistry.toView), never the desktop page or the hidden page: a link is for the device that
  // view is on, and `toView` false (the view went meanwhile) drops the token unused.
  // `ccc download`'s offers go to the window's browser views only (toBrowserViews: never the desktop
  // page or the hidden page), held in server mode while none is attached and replayed in `ready`.
  const downloads = new Downloads({
    hooks: {
      start: (viewId, payload) => isRemoteViewId(viewId) && views.toView(viewId, 'downloads.start', payload),
      failed: (viewId, payload) => {
        if (isRemoteViewId(viewId)) views.toView(viewId, 'downloads.failed', payload)
      }
    },
    offers: {
      send: (windowId, offer) => views.toBrowserViews(windowId, 'downloads.offer', offer) > 0,
      settled: (windowId, requestId) => void views.toBrowserViews(windowId, 'downloads.settled', { requestId })
    },
    server,
    // An owner's browser, or a write guest's that sees the offer's origin tab (D-23): a lone read guest is no taker.
    hasBrowserView: offerTakerOf({
      remoteViews: (windowId) => views.viewsOf(windowId).filter((v) => isRemoteViewId(v)),
      whoOf: (viewId) => views.whoOf(viewId),
      guests: guestStore,
      sees: (viewId, access, originTab) =>
        askVisible('download', originTab === undefined ? {} : { originTab }, access, guestContext(guestSources, viewId, access))
    }),
    projectPath: (projectId) => registry.get(projectId)?.path,
    windowOf: (projectId) => windows.windowIdOf(projectId),
    dataDir,
    log: warnLog
  })
  // Uploads from a browser view's device (design-upload.md): uploads.ts decides (folder, names, caps,
  // tokens, limits) and the writer puts the bytes on disk (temps in the target folder, the record in
  // <data>/uploads/temps.json, swept at start before the gateway takes a PUT). The project folder is the
  // window's own project's (main's window table): a window that is closing has none, so a commit then fails.
  const uploadProjectRoot = (windowId: number): string | undefined => {
    const projectId = projectOfWindow(windowId)
    return projectId === undefined ? undefined : registry.get(projectId)?.path
  }
  const uploadWriter: UploadWriter = new UploadWriter({
    grants: () => uploads,
    projectRoot: uploadProjectRoot,
    tempsFile: paths.uploadTempsJson,
    log: warnLog
  })
  const uploads: Uploads = new Uploads({ projectRoot: uploadProjectRoot, dataDir, writer: uploadWriter, log: warnLog })
  uploadsRef.current = uploads
  const webGateway = new WebGateway({
    log: warnLog,
    auth: webAuth,
    accessLog: webAccessLog,
    pages: pluginPages,
    downloads,
    // `/u/<token>` (design-upload.md §3.2): the grants are uploads.ts's, the bytes the writer's; the gateway
    // ends a device's uploads on its revoke, disconnect and leaving None mode, and all of them at its stop.
    uploads: {
      grant: (token) => uploads.grant(token),
      writeChunk: (token, offset, body, length) => uploadWriter.writeChunk(token, offset, body, length),
      dropDevice: (deviceId) => uploads.dropDevice(deviceId),
      dropAll: () => uploads.dropAll()
    },
    // The invite redeem route, guest sessions and the guests' 404s (design-guests §4, §5).
    guests: guestStore,
    // The renderer build next to main's (out/renderer): the web shell and its shared assets.
    shellDir: join(__dirname, '../renderer'),
    // The web picker lists what a remote view can bind to: projects with a window open now.
    openProjects: () => openProjectEntries(windows, (projectId) => registry.get(projectId)),
    // The Host check takes the loopback names on any port in server mode only (design-remote-desktop.md §5.3).
    server,
    // Server mode only (design-web.md §9.8): with no desktop the browser picker is the only one, so
    // it lists the recent projects and opens a folder or a recent one as the desktop's picker does.
    // On the desktop it stays absent: the POST is 404 and a browser never opens a window on the host.
    ...(server
      ? {
          // The desktop app's machine chip (design-remote-desktop.md §4.1): counts over every Claude
          // tab, nothing else. Server mode only, as the picker's open: a desktop's gateway is 404.
          sessionCounts: () => countSessions(sessions.list()),
          serverProjects: {
            // Whole records: the gateway picks the fields that go on the wire.
            recent: () => registry.recent().filter((p) => windows.windowIdOf(p.id) === undefined),
            open: (request: WebOpenProjectRequest, authorized: () => boolean) =>
              openProjectFromWeb(
                request,
                {
                  openPath: (path) => windows.openPath(path),
                  openRecent: (id) => windows.openRecent(id),
                  // The desktop picker's Relink… and Forget (restore.ts checks it is a recent project
                  // whose folder is gone). Refused while the project has a window: the browser list
                  // never offers one (recent above leaves them out), so only a forged id gets here,
                  // and forgetting a project under its open window would pull its record away.
                  relink: (id, path) => {
                    if (windows.windowIdOf(id) !== undefined) throw new ProjectRefusal('the project has a window open; close it first')
                    return relinkAndOpen(id, path)
                  },
                  forget: (id) => {
                    if (windows.windowIdOf(id) !== undefined) throw new ProjectRefusal('the project has a window open; close it first')
                    forgetMissing(registry, id)
                  },
                  log: warnLog
                },
                authorized
              ),
            host: () => ({ name: hostname(), user: userInfo().username, home: realHome() }),
            // The folder browser (list-folders.ts): no new reach, the path field above opens any of these.
            folders: (request: WebFoldersRequest) =>
              listFolders(request, {
                home: realHome,
                startFolder: () => webAccessOf(registry.app.data.webAccess).startFolder,
                projectPaths: () => new Set(registry.list().map((p) => p.path)),
                log: warnLog
              })
          }
        }
      : {})
  })
  // Settings › General › Web access and the top bar's indicator (design-web.md §4; a server's
  // browsers read the card and narrow too, §9.4, §9.6).
  const webAccess = new WebAccessService({
    gateway: webGateway,
    // None is refused while guests or invites exist (D-15).
    guests: guestStore,
    auth: webAuth,
    read: () => registry.app.data.webAccess,
    write: (next) => {
      registry.app.update((a) => {
        a.webAccess = storedWebAccess(a.webAccess, next)
      })
    },
    // Every view: a browser's connection passes it on only in server mode, with no confirm request
    // (web/connection.ts `remoteEvent`).
    emit: (indicator) => views.toAll('webAccess.changed', indicator),
    terminals: terminalMirror,
    server,
    accessLog: webAccessLog,
    // `ccc web status` reports it, so the desktop app can name an older server (design-remote-desktop.md §8).
    version: appVersion
  })
  /**
   * The secret store of the run as `ccc web status` and a server's browser card show it (design-web.md
   * §9.5): which store, why it cannot work, how many stored values it cannot read. Counts only.
   */
  const webSecretsStatus = async (): Promise<WebSecretsStatus> => ({
    store: secretStore.kind,
    unavailable: await secretStore.unavailableReason(),
    ...unreadableCounts(secretStore, storedSecretValues(dataDir))
  })
  // Server mode (design-web.md §9.2): web access is the only way in, so start writes it on (and the
  // link mode over desktop confirm, which nobody could answer) to app.json, and says so once.
  const turnedOn = webAccess.serverStart()
  if (turnedOn !== undefined) console.log(turnedOn)
  const socket = new SocketServer({
    path: sock,
    fallbackDir: fallbackSocketDir(tmpdir(), uid),
    appVersion,
    resolveToken: (token): TokenOwner | undefined => {
      // Both tables are walked whatever the first finds, so the time taken does not say which
      // kind of thing (if any) holds a token close to the guess.
      const tab = tabs.resolveToken(token)
      const overlay = overlays.resolveToken(token)
      // An Ask process's token (spec-review S5 A2): a window owner, so a `ccc` run by that Claude gets no shell-only
      // command (an anonymous caller's) and no tab command.
      const ask = asksRef.current?.resolveToken(token)
      if (tab) return tab
      if (ask) return { kind: 'window', projectId: ask.projectId }
      if (!overlay) return undefined
      // main's own window table: an overlay of a window that is closing has no project any more.
      const projectId = windows.projectWindows().find((w) => w.windowId === overlay.windowId)?.projectId
      return projectId === undefined ? undefined : { kind: 'window', projectId }
    },
    resolveProject: (path) => {
      const project = registry.findByPath(path)
      return { path: project?.path ?? realPathOf(path), projectId: project?.id }
    }
  })

  // Hooks come from a Claude tab only (the server and the handler refuse a window token and a
  // --project caller, so a shell tab's `ccc hook` never creates a status entry). Synchronous: see
  // hook-handler.ts.
  // The session id a SessionStart reported (checked by the reducer) is what restart and restore
  // resume, once a prompt makes it resumable (TabManager.sessionStarted / sessionPrompted).
  socket.handle(
    'hook',
    // The registry, then the tab manager's resume bookkeeping; `blocked` reaches applyHook (hook-handler.ts hookTarget).
    hookHandler(
      hookTarget(sessions, tabs),
      // The room stop: a member's Stop with room messages waiting may be answered with the pointer (design-rooms.md §2).
      rooms.stop,
      // A real Stop's reply to the plugins the person switched on in that tab (reply-sink.ts). Never in server mode:
      // the sound would play on the server, and nobody there switched anything on.
      server
        ? undefined
        : createReplySink({
            entry: (tabId) => sessions.get(tabId),
            deliver: (projectId, tabId, key, reply) => hosts.deliverReply(projectId, tabId, key, reply)
          })
    )
  )

  // `ccc hook Stop`'s ack of a block, which it prints once this confirms (protocol.ts HOOK_ACK_COMMAND): the room stop
  // confirms only the block it is waiting on for the token's tab.
  socket.handle('hook.ack', hookAckHandler(rooms.stop))

  // `ccc room ...` (socket/handlers.ts roomHandlers): a Claude tab's session token only, identity from the token.
  registerRoomHandlers(socket, rooms)
  // `ccc plugin limits <id> | --global` (read, any caller) and its write (HOST_ONLY_COMMANDS: a shell outside cockpit only).
  registerPluginLimitsHandlers(socket, pluginLimits)

  // `ccc statusline` (Claude Code's status line in a Claude tab, cli/statusline.ts): the plan usage
  // goes to the store, the session's cost and context fill to its entry. A Claude tab only (the
  // server refuses a window token; the handler checks again), dropped while the setting is off.
  socket.handle(
    'statusline',
    statusLineHandler({
      registry: sessions,
      rateLimits,
      enabled: () => statusLineUsageOf(registry.app.data.statusLineUsage)
    })
  )

  // open, session note/steps, overlay, sessions, notify (socket/handlers.ts). The server resolved
  // who is asking; these only look things up inside that scope. `openOverlay` waits for the login
  // env like the other overlay openers.
  registerCliHandlers(socket, {
    openPath: (path) => {
      windows.openPath(path)
    },
    // The target places a server's in-page notice (CliNoticeTarget): the caller's project window,
    // every window for a projectless call, and nowhere for a project with no window open (its text is
    // that project's, never widened to every browser). The OS notification on the desktop ignores it.
    notify: (text, target) => {
      if (server && target === 'none') return
      showNotification(text, 'cc-cockpit', typeof target === 'number' ? target : undefined)
    },
    sessions,
    project: (projectId) => {
      const project = registry.get(projectId)
      return project && { name: project.name, path: project.path }
    },
    windowIdOf: (projectId) => windows.windowIdOf(projectId),
    // `origin`: the Claude tab that ran `ccc overlay` (main's CliCall.tabId), so a guest who sees that tab sees it.
    openOverlay: (windowId, spec, opener, peerGone, origin) =>
      openOverlay(windowId, spec, opener, peerGone, undefined, undefined, undefined, origin)
  })
  // `ccc download` (design-download.md §2.2): an offer to the tab's window's browser views; the
  // server already refused a tokenless caller (protocol.ts WINDOW_TOKEN_COMMANDS).
  registerDownloadHandler(socket, {
    windowIdOf: (projectId) => windows.windowIdOf(projectId),
    offer: (caller, abs, peerGone) => downloads.offer(caller, abs, peerGone)
  })

  // `ccc web` (socket/web-handlers.ts, design-web.md §9.4): a shell on the server only (any token
  // is refused, protocol.ts HOST_ONLY_COMMANDS); on the desktop only status and revoke. The writes
  // (link, add-device, password, mode, set) go through the same WebAccessService calls as the
  // Settings page, with its `server` rules (no off, no desktop confirm). The stop signals main
  // itself as systemd does, a moment after the reply is written (webHandlerDeps).
  registerWebHandlers(
    socket,
    webHandlerDeps({
      server,
      access: webAccess,
      secrets: webSecretsStatus,
      notices: () => coreNotices.list(),
      accessLog: webAccessLog,
      notice: (text) => coreNotices.show({ kind: 'access-changed', text, title: 'cc-cockpit web access' }),
      quit: quitLikeSigterm,
      // `ccc web invite|guests|kick|role` (design-guests §12, D-25). A project by id, or by the folder of one.
      guests: guestStore,
      projectOf: (idOrPath) => registry.get(idOrPath)?.id ?? registry.list().find((p) => p.path === idOrPath)?.id
    })
  )

  // `ccc <plugin command> …` (plan B Task 5). The owner comes from the installer's index: only a
  // valid plugin counts, and the clash rules (installer.ts) leave at most one valid owner per name.
  // Enabled means in the project's own record; the host manager checks the plugin runs there.
  const validPlugins = (): InstalledPlugin[] => plugins.list().filter((p) => p.state.ok && p.manifest !== undefined && p.dir !== '')
  registerPluginCliHandlers(socket, {
    cliContributions: () => validPlugins().flatMap((p) => (p.manifest?.contributes?.cli ?? []).map((cli) => ({ pluginId: p.id, cli }))),
    enabledIn: (projectId, pluginId) => enabledIds(projectId).includes(pluginId),
    windowIdOf: (projectId) => windows.windowIdOf(projectId),
    runCli: (projectId, pluginId, call, peerGone) => hosts.runCli(projectId, pluginId, call, peerGone)
  })

  // `ccc plugin link|unlink|list` (plan B Task 6). Linking asks a person in the caller's window
  // (see plugins/link-request.ts for why, plugins/link-dialog.ts for the dialog); in a test run
  // the dialog is replaced by QueuedLinkConfirm, driven by the `answerLink` and `linkDialogs` hooks.
  const testLinkConfirm = testRun ? new QueuedLinkConfirm() : undefined
  registerPluginDevHandlers(socket, {
    windowIdOf: (projectId) => windows.windowIdOf(projectId),
    inspectLink: (path) => plugins.inspectLink(path),
    // Server mode: never the native dialog (it aborts main under Ozone headless) nor the queued fake.
    confirmLink: chooseAsk({
      server,
      hasRemoteView: hasOwnerRemoteView,
      shared: (windowId, info, signal) => linkAsks.ask(windowId, info, signal),
      native:
        testLinkConfirm?.confirm ??
        electronConfirmLink({
          windowOf: (windowId) => BrowserWindow.fromId(windowId) ?? undefined,
          showMessageBox: (parent, options) => dialogs.showMessageBox(parent, options)
        })
    }),
    linkAndEnable: async (projectId, info) => {
      // keepLinked: linked by now (Settings, another window, while the dialog was open) is fine,
      // the person allowed exactly that folder; unlinked meanwhile links it again.
      await plugins.link(info.dir, info.id, { keepLinked: true })
      await projectSettings.setEnabled(projectId, info.id, true)
    },
    unlink: async (id) => {
      const plugin = plugins.get(id)
      if (!plugin) throw new Error(`${id} is not installed`)
      if (plugin.source.kind !== 'linked') throw new Error(`${id} is not a linked plugin; manage it in Settings > Plugins`)
      await plugins.uninstall(id)
    },
    list: (projectId) => {
      const enabled = new Set(enabledIds(projectId))
      return plugins.list().map((p) => ({
        id: p.id,
        ...(p.manifest !== undefined ? { name: p.manifest.name } : {}),
        version: p.version,
        source: p.source.kind,
        enabled: enabled.has(p.id),
        state: p.state.ok ? 'ok' : p.state.reason
      }))
    }
  })

  // `ccc panel show` (friction round 1, Task 7): LayoutService.show, what ctx.panels.show calls.
  registerPanelShowHandler(socket, {
    pluginKnown: (pluginId) => validPlugins().some((p) => p.id === pluginId),
    enabledIn: (projectId, pluginId) => enabledIds(projectId).includes(pluginId),
    windowIdOf: (projectId) => windows.windowIdOf(projectId),
    showPanel: (projectId, panelKey) => layouts.show(projectId, panelKey)
  })

  // `ccc plugin config` (friction round 1, Task 6): the Settings pages' own views and saves (both
  // services are built below; a socket request is only handled once start() has run to its end).
  const pluginConfigDeps: PluginConfigDeps = {
    appSettings: (pluginId) => settings.pluginAppSettings(pluginId),
    projectSettings: (projectId, pluginId) => projectSettings.pluginProjectSettings(projectId, pluginId),
    saveApp: (pluginId, values) => settings.savePluginSettings(pluginId, values),
    saveProject: (projectId, pluginId, values) => projectSettings.saveSettings(projectId, pluginId, values),
    globalSettings: (pluginId) => settings.pluginProjectDefaults(pluginId),
    projectOverrides: (projectId, pluginId) => projectSettings.pluginProjectOverrides(projectId, pluginId),
    saveGlobal: (pluginId, values) => settings.saveProjectDefaults(pluginId, values)
  }
  registerPluginConfigHandler(socket, {
    view: (projectId, pluginId) => pluginConfigView(pluginConfigDeps, projectId, pluginId),
    set: (projectId, pluginId, edits, scope) => setPluginConfig(pluginConfigDeps, projectId, pluginId, edits, scope),
    useGlobal: (projectId, pluginId, keys) => useGlobalConfig(pluginConfigDeps, projectId, pluginId, keys)
  })

  /** Open a folder named on a command line; false when the argv names none (or it failed). */
  const openFromArgv = (argv: readonly string[], cwd: string): boolean => {
    const path = projectPathFromArgv(argv, cwd, process.defaultApp === true)
    if (!path) return false
    try {
      windows.openPath(path)
      return true
    } catch (err) {
      console.error(`cannot open ${path}`, err)
      return false
    }
  }

  /** Native folder dialog (a sheet on the asking window when there is one), then open it. */
  const openFolderDialog = async (parent: BrowserWindow | undefined): Promise<boolean> => {
    const options: OpenDialogOptions = {
      title: 'Open Folder',
      properties: ['openDirectory', 'createDirectory']
    }
    const result = await dialogs.showOpenDialog(parent, options)
    const path = result.filePaths[0]
    if (result.canceled || !path) return false
    try {
      windows.openPath(path)
      return true
    } catch (err) {
      dialogs.showErrorBox('Cannot open folder', errorText(err))
      return false
    }
  }

  const isAppPage = appPageMatcher(rendererLocation())
  const router = new IpcRouter(
    ipcMain,
    (senderId) => windows.resolveSender(senderId),
    isAppPage,
    undefined,
    // A remote view's bound window must still be open on its project (re-checked per call).
    (windowId, projectId) => windows.windowIdOf(projectId) === windowId
  )
  // Guests' calls (design-guests §2): every guest caller is refused until this is set (IpcRouter.setGuestDeps).
  router.setGuestDeps(
    guestRouterDeps({
      guests: guestStore,
      presence,
      pluginAccess: pluginGuestAccess,
      windowIdOf: (projectId) => windows.windowIdOf(projectId),
      overlays,
      slotFrame: (projectId, frameId) => layouts.slotFrame(projectId, frameId),
      trashAsks,
      downloads,
      projectPath: (projectId) => registry.get(projectId)?.path
    })
  )

  registerCoreHandlers(router, {
    getProject: (id) => registry.get(id),
    recentProjects: () => registry.recent(),
    openFolderDialog: (windowId) => openFolderDialog(BrowserWindow.fromId(windowId) ?? undefined),
    openRecent: (id) => {
      windows.openRecent(id)
    },
    showPicker: (callerWindowId) => windows.showPicker(callerWindowId),
    isFullScreen: (windowId) => windows.isFullScreen(windowId),
    isTransparent: (windowId) => windows.isTransparent(windowId),
    reopenWindow: (projectId) => windows.reopen(projectId),
    pickerModal: () => windows.pickerModal,
    dismissPicker: () => windows.dismissPicker(),
    // Real path (realHome says why).
    homeDir: realHome,
    // '' is the table AppMenu resolves while the picker is focused, so the hint is that accelerator.
    pickerOpenFolderKey: () => openFolderKey(commands.view('')),
    // Picker buttons for a project whose folder is gone (restore.ts checks it really is).
    relink: async (windowId, id) => {
      const options: OpenDialogOptions = {
        title: 'Choose the new folder',
        properties: ['openDirectory']
      }
      const parent = BrowserWindow.fromId(windowId) ?? undefined
      const result = await dialogs.showOpenDialog(parent, options)
      const path = result.filePaths[0]
      if (result.canceled || !path) return false
      try {
        relinkAndOpen(id, path)
        return true
      } catch (err) {
        dialogs.showErrorBox('Cannot relink', errorText(err))
        return false
      }
    },
    forget: (id) => forgetMissing(registry, id),
    // The router already checked the scheme (webUrlOf) and bound the caller's window and view; main
    // is the only place a link leaves the app.
    openExternal,
    // Per view: the pick, else the calling view's screen (a browser's own appearance).
    currentTheme: (viewId) => themes.forView(viewId),
    // Only a remote view reaches it (the router checks `view.remote`; ThemeService checks the id too).
    setViewScheme: (viewId, dark) => themes.setViewScheme(viewId, dark),
    // `appearance` is built below; start() runs to its end before any IPC message is handled.
    shellPrefs: () => appearance.prefs(),
    commands: (projectId) => commands.view(projectId),
    runCommand: (projectId, id, view, access) => hosts.runCommand(projectId, id, view, access),
    // Server mode's Close project from a browser (design-web.md §9.8): the router checks main's own
    // flag and that the caller is a remote view; the window is the one it bound the caller to.
    server,
    closeProjectWindow: (windowId, viewId) => {
      if (windows.closeForEveryone(windowId)) warnLog(`web access: view ${viewId} closed project window ${windowId} for every device`)
    }
  })

  // The picker's remote servers (design-remote-desktop.md §3): the desktop picker page only; in server
  // mode there is no service and every call is refused.
  registerRemoteServerHandlers(router, remote?.service)

  // Settings overlay (design §6; settings-service.ts): projects and plugins. The data is
  // app-wide, so any project window may use it; the handlers resolve the sender's window first.
  /** Native folder dialog as a sheet on the asking window; the choice, or undefined if cancelled. */
  const pickFolder = async (windowId: number, title: string): Promise<string | undefined> => {
    const options: OpenDialogOptions = { title, properties: ['openDirectory'] }
    const parent = BrowserWindow.fromId(windowId) ?? undefined
    const result = await dialogs.showOpenDialog(parent, options)
    const path = result.filePaths[0]
    return result.canceled || !path ? undefined : path
  }
  const settings = new SettingsService({
    projects: registry,
    // The Plugins page's guest visibility row and its `settings.pluginGuestAccessSet` (task 04).
    guestAccess: pluginGuestAccess,
    hasWindow: (projectId) => windows.windowIdOf(projectId) !== undefined,
    openProjectPath: (path) => {
      windows.openPath(path)
    },
    pickFolder,
    plugins,
    marketplace,
    setMarketplaceUrls: (urls) => {
      registry.app.update((a) => {
        a.marketplaces = urls
      })
    },
    pluginRepos: {
      get: (pluginId) => {
        const all: unknown = registry.app.data.pluginRepos
        const v = isPlainObject(all) && Object.hasOwn(all, pluginId) ? all[pluginId] : undefined
        return typeof v === 'string' ? v : undefined
      },
      set: (pluginId, repo) => registry.rememberPluginRepo(pluginId, repo)
    },
    disableEverywhere: (pluginId) => registry.disablePluginEverywhere(pluginId),
    enabledInAProject: (pluginId) => registry.pluginMayBeEnabled(pluginId),
    appPluginSettings: {
      get: (pluginId) => {
        const all: unknown = registry.app.data.pluginSettings
        return isPlainObject(all) && Object.hasOwn(all, pluginId) ? all[pluginId] : undefined
      },
      set: (pluginId, value) => {
        registry.app.update((a) => {
          // app.json is user-writable: a damaged top level is replaced rather than written into.
          if (!isPlainObject(a.pluginSettings)) {
            a.pluginSettings = {}
          }
          a.pluginSettings[pluginId] = value
        })
      }
    },
    bundledOff: {
      get: () => registry.app.data.disabledBundled,
      set: (ids) => {
        registry.app.update((a) => {
          if (ids.length > 0) a.disabledBundled = ids
          else delete a.disabledBundled
        })
      }
    },
    // Only the projects whose own switch has it on see a change (enabledIds already reads the new
    // list); their hosts restart as on a This project toggle. Every open window's settings page
    // reads the views again on its next load.
    bundledOffChanged: async (pluginId) => {
      // Off in all projects ends its rooms everywhere (design-rooms.md §1); on again brings none back.
      roomsGate.sweep()
      // A plugin that is off shows guests nothing: they reconnect to a fresh `ready` (D-30).
      guestStore.pluginAccessChanged()
      const plugin = plugins.get(pluginId)
      if (!plugin) return
      for (const { projectId } of windows.projectWindows()) {
        if (!pluginOnInRecord(registry.get(projectId), plugin)) continue
        await hosts.enabledChanged(projectId).catch((err: unknown) => console.error(`restarting the plugin host of ${projectId} failed`, err))
      }
    },
    // Running plugins get the new values (ctx.onSettingsChange); one disabled for invalid
    // settings starts when they are valid now (HostManager.settingsChanged).
    pluginSettingsChanged: async () => {
      for (const { projectId } of windows.projectWindows()) {
        await hosts.settingsChanged(projectId).catch((err: unknown) => console.error('plugin settings push failed', err))
      }
    },
    secrets: pluginSecrets,
    projectDefaults: {
      get: projectDefaultsOf,
      set: (pluginId, value) => {
        registry.app.update((a) => {
          // app.json is user-writable: a damaged top level is replaced rather than written into.
          if (!isPlainObject(a.pluginProjectDefaults)) a.pluginProjectDefaults = {}
          a.pluginProjectDefaults[pluginId] = value
        })
      }
    },
    openProjectIds: () => windows.projectWindows().map((w) => w.projectId),
    // Text of what the host gets: compared before and after a global save, never shown or logged.
    settingsFingerprint: (projectId, pluginId) => JSON.stringify(hostSettingsOf(projectId, pluginId)),
    projectSettingsChanged: (projectId, pluginId) =>
      hosts.settingsChanged(projectId, pluginId).catch((err: unknown) => console.error('plugin settings push failed', err)),
    limits: pluginLimits
  })
  // Plugin services on the Plugins page: status over the set the project's host runs, and the pick.
  const serviceChoices = new ServiceChoices({
    plugins: (projectId) => hosts.servicePlugins(projectId),
    choices: (projectId) => registry.serviceProviders(projectId),
    setChoice: (projectId, service, pluginId) => registry.setServiceProvider(projectId, service, pluginId),
    restart: (projectId) => hosts.restart(projectId),
    slotsChanged: (projectId) => layouts.refreshSlots(projectId)
  })
  registerSettingsHandlers(router, settings, { server })
  // The owner's guest controls (invite, list, kick, role, scope, plugin visibility); widening from a browser only on
  // a server (D-11), decided in the router.
  registerGuestHandlers(router, {
    server,
    setPluginGuestAccess: (projectId, req) => settings.setPluginGuestAccess(projectId, req)
  })
  registerServiceHandlers(router, serviceChoices)

  // "This Project", "General" and "Appearance": per-project plugin set, project settings
  // and panel zones, then the app-wide theme and key overrides. The router hands each handler the
  // asking window's project; nothing else names one.
  const projectSettings = new ProjectSettingsService({
    projects: registry,
    plugins,
    disabledBundled: () => registry.app.data.disabledBundled,
    checkSettings: (projectId, pluginId) => {
      const checked = hostSettingsOf(projectId, pluginId)
      return checked.ok ? { ok: true } : checked
    },
    // The window's host restarts with the new set; its panels follow (host-manager declarePanels). A plugin switched
    // off here has its rooms in this project ended (design-rooms.md §1).
    enabledChanged: (projectId) => {
      roomsGate.sweep()
      guestStore.pluginAccessChanged(projectId)
      return hosts.enabledChanged(projectId)
    },
    settingsChanged: (projectId, pluginId) => hosts.settingsChanged(projectId, pluginId),
    layouts,
    secrets: pluginSecrets,
    projectDefaults: projectDefaultsOf,
    // A project's colour shows in core in two places, each reached its own way: its own window's
    // title bar and top line (`project.updated`, the summary window.info would now give), and an
    // open picker's rows (it reads the list again). Other windows' strip dots are a plugin's
    // (ctx.sessions scope all): the registry re-announces the project's tabs so it reads the colour again.
    colorChanged: (projectId) => {
      const project = registry.get(projectId)
      if (project) sendToProject(projectId, 'project.updated', summary(project))
      const picker = windows.pickerWindowId
      if (picker !== undefined) sendToWindow(picker, 'projects.changed', undefined)
      sessions.projectChanged(projectId)
    }
  })
  const appearance = new AppearanceService({
    themes,
    commands,
    platform: process.platform === 'darwin' || process.platform === 'win32' ? process.platform : 'linux',
    overrides: {
      get: () => registry.app.data.keyOverrides,
      set: (next) => {
        registry.app.update((a) => {
          a.keyOverrides = next
        })
      }
    },
    tabExit: {
      get: () => registry.app.data.tabExit,
      set: (next) => {
        registry.app.update((a) => {
          a.tabExit = next
        })
      }
    },
    claudeTabOnOpen: {
      get: () => registry.app.data.claudeTabOnOpen,
      set: (next) => {
        registry.app.update((a) => {
          a.claudeTabOnOpen = next
        })
      }
    },
    sessionGist: {
      get: () => registry.app.data.sessionGist,
      set: (next) => {
        registry.app.update((a) => {
          a.sessionGist = next
        })
      }
    },
    discussPrompt: {
      get: () => registry.app.data.discussPrompt,
      set: (next) => {
        registry.app.update((a) => {
          if (next === '') delete a.discussPrompt
          else a.discussPrompt = next
        })
      }
    },
    sessionGistChanged: () => sessionGist.settingChanged(),
    statusLineUsage: {
      get: () => registry.app.data.statusLineUsage,
      set: (next) => {
        registry.app.update((a) => {
          a.statusLineUsage = next
        })
      }
    },
    statusLineUsageChanged: rewriteHooksFile,
    keepAwake: {
      get: () => registry.app.data.keepAwake,
      set: (next) => {
        registry.app.update((a) => {
          a.keepAwake = next
        })
      }
    },
    keepAwakeChanged: () => keepAwake.settingChanged(),
    notificationSounds: {
      get: () => registry.app.data.notificationSounds,
      set: (next) => {
        registry.app.update((a) => {
          a.notificationSounds = next
        })
      }
    },
    notificationSound: {
      get: () => registry.app.data.notificationSound,
      set: (next) => {
        registry.app.update((a) => {
          a.notificationSound = next
        })
      },
      systemHas: (id) => systemSounds.has(id)
    },
    confirmTabClose: {
      get: () => registry.app.data.confirmTabClose,
      set: (next) => {
        registry.app.update((a) => {
          a.confirmTabClose = next
        })
      }
    },
    zoneAutoHide: {
      get: () => registry.app.data.zoneAutoHide,
      set: (next) => {
        registry.app.update((a) => {
          a.zoneAutoHide = next
        })
      }
    },
    minTerminalWidth: {
      get: () => registry.app.data.minTerminalWidth,
      set: (next) => {
        registry.app.update((a) => {
          a.minTerminalWidth = next
        })
      }
    },
    tabCloseSide: {
      get: () => registry.app.data.tabCloseSide,
      set: (next) => {
        registry.app.update((a) => {
          a.tabCloseSide = next
        })
      }
    },
    terminalFont: {
      get: () => registry.app.data.terminalFont,
      set: (next) => {
        registry.app.update((a) => {
          if (next === undefined) delete a.terminalFont
          else a.terminalFont = next
        })
      }
    },
    // Like the theme: every window (the picker too; it ignores what it does not draw) gets the new
    // prefs, so the change shows in every open tab strip without a reload.
    prefsChanged: () => {
      views.toAll('prefs.changed', appearance.prefs())
    },
    tabCommands: { get: () => registry.app.data.tabCommands },
    windowBackground: {
      get: () => registry.app.data.windowBackground,
      set: (next) => {
        registry.app.update((a) => {
          a.windowBackground = next
        })
      }
    },
    blurSupport: blurSupport(process.platform),
    blurChanged: (on) => windows.setBlur(on),
    // Every window's key table and palette were read from main earlier: send the new one.
    keysChanged: () => {
      appMenu.refresh()
      for (const { projectId } of windows.projectWindows()) {
        sendToProject(projectId, 'commands.updated', commands.view(projectId))
      }
    }
  })
  // The user's new-tab menu entries, app-wide and per project (tabs/tab-commands.ts). Read from the
  // stores at each use: the [+] menu asks when it opens, `tabs.create` looks an entry up by id, so
  // an edit applies to the next menu without telling any window.
  const tabCommands = new TabCommandsService({
    app: {
      get: () => registry.app.data.tabCommands,
      set: (next) => {
        registry.app.update((a) => {
          a.tabCommands = next
        })
      }
    },
    project: {
      get: (projectId) => {
        const record = registry.get(projectId)
        if (!record) throw new Error('the project record is gone')
        return record.tabCommands
      },
      set: (projectId, next) => {
        registry.update(projectId, (r) => {
          r.tabCommands = next
        })
      }
    }
  })
  // The login env is read when asked: its PATH says whether ~/.local/bin is on the user's terminal
  // PATH. Both handlers wait for the capture first; before it ends (or if it fails) loginEnv is the
  // GUI app's minimal env and the page would show a false "not on your shell's PATH".
  const cccCommand = new CccCommandInstaller({
    home: homedir(),
    wrapperPath: paths.cccWrapper,
    loginPath: () => loginEnv.PATH,
    offerAtStart: () => registry.app.data.cccOffer !== false
  })
  const cccOffer = new CccOffer({
    // Skipped in server mode (design-web.md §9.9): its modal left the hidden page's root inert.
    server,
    testRun,
    forcedByTest: process.env.CC_COCKPIT_CCC_OFFER === '1',
    enabled: () => registry.app.data.cccOffer !== false,
    state: () => cccCommand.state()
  })
  registerCccCommandHandlers(router, {
    status: async () => {
      await loginEnvReady
      return cccCommand.view()
    },
    install: async () => {
      await loginEnvReady
      return cccCommand.install()
    },
    setOffer: (value) => {
      registry.app.update((a) => {
        // Stored only as false: an absent key is the default (on), so the file stays as it was.
        if (value) delete a.cccOffer
        else a.cccOffer = false
      })
    },
    offer: async (viewId) => {
      // Never stacked on the Claude Code question (claude-offer.ts): wait until it is settled, and when its
      // dialog went to another window, leave the ccc claim to that window (it asks once its dialog closed).
      // `claudeOffer` is defined below; this runs only when a page asks.
      if (!(await claudeOffer.cccMayAsk(viewId))) return null
      if (!cccOffer.claim()) return null
      await loginEnvReady
      return cccCommand.view()
    }
  })
  // Claude Code (hooks/claude-offer.ts): looked for on the PATH the Claude tabs spawn with, which is
  // the login env's once its capture ends (a Finder launch has the GUI's minimal PATH before that), so
  // every read waits for the capture. The same buildPtyEnv as the spawn: its <data>/bin prepend holds
  // only `ccc`, but one PATH rule means the check cannot drift from what a tab really gets.
  const claudeState = (): ReturnType<typeof claudeCodeState> =>
    claudeCodeState({ path: buildPtyEnv(loginEnv, { binDir: paths.binDir }).PATH, home: homedir(), platform: process.platform })
  const claudeOfferOn = (): boolean => registry.app.data.claudeOffer !== false
  const claudeView = (): ReturnType<typeof claudeCodeView> =>
    claudeCodeView({ state: claudeState(), home: homedir(), platform: process.platform, offerAtStart: claudeOfferOn() })
  const claudeForcedByTest = process.env.CC_COCKPIT_CLAUDE_OFFER === '1'
  const claudeOffer = new ClaudeOffer({ server, testRun, forcedByTest: claudeForcedByTest, enabled: claudeOfferOn })
  const claudeGate = (): { testRun: boolean; forcedByTest: boolean; enabled: boolean } => ({
    testRun,
    forcedByTest: claudeForcedByTest,
    enabled: claudeOfferOn()
  })
  /**
   * A Claude Code notice: the OS's on the desktop; on a server a stdout line (and `ccc web status`) through
   * core notices, plus, when it is about a window, an in-page notice to that window's browser views (page
   * notices never reach a guest: GUEST_EVENT drops `notices.show`). Plain text with no path.
   */
  const claudeNotice = (text: string, windowId?: number): void => {
    coreNotices.show({ kind: 'claude-code', text })
    if (server && windowId !== undefined) showNotification(text, 'Claude Code', windowId)
  }
  // A server has nobody at its screen: also one core notice line (stdout, `ccc web status`) at start, so a
  // server with no Claude Code says so in its journal whether or not a browser ever attaches. Plain text,
  // no link (claudeStartNotice); not in-page, the owner's browser gets the dialog itself. Behind the same
  // gate as the dialog: "Don't ask again" means the person knows.
  if (server) {
    void loginEnvReady.then(() => {
      const text = claudeStartNotice({ server, gate: claudeGate(), state: claudeState(), launcher: claudeLauncherPath(process.platform, homedir()) })
      if (text !== undefined) coreNotices.show({ kind: 'claude-code', text })
    })
  }
  // The installer tabs main opened (tab id to its window), for the re-check at their exit 0.
  const claudeInstallTabs = new Map<string, number>()
  const claudeInstallExited = (tabId: string, code: number, signal: number | null): void => {
    const windowId = claudeInstallTabs.get(tabId)
    if (windowId === undefined || code !== 0 || signal !== null) return
    // Read the login env again first: the installer put the launcher in ~/.local/bin, which a profile
    // that adds it only when it exists (Debian's ~/.profile) puts on PATH only now. New tabs spawn with
    // the fresh env (TabManager reads loginEnv at each spawn); running tabs keep theirs. loadLoginEnv answers
    // a failed capture with a copy of process.env (a Finder launch's minimal PATH), which would lose the
    // login PATH the start captured: such an answer (process.env's PATH) replaces only a start that failed too.
    void loadLoginEnv(process.env)
      .then((env) => {
        if (env.PATH !== process.env.PATH || loginEnv.PATH === process.env.PATH) loginEnv = env
      })
      .catch(() => undefined)
      .then(() => claudeNotice(claudeInstalledNotice(claudeState()), windowId))
  }
  // Claude tabs' spawn times, for "a Claude tab ended right after its start while claude is not found"
  // (claudeTabFailureNotice, once per launch). Fed by the tab lifecycle above; gone with the tab.
  const claudeTabStarts = new Map<string, { at: number; projectId: string }>()
  let claudeTabFailureShown = false
  const claudeTabStarted = (tabId: string, kind: string, projectId: string): void => {
    if (kind === 'claude') claudeTabStarts.set(tabId, { at: Date.now(), projectId })
  }
  const claudeTabExited = (tabId: string): void => {
    const start = claudeTabStarts.get(tabId)
    if (start === undefined) return
    const allowed = claudeOfferAllowed(claudeGate())
    // Cheap checks first: the PATH walk runs only for an early exit of an armed launch.
    if (claudeTabFailureShown || !allowed || Date.now() - start.at > CLAUDE_FAST_EXIT_MS) return
    if (!claudeTabFailureNotice({ livedMs: Date.now() - start.at, state: claudeState(), shown: claudeTabFailureShown, allowed })) return
    claudeTabFailureShown = true
    claudeNotice(CLAUDE_TAB_FAILED_NOTICE, windows.windowIdOf(start.projectId))
  }
  registerClaudeCodeHandlers(router, {
    server,
    status: async () => {
      await loginEnvReady
      return claudeView()
    },
    setOffer: (value) => {
      registry.app.update((a) => {
        // Stored only as false, like cccOffer: an absent key is the default (on).
        if (value) delete a.claudeOffer
        else a.claudeOffer = false
      })
    },
    offer: async (caller, viewId) => {
      // The claim before the wait: two views asking at once must not both pass.
      if (!claudeOffer.claim(caller)) return null
      let view: ReturnType<typeof claudeView> | null = null
      try {
        await loginEnvReady
        const v = claudeView()
        view = v.state === 'found' ? null : v
        return view
      } finally {
        // Settled either way, so the ccc offer never waits forever (cccMayAsk).
        claudeOffer.settle(view === null ? null : viewId)
      }
    },
    install: async (projectId, windowId, viewId) => {
      // e2e only: a harmless stand-in for the installer (claudeInstallOverride: a test run only). The dialog
      // and Settings still show the real command.
      const entry = claudeInstallTab(process.platform, claudeInstallOverride(process.env, app.isPackaged))
      if (entry === null) throw new Error('claude.install: this platform has no installer tab; copy the command instead')
      // As the person's own tabs.create: the login env first, then the window that asked must still be open.
      await spawnReady
      requireWindow(projectId, windowId)
      // Told to every view of the window (`tabs.added`), selected only in the view that clicked: another
      // owner browser of the window keeps the tab it was in.
      const tab = announcePluginTab(projectId, windowId, false, undefined, () => tabs.createCommand(projectId, entry, { keepOpen: true }))
      views.toView(viewId, 'tabs.select', { tabId: tab.id })
      claudeInstallTabs.set(tab.id, windowId)
      return tab
    }
  })
  // The card's read side and Revoke/Disconnect are `adapted` (design-web.md §9.4, §9.6): a browser
  // view of a server reads the card (with the secret store, as `ccc web status` has it) and narrows;
  // the acting device, from the view main bound, is named in web-access.log. `webConnections` is
  // defined below, before any browser can call.
  registerWebAccessHandlers(router, webAccess, {
    server,
    actorOf: (viewId) => webConnections.actorOf(viewId),
    ...(server ? { secrets: webSecretsStatus } : {})
  })
  // A server's in-page notices: clicked or dismissed from a browser view, for its own window's.
  registerNoticeHandlers(router, {
    server,
    click: (windowId, requestId) => pageNotices?.click(windowId, requestId) ?? false,
    dismiss: (windowId, requestId) => pageNotices?.dismiss(windowId, requestId) ?? false
  })
  // A plugin's OAuth sign-in in server mode: the failed redirect's address pasted in a browser view,
  // for a sign-in of that view's own window (plugin-oauth.ts).
  registerOAuthPasteHandlers(router, {
    server,
    paste: (windowId, signIn, url) => pluginOAuth.paste(windowId, signIn, url)
  })
  registerUpdateHandlers(router, {
    state: updateState,
    setEnabled: (value) => {
      registry.app.update((a) => {
        a.updateCheck = value
      })
      // Always one onChange, so the toggles in the other windows follow.
      updateChecker.settingChanged()
    },
    dismiss: (version) => updateChecker.dismiss(version),
    openRelease: (target) => {
      const a = updateChecker.available()
      if (!a) return
      return openExternal(a.url, target)
    }
  })
  registerProjectSettingsHandlers(router, {
    projectView: (projectId) => projectSettings.view(projectId),
    setPluginEnabled: (projectId, pluginId, enabled) => projectSettings.setEnabled(projectId, pluginId, enabled),
    saveProjectPluginSettings: (projectId, pluginId, values, secrets) =>
      projectSettings.saveSettings(projectId, pluginId, values, secrets),
    movePanel: (projectId, panelKey, zone) => projectSettings.movePanel(projectId, panelKey, zone),
    setProjectColor: (projectId, value) => projectSettings.setColor(projectId, value),
    appearance: (projectId, viewId) => appearance.view(projectId, viewId),
    setTheme: (id) => appearance.setTheme(id),
    setKey: (projectId, commandId, chord) => appearance.setKey(projectId, commandId, chord),
    setTabExit: (value) => appearance.setTabExit(value),
    setClaudeTabOnOpen: (value) => appearance.setClaudeTabOnOpen(value),
    setSessionGist: (value) => appearance.setSessionGist(value),
    setStatusLineUsage: (value) => appearance.setStatusLineUsage(value),
    setKeepAwake: (value) => appearance.setKeepAwake(value),
    setDiscussPrompt: (value) => appearance.setDiscussPrompt(value),
    setProjectDiscussPrompt: (projectId, value) => projectSettings.setDiscussPrompt(projectId, value),
    setNotificationSounds: (value) => appearance.setNotificationSounds(value),
    notificationSoundOptions: () => systemSounds.groups(),
    setNotificationSound: (value) => appearance.setNotificationSound(value),
    notificationSoundData: (id) => systemSounds.read(id),
    setZoneAutoHide: (value) => appearance.setZoneAutoHide(value),
    setMinTerminalWidth: (value) => appearance.setMinTerminalWidth(value),
    confirmTabClose: () => appearance.confirmTabClose(),
    setConfirmTabClose: (value) => appearance.setConfirmTabClose(value),
    setTabCloseSide: (value) => appearance.setTabCloseSide(value),
    setTerminalFont: (value) => appearance.setTerminalFont(value),
    setWindowBackground: (value) => appearance.setWindowBackground(value),
    setTabCommands: (projectId, level, entries) => {
      const stored = tabCommands.set(projectId, level, entries)
      // Each entry is a command of the key table (CommandRegistry tabCommandDefs), and the table
      // every window holds was sent before this edit: send it again to the windows that see this
      // level (app-wide: every project window; a project's: its own), so an added entry is
      // bindable and runnable there, a renamed one shows its new title, and a removed one's chord
      // stops firing (its handler goes with it). Its override stays in app.json, unknown and
      // ignored (resolveKeys); not pruned here, since an id from a hand-edited file may be shared
      // by another project's entry. The menu accelerator follows too: an entry may hold Cmd+O.
      if (level === 'app') {
        for (const w of windows.projectWindows()) sendToProject(w.projectId, 'commands.updated', commands.view(w.projectId))
      } else {
        sendToProject(projectId, 'commands.updated', commands.view(projectId))
      }
      appMenu.refresh()
      return stored
    }
  }, { server })

  registerPanelHandlers(router, {
    connect: (projectId, viewId, panelKey, nonce) => panelPorts.connect(projectId, viewId, panelKey, nonce),
    restartHost: (projectId) => hosts.restartStopped(projectId),
    panelAction: (projectId, panelKey, actionId, view) => hosts.panelAction(projectId, panelKey, actionId, view)
  })
  // A plugin's html settings page (design-next §5.4): shown only when the plugin is enabled in the
  // window's project (there is no backend for it otherwise; the page says so). The URL is the
  // manifest's entry in main's own plugin record, served by cc-plugin:// like a panel's page.
  registerSettingsPageHandlers(router, {
    info: (projectId, pluginId, scope) => {
      const plugin = plugins.get(pluginId)
      const page = plugin?.state.ok ? plugin.manifest?.contributes?.settings?.page : undefined
      if (!page || !page.scopes.includes(scope)) return null
      if (!enabledIds(projectId).includes(pluginId)) return { enabled: false }
      // Open in a view now: the asking view shows who holds it, with Take over (design-web.md §5.4).
      const holder = panelPorts.settingsPageHolder(projectId, pluginId)
      const src = pluginFileUrl(pluginId, page.entry)
      return holder === undefined ? { enabled: true, src } : { enabled: true, src, heldBy: { viewId: holder, device: viewDevice(holder) } }
    },
    connect: (projectId, viewId, pluginId, scope, nonce) => panelPorts.connectSettingsPage(projectId, viewId, pluginId, scope, nonce),
    disconnect: (projectId, viewId, pluginId) => panelPorts.disconnectSettingsPage(projectId, viewId, pluginId)
  })
  // Page tab frames (design-editor.md §1): the page is the one the tab's plugin's manifest names for
  // its type, served by cc-plugin:// like a panel's, and only while the plugin is on in the project.
  registerPageTabHandlers(router, {
    src: (projectId, tabId) => {
      const page = tabs.list(projectId).find((t) => t.id === tabId && t.kind === 'page')?.page
      if (!page || !enabledIds(projectId).includes(page.plugin)) return undefined
      const plugin = plugins.get(page.plugin)
      if (!plugin?.manifest || !plugin.state.ok) return undefined
      const entry = (plugin.manifest.contributes?.tabs ?? []).find((t) => t.type === page.type)
      return entry ? pluginFileUrl(page.plugin, entry.page) : undefined
    },
    connect: (projectId, viewId, tabId, nonce) => panelPorts.connectPageTab(projectId, viewId, tabId, nonce),
    disconnect: (projectId, viewId, tabId) => {
      panelPorts.disconnectPageTab(projectId, viewId, tabId)
      // The frame's page is gone, with whatever it had not saved: not dirty in this view any more.
      tabs.setPageDirty(projectId, tabId, viewId, false)
    },
    dirty: (projectId, viewId, tabId, dirty) => tabs.setPageDirty(projectId, tabId, viewId, dirty),
    unsaved: (projectId) => tabs.unsavedTitles(projectId),
    discuss: (caller, tabId, question, target, guest) => pageTabDiscuss.discuss(caller, tabId, question, target, guest),
    server
  })
  registerSlotHandlers(router, {
    connect: (projectId, viewId, frameId, nonce) => panelPorts.connectSlot(projectId, viewId, frameId, nonce),
    disconnect: (projectId, viewId, frameId) => panelPorts.disconnectSlot(projectId, viewId, frameId),
    setHeight: (projectId, frameId, height) => layouts.setSlotHeight(projectId, frameId, height)
  })

  // Webview panels' toolbar and placeholder: the panel key is looked up in main's own layout (a
  // webview panel a plugin of the sender's project declares), the view is the sender window's.
  registerWebviewHandlers(router, {
    panel: (projectId, panelKey) => layouts.webviewPanel(projectId, panelKey),
    views: webviews,
    // A server's browser views report their webview panels (`webviews.place`, `webviews.fit`).
    server,
    viewers: webviewViewers,
    input: webviewInput
  })

  // A view's keys into a tab: the owner's and a write guest's (tabs/view-input.ts, guest-wiring.ts). Named here
  // because the upload paste (design-upload.md §4.3) writes through the very same two, as the view's own input.
  const ownerTabInput = viewInputHandler({
    viewInput: (projectId, tabId, data, viewId) => tabs.viewInput(projectId, tabId, data, viewId),
    userInput: (projectId, tabId, data) => sessions.userInput(projectId, tabId, data),
    acted: (projectId, tabId, viewId) => {
      selections.typed(projectId, viewId, tabId)
      // Keys into a Terminal panel tab are the panel's record only (ViewSelections.typed): no presence (§13.5).
      if (tabs.dockOf(projectId, tabId) === undefined) presence.typed(viewId, tabId)
    }
  })
  const guestTabs = guestTabDeps({
    presence,
    tabExists: (projectId, tabId) => tabs.list(projectId).some((t) => t.id === tabId),
    selections,
    tabs,
    userInput: (projectId, tabId, data) => sessions.userInput(projectId, tabId, data),
    closeAsks: guestCloseAsks
  })
  registerTabHandlers(router, {
    // The first attach of a restored window starts its saved tabs (restore.ts says why only
    // now); the renderer subscribed to tabs.data before asking, so no early output is lost. Then,
    // once the restore has resolved, a window that opened with nothing to restore gets its first
    // Claude tab (first-tab.ts); the list returned below includes it.
    attach: async (projectId, windowId) => {
      // pluginsLoaded too: a saved page tab is checked against its plugin's manifest (pageTabAvailable).
      // The restored tab is returned: its new id is what the saved groups' leaves become.
      await restorer.restore(projectId, Promise.all([spawnReady, pluginsLoaded]), (tab) => tabs.restoreTab(projectId, tab))
      await firstTab.settle(projectId, windowId, spawnReady)
      return tabs.attach(projectId)
    },
    close: (projectId, tabId) => tabs.close(projectId, tabId),
    pageUnsaved: (projectId, tabId) => tabs.pageUnsaved(projectId, tabId),
    // Through the groups (D9): a member dropped outside its segment leaves it, the handle moves the block.
    reorder: (projectId, tabId, toIndex, block) => tabGroups.reorder(projectId, tabId, toIndex, block),
    rename: (projectId, tabId, name) => tabs.rename(projectId, tabId, name),
    // The person's flag. Wired here and nowhere else: host-api (plugins) has no flag dependency.
    flag: (projectId, tabId, patch) => tabs.setFlag(projectId, tabId, patch),
    toggleFlag: (projectId, tabId) => tabs.toggleFlag(projectId, tabId),
    // Renderer keystrokes only (the send gate writes through `tabs.input` directly): a key that
    // answers a permission dialog also clears the tab's needs-permission (status-reducer.ts), and
    // the person's first real input sets SessionInfo.typed. The ONLY caller of userInput: the flag
    // means "the person typed" because nothing main or a plugin types ever comes through here.
    // With web access on, the view's own query replies are stripped (main's copy answers them,
    // TabManager.viewInput); the registry sees what reached the pty. A browser's keys take this
    // same path (tabs/view-input.ts): `typed` and the send gate apply unchanged. The one other writer
    // through it is the upload paste (registerUploadHandlers below): the paths of the person's own drop
    // or file paste, from that view's own call, checked and written in one step (design-upload.md §4.3).
    input: ownerTabInput,
    // Per view (main/tabs/terminal-sizes.ts): the pty takes a view's size only while it sizes the tab.
    resize: (projectId, tabId, cols, rows, viewId) => tabs.resize(projectId, tabId, cols, rows, viewId),
    fit: (projectId, tabId, viewId) => tabs.fit(projectId, tabId, viewId),
    // A window kept running hidden stays hidden for the sizes whatever its page reports.
    // Terminal overlays take the same marks (overlay-manager.ts viewVisible: who sizes and answers).
    visible: (viewId, visible) => {
      const shown = visible && !hiddenDesktopViews.has(viewId)
      tabs.viewVisible(viewId, shown)
      overlays.viewVisible(viewId, shown)
    },
    ack: (projectId, tabId, count) => tabs.ack(projectId, tabId, count),
    screen: (projectId, tabId, answer) => tabs.screen(projectId, tabId, answer),
    // A remote view: the plain list (never the desktop's re-attach), and its own terminal flow and
    // joins (web/connection.ts). Only reached by a web caller, which exists once webConnections does.
    list: (projectId) => tabs.list(projectId),
    viewAck: (viewId, tabId, count) => webConnections.ack(viewId, tabId, count),
    viewSelect: (viewId, tabId) => webConnections.select(viewId, tabId),
    // The Terminal panel (design-terminal-panel.md §3, §13): the person's move (main/tabs/dock.ts), the panel's own
    // selection per view (never the active tab or presence) and a browser's join of that tab's stream.
    dock: (projectId, tabId, dock, viewId) =>
      dockTab(
        {
          kindOf: (p, t) => tabs.kindOf(p, t),
          dockOf: (p, t) => tabs.dockOf(p, t),
          // Docked right after: the successors count it as gone already.
          ungroup: (p, t) => void tabGroups.remove(p, t, { docking: true }),
          setDock: (p, t, d) => tabs.setDock(p, t, d),
          docked: (p, t) => selections.docked(p, t),
          undocked: (p, t) => selections.undocked(p, t),
          announce: (p, payload) => sendToProject(p, 'tabs.docked', payload),
          guestsSeeing: (p, t) => guestStore.guestsSeeing(p, t),
          guestsChanged: (p, t, saw) => guestStore.tabDockChanged(p, t, saw),
          selectIn: (v, t) => void views.toView(v, 'tabs.select', { tabId: t }),
          log: warnLog
        },
        projectId,
        tabId,
        dock,
        viewId
      ),
    panelSelect: (projectId, tabId, viewId) => selections.panelSelected(projectId, viewId, tabId),
    viewPanelSelect: (viewId, tabId) => webConnections.panelSelect(viewId, tabId),
    // A tab one view opened, restarted, flagged or closed, told to the window's other views (the
    // desktop and the browsers show one tab strip, design-web.md §5.1).
    others: (windowId, viewId, event) => views.toOthers(windowId, viewId, event.channel, event.payload),
    // A guest's close the owner allowed: every view drops the tab, the guest's own included (it asked, it got no reply).
    everyone: (windowId, event) => views.toWindow(windowId, event.channel, event.payload),
    // A guest's terminal acts (design-guests §7, §8): its own selection and presence, sizes by explicit take only,
    // keys that set `typed`, and a close of a tab it did not open asked of the owner's views (D-9).
    guest: guestTabs,
    // A view's tab pane selection, for SessionInfo.active (the view that acted last,
    // tabs/view-selections.ts). Only a tab of the sender's project counts: anything else (a tab
    // closed while the message travelled, a foreign id) leaves it as it was.
    // A view showing a tab also clears its unseen dot (TabManager.markSeen), told to every view of
    // the window as the tab as stored (`tabs.added` merges it by id and generation).
    select: (projectId, tabId, viewId) => {
      selections.acted(projectId, viewId, tabId)
      // A Terminal panel tab is never the main selection (ViewSelections refuses it) nor presence (§13.5).
      if (tabs.list(projectId).some((t) => t.id === tabId && t.dock === undefined)) presence.viewSelected(viewId, tabId)
      const seen = tabs.markSeen(projectId, tabId)
      if (seen) sendToProject(projectId, 'tabs.added', seen)
    },
    // With each entry's chord from the project's resolved key table, shown next to its label.
    commands: (projectId) => {
      const keys = new Map(commands.view(projectId).commands.map((c) => [c.id, c.key]))
      return menuWithKeys(tabCommands.menu(projectId), (id) => keys.get(id))
    },
    create: async (projectId, options, windowId, guestId, from) => {
      await spawnReady
      requireWindow(projectId, windowId)
      // Split right / down: created and placed beside the anchor under one snapshot; a refused
      // placement leaves the tab plain (D15), an overlay entry is never placed. A guest's tab (claude or shell
      // only, the router's check) is tagged with the guest (D-21: its cap and its close without asking).
      return tabGroups.createBeside(projectId, options.beside, () => createTab(projectId, options, windowId, guestId, from === 'desktop')).tab
    },
    restart: async (projectId, tabId, windowId) => {
      await spawnReady
      requireWindow(projectId, windowId)
      return tabs.restart(projectId, tabId)
    }
  })
  // The person's room acts on a member tab (design-rooms.md §2, §5). Wired here and nowhere else: host-api, the hooks
  // and the socket handlers reach neither TabManager.setRoomMark nor the badge (no-plugin-room-mark.test.ts).
  registerRoomStripHandlers(router, {
    server,
    membershipOf: (projectId, tabId) => tabs.roomOf(projectId, tabId),
    roomMark: (projectId, tabId, mark) => tabs.setRoomMark(projectId, tabId, mark),
    // After setRoomMark, which threw for a tab of another project: the tab is the sender's own.
    markTurnedOn: (_projectId, tabId) => rooms.markTurnedOn(tabId),
    // roomOf looks the tab up in the sender's own project only: another project's tab answers as in no room.
    deliverHeld: (projectId, tabId, overDraft) =>
      tabs.roomOf(projectId, tabId) === undefined ? { delivered: false, why: 'no-room' } : rooms.deliverHeld(tabId, { overDraft })
  })
  // The tab menu's plugin switches (design.md §3 "Plugin tab toggles"). Wired here and nowhere else: host-api, the hooks
  // and the socket handlers reach neither TabManager.setPluginToggle nor the marker (no-plugin-tab-toggle.test.ts).
  registerToggleHandlers(router, {
    server,
    catalog: (projectId) => toggleCatalogOf(projectId),
    togglesOf: (projectId, tabId) => tabs.pluginTogglesOf(projectId, tabId),
    setToggle: (projectId, tabId, key, on, replies) => tabs.setPluginToggle(projectId, tabId, key, on, replies),
    markerClick: (projectId, tabId, key) => hosts.markerClick(projectId, tabId, key),
    // The person's "Turn on in new tabs" (tab-toggle-defaults.ts, its one writer): app-wide, so every window's menu.
    setDefault: (key, on, replies) => {
      const now = toggleDefaults.setTabToggleDefault(key, on, replies)
      sendToggleCatalogs()
      return now
    }
  })
  /** The window's catalogue with the person's defaults, for the desktop page's menu (its tick). */
  function toggleCatalogOf(projectId: string): TabToggleCatalog {
    return { ...hosts.tabToggleCatalog(projectId), defaults: toggleDefaults.list() }
  }
  // The window's catalogue to its desktop page (REMOTE_CLASS `no` keeps it off browser views, so off guests); never in
  // server mode, where the hidden page is nobody's screen. A function declaration: the host manager calls it earlier.
  function sendToggleCatalog(projectId: string): void {
    if (server) return
    sendToProject(projectId, 'tabToggles.changed', toggleCatalogOf(projectId))
  }
  /** Every project window's catalogue again: the defaults are app-wide (a tick, an uninstall). */
  function sendToggleCatalogs(): void {
    for (const w of windows.projectWindows()) sendToggleCatalog(w.projectId)
  }
  // The plugin terminal buttons (design.md §3 "Plugin terminal buttons"). Wired here and nowhere else: host-api, the
  // hooks and the socket handlers never reach the click (no-plugin-terminal-button.test.ts), so a plugin cannot fake it.
  registerTerminalButtonHandlers(router, {
    server,
    catalog: (projectId) => hosts.terminalButtonCatalog(projectId),
    kindOf: (projectId, tabId) => tabs.kindOf(projectId, tabId),
    terminalButtonClick: (projectId, tabId, key) => hosts.terminalButtonClick(projectId, tabId, key)
  })
  // The window's buttons to its desktop page (REMOTE_CLASS `no` keeps them off browser views, so off guests); never in
  // server mode, where the hidden page is nobody's screen. A function declaration: the host manager calls it earlier.
  function sendTerminalButtonCatalog(projectId: string): void {
    if (server) return
    sendToProject(projectId, 'terminalButtons.changed', hosts.terminalButtonCatalog(projectId))
  }
  // The room view (design-rooms.md §5): every call for a room of the sender's own project (RoomService.personRoom).
  registerRoomViewHandlers(router, {
    server,
    view: (projectId, roomId) => rooms.view(projectId, roomId),
    doc: (projectId, roomId, path) => rooms.personDoc(projectId, roomId, path),
    pause: (projectId, roomId) => rooms.personPause(projectId, roomId),
    resume: (projectId, roomId) => rooms.personResume(projectId, roomId),
    removeTarget: (projectId, roomId, name) => rooms.removeTarget(projectId, roomId, name),
    remove: (projectId, roomId, name) => rooms.personRemove(projectId, roomId, name),
    askRemove: (windowId, info) => roomRemoveAsks.ask(windowId, info),
    removeAnswer: (windowId, requestId, remove) => roomRemoveAsks.answer(windowId, requestId, remove),
    // The checked folder (never a link), handed to the file manager through the shell adapter, as ctx.files.reveal.
    reveal: async (projectId, roomId) => electronSystemShell.showItemInFolder(await rooms.revealFolder(projectId, roomId))
  })
  // Notes and Ask on a perView overlay's copy (shared/design.md §3, §5): stubs until tasks 03 and 02.
  registerNotesHandlers(router, {
    notes: notesRef.current,
    overlays,
    // S4: the author is main's word. A guest's name from presence (its invite name), a read guest none (refused).
    authorOf: (view) => {
      if (isOwner(view)) return { access: 'owner' }
      if (view.access?.role !== 'write') return undefined
      const person = presence.personOf(view.viewId)
      return person === undefined ? { access: 'write' } : { access: 'write', person }
    }
  })
  registerAskHandlers(router, { asks: asksRef.current, overlays })
  registerGroupHandlers(router, {
    get: (projectId) => tabGroups.get(projectId),
    place: (projectId, intent) => tabGroups.place(projectId, intent),
    stack: (projectId, intent) => tabGroups.stack(projectId, intent),
    remove: (projectId, tabId) => tabGroups.remove(projectId, tabId),
    removeMember: (projectId, memberId) => tabGroups.removeMember(projectId, memberId),
    dissolve: (projectId, groupId) => tabGroups.dissolve(projectId, groupId),
    resize: (projectId, groupId, splitId, sizes) => tabGroups.resize(projectId, groupId, splitId, sizes),
    rename: (projectId, groupId, name) => tabGroups.rename(projectId, groupId, name),
    area: (projectId, viewId, geometry) => tabGroups.viewArea(projectId, viewId, geometry)
  })
  /**
   * A tab the person asked for (`tabs.create`), after the login env and the window check. `person`: the owner's desktop
   * page asked (the router's `from: 'desktop'`), so a Claude tab starts with the person's "Turn on in new tabs"
   * switches that pass the click's gate now (tab-toggle-defaults.ts defaultsToApply; never in server mode, never a
   * guest's). Read here with no await before the create, so the catalogue checked is the one the tab is born under.
   */
  function createTab(projectId: string, options: TabCreateRequest, windowId: number, openedByGuest?: string, person = false): TabInfo | null {
    if (options.kind === 'command') {
      // By id, from main's own settings, looked up after the wait: an entry deleted meanwhile
      // is refused rather than run from a stale menu. The entry also says tab or overlay.
      // `dock`: in the Terminal panel (an entry that opens as an overlay still does, design-terminal-panel.md §1).
      const dock = options.dock
      return openTabCommand(tabCommands.resolve(projectId, options.level, options.entryId), {
        tab: (entry) => tabs.createCommand(projectId, entry, dock === undefined ? {} : { dock }),
        // A terminal overlay in the asking window: the command tab's argv, cwd and env (the
        // overlays' env() is buildPtyEnv with a window token, which is what a command tab
        // gets too). Nothing waits for its result and nothing about it is saved or restored; it
        // closes when the program exits or on Cmd+Shift+W / ✕ (OverlayManager logs which).
        // `start` throws a spawn failure here, so the click reports it like a tab's.
        overlay: (entry) => {
          const dir = registry.get(projectId)?.path
          if (!dir) throw new Error('unknown project')
          void overlays.start(windowId, commandOverlaySpec(loginShellOf(loginEnv), entry, dir), 'new-tab menu')
        }
      })
    }
    const defaultToggles = defaultsToApply({
      server,
      person,
      kind: options.kind,
      ...(openedByGuest !== undefined ? { openedByGuest } : {}),
      defaults: toggleDefaults.list(),
      catalog: hosts.tabToggleCatalog(projectId)
    })
    // `beside` is not TabManager's: TabGroups places the tab once it exists (createBeside).
    return tabs.create(projectId, {
      kind: options.kind,
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(openedByGuest !== undefined ? { openedByGuest } : {}),
      ...(options.kind === 'shell' && options.dock !== undefined ? { dock: options.dock } : {}),
      ...(defaultToggles.length > 0 ? { defaultToggles } : {})
    })
  }

  registerLayoutHandlers(router, {
    view: (projectId) => layouts.view(projectId),
    set: (projectId, next, opts) => layouts.set(projectId, next, opts)
  })

  registerOverlayHandlers(router, {
    list: (windowId, viewId) => overlays.list(windowId, viewId),
    close: (windowId, overlayId) => overlays.close(windowId, overlayId),
    input: (windowId, overlayId, data, viewId) => overlays.input(windowId, overlayId, data, viewId),
    resize: (windowId, overlayId, cols, rows, viewId) => overlays.resize(windowId, overlayId, cols, rows, viewId),
    ack: (windowId, overlayId, count) => overlays.ack(windowId, overlayId, count),
    setBounds: (windowId, overlayId, bounds) => overlays.setBounds(windowId, overlayId, bounds),
    result: (windowId, overlayId, value, viewId) => overlays.result(windowId, overlayId, value, viewId),
    message: (windowId, overlayId, text, viewId) => overlays.pageMessage(windowId, overlayId, text, viewId),
    ready: (windowId, overlayId, viewId) => overlays.pageReady(windowId, overlayId, viewId),
    loaded: (windowId, overlayId, viewId) => overlays.pageLoaded(windowId, overlayId, viewId),
    take: (windowId, viewId, overlayId) => overlays.take(windowId, viewId, overlayId),
    button: (windowId, overlayId, click, viewId) => overlays.buttonClick(windowId, overlayId, click, viewId),
    discuss: (windowId, overlayId, target, guest, viewId) => overlays.discuss(windowId, overlayId, target, guest, viewId),
    // perView copies (docs/design-overlay-views.md §5): the page's `overlays.ready` is its copy's connect and
    // ready in one, answering the id every later call of that page names.
    perView: (windowId, overlayId) => overlays.isPerView(windowId, overlayId),
    connectCopy: (windowId, overlayId, viewId) => overlays.connectReady(windowId, overlayId, viewId),
    copyLoaded: (windowId, overlayId, viewId, copy) => overlays.copyLoaded(windowId, overlayId, viewId, copy),
    copyMessage: (windowId, overlayId, viewId, copy, text) => overlays.copyMessage(windowId, overlayId, viewId, copy, text),
    copyResult: (windowId, overlayId, viewId, copy, value) => overlays.copyResult(windowId, overlayId, viewId, copy, value),
    releaseCopy: (windowId, overlayId, viewId, copy) => overlays.releaseCopy(windowId, overlayId, viewId, copy),
    guestHide: (windowId, overlayId, viewId) => overlays.guestHide(windowId, overlayId, viewId),
    // A guest's size report is remembered for its explicit take only (D-14).
    guestResize: (windowId, overlayId, cols, rows, viewId) => overlays.guestResize(windowId, overlayId, cols, rows, viewId)
  })

  // Remote views (design-web.md §2.1, §3): each socket the gateway accepted binds to one open
  // project window at `hello` and reaches the same router handlers. Installed here, once every
  // handler is registered; the gateway refuses upgrades until then.
  const webConnections: WebConnections = new WebConnections({
    dispatch: (caller, channel, payload, live) => router.dispatch(caller, channel, payload, live),
    // `who` as `hello` bound it; `addRemote` requires it (no owner default: a missed wiring fails to compile).
    addView: (windowId, viewId, sink, who) => {
      const remove = views.addRemote(windowId, viewId, sink, who)
      // The last browser leaving a window kept running hidden shows it again (window-manager.ts).
      return () => {
        remove()
        windows.remoteViewGone(windowId)
      }
    },
    windowIdOf: (projectId) => windows.windowIdOf(projectId),
    // Plain reads (tabs.list, overlays.infos), never the desktop's re-attach calls: see SnapshotSources.
    snapshot: (ctx) => windowSnapshot(
        // Sign-ins only in server mode: the desktop's go to the system browser and have no paste box.
        { tabs, layouts, overlays, closeAsks, guestCloseAsks, linkAsks, trashAsks, downloadOffers: downloads, roomRemoveAsks, notices: pageNotices, signIns: server ? pluginOAuth : undefined, server },
        ctx
      ),
    mirror: terminalMirror,
    hasTab: (projectId, tabId) => tabs.list(projectId).some((t) => t.id === tabId),
    // A view selecting a split group's member follows every pane of it, from main's own groups.
    joinOrder: (projectId, tabId) => tabGroups.joinOrder(projectId, tabId),
    mainOrder: (projectId) => tabs.list(projectId).map((t) => t.id).filter((id) => tabs.dockOf(projectId, id) === undefined),
    pagePaths: (deviceId) => pluginPages.paths(deviceId),
    // `webAccess.changed` reaches a browser only in server mode (connection.ts `remoteEvent`).
    server,
    // A browser left: the tabs it sized fall back to a remaining visible view (terminal-sizes.ts).
    // Its slot instances and the settings page it held end too (panel-ports.ts viewGone).
    // The project's active tab goes back to a remaining view's selection (view-selections.ts).
    // Recorded at `hello`, before `ready` and with no event: the view's first `theme.get` answers by
    // its own appearance, so a dark browser never paints the light built-in first.
    viewScheme: (viewId, dark) => themes.viewJoined(viewId, dark),
    viewJoined: (viewId, projectId, who) => presence.viewJoined(viewId, projectId, who),
    // A guest's rights read live, its events filtered at this sink (guest-events.ts), its views counted.
    guests: {
      access: (who) => guestStore.access(who),
      context: (viewId, access) => guestContext(guestSources, viewId, access),
      viewsChanged: (guestId, live) => guestStore.viewsChanged(guestId, live)
    },
    viewGone: (viewId) => {
      presence.viewLeft(viewId)
      tabs.viewGone(viewId)
      // Its split geometry no longer stands for a screen (tab-groups.ts panesFit).
      tabGroups.viewGone(viewId)
      panelPorts.viewGone(viewId)
      themes.viewGone(viewId)
      // The html overlay pages it held go back to the desktop view (overlay-manager.ts).
      overlays.viewGone(viewId)
      selections.viewGone(viewId)
      // It is no viewer of any webview panel any more: the size goes to another viewer, or the
      // page stops painting (webview-viewers.ts).
      webviewViewers.viewGone(viewId)
      webviewInput.viewGone(viewId)
      // A plugin close every remaining view declined ends now (close-asks.ts).
      closeAsks.viewGone()
    },
    log: warnLog
  })
  webGateway.setSocketHandler((ws, _req, device) => {
    webConnections.accept(ws, device)
  })

  // One object for every file click, so `shown` (the diffs open now) outlives a single call.
  const diffOptions: OpenDiffOptions = {
    tab: (id) => sessions.get(id),
    // The probe decides what the overlay runs, so it runs with the overlay's env: the login env
    // (read at call time; it is replaced once loaded), not main's own minimal Finder PATH.
    lsFiles: async (argv, cwd) => {
      await loginEnvReady
      return execLsFiles(argv, cwd, buildPtyEnv(loginEnv, { binDir: paths.binDir }))
    },
    open: openOverlay,
    shown: new Set()
  }
  // A file click, or a plugin's ctx.files.open, goes to the plugin the project uses to open files, if
  // any (contributes.openFile), else to the diff above. The candidates are the set the project's host runs (the Plugins page
  // shows the same set), the pick the project record's; HostManager.openFile bounds the wait.
  const openFileRoute: OpenFileRouteDeps = {
    tab: (id) => sessions.get(id),
    projectPath: (projectId) => registry.get(projectId)?.path,
    windowOf: (projectId) => windows.windowIdOf(projectId),
    handler: async (projectId) => selectOpenFile(await hosts.servicePlugins(projectId), registry.serviceProviders(projectId)),
    deliver: (projectId, pluginId, req) => hosts.openFile(projectId, pluginId, req),
    builtin: (caller, tabId, file) => openDiff(diffOptions, caller, tabId, file),
    // ctx.files.open's fallback: the same viewer and the same `shown`, over the project folder.
    builtinFile: (caller, projectDir, path) => openProjectFileDiff(diffOptions, caller, projectDir, path),
    delivering: new Set()
  }
  // ctx.sessions.focus may name a tab of any project; main finds its window
  // from its own registry entry and only moves focus there, then tells that window's renderer to
  // select it. False for an id that is no Claude tab (any more). Per view (tabs/view-selections.ts
  // focusTabInView): in the view the plugin acted for when it is a view of the tab's window; in
  // server mode a browser view of another window is sent to the tab's project page; else the tab's
  // desktop window is raised and selects it.
  const focusClaudeTab = (tabId: string, view?: ViewId): boolean => {
    const entry = sessions.get(tabId)
    if (!entry) return false
    return focusTabInView(
      {
        windowOfProject: (projectId) => windows.windowIdOf(projectId),
        windowOfView: (viewId) => views.windowOf(viewId),
        raise: (projectId) => windows.focusProject(projectId),
        select: (viewId, id) => views.toView(viewId, 'tabs.select', { tabId: id }),
        server,
        goto: (viewId, projectId, id) => views.toView(viewId, 'project.goto', { projectId, tabId: id }),
        whoOf: (viewId) => views.whoOf(viewId),
        docked: (projectId, id) => tabs.dockOf(projectId, id) !== undefined
      },
      entry.projectId,
      tabId,
      view
    )
  }
  registerSessionHandlers(router, {
    // D-10: a write guest's trash Allow counts in server mode only.
    server,
    snapshotFor: (projectId) => sessions.snapshotFor(projectId),
    // Scoped to the sender's project inside the registry (cancelQueuedFor).
    cancelQueued: (projectId, tabId, itemId) => sessions.cancelQueuedFor(projectId, tabId, itemId),
    closeAnswer: (windowId, viewId, requestId, answer) => closeAsks.answer(windowId, viewId, requestId, answer),
    linkAnswer: (windowId, requestId, allow, remote) => linkAsks.answer(windowId, requestId, allow, { remote }),
    trashAnswer: (windowId, requestId, move) => trashAsks.answer(windowId, requestId, move),
    // The accepting view's device is main's own (the connection's sign-in), as for ctx.files.download:
    // the token's GET must come with that device's cookie, and a Try again is taken from it only.
    downloadAccept: async (windowId, viewId, requestId, all) => {
      const deviceId = webConnections.deviceIdOf(viewId, windowId)
      if (deviceId === undefined) return false
      return downloads.accept({ viewId, windowId, deviceId }, requestId, all)
    },
    downloadDecline: (windowId, requestId) => downloads.decline(windowId, requestId)
  })
  // Uploads (design-upload.md §3.1): the view's device is main's own (the connection's sign-in, `none` in None
  // mode), as the gateway keys `/u/`; the source panel through the layout's zones now, the tab through main's
  // tab table, both in the caller's own project. The terminal entry's paste (§4.3) reads, at the call, the
  // source tab in main's tab table (its starting folder, its exit), its Claude status in the session registry
  // and the calling view's selection (ViewSelections), never the payload, and writes the text through the
  // view's own input path (the owner's or the write guest's, as `tabs.input` would) in that same step.
  registerUploadHandlers(router, {
    deviceOf: (viewId, windowId) => webConnections.deviceIdOf(viewId, windowId),
    placedPanel: (projectId, panelKey) => layouts.placedPanel(projectId, panelKey),
    tabKind: (projectId, tabId) => tabs.list(projectId).find((t) => t.id === tabId)?.kind,
    begin: (caller, source, folder, files) => uploads.begin(caller, source, folder, files),
    resolve: (caller, uploadId, choice) => uploads.resolve(caller, uploadId, choice),
    cancel: (caller, uploadId) => uploads.cancel(caller, uploadId),
    folders: (windowId, path) => uploads.folders(windowId, path),
    paste: (call) =>
      uploads.paste(call.caller, call.uploadId, call.manual, {
        guest: call.guest,
        bracketed: call.bracketed,
        input: (tabId, data) => {
          if (!call.mayType(tabId)) return false
          if (call.guest) guestTabs.input(call.projectId, tabId, data, call.viewId)
          else ownerTabInput(call.projectId, tabId, data, call.viewId)
          return true
        },
        selected: selections.selectionOf(call.viewId),
        tab: (tabId) => {
          const tab = tabs.list(call.projectId).find((t) => t.id === tabId)
          if (!tab) return undefined
          const status = tab.kind === 'claude' ? sessions.get(tabId)?.status : undefined
          return { kind: tab.kind, cwd: tab.cwd, exited: tab.exit !== undefined, ...(status !== undefined ? { status } : {}) }
        }
      })
  })

  // e2e only (the harness sets CC_COCKPIT_TEST=1, never a packaged app): a dynamic import, so no other run loads it.
  if (testRun) {
    // Overlays opened through the hook, by handle: a test starts one, drives the UI, then reads
    // the result (or the error) its opener got.
    const overlayResults = new Map<number, { result?: OverlayResult; error?: string }>()
    let nextOverlayHandle = 1
    // The project record of a folder (any spelling of its path), or undefined.
    const projectAt = (path: string) => {
      const real = realpathSync(path)
      return registry.list().find((p) => p.path === real)
    }
    import('./test-hooks')
      .then(({ installTestHooks }) =>
        installTestHooks({
          setTheme: (id: string | null) => themes.setActive(id ?? undefined),
          // main's server flag for the run (server-mode.ts): the server-mode harness checks it.
          serverMode: () => server,
          // How many reopen notices main showed (reopen-notice.ts); 0 off macOS server mode.
          reopenNotices: () => reopenNotice?.count() ?? 0,
          // What server-platform.ts applied for this run and the live power holds' owners (a darwin
          // server: 'server-mode' for the whole run), plus what Electron reports back for the row.
          serverPlatform: () => ({
            row: platformRow,
            held: serverHold !== undefined,
            holdOwners: powerHolds.owners(),
            hardwareAcceleration: app.isHardwareAccelerationEnabled(),
            mockKeychain: app.commandLine.hasSwitch('use-mock-keychain')
          }),
          // Guests (design-guests §3, spec-review 29): an invite through the invite dialog's own service
          // (GuestStore.invite, what guests.invite calls, with its checks), the guest list and a kick, so a
          // spec can make a guest without driving the dialog (only the hand-test spec drives it).
          guestInvite: async (path: string, req: Parameters<GuestStore['invite']>[1]) => {
            const project = projectAt(path)
            if (!project) throw new Error(`guestInvite: no project at ${path}`)
            return guestStore.invite(project.id, req)
          },
          guests: () => guestStore.list(),
          guestKick: (guestId: string) => guestStore.kick(guestId),
          // The folder remote windows save downloads to in a test run (`<data>/Downloads`, made on the
          // first save), never the developer's own; the remote-window e2e reads what landed there.
          remoteDownloadsDir: () => testDownloadsDir,
          // How many url overlay views and webview panel views main made this run (server mode: none
          // on a screen, `offscreenWebviews` counts its off-screen pages).
          nativeViewsMade: () => ({ ...nativeViewsMade }),
          // Server mode's live off-screen webview pages (none on the desktop), each with whether main
          // treats it as anything else: a project window of the window manager, or a known sender.
          offscreenWebviews: () =>
            (offscreenWebviews?.describe() ?? []).map((v) => ({
              ...v,
              projectWindow: windows.projectWindows().some((w) => w.windowId === v.windowId),
              sender: windows.resolveSender(v.webContentsId)?.kind ?? null
            })),
          // Crash the renderer of the window showing `projectId` (the hidden page in server mode), as a
          // real crash would: the server-mode e2e checks it is reloaded and the window stays.
          crashPage: (projectId: string) => {
            const windowId = windows.windowIdOf(projectId)
            return windowId === undefined ? false : crashWindowPage(windowId)
          },
          // The three calls of the Dialogs main wired, with no queued fake in the way (the server-mode
          // e2e: the same calls on Electron's `dialog` abort main under Ozone headless). The error box's
          // log line (warnLog, the default log of serverDialogs) is caught by wrapping console.warn for the call.
          dialogProbe: async () => {
            const box = await dialogs.showMessageBox(undefined, { message: 'probe' }).then(
              () => 'resolved',
              (err: unknown) => (err instanceof Error ? err.name : 'rejected')
            )
            const open = await dialogs.showOpenDialog(undefined, { properties: ['openDirectory'] })
            const logged: string[] = []
            const original = console.warn
            console.warn = (...args: unknown[]) => logged.push(args.map(String).join(' '))
            try {
              dialogs.showErrorBox('probe title', 'probe content')
            } finally {
              console.warn = original
            }
            return { box, open, logged }
          },
          // A link opened through the openExternal adapter with no asking view (as a timer or a
          // sign-in a plugin started on its own would): for the window showing `projectId`, or
          // app-wide without one. Answers 'opened' or the refusal's text (server-mode e2e).
          openExternalProbe: async (url: string, projectId?: string) => {
            let target: OpenTarget = 'app'
            if (projectId !== undefined) {
              const windowId = windows.windowIdOf(projectId)
              if (windowId === undefined) return 'no window shows that project'
              target = { windowId }
            }
            return openExternal(url, target).then(
              () => 'opened',
              (err: unknown) => errorText(err)
            )
          },
          // What the update check's fake fetcher answers (a tag such as 'v99.0.0'), then one check.
          fakeRelease: async (tag: string) => {
            fakeReleaseTag = tag
            await updateChecker.check()
          },
          // A second project window, for "every open window" assertions.
          openProject: (path: string) => {
            windows.openPath(path)
          },
          // How a project folder's open window was made (window-background e2e): main's record and
          // the BrowserWindow's own background colour (#00000000 when created transparent, which
          // Electron reads back as #000000).
          // undefined when the folder has no open window.
          windowLook: (path: string) => {
            const project = projectAt(path)
            const windowId = project ? windows.windowIdOf(project.id) : undefined
            const win = windowId === undefined ? null : BrowserWindow.fromId(windowId)
            if (windowId === undefined || !win) return undefined
            return { transparent: windows.isTransparent(windowId), backgroundColor: win.getBackgroundColor() }
          },
          // The texts `ccc notify` was asked to show (test runs show no real notification).
          notifications: () => recordedNotices?.records().map((n) => n.body) ?? [],
          // The same with every field main gave the OS (title, silent, action label, still open).
          notificationDetails: () => recordedNotices?.records() ?? [],
          // Click or dismiss the index-th notification shown (what the person would do); false when
          // there is none or it already ended.
          clickNotification: (index: number) => recordedNotices?.click(index) ?? false,
          dismissNotification: (index: number) => recordedNotices?.dismiss(index) ?? false,
          // The windows `notify.chime` went to (ctx.notify sound, after the setting and the throttle).
          chimes: () => chimesRung.map((c) => c.windowId),
          // The sound ids those chimes rang, in the same order.
          chimeSounds: () => chimesRung.map((c) => c.sound),
          // Where the CLI socket is and whether main is listening on it.
          socket: () => ({ path: sock, listening: socket.listening }),
          // The tabs main holds for a project folder, as the renderer would see them.
          // Read-only: a lookup, not registry.openPath (that bumps recents and creates records).
          tabs: (path: string) => {
            const project = projectAt(path)
            return project ? tabs.list(project.id) : []
          },
          // The session registry's full entries for a project folder (status, tool, prompt,
          // files, queue), as plain data. Read-only.
          sessions: (path: string) => {
            const project = projectAt(path)
            return project ? sessions.listByProject(project.id) : []
          },
          // The zones e2e: a project folder's layout view, plugin panels declared the way Task 25
          // will, and a panel's badge/error. Unknown folders answer undefined / false.
          layout: (path: string) => {
            const project = projectAt(path)
            return project ? layouts.view(project.id) : undefined
          },
          pluginPanels: (path: string, pluginId: string, panels: PluginPanelDef[]) => {
            const project = projectAt(path)
            if (project) layouts.setPluginPanels(project.id, pluginId, panels)
          },
          panelStatus: (path: string, panelKey: string, status: PanelStatus | null) => {
            const project = projectAt(path)
            return project ? layouts.setStatus(project.id, panelKey, status ?? undefined) : false
          },
          // A plugin's ctx.sessions.close of a tab (the path HostApi's closeTab runs): resolves to
          // `closed` once the window answered. False for an unknown folder.
          pluginCloseTab: (path: string, tabId: string) => {
            const project = projectAt(path)
            const windowId = project ? windows.windowIdOf(project.id) : undefined
            if (!project || windowId === undefined) return Promise.resolve(false)
            return closeTabForPlugin(windowId, project.id, tabId)
          },
          // A plugin's ctx.sessions.open in a project folder's window, not focused: the new tab's id
          // (undefined for an unknown folder). Server-mode specs use it for Claude tabs in a project
          // no browser shows.
          openClaudeTab: async (path: string) => {
            const project = projectAt(path)
            const windowId = project ? windows.windowIdOf(project.id) : undefined
            if (!project || windowId === undefined) return undefined
            return (await openClaudeTab(project.id, {}, windowId, false)).id
          },
          // A plugin's ctx.sessions.openShell then, at once, ctx.sessions.close of the tab it got: the
          // ask reaches the page right behind the tab's `tabs.added`, before React committed it.
          pluginOpenThenCloseTab: async (path: string) => {
            const project = projectAt(path)
            const windowId = project ? windows.windowIdOf(project.id) : undefined
            if (!project || windowId === undefined) return false
            const tab = await openShellTab(project.id, {}, windowId, false)
            return closeTabForPlugin(windowId, project.id, tab.id)
          },
          // The main-internal send / cancel (no IPC reaches them yet), for a tab id the test read
          // from `sessions` or `tabs`. `core`, like Discuss: a spec drives main's own path, so the
          // takeover neither refuses nor drops it (the takeover's own tests go through HostApi).
          send: (tabId: string, text: string) => sessions.send(tabId, text, 'core'),
          cancelQueued: (tabId: string, itemId: string) => sessions.cancelQueued(tabId, itemId),
          // Open an overlay in a project folder's window the way the CLI / a plugin will; returns
          // a handle for overlayResult, or undefined when the folder has no open window.
          openOverlay: (path: string, spec: unknown) => {
            const project = projectAt(path)
            const windowId = project ? windows.windowIdOf(project.id) : undefined
            if (windowId === undefined) return undefined
            const handle = nextOverlayHandle++
            const entry: { result?: OverlayResult; error?: string } = {}
            overlayResults.set(handle, entry)
            openOverlay(windowId, spec, 'test').then(
              (result) => {
                entry.result = result
              },
              (err: unknown) => {
                entry.error = errorText(err)
              }
            )
            return handle
          },
          // What that opener got so far: {} while the overlay is open.
          overlayResult: (handle: number) => overlayResults.get(handle),
          // Plugins: link a fixture folder, enable it for a project folder (restarting that
          // window's host), and read the host's per-plugin state.
          linkPlugin: async (folder: string) => {
            await plugins.link(folder)
          },
          enablePlugin: async (path: string, pluginId: string) => {
            const project = projectAt(path)
            if (!project) throw new Error(`no project for ${path}`)
            registry.update(project.id, (r) => {
              if (!r.enabledPlugins.includes(pluginId)) r.enabledPlugins.push(pluginId)
            })
            await hosts.restart(project.id)
          },
          // `ccc plugin link` asks a person; a test answers by queueing the answers here (one per
          // dialog, in order; an empty queue denies) and reads what the dialogs would have said.
          answerLink: (...answers: boolean[]) => {
            testLinkConfirm?.answer(...answers)
          },
          linkDialogs: () => testLinkConfirm?.dialogs() ?? [],
          // Closing a window browsers have open asks; a test queues the answers ('everyone', 'keep',
          // 'cancel'; none is cancel) and reads which windows asked, for which devices.
          answerWindowClose: (...answers: Array<'everyone' | 'keep' | 'cancel'>) => {
            testCloseAsk?.answer(...answers)
          },
          windowCloseAsks: () => testCloseAsk?.asks() ?? [],
          // Unsaved page tab changes at a window close or quit: queued answers (true discards; none
          // is Cancel for a window, Discard for a quit) and what was asked.
          answerUnsaved: (...answers: boolean[]) => {
            testUnsavedAsk?.answer(...answers)
          },
          unsavedAsks: () => testUnsavedAsk?.asks() ?? [],
          // ctx.files.trash's confirm, the same way: queued answers (none denies) and what it said.
          answerTrash: (...answers: boolean[]) => {
            testTrashConfirm?.answer(...answers)
          },
          trashDialogs: () => testTrashConfirm?.dialogs() ?? [],
          hostStatus: (path: string) => {
            const project = projectAt(path)
            return project ? hosts.status(project.id) : undefined
          },
          // A plugin's project settings saved as the This project form would (secret fields
          // through `secrets`, encrypted), so the running plugin hears of them: the ctx.oauth e2e
          // hands its fixture the fake provider's dynamic URLs this way.
          savePluginProjectSettings: (path: string, pluginId: string, values: unknown, secrets?: unknown) => {
            const project = projectAt(path)
            if (!project) throw new Error(`no project for ${path}`)
            return projectSettings.saveSettings(project.id, pluginId, values, secrets)
          },
          // The split geometry the project's views reported, which main judges a plugin's `beside` by
          // (tab-groups.ts panesFit): a spec computes the placements to expect from the window it got.
          splitGeometries: (path: string) => {
            const project = projectAt(path)
            return project ? tabGroups.viewAreas(project.id) : []
          },
          // What each browser view of the project selected and which terminals it streams: a tab group streams only
          // the member a view shows, a split every pane (web/view-terminals.ts). The desktop page is not listed: it
          // gets every tab's output.
          viewFollows: (path: string) => {
            const project = projectAt(path)
            return project ? webConnections.follows(project.id) : {}
          },
          // The plugin commands registered in a project's command table, and running one.
          pluginCommands: (path: string) => {
            const project = projectAt(path)
            return project ? commands.view(project.id).commands.filter((c) => c.source === 'plugin') : []
          },
          runPluginCommand: async (path: string, commandId: string) => {
            const project = projectAt(path)
            if (!project) throw new Error(`no project for ${path}`)
            await hosts.runCommand(project.id, commandId)
          },
          // The overlay stack of a project folder's window, as its renderer sees it.
          overlays: (path: string) => {
            const project = projectAt(path)
            const windowId = project ? windows.windowIdOf(project.id) : undefined
            return windowId === undefined ? [] : overlays.infos(windowId)
          },
          // OverlayHandle.focus() for an overlay id read from `overlays`: brings it to the top of
          // its window's stack. False when the folder has no window or the overlay is not open.
          focusOverlay: (path: string, overlayId: string) => {
            const project = projectAt(path)
            const windowId = project ? windows.windowIdOf(project.id) : undefined
            return windowId === undefined ? false : overlays.focus(windowId, overlayId)
          }
        })
      )
      .catch((err: unknown) => console.error('test hooks failed', err))
  }

  app.on('second-instance', (_event, argv, workingDirectory, additionalData) => {
    // Prefer the loser's own process.argv (original order). Fall back to Electron's argv when
    // the data is missing or malformed (another build of the app holding the same lock).
    const data = asSecondInstanceData(additionalData)
    // A server ignores a launch from a screen (that launch offers to stop it itself) and opens the
    // path of one from a server shell, showing and focusing nothing (second-launch.ts). A bare
    // re-launch on the desktop surfaces the app through the manager: its handle un-minimises a
    // window, BrowserWindow.focus() alone does not.
    handleSecondInstance(
      data
        ? { server, display: data.display, serverLaunch: data.serverLaunch, argv: data.argv, cwd: data.cwd }
        : { server, display: undefined, argv, cwd: workingDirectory },
      { open: openFromArgv, focusAny: () => windows.focusAny(), log: (line) => console.log(line) }
    )
  })

  // The window manager decides when to quit (closing the picker with no project open, off
  // macOS). Without a listener Electron quits by itself once the last project window closes,
  // racing the manager that replaces that window with the picker.
  app.on('window-all-closed', () => {})
  const quitGuard = askUnsaved
    ? new QuitGuard({
        unsaved: () => windows.projectWindows().flatMap((w) => tabs.unsavedTitles(w.projectId)),
        windowId: () => {
          const focused = BrowserWindow.getFocusedWindow()
          return focused && windows.projectWindows().some((w) => w.windowId === focused.id) ? focused.id : undefined
        },
        ask: askUnsaved,
        quit: () => app.quit(),
        log: warnLog
      })
    : undefined
  app.on('before-quit', (event) => {
    // Unsaved page tab changes ask first (desktop only; windows/unsaved-dialog.ts). Stopped here, the
    // quit has not begun: nothing below ran, and Discard quits again through this listener.
    if (quitGuard?.beforeQuit()) {
      event.preventDefault()
      return
    }
    quitting = true
    // Before the windows close and kill the tabs: nothing from here on may overwrite the saved tabs.
    restorer.freeze()
    windows.beginQuit()
    // Remote desktop windows go with the quit (after beginQuit, so their closing shows no picker);
    // their tunnels are stopped in will-quit.
    remote?.machines.dispose()
    remote?.windows.closeAll()
    // Server mode: the off-screen pages go now, without the close Electron's quit would ask each
    // for (a blocked page never answers one; electron-offscreen-webview.ts destroyAll).
    offscreenWebviews?.destroyAll()
    // And their frames: no drain poll or budget timer outlives them.
    frameStream?.dispose()
    // Every browser view is told the app quit (bridge.ts shows it and stops retrying), before the
    // windows close: each would otherwise close its views as "the window was closed". A server's
    // stop (SIGTERM from systemd, `ccc web stop`) is not final: the bridge retries it, so the open
    // browser tabs come back after a restart, an update or a reboot (design-web.md §9.1).
    webConnections.endAll(server ? CLOSE.serverStop : CLOSE.appQuit, server ? 'server stop' : 'app quit')
  })
  let mirrorEnded = false
  app.on('will-quit', (event) => {
    // Server mode: wait for the mirror's worker thread before exiting; a process that exits while it
    // still bootstraps dies with SIGSEGV instead of status 0 (mirror.ts stop()). The cleanup below
    // runs on the second pass, once the quit is asked for again. Bounded: a terminate that never
    // settles must not leave a SIGTERM or `ccc web stop` waiting for systemd's SIGKILL, which would
    // skip the flushes below.
    if (server && !mirrorEnded) {
      event.preventDefault()
      void within(terminalMirror.stop(), MIRROR_STOP_MS, 'terminal mirror did not stop in time')
        .catch((err: unknown) => console.error(err instanceof Error ? err.message : String(err)))
        .then(() => {
          mirrorEnded = true
          app.quit()
        })
      return
    }
    updateChecker.stop()
    // The remote servers' SSH links: connections and listeners ended now.
    remote?.service.dispose()
    // Main's own helper processes (the login-env shell, an install's clone, the diff probe):
    // their timeouts are timers that die with main. Synchronous SIGKILLs, never throws, and first
    // so a throw further down cannot skip it (child-registry.ts).
    liveChildren.killAll()
    // stop() unlinks synchronously; the close itself may not finish before the process exits.
    // Overlays first: their dismissed replies need the connections stop() destroys, else a waiting
    // `ccc overlay` would get a closed socket instead of `{"kind":"dismissed"}`.
    overlays.disposeAll()
    devWatch.dispose()
    hosts.disposeAll()
    void socket.stop()
    webAccess.dispose()
    void webGateway.stop()
    void terminalMirror.stop()
    sessionGist.dispose()
    keepAwake.dispose()
    // The release above only ended the pipes; their one-second kill timers die with main, so the
    // inhibitor groups are SIGKILLed now (the closed pipes would end them anyway).
    power.logind?.dispose()
    rateLimits.dispose()
    sessions.dispose()
    // Members stay members with no tab (design-rooms.md §1 "Restart"); then the room stop's ack timers stop.
    tabs.disposeAll()
    rooms.dispose()
    registry.flushAll()
    pluginIndex.flush()
    pluginSecrets.flush()
    webDevices.flush()
    webAccessLog.flush()
    // After hosts.disposeAll(): no host is left to write after this.
    appStorage.flush()
    // Last, after the socket's synchronous unlink and every flush: Electron's own quit ends with 0.
    if (startFailed) app.exit(1)
  })
  app.on('activate', () => windows.activate())
  let reopenNotice: ReopenNotice | undefined
  // Reopening a macOS server shows the notice (reopen-notice.ts): the one `serverDialogs` exception,
  // reached only from here. Nothing is wired off server mode or off darwin.
  if (server && process.platform === 'darwin') {
    reopenNotice = createReopenNotice({
      enabled: true,
      address: async () =>
        serverAddress(await webAccess.cliStatus(await webSecretsStatus(), coreNotices.list())) ?? 'an unknown address',
      testAnswer: testBoxAnswer(process.env, testRun),
      focus: () => app.focus({ steal: true }),
      showBox: async (options) => (await electronDialogs().showMessageBox(undefined, options)).response,
      accessory: () => app.setActivationPolicy('accessory'),
      quit: quitLikeSigterm,
      log: warnLog
    })
    app.on('activate', () => reopenNotice?.onActivate())
  }
  // The menu's accelerator is the focused project's (AppMenu). A blur passes the window that is
  // leaving, so blur-then-focus and focus-then-blur both end on the right table, and a last
  // window closing (or the app going to the background) falls back to the core one.
  app.on('browser-window-focus', (_event, win) => {
    // An off-screen webview page is never focused on purpose; should Chromium say so, it is no
    // project window to refresh the menu for or hand a keyboard back in.
    if (isOffscreenWindow(win)) return
    // A remote desktop window still refreshes the menu (it resolves to the core table '', and the
    // project window it took the focus from must not keep its table), but holds no webview of ours.
    appMenu.refresh()
    if (isRemoteWindow(win)) return
    windows.noteFocused(win.id)
    // A view hidden while the window was in the background hands the keyboard back now.
    webviews.windowFocused(win.id)
  })
  app.on('browser-window-blur', (_event, win) => {
    if (!isOffscreenWindow(win)) appMenu.refresh(win)
  })

  // The darwin server's power hold, taken once at `ready` and kept for the run (server-platform.ts;
  // the process exit ends it). Read by the `serverPlatform` test hook.
  let serverHold: PowerHold | undefined
  app
    .whenReady()
    .then(async () => {
      serverHold = holdForRun(platformRow, powerHolds)
      // The temps a crash left mid-upload go before the gateway can take a `/u/` PUT (design-upload.md §2.4):
      // on the desktop `runStartOrder` does not await the gateway, so the sweep is awaited here, first. Never a
      // reason not to start (the writer logs what it could not delete and keeps it for the next sweep).
      // A deadline (5 s): a stale temp under an unreachable network share must not hold the start. The sweep goes on
      // after it (its final update keeps entries live by then), and the gateway starts anyway.
      let sweepTimer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        uploadWriter.sweepTemps().catch((err: unknown) => warnLog(`uploads: the temps sweep failed: ${errorText(err)}`)),
        new Promise<void>((resolve) => {
          sweepTimer = setTimeout(() => {
            warnLog('uploads: the temps sweep is still running after 5 s; starting anyway')
            resolve()
          }, 5000)
        })
      ])
      clearTimeout(sweepTimer)
      // server-start.ts has the order. The socket first, so the first Claude tab already has a live
      // socket to report to (milliseconds; the stale probe is capped at 500 ms; on the desktop false
      // only logs and its tabs get no CC_COCKPIT_SOCK, see the TabManager `sock` above). In server
      // mode the gateway is awaited too and either failing exits 1 before any window opens; the
      // first lines follow the gateway (the address, a one-time link on a terminal, the wrapper's
      // path; design-web.md §9.3), and are empty on the desktop.
      await runStartOrder({
        server,
        startSocket: () => socket.start(),
        applyWebAccess: () => webAccess.apply(),
        printLines: () => {
          for (const line of webAccess.serverStartLines({ tty: process.stdout.isTTY === true, wrapperPath: paths.cccWrapper })) {
            console.log(line)
          }
        },
        log: (line) => console.error(line),
        fail: () => {
          // A quit, so will-quit unlinks the socket and flushes app.json (serverStart's write), then
          // exits 1 there: Electron's own quit would end with status 0. The terminal mirror's worker
          // (started with the gateway, access-service.ts) is ended first and waited for: exiting while
          // it still bootstraps crashes the process (SIGSEGV) instead of giving systemd status 1.
          startFailed = true
          void terminalMirror.stop().then(() => app.quit())
        },
        open: openAtStart
      })
    })
    .catch((err: unknown) => {
      console.error('startup failed', err)
      // A server start that throws (a rejecting socket, an open() after the gateway is up) must end
      // with status 1 like `fail`, so systemd's Restart=on-failure retries; see will-quit.
      if (server) startFailed = true
      app.quit()
    })

  /** The rest of the start, once the order allows it: windows and their restored tabs. */
  function openAtStart(): void {
    // A SIGTERM during the awaited start: before-quit already froze the restorer, so opening windows
    // and restoring tabs now would be wrong.
    if (quitting) return
    updateChecker.start()
    // A packaged app takes its icon from the bundle (electron-builder.yml › mac.icon); `npm run
    // dev` runs the stock Electron.app, whose dock shows Electron's icon unless told otherwise.
    // build/ sits two levels above out/main. A missing file only leaves the default icon.
    if (!app.isPackaged && process.platform === 'darwin') {
      try {
        app.dock?.setIcon(join(__dirname, '..', '..', 'build', 'icon.png'))
      } catch (err) {
        console.error('dev dock icon not set:', errorText(err))
      }
    }
    // Deny every browser permission and device by default: the shell page's own top frame gets
    // only what it uses (the installed-font list of Settings › Terminal), nothing it embeds gets
    // anything (windows/permissions.ts has the inventory and why). Both the request and the
    // check handler: Chromium asks the check handler for a permission's state first (a "no"
    // there ends queryLocalFonts() before any request; navigator.permissions.query reads it).
    // Here because the default session exists only once the app is ready; before the first
    // window, so no page asks first.
    lockDownSession(session.defaultSession, isAppPage)
    handleOverlayScheme((url) => overlays.pageHtml(url))
    handlePluginScheme((url, method) =>
      servePluginRequest(url, method, {
        pluginDir: servedPluginDir,
        // out/sdk/panel.js, built next to out/main/index.js (electron.vite.config.ts).
        sdkFile: join(__dirname, '../sdk/panel.js'),
        log: warnLog
      })
    )
    appMenu.refresh()
    // Reopen the windows that were open at last quit; their saved tabs start when each
    // window's renderer attaches. A project whose folder is gone gets no window: the picker
    // offers relink or forget. Then a folder named on the command line (an already restored
    // one is just focused).
    const launch = planLaunch(
      registry.openIds().flatMap((id) => {
        const project = registry.get(id)
        return project ? [project] : []
      }),
      pluginAvailable,
      warnLog
    )
    // A missing project can only be relinked or forgotten from the picker's recent list. One
    // that fell out of that list (it holds 20) could never be removed and would open the
    // picker on every launch, so it is dropped from the open list; its record stays.
    const recentIds = new Set(registry.recent().map((p) => p.id))
    for (const project of launch.missing) {
      if (!recentIds.has(project.id)) registry.markClosed(project.id)
    }
    launch.missing = launch.missing.filter((p) => recentIds.has(p.id))
    // Restore is launch-only: a project whose folder was missing now keeps its saved tabs
    // until it is relinked or forgotten; opening it later in the session starts it empty.
    for (const { project, tabs: saved, groups } of launch.open) {
      restorer.queue(project.id, saved, groups)
      try {
        windows.openPath(project.path)
      } catch (err) {
        restorer.discard(project.id)
        console.error(`cannot reopen ${project.path}`, err)
      }
    }
    openFromArgv(process.argv, process.cwd())
    // Last, so a window opened above does not close it (opening a project closes the picker).
    if (launch.missing.length > 0 || windows.projectWindowCount === 0) windows.showPicker()
  }
}
