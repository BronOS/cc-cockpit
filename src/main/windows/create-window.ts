import { join } from 'node:path'
import { BrowserWindow, nativeTheme, type BrowserWindowConstructorOptions } from 'electron'
import type { RendererLocation } from '../ipc/router'
import { PATH_FOR_FILE_SWITCH } from '../../shared/ipc'
import { BUILTIN_THEMES } from '../themes/theme-service'
import { sameOrigin } from './frame-origin'
import { windowOpenHandler } from './mail-frame-links'

/** The built-in theme's --cc-bg for the OS appearance (the window's colour before the page paints). */
function builtinBackground(kind: 'light' | 'dark'): string {
  return BUILTIN_THEMES.find((t) => t.kind === kind)?.vars['--cc-bg'] ?? (kind === 'dark' ? '#1a1817' : '#faf8f6')
}

/** A link a window's page asked to open (a plugin overlay's mail frame): main's openExternal adapter for that window. */
export type WindowLinkOpener = (url: string, windowId: number) => Promise<void>

/**
 * Whether a URL is the page of an open html overlay a plugin opened in that window (OverlayManager.isOverlayPage):
 * the mail-frame rule's check (mail-frame-links.ts). Absent: no frame of the window opens a link.
 */
export type OverlayPageLookup = (windowId: number, url: string) => boolean

/**
 * The only place a BrowserWindow is constructed. Every window (project picker, project windows)
 * goes through here so the security posture cannot be forgotten for one of them:
 * - contextIsolation + sandbox + no nodeIntegration: the renderer is untrusted UI code that
 *   embeds sandboxed plugin iframes; it talks to main only through the preload bridge.
 * - navigation away from the app page is denied and window.open is denied: a link inside a
 *   terminal or a plugin panel must never turn the shell window into a browser. Opening a link in
 *   the system browser is an explicit request to main (`app.openExternal`, ctx.openExternal), not a
 *   navigation. One exception, still never a window: a link clicked in a mail frame of a plugin's
 *   html overlay (the Original view of a mail: a frame with no script, so a popup request is its
 *   only signal) has its URL checked and handed to the system browser (mail-frame-links.ts).
 *
 * `server` (server mode, design-web.md §9.8; docs/plans/20261119-server-mode-mac.md decision 1): the
 * window is the hidden page and is never shown, on Linux as on macOS, where there is no Ozone headless
 * and a shown window would appear on the Mac's screen. Its page gets `backgroundThrottling: false`, so
 * its timers (`tabs.screenAsk`, the mirror's asks) keep their periods while nothing is on screen
 * (§9.15: a never-shown window's page read `visible` anyway; the flag is the guard).
 *
 * `pathForFile` (the desktop's project window only, ElectronWindowFactory): the preload exposes
 * `pathForFile` (`webUtils.getPathForFile`, the terminal drop's path) through PATH_FOR_FILE_SWITCH. Never
 * under `server`: the hidden page loads the same preload, nobody drops on it, and a path lookup there would
 * serve no one (external review). Set after the caller's spread, so no caller's webPreferences adds it.
 */
export function createWindow(
  options: BrowserWindowConstructorOptions,
  openLink: WindowLinkOpener,
  { server = false, isOverlayPage, pathForFile = false }: { server?: boolean; isOverlayPage?: OverlayPageLookup; pathForFile?: boolean } = {}
): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    // Painted before the renderer has applied the theme (it asks main first), so a dark-OS user
    // does not see a white window flash. Read from the built-in of the OS kind, so a retuned
    // --cc-bg cannot leave a differently coloured frame showing for the first paint. App-level on
    // purpose (design-web.md §5.7): a BrowserWindow is the desktop's own screen, which follows
    // nativeTheme; a browser view's first paint is web.css's, by its own prefers-color-scheme.
    backgroundColor: builtinBackground(nativeTheme.shouldUseDarkColors ? 'dark' : 'light'),
    ...options,
    // After the caller's spread: the hidden page is never shown, whatever a caller passes.
    ...(server ? { show: false } : {}),
    webPreferences: {
      // Caller-supplied webPreferences are merged first and then the security flags are forced,
      // so a caller can add (e.g. a partition) but never weaken them. Every flag that widens the
      // renderer's reach is pinned too, not just the three core ones.
      ...options.webPreferences,
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      experimentalFeatures: false,
      additionalArguments: pathForFile && !server ? [PATH_FOR_FILE_SWITCH] : [],
      // After the caller's spread, so no caller turns it back on for the hidden page.
      ...(server ? { backgroundThrottling: false } : {})
    }
  })

  // Linux and Windows draw the application menu as a bar inside the window, above a page that already
  // has its own top bar. Hidden, not removed: its accelerators (copy/paste, quit, Open Folder) keep
  // working. Not autoHideMenuBar: a lone Alt would then pop the bar up, and Alt belongs to the
  // terminal. A no-op on macOS, where the menu lives in the system's bar.
  win.setMenuBarVisibility(false)

  win.webContents.on('will-navigate', (event) => {
    event.preventDefault()
  })
  // Subframes (plugin panels and overlays): the shell page's `frame-src cc-overlay: cc-plugin:`
  // keeps them off the network, but it is scheme-wide, so a panel page could navigate ITSELF to
  // another plugin's page; PluginFrame would then hand that page the first plugin's host port on
  // load. A frame may only move within its own origin (its own pages, a reload); the shell page
  // (the only top frame here) setting an iframe's src is what loads a page into it.
  win.webContents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame) return
    if (event.initiator && event.initiator.parent === null) return
    if (!sameOrigin(event.frame?.url, event.url)) event.preventDefault()
  })
  // Every request is denied as a window. A plugin overlay's mail frame (the focused frame at the time;
  // Electron's details name no frame; the overlay page checked against main's own record of this
  // window's overlays) gets its link opened in the system browser after the ctx.openExternal checks;
  // Chromium asks only after a real click or Enter (user activation).
  // `openLink` is main's openExternal adapter (external/open-external.ts), given this window's id: it
  // looks shell.openExternal up at each call, so the e2e recorder replacing it is seen.
  const windowId = win.id
  const onWindowOpen = windowOpenHandler({
    openExternal: (url) => openLink(url, windowId),
    ...(isOverlayPage ? { isOverlayPage: (url: string) => isOverlayPage(windowId, url) } : {})
  })
  win.webContents.setWindowOpenHandler((details) => onWindowOpen(details, win.webContents.focusedFrame))
  // Never in server mode: nobody is at the screen, and on macOS the hidden page would appear on it.
  if (!server) win.once('ready-to-show', () => win.show())
  return win
}

/**
 * Where the shell UI comes from: the Vite dev server under `npm run dev`, the built file
 * otherwise. The IPC router pins senders to this same location (appPageMatcher).
 */
export function rendererLocation(): RendererLocation {
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) return { kind: 'url', url: devUrl }
  return { kind: 'file', path: join(__dirname, '../renderer/index.html') }
}

/** Loads the shell UI from `rendererLocation()`. */
export async function loadRenderer(win: BrowserWindow): Promise<void> {
  const location = rendererLocation()
  if (location.kind === 'url') {
    await win.loadURL(location.url)
  } else {
    await win.loadFile(location.path)
  }
}
