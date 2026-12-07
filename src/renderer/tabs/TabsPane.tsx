import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import type { CccCommandView, ClaudeCodeView, ProjectSummary, TabCommandMenu, TabInfo } from '../../shared/ipc'
import type { TabCommandLevel } from '../../shared/types'
import type { FlagPatch } from '../../shared/tab-flag'
import type { TabRoomRef } from '../../shared/tab-room'
import type { CommandInfo, CommandsView } from '../../shared/ipc'
import { CommandPalette } from '../commands/CommandPalette'
import { commandAllowed, guestMayRun } from '../commands/command-gate'
import {
  chordOf,
  commandForEvent,
  pluginCommandHandlers,
  registerHandlers,
  runCommand,
  runnableCommands,
  setCommands,
  setForwardedRunner,
  tabCommandHandlers
} from '../commands/keybindings'
import { ipcErrorMessage } from '../ipc-error'
import { discussTabsOf } from '../overlays/discuss-tabs'
import { OverlayStack } from '../overlays/OverlayStack'
import { SettingsOverlay } from '../settings/SettingsOverlay'
import { OPEN_PLUGIN_SETTINGS_EVENT, targetOf, type SettingsTarget } from '../settings/settings-target'
import { currentGuest, currentShellChrome, isHiddenPage, isServerView, isWebShell, takeLoadTab, takeLoadTake, viewAccessHint } from '../shell-kind'
import { initialTabsState, mainTabsOf, panelTabsOf, tabsReducer } from '../state/tabs-store'
import { showPanel, TERMINAL_PANEL_KEY, togglePanel, zoneOf } from '../../shared/layout'
import { fullIndexOf, isDocked, stepIndex } from './dock-order'
import { TerminalPanelContext, type TerminalPanelApi } from './terminal-panel-context'
import { PanelFocusAsks } from './panel-focus'
import { mainSelectHandlers, ownerOfFocus, panelCommandHandlers, type KeysOwner } from './panel-keys'
import { currentMembers, headerDropAllowed, ignoresMainSelect, inStack, paneDropAllowed, paneView, rememberedPane, stripTargets, type PaneView } from '../state/groups-state'
import { usePrefs } from '../prefs/prefs-store'
import type { GroupsReply } from '../../shared/ipc'
import type { TabToggleCatalog } from '../../shared/tab-toggles'
import type { TerminalButtonCatalog } from '../../shared/terminal-buttons'
import { groupOf, isPaneKind, isSplitMember, isStack, leavesOf, memberOf, membersOf, rectsOf, type GroupsSnapshot, type PaneEdge, type StackIntent, type TabGroup } from '../../shared/tab-groups'
import { autoZoomed, cellEstimate, dragMinShare, edgePreview, edgeZone, equalizeSplits, paneSizeIn, splitFits, splitMemberById, tilingOf, type Size } from './pane-layout'
import { paneAtPoint } from './SplitArea'
import { splitTargets } from './tab-menu'
import { activeTabHandlers, HeldChordKeys, inGroupHandlers, paneCommandHandlers, refusalText, splitCapRefusal, TOO_SMALL_TO_SPLIT, type NewTabKind } from './pane-commands'
import { SplitArea, type PaneDrop } from './SplitArea'
import { lastSplitChoice, NewPaneMenu, rememberSplitChoice, type NewPaneChoice, type SplitMenu } from './NewPaneMenu'
import { tabLabel } from './tab-label'
import { DELIVER_ANYWAY_LABEL, deliverHeldText } from './tab-room'
import { RoomDialog } from '../rooms/RoomDialog'
import { TopStrip } from '../status/TopStrip'
import { useSessions } from '../status/use-sessions'
import { isSeeThrough } from '../theme/see-through'
import { UpdateNotice } from '../updates/UpdateNotice'
import { useLayout } from '../zones/use-layout'
import { useShellLayer } from '../zones/use-shell-layer'
import { Zones } from '../zones/Zones'
import { closeAnswer, closeGroupQuestion, groupCloseTargets, closeMayAsk, closeQuestion, unsavedQuestion, type CloseQuestion } from './close-confirm'
import { groupLabel, stepTarget, stripKeyOf, stripRuns } from './strip-groups'
import { UnlistedCloseAsks } from './close-ask-wait'
import { CloseTabApproval, CloseTabDialog } from './CloseTabDialog'
import { CccOfferDialog } from './CccOfferDialog'
import { ClaudeOfferDialog } from './ClaudeOfferDialog'
import { PageTabDiscussDialog } from './PageTabDiscussDialog'
import { DiscussCooldown, discussMayOpen, groupDiscussPreselect } from './page-tab-discuss-model'
import { setPageTabDiscussHandler } from './PageTabArea'
import { TabBar } from './TabBar'
import { TabSwitcher } from './TabSwitcher'
import {
  heldModifiers,
  openSwitcher,
  released,
  SHOW_DELAY_MS,
  step,
  SWITCH_NEXT,
  SWITCH_PREV,
  switcherHint,
  touchRecent,
  type SwitcherState
} from './tab-switcher'
import { registerTerminalPane, terminalPaneOf } from './terminal-drop'
import { SessionRegistry, tabIo } from './terminal-session'
import { checkFrameFocus, pageFrames, setFrameFocusHandler } from './PageTabArea'
import { chordTarget, type ChordSource } from './frame-focus'
import { FocusGiveBack, type CloseCause } from './focus-give-back'
import { shellAllows } from './guest-shell'
import { DEFAULT_OWNER_NAME, GuestCloseNotices, type GuestCloseNotice } from './guest-close'
import { shareRefusedText } from '../guests/tab-access-model'

/**
 * `tabs.list` is the desktop's re-attach point after a page load and resets PTY flow control in
 * main (or resyncs every terminal with a snapshot while web access is on), so it must run once per
 * page load and never to refresh the list (with xterm saturated that would resume a paused PTY).
 * The promise is kept at module level so a React StrictMode remount in dev reuses the one answer
 * instead of asking twice.
 *
 * The web shell asks on every mount: main answers a remote view with the plain list and touches no
 * terminal (router.ts `tabs.list`; the view's terminals come as term.* frames once it selects a
 * tab), and a reconnect remounts the shell, which must not be drawn from the first socket's list.
 */
let attached: Promise<TabInfo[]> | undefined
function attachTabs(): Promise<TabInfo[]> {
  if (isWebShell()) return window.cockpit.invoke('tabs.list')
  attached ??= window.cockpit.invoke('tabs.list')
  return attached
}

/** KeyboardEvent.key of the modifiers: not "held keys" the switcher swallows after it ends. */
const MODIFIER_KEYS = new Set(['Control', 'Alt', 'Shift', 'Meta'])

/**
 * macOS project windows draw their own title bar (main hides the native one there:
 * main/windows/window-chrome.ts keys off the same platform); the web shell draws no window chrome
 * at all (shell-kind.ts). Read at render, not at module load: the web entry marks the shell after
 * its imports (this module among them) have run. Neither changes for the page's life.
 */

/**
 * A plugin close waiting for the outcome (`sessions.closeAsk`). `declined`: this view could not ask
 * (another dialog, a screen or an overlay over it, or its close failed), which main counts only once
 * every view of the window declined (close-asks.ts): a person's Cancel is not a decline.
 */
/** `discard`: the person was asked (the close dialog) and chose Close. */
type CloseDone = (closed: boolean, declined?: boolean, discard?: boolean) => void

/** The dialog went: answer the plugin close waiting on it (`confirmDone`), if one is, once. */
function settleClose(confirmDone: { current: CloseDone | null }, closed: boolean, declined = false, discard = false): void {
  const done = confirmDone.current
  confirmDone.current = null
  done?.(closed, declined, discard)
}

/** The project window's terminal tabs: tab bar plus one mounted terminal per tab. */
export function TabsPane(props: { project?: ProjectSummary; fullScreen?: boolean }): React.JSX.Element {
  const [chrome] = useState(currentShellChrome)
  const inPageTitleBar = chrome.titleBar
  // This view's access (shell-kind.ts, a UI hint only: main refuses by the view it bound). Read once per
  // mount: a guest's role switch reconnects the web shell, which mounts this again (attachTabs).
  const [access] = useState(viewAccessHint)
  const allows = shellAllows(access)
  // macOS hides the traffic lights in full screen; main tells the page when that changes (the
  // initial value comes with window.info, for a window restored in full screen). Both are the
  // desktop window's, so the web shell ignores them (its `window.state` never fires anyway).
  const [fullScreen, setFullScreen] = useState(chrome.fullScreen && props.fullScreen === true)
  useEffect(() => {
    if (!chrome.fullScreen) return undefined
    return window.cockpit.on('window.state', (s) => setFullScreen(s.fullScreen))
  }, [chrome])
  const [state, dispatch] = useReducer(tabsReducer, initialTabsState)
  // The two strips of the one order (design-terminal-panel.md §2): the main tab area shows no docked
  // tab (its strip, count, `tab.select.N`, the switcher, the split area), the Terminal panel only those.
  const mainTabs = useMemo(() => mainTabsOf({ tabs: state.tabs }), [state.tabs])
  const panelTabs = useMemo(() => panelTabsOf({ tabs: state.tabs }), [state.tabs])
  // Which area has this view's keys (§13.3, D10): set by a focusin in the panel body or the main area,
  // by the toggle and New Terminal; popups, the palette, dialogs and a window blur leave it; the
  // body's unmount resets it to the main area. While 'panel', Close Tab, the tab switch chords and
  // New Shell act on the panel (its handlers below), and a give-back returns the keyboard there.
  const [keysOwner, setKeysOwnerState] = useState<KeysOwner>('main')
  const keysOwnerRef = useRef<KeysOwner>('main')
  const setKeysOwner = useCallback((owner: KeysOwner): void => {
    keysOwnerRef.current = owner
    setKeysOwnerState(owner)
  }, [])
  // The same (stable) setter for the person's main-area selections (pickTab, addPicked, the pane focus
  // chord), through a ref: pickTab runs in effects' callbacks (endSwitcher), where a direct setState is
  // flagged though it never runs synchronously there.
  const takeMainKeys = useRef(() => setKeysOwner('main'))
  // The panel's body is mounted (the panel is on this screen): told by the body itself.
  const [panelShown, setPanelShownState] = useState(false)
  const panelShownRef = useRef(false)
  // The latest ask to give the panel the keyboard (terminal-panel-context.ts).
  const [panelFocus] = useState(() => new PanelFocusAsks())
  const [focusSeq, setFocusSeq] = useState(0)
  const askPanelFocus = useCallback((tabId: string | null): void => {
    panelFocus.ask(tabId)
    setFocusSeq((n) => n + 1)
  }, [panelFocus])
  // This view's own `tabs.dock` calls on the way: their `tabs.docked` event is the person's own move.
  const ownDocks = useRef(new Set<string>())
  // The split view (SplitArea): the terminal area's size and about one cell of the terminal font,
  // for D5's automatic zoom and minimums; what this view shows of its selection.
  const [area, setArea] = useState<Size>({ width: 0, height: 0 })
  const { terminalFont } = usePrefs()
  const cell = useMemo(() => cellEstimate(terminalFont), [terminalFont])
  // A see-through window's tab terminals let its glass through; overlays keep their own registry,
  // opaque (OverlayStack).
  const [sessions] = useState(() => new SessionRegistry(tabIo, { seeThrough: isSeeThrough() }))
  // The 20x5 minimum (a split, a divider's stop) and D5's automatic zoom count the cells the pty will
  // really get (qa run 1 Q4): xterm's measured cell when a terminal has one at the set font, else the
  // estimate. One cell for all of them (D26 N1): with the estimate here and the measured cell at the
  // stop, a pane dragged to the stop read as under 20x5 and auto-zoomed on release.
  const cellNow = useCallback((): Size => sessions.cellSize() ?? cell, [sessions, cell])
  // Read when the view is worked out (a snapshot, a selection, the area or the font changing), so a
  // drag's release judges the new sizes with the same cell its stop used.
  const autoZoom = useCallback((g: TabGroup): boolean => autoZoomed(g.root, area, cellNow()), [area, cellNow])
  // Main places a plugin's `beside` by this view's own zoom rule (tab-groups.ts panesFit): it gets the area and cell
  // autoZoom runs with, only when they changed. Sent on the leading edge, then at most once per 16 ms: a
  // trailing debounce kept the old area through a window drag, and a placement then (1600 to 1000 px) was judged on a
  // screen that no longer existed. Each send reads cellNow() afresh.
  const geometry = useRef<{ area: Size; sent: string; frame: number }>({ area, sent: '', frame: 0 })
  const reportGeometry = useCallback((): void => {
    const g = geometry.current
    const send = (): void => {
      const a = g.area
      if (!(a.width > 0) || !(a.height > 0)) return
      // Guest views are left out of `groups.area` (D-14: a small guest screen never vetoes the owner's split).
      if (access !== 'owner') return
      const payload = { area: { width: a.width, height: a.height }, cell: cellNow() }
      const key = JSON.stringify(payload)
      if (key === g.sent) return
      g.sent = key
      window.cockpit.invoke('groups.area', payload).catch(() => {})
    }
    if (g.frame !== 0) return // a send is due shortly already, and reads the values then
    send()
    // A timer, not requestAnimationFrame: a hidden window or browser tab suspends animation frames, and a pending frame
    // then blocked every later report (the font events and the 1 s sample) until the page was shown again.
    g.frame = window.setTimeout(() => {
      g.frame = 0
      send()
    }, 16)
  }, [cellNow, access])
  useEffect(() => {
    geometry.current.area = area
    reportGeometry()
  }, [area, reportGeometry])
  // The cell can change without the area or the font settings changing: xterm re-measures once a web font loads, and
  // cellNow() then reads its measured cell rather than the estimate. Nothing announces the re-measure, so the fonts'
  // events and a cheap 1 s sample (a string compare; it sends only on a change) catch it; main never keeps a stale cell.
  useEffect(() => {
    const g = geometry.current
    const fonts = document.fonts as FontFaceSet | undefined
    fonts?.addEventListener('loadingdone', reportGeometry)
    void fonts?.ready.then(reportGeometry)
    const timer = setInterval(reportGeometry, 1000)
    return () => {
      fonts?.removeEventListener('loadingdone', reportGeometry)
      clearInterval(timer)
      if (g.frame !== 0) clearTimeout(g.frame)
      g.frame = 0
    }
  }, [reportGeometry])
  const view = useMemo(() => paneView(state.groups, state.activeId, state.zoomed, autoZoom), [state.groups, state.activeId, state.zoomed, autoZoom])
  // The member each group's strip tab stands for in this view (a stack's shown member, a split's
  // focused or last focused pane): what the strip draws, and what its click and Cmd/Ctrl+1…9 select.
  const current = useMemo(() => {
    const held = new Set(mainTabs.map((t) => t.id))
    return currentMembers(state.groups, state.activeId, state.lastFocus, (id) => held.has(id))
  }, [state.groups, state.activeId, state.lastFocus, mainTabs])
  const viewRef = useRef<PaneView>(view)
  const autoZoomRef = useRef(autoZoom)
  // This view's own group edits on the way, by tab (selectionAfterSnapshot): a close or move out the
  // person made here ('leave'), or a placement of a tab they keep looking at ('stay'). Read when a
  // snapshot comes; an entry goes once its edit's reply is in (main sends the snapshot first).
  const intents = useRef(new Map<string, 'leave' | 'stay'>())
  // The window's zone layout, here rather than in Zones: the top bar draws the app's slot frames
  // (`appSlots`) that come with the same view.
  const layout = useLayout(props.project?.id)
  const [error, setError] = useState<string | null>(null)
  // The tab whose badge click last answered `draft`: the strip's error then carries "Deliver anyway" for it (shown only
  // while that error is the one on screen, so a later error never inherits the button).
  const [draftHeld, setDraftHeld] = useState<{ tabId: string; room: TabRoomRef } | null>(null)
  // The user entries of the [+] menu, read each time the menu opens (Settings may have changed them).
  const [menuCommands, setMenuCommands] = useState<TabCommandMenu | null>(null)
  // The plugin tab toggles (tab-toggles.ts): the owner's desktop page only. A browser view never asks (the channels are
  // REMOTE_CLASS `no`), nor does server mode's hidden page (main refuses there and sends no catalogue).
  const [toggleCatalog, setToggleCatalog] = useState<TabToggleCatalog | null>(null)
  useEffect(() => {
    if (isWebShell() || isHiddenPage()) return
    let live = true
    const off = window.cockpit.on('tabToggles.changed', (catalog) => setToggleCatalog(catalog))
    window.cockpit
      .invoke('tabToggles.list')
      .then((catalog) => {
        if (live) setToggleCatalog((now) => now ?? catalog)
      })
      .catch(() => {})
    return () => {
      live = false
      off()
    }
  }, [])
  // The plugin terminal buttons (terminal-buttons.ts), by the same rule: the owner's desktop page only.
  const [buttonCatalog, setButtonCatalog] = useState<TerminalButtonCatalog | null>(null)
  useEffect(() => {
    if (isWebShell() || isHiddenPage()) return
    let live = true
    const off = window.cockpit.on('terminalButtons.changed', (catalog) => setButtonCatalog(catalog))
    window.cockpit
      .invoke('terminalButtons.list')
      .then((catalog) => {
        if (live) setButtonCatalog((now) => now ?? catalog)
      })
      .catch(() => {})
    return () => {
      live = false
      off()
    }
  }, [])
  const { own } = useSessions()
  // Discuss with Claude's targets on an overlay's toolbar (OverlayStack).
  const discussTabs = useMemo(() => discussTabsOf(state.tabs, own), [state.tabs, own])
  const [paletteCommands, setPaletteCommands] = useState<CommandInfo[] | null>(null)
  // The settings screen (Cmd+,): a core overlay drawn by the renderer itself (SettingsOverlay).
  const [settingsOpen, setSettingsOpen] = useState(false)
  // Set by a panel's gear (design-next §5.3): the page and plugin the screen opens at; null: where it opens by default.
  const [settingsTarget, setSettingsTarget] = useState<SettingsTarget | null>(null)
  // Tabs main closed (`tabs.removed`). A restart reply that lands after it must not touch the
  // tab's terminal: sessions.get would create a new one for a tab that is gone.
  const removed = useRef(new Set<string>())
  // D-9: this guest's Close of a tab it did not open asked the owner (guest-close.ts). The notices
  // wait for main's answer (`tabs.guestCloseDone`, sent to the asking guest's own views only) or for the
  // tab to leave the strip, and say it was kept.
  const [closeNotices, setCloseNotices] = useState<readonly GuestCloseNotice[]>([])
  const guestCloses = useRef<GuestCloseNotices | null>(null)
  useEffect(() => {
    const notices = new GuestCloseNotices(setCloseNotices)
    guestCloses.current = notices
    const offDone = window.cockpit.on('tabs.guestCloseDone', ({ tabId, closed }) => notices.answered(tabId, closed))
    return () => {
      offDone()
      notices.dispose()
      if (guestCloses.current === notices) guestCloses.current = null
    }
  }, [])
  // The owner closed it (`tabs.removed`), or it left the strip any other way: its notice goes.
  useEffect(() => {
    guestCloses.current?.tabsChanged((id) => state.tabs.some((t) => t.id === id))
  }, [state.tabs])
  // Command handlers are registered once but must see the current tab state.
  const stateRef = useRef(state)
  useEffect(() => {
    stateRef.current = state
    viewRef.current = view
    autoZoomRef.current = autoZoom
  }, [state, view, autoZoom])
  /**
   * `ids` (what the main area shows) plus the Terminal panel's selected tab while the panel is on this
   * screen: the terminals this view shows, whose pending takes a selection elsewhere must not cancel
   * (SessionRegistry.activeChanged, §13.10).
   */
  const withPanelShown = useCallback((ids: readonly string[]): string[] => {
    const p = stateRef.current.panelActiveId
    return panelShownRef.current && p !== null && !ids.includes(p) ? [...ids, p] : [...ids]
  }, [])
  // The terminal entry of uploads (terminal-drop.ts, design-upload.md §4.3): the upload controller lives
  // outside React and asks this view, at the paste, whether its keys are off (D3's or a refused frame's:
  // no command, and no paste, acts on a pane then) and this view's terminal of the tab, for the paste main
  // writes (its act and its bracketed-paste mode), only while that tab is the one selected here (`terminalPaneOf`).
  useEffect(
    () => registerTerminalPane(terminalPaneOf(() => stateRef.current, (tabId) => sessions.pasteMode(tabId))),
    [sessions]
  )
  // "Close <tab>?" (close-confirm.ts): the question shown, null when no dialog is up.
  const [confirm, setConfirm] = useState<CloseQuestion | null>(null)
  // The start-up "Install the ccc command?" (main decides once per launch, ccc-offer.ts): the link's
  // view while the dialog is up, null otherwise.
  const [cccOffer, setCccOffer] = useState<CccCommandView | null>(null)
  // The start-up "Claude Code was not found" (main decides once per launch, claude-offer.ts): its view
  // while the dialog is up. Asked before the ccc offer, which waits for it (`claudeAsked`), so the two
  // never stack: without Claude Code the Claude tabs that `ccc` serves cannot start at all.
  const [claudeOffer, setClaudeOffer] = useState<ClaudeCodeView | null>(null)
  const [claudeAsked, setClaudeAsked] = useState(false)
  // Either start-up dialog is up: one modal state for the inert zones, the shell layer and the keys.
  const offering = cccOffer !== null || claudeOffer !== null
  // Read by the key handler and focusActive like confirmFor: modal, no command runs meanwhile.
  const offerShown = useRef(false)
  useEffect(() => {
    offerShown.current = offering
  }, [offering])
  // Ask Claude's question box over a page tab (design-editor.md §4): the tab it asks about, null when
  // no box is up. Modal like the ccc offer (the key handler and focusActive read the ref).
  // `preferred`: the Claude tab this view showed last when the box opened (it sends there by default).
  const [discussFor, setDiscussFor] = useState<{ tabId: string; preferred?: string } | null>(null)
  // The tab the box asks about; it closing (here or in another view) takes the box down with it.
  const discussTab = discussFor === null ? undefined : state.tabs.find((t) => t.id === discussFor.tabId)
  const discussOpen = discussTab !== undefined
  // A page beside Claude asks that Claude pane first (design-split-pages.md §8); a plain page tab keeps New session.
  const discussPreselect = discussFor === null ? undefined : groupDiscussPreselect(groupOf(state.groups, discussFor.tabId)?.root, discussTabs, discussFor.preferred)
  const discussShown = useRef(false)
  useEffect(() => {
    discussShown.current = discussOpen
  }, [discussOpen])
  // The room view (design-rooms.md §5, rooms/RoomDialog.tsx) from a member tab's "Room...": the room's id (from the
  // tab record main wrote), null when no dialog is up. Modal like the ccc offer (the key handler and focusActive read
  // the ref). It stays up by room id when the tab leaves the room meanwhile: the room is still the person's to look at.
  const [roomFor, setRoomFor] = useState<string | null>(null)
  const roomOpen = roomFor !== null
  const roomShown = useRef(false)
  useEffect(() => {
    roomShown.current = roomOpen
  }, [roomOpen])
  // Any of the page's own modal dialogs (beside the close question, which has its own ref): no command runs meanwhile.
  const modalShown = (): boolean => offerShown.current || discussShown.current || roomShown.current
  // The Claude tab this view showed last: the box sends there unless the person picks another.
  const lastClaude = useRef<string | undefined>(undefined)
  useEffect(() => {
    const active = state.tabs.find((t) => t.id === state.activeId)
    if (active?.kind === 'claude') lastClaude.current = active.id
  }, [state.activeId, state.tabs])
  useEffect(() => {
    // Claude Code on the host is the owner's (main also refuses a guest, and decides which view may be asked:
    // never a server's hidden page). Null or a refusal: nothing to ask, so the ccc offer may come.
    if (!shellAllows(access).ownerTools) return
    let cancelled = false
    window.cockpit.invoke('claude.offer').then(
      (view) => {
        if (cancelled) return
        if (view) setClaudeOffer(view)
        else setClaudeAsked(true)
      },
      () => { if (!cancelled) setClaudeAsked(true) }
    )
    return () => { cancelled = true }
  }, [access])
  useEffect(() => {
    // The ccc offer installs a command on the host: the owner's own. Only once the Claude Code question is over.
    // `claudeOffer !== null` too, so this page never asks while its own Claude Code dialog is up (main also
    // holds the ccc claim for that dialog's view app-wide, ClaudeOffer.cccMayAsk). `access` is fixed per mount;
    // a remount (or StrictMode's double effect in dev) asks again, and a claim spent by the dropped first call
    // is lost for the launch, as the ccc offer's is.
    if (!claudeAsked || claudeOffer !== null || !shellAllows(access).ownerTools) return
    let cancelled = false
    window.cockpit.invoke('ccc.offer').then(
      (view) => { if (!cancelled && view) setCccOffer(view) },
      () => undefined
    )
    return () => { cancelled = true }
  }, [access, claudeAsked, claudeOffer])
  // The window key handler is registered once; it reads the palette's state through this ref.
  const paletteOpen = useRef(false)
  // Whether an overlay covers the window (OverlayStack reports it); read by the key handler.
  const overlayOpen = useRef(false)
  // Likewise for the settings screen, which the key handler also treats as modal. Also set by
  // openSettings/closeSettings themselves, not only after the render: a focus frame queued just
  // before (the palette closing as it runs "Open Settings") reads it when the frame fires.
  const settingsShown = useRef(false)
  const settingsRoot = useRef<HTMLDivElement>(null)
  // The tab whose close dialog is up, else null: modal like the settings screen (the key handler
  // and focusActive read it), and set before the render for the same reason as settingsShown.
  const confirmFor = useRef<string | null>(null)
  // A plugin's ctx.sessions.close waiting on the dialog that is up (`sessions.closeAsk`): told
  // whether the tab closed once the dialog goes, however it goes. Null for the person's own close.
  const confirmDone = useRef<CloseDone | null>(null)
  // The plugin close ask (request id) the dialog that is up answers, with confirmDone; null for the
  // person's own close. `sessions.closeSettled` for it (another view answered first) takes it down.
  const confirmAsk = useRef<string | null>(null)
  // Who took the close dialog away: the person's answer gives the keyboard back to the pane; a
  // plugin's question settled in another view (or an overlay over it) took it away by itself, and the
  // keyboard stays where it is (focus-give-back.ts). Read and reset by the give-back effect.
  const confirmGoneBy = useRef<CloseCause>('person')
  // Plugin close asks this view has not answered yet and main has not settled (shared asks: every
  // view of the window is asked, the first answer wins). A repeat of one (the web bridge hands a
  // late subscriber the asks still pending) is ignored, and one settled meanwhile is not acted on.
  const liveAsks = useRef(new Set<string>())
  // Plugin close asks that came before this view's tab list (a view joining mid-ask), asked once it
  // is in; `runAsk` is the closeAsk listener's runner they are handed to.
  const asksBeforeList = useRef<Array<{ requestId: string; tabId: string }>>([])
  const runAsk = useRef<((requestId: string, tabId: string, mayWait: boolean) => void) | null>(null)
  // Live asks for a tab the strip does not show yet (a plugin's open then close: its `tabs.added`
  // is not committed yet), asked once it is (close-ask-wait.ts).
  const unlistedAsks = useRef<UnlistedCloseAsks | null>(null)
  // The window's own Claude statuses, for the dialog's "Claude is working" (read when it opens).
  const ownRef = useRef(own)
  // The Ctrl+Tab switcher (tab-switcher.ts): open while non-null, mirrored in a ref for the window
  // key handlers, which are registered once. `recent` is the tab ids by last activation, the
  // active one first; kept in a ref, it changes on every switch and nothing renders from it.
  const [switcher, setSwitcherState] = useState<SwitcherState | null>(null)
  const switcherRef = useRef<SwitcherState | null>(null)
  // Every give-back of the keyboard after a popup goes runs through this one rule (focus-give-back.ts):
  // only the person's close restores, and only while the keyboard stayed in the shell meanwhile.
  const giveBackRule = useRef<FocusGiveBack | null>(null)
  giveBackRule.current ??= new FocusGiveBack({
    later: (fn) => void requestAnimationFrame(fn),
    keyboardInFrame: () => document.activeElement instanceof HTMLIFrameElement
  })
  useEffect(() => {
    const onBlur = (): void => giveBackRule.current?.windowBlurred()
    window.addEventListener('blur', onBlur)
    return () => window.removeEventListener('blur', onBlur)
  }, [])
  const showTimer = useRef<number | undefined>(undefined)
  const recent = useRef<string[]>([])
  // Set while the window key handler runs a command: a switch chord typed here is held, so the
  // release picks. From anywhere else (the palette, a web panel's page) there is no hold to wait
  // for, and the switcher opens shown and waits for a click, Enter or Esc.
  const fromKey = useRef(false)
  // Non-modifier keys pressed while the switcher is open and not yet released (KeyboardEvent.code).
  // When the switcher ends they move to `swallow`, whose keydowns (auto-repeats of a held Enter,
  // Esc, or Tab after Ctrl went up first) are dropped until the key comes up: they would land in
  // the terminal that just got the focus, where a repeated Enter could answer a Claude prompt.
  const heldKeys = useRef(new Set<string>())
  const swallow = useRef(new Set<string>())
  // The keys of pane chords forwarded from a frame or a webview panel: their auto-repeats are swallowed.
  const heldChords = useRef(new HeldChordKeys())
  useEffect(() => {
    if (state.activeId) recent.current = touchRecent(recent.current, state.activeId)
  }, [state.activeId])

  useEffect(() => {
    // Subscribe before asking for the list so no output or exit falls between the two. Output of
    // a tab whose view is not mounted yet is parsed by its session all the same.
    const offData = window.cockpit.on('tabs.data', ({ tabId, data, reset, cols, rows, local }) => {
      // `cols`/`rows`: the pty's size at this point of the stream (a size item or a snapshot's);
      // `local`: this view sizes the pty, so it fits its pane itself (TerminalSession.write).
      const size = typeof cols === 'number' && typeof rows === 'number' ? { cols, rows } : undefined
      sessions.write(tabId, data, reset === true, size, local === true)
    })
    // Main asks this (desktop) page for a tab's screen to seed web access's copy of it; in order
    // with the output above, so the answer is as of exactly what main had sent (desktop only: a
    // browser is never asked, `tabs.screenAsk` is a `no` channel).
    const offScreenAsk = window.cockpit.on('tabs.screenAsk', ({ tabId, id, scrollback }) => {
      sessions.answerScreen(tabId, id, scrollback)
    })
    // Who typed last (TerminalView shows it when that was another view).
    const offTyped = window.cockpit.on('tabs.typed', ({ tabId, viewId, device }) => {
      dispatch({ type: 'typed', tabId, typedBy: viewId === null || device === null ? null : { viewId, device } })
    })
    const offExit = window.cockpit.on('tabs.exit', ({ tabId, code, signal, gen }) => {
      dispatch({ type: 'exited', tabId, exit: { code, signal }, gen })
    })
    // main closed a tab whose process exited cleanly (the `tabExit` setting): as the user's Close.
    const offRemoved = window.cockpit.on('tabs.removed', ({ tabId, gen }) => {
      removed.current.add(tabId)
      // Its process ended cleanly while its close dialog was up: nothing is left to ask about.
      if (confirmFor.current === tabId) {
        confirmFor.current = null
        setConfirm(null)
        // The tab is gone, which is what a plugin's close asked for.
        settleClose(confirmDone, true)
      }
      sessions.dispose(tabId)
      dispatch({ type: 'removed', tabId, gen })
    })
    // A plugin focused this window's tab (ctx.sessions.focus, e.g. the cockpit.sessions strip of
    // any window): main already focused the window; only the selection is ours.
    const offSelect = window.cockpit.on('tabs.select', ({ tabId }) => {
      if (ignoresMainSelect(stateRef.current.keysOff, viewRef.current.visible, tabId)) return
      dispatch({ type: 'selected', tabId })
    })
    // The pane the person just ended here (Ctrl+D) hands the keys to their last used pane of the
    // group: main decided from its own record of this view's keys; the reducer applies it only while
    // that close left the view keys off.
    const offExitFocus = window.cockpit.on('tabs.exitFocus', ({ tabId, closed }) => {
      dispatch({ type: 'exitFocus', tabId, closed })
      // Inside the Terminal panel (§13.4): main picked the panel's next tab from this view's own keys
      // there; the reducer selected it, and it gets the keyboard once it is the panel's selection.
      if (isDocked(stateRef.current.tabs.find((t) => t.id === tabId)) && panelShownRef.current) {
        setKeysOwner('panel')
        askPanelFocus(tabId)
      }
    })
    // A tab moved between the main area and the Terminal panel (main's `tabs.dock`, any view's). This
    // view's own move is marked so (ownDocks); its reply does the rest (the panel opening, the keys).
    const offDocked = window.cockpit.on('tabs.docked', ({ tabId, dock }) => {
      dispatch({ type: 'docked', tabId, dock, own: ownDocks.current.has(tabId) })
    })
    // A tab main started on its own (a plugin's ctx.sessions.open). One that arrives before the
    // list answered may or may not be in it (main takes the list after it awaits the restore):
    // 'loaded' merges by id and generation, so it is neither duplicated nor dropped.
    const offAdded = window.cockpit.on('tabs.added', (tab) => {
      // A guest page never holds a docked tab (§13.17, fail closed: main never sends one to a guest).
      if (access !== 'owner' && isDocked(tab)) return
      dispatch({ type: 'announced', tab })
    })
    // Another view of the window moved a tab: main's clamped index (the reducer clamps again
    // against this strip, which may not hold a tab main just started).
    const offMoved = window.cockpit.on('tabs.moved', ({ tabId, toIndex }) => {
      dispatch({ type: 'moved', tabId, toIndex })
    })
    // The project's split groups (main/tabs/tab-groups.ts is their one writer): every change from any
    // view, a plugin or a closing tab comes as a whole snapshot; the reducer drops an older seq.
    const applyGroups = (snapshot: GroupsSnapshot): void => {
      dispatch({ type: 'groups', snapshot, intent: Object.fromEntries(intents.current) })
    }
    const offGroups = window.cockpit.on('groups.changed', applyGroups)
    attachTabs()
      .then((tabs) => {
        dispatch({ type: 'loaded', tabs: access === 'owner' ? tabs : tabs.filter((t) => !isDocked(t)) })
        // The web shell opened with `?tab=` (a session chip of another project, server mode's
        // `project.goto`): that tab, once the list holds it. Batched with 'loaded', so the first
        // selection reported and the load take are already that tab's; an id not in the list
        // changes nothing (the reducer ignores it).
        const wanted = takeLoadTab()
        if (wanted !== undefined) dispatch({ type: 'selected', tabId: wanted })
        // After the list: main restores the groups before it answers it (restore remaps the ids).
        return window.cockpit.invoke('groups.get').then(applyGroups, (err: unknown) => {
          console.warn('reading the split groups failed', err)
        })
      })
      .catch((err: unknown) => setError(ipcErrorMessage(err)))
    return () => {
      offData()
      offScreenAsk()
      offTyped()
      offExit()
      offRemoved()
      offSelect()
      offExitFocus()
      offAdded()
      offMoved()
      offGroups()
      offDocked()
      sessions.disposeAll()
    }
  }, [sessions, access, setKeysOwner, askPanelFocus])

  // main keeps the selection for plugins (SessionInfo.active: "the tab the person is looking
  // at"); every way it changes (a click, a key, a close, main's tabs.select, the first list) ends
  // in activeId, so this one effect reports them all. A failure is only logged: the selection here
  // is unaffected, and a plugin then sees the previous tab as active until the next change.
  useEffect(() => {
    // D18: while a change elsewhere left this view with no focused pane, it reports nothing; the
    // person's click, strip click or chord turns the keys on, and the selection is reported then.
    if (state.activeId === null || state.keysOff) return
    // Browser shell, first load only (armLoadTake): the active terminal takes the size once, as a
    // click would; a tab without a terminal yet is skipped, never taken later for another tab.
    if (takeLoadTake()) sessions.takeOnLoad(state.activeId)
    // A take waiting on another tab (a selection whose terminal had not attached) is dropped, so
    // a programmatic change after it (a close, main's tabs.select) never takes for that tab. The
    // panes the selection shows keep theirs (a split group selected takes for every pane, D2).
    // The Terminal panel's shown tab keeps its take too (§13.10: the view shows both areas).
    sessions.activeChanged(withPanelShown(viewRef.current.visible.includes(state.activeId) ? viewRef.current.visible : [state.activeId]))
    window.cockpit.invoke('tabs.selected', { tabId: state.activeId }).catch((err: unknown) => {
      console.warn('reporting the selected tab failed', err)
    })
  }, [state.activeId, state.keysOff, sessions, withPanelShown])

  // Whether this view is on screen (a minimized window, a background browser tab): main lets only
  // a visible view size a tab's pty (main/tabs/terminal-sizes.ts). Told on mount (a page loading
  // hidden) and on every change.
  useEffect(() => {
    const report = (): void => {
      window.cockpit.invoke('tabs.visibility', { visible: document.visibilityState !== 'hidden' }).catch((err: unknown) => {
        console.warn('reporting the visibility failed', err)
      })
    }
    report()
    document.addEventListener('visibilitychange', report)
    return () => document.removeEventListener('visibilitychange', report)
  }, [])

  const run = (action: Promise<unknown>): void => {
    setError(null)
    action.catch((err: unknown) => setError(ipcErrorMessage(err)))
  }

  /**
   * The person selected `tabId` in this view (a tab bar click, the switcher, a tab shortcut): its
   * terminal takes the pty's size here, as a click in the pane would (TerminalSession.takeOnSelect;
   * nothing is sent while this view sizes it, web access off always). Every programmatic selection
   * (restore, main's tabs.select, a close) dispatches `selected` or `added` directly instead. A
   * Sessions panel click is one of those: it reaches this page as main's tabs.select, from a
   * plugin's ctx.sessions.focus, and nothing there tells a person's click from a plugin's call.
   */
  const pickTab = useCallback(
    (tabId: string): void => {
      // D2: selecting a group takes for every pane it will show (a pane its zoom hides takes nothing).
      const s = stateRef.current
      const tiling = tilingOf(s.groups, tabId)
      const z = tiling ? s.zoomed[tiling.key] : undefined
      const zoomed = { ...s.zoomed }
      if (tiling && z !== undefined && z !== tabId) delete zoomed[tiling.key]
      const shown = paneView(s.groups, tabId, zoomed, autoZoomRef.current).visible
      sessions.takeOnSelect(tabId, withPanelShown(shown))
      // The person's own main selection: the keys come to the main area even from the panel (R2-S1).
      takeMainKeys.current()
      dispatch({ type: 'selected', tabId })
    },
    [sessions, withPanelShown]
  )
  /** A tab this view's person made (the + menu, a new-tab command): added, selected and taken. */
  const addPicked = (tab: TabInfo): void => {
    sessions.takeOnSelect(tab.id, withPanelShown([tab.id]))
    takeMainKeys.current()
    dispatch({ type: 'added', tab })
  }

  const create = (kind: 'claude' | 'shell'): void => {
    // A read guest opens nothing (`tabs.create` is write-class): no refusal in the error line.
    if (!allows.write) return
    run(
      window.cockpit.invoke('tabs.create', { kind }).then((tab) => {
        // Never null for Claude or Shell (only a command entry opens as an overlay).
        if (tab) addPicked(tab)
      })
    )
  }

  // A user entry: by level and id only, main looks the command up in its own settings. null: the
  // entry opens as an overlay, which arrives through `overlays.updated` like any other. The owner's own
  // command lines: never a guest's (main refuses any kind but Claude and Shell from one).
  const createCommand = (level: TabCommandLevel, entryId: string): void => {
    if (!allows.ownerTools) return
    run(
      window.cockpit.invoke('tabs.create', { kind: 'command', level, entryId }).then((tab) => {
        if (tab) addPicked(tab)
      })
    )
  }

  const loadMenuCommands = (): void => {
    window.cockpit
      .invoke('tabs.commands')
      .then(setMenuCommands)
      .catch((err: unknown) => setError(ipcErrorMessage(err)))
  }

  // The close itself, with no question: what a confirmed or unguarded close ends in. `done` is a
  // plugin's close waiting for the outcome.
  // A plugin's close that fails is told so (declined: with several views of the window, another
  // view closing the tab first is the usual reason) and shows the error too, as the confirm path does.
  // `discard`: the person was asked and chose Close. Without it main leaves a page tab that some
  // view reported dirty open (`{ unsaved: true }`: this view's copy of the dirty lagged), and the
  // question is asked now.
  const close = (tabId: string, done?: CloseDone, discard = false): void => {
    // The person's own close (no plugin waiting on it): D3 moves the focus to the pane that took
    // its space, whichever comes first, main's snapshot or this reply.
    const own = done === undefined
    if (own) intents.current.set(tabId, 'leave')
    run(
      window.cockpit.invoke('tabs.close', discard ? { tabId, discard: true } : { tabId }).then(
        (res) => {
          if (res && res.asked === true) {
            // D-9: a write guest's Close of a tab it did not open asked the owner; nothing closed here.
            // The tab stays (its terminal keeps its output), the notice waits for the owner's answer.
            intents.current.delete(tabId)
            const tab = stateRef.current.tabs.find((t) => t.id === tabId)
            guestCloses.current?.asked(tabId, tab ? labelOf(tabId) : 'this tab', currentGuest()?.ownerName ?? DEFAULT_OWNER_NAME)
            done?.(false, true)
            return
          }
          if (res && res.unsaved === true) {
            // Not closed: no pane took its space, so the focus intent goes with the refusal.
            intents.current.delete(tabId)
            askUnsaved(tabId, done)
            return
          }
          const docked = isDocked(stateRef.current.tabs.find((t) => t.id === tabId))
          sessions.dispose(tabId)
          dispatch({ type: 'closed', tabId, own })
          intents.current.delete(tabId)
          // The person's own close of a panel tab with the panel's keys: the panel's next tab takes them
          // (as D3's own close in a group), the Shell button when it was the last one.
          if (own && docked && keysOwnerRef.current === 'panel' && panelShownRef.current) askPanelFocus(null)
          done?.(true)
        },
        (err: unknown) => {
          intents.current.delete(tabId)
          if (!done) throw err
          console.warn('a plugin close failed', err)
          done(false, true)
          setError(ipcErrorMessage(err))
        }
      )
    )
  }

  const restart = (tabId: string): void => {
    if (!allows.write) return
    run(
      window.cockpit.invoke('tabs.restart', { tabId }).then((tab) => {
        if (removed.current.has(tabId)) return
        // Main respawned the PTY (at the tab's last size); send ours again, applied if we size it.
        sessions.get(tabId).resetSize()
        dispatch({ type: 'restarted', tab })
      })
    )
  }

  const cancelQueued = (tabId: string, itemId: string): void => {
    if (allows.write) run(window.cockpit.invoke('sessions.cancelQueued', { tabId, itemId }))
  }

  // ---- Split view (design.md §1; SplitArea, pane-commands.ts) ----
  // Group edits are small intents main checks and applies; the result comes back to every view as
  // `groups.changed`, so nothing here changes the page's groups on a reply.
  /** A group edit's reply: a refusal is told to the person; an intent ends with its reply. */
  const groupEdit = useCallback((p: Promise<GroupsReply>, tabId?: string): Promise<GroupsReply> => {
    setError(null)
    const out = p.then(
      (r) => {
        if (!r.ok) setError(refusalText(r.reason))
        return r
      },
      (err: unknown) => {
        setError(ipcErrorMessage(err))
        return { ok: false as const, reason: 'unknown-tab' as const }
      }
    )
    if (tabId !== undefined) void out.finally(() => intents.current.delete(tabId))
    return out
  }, [])
  /**
   * This view's own edit that keeps showing a tab group's member (its Ungroup, a split beside it or
   * of it): main saw the member leave its group as it sees a leave made elsewhere and moved its
   * record of this view to the group's next member (a browser view's presence and size read it).
   * The page's selection did not change, so the selection effect sends nothing: tell main again.
   * `unchanged` is read before the edit's own selection: a changed one is reported by the effect.
   */
  const keptShown = useCallback((tabId: string): (() => void) => {
    const s = stateRef.current
    const unchanged = s.activeId === tabId && !s.keysOff && inStack(s.groups, tabId)
    return () => {
      if (!unchanged || stateRef.current.activeId !== tabId || stateRef.current.keysOff) return
      window.cockpit.invoke('tabs.selected', { tabId }).catch((err: unknown) => {
        console.warn('reporting the selected tab failed', err)
      })
    }
  }, [])
  /**
   * Put `tabId` at `edge` of `at`'s pane. `select`: then show it there, focused (a drag, the tab
   * menu's Show beside: the person moved that tab to look at it); else the focus stays on the anchor
   * (the palette's Show Tab Beside…, run from the pane the person works in).
   */
  const placeTab = useCallback(
    (tabId: string, at: string, edge: PaneEdge, select: boolean): void => {
      // Split groups are the owner's arrangement (`groups.*` writes are guest `no`).
      if (access !== 'owner') return
      intents.current.set(tabId, 'stay')
      const resend = keptShown(select ? tabId : at)
      void groupEdit(window.cockpit.invoke('groups.place', { tabId, at, edge }), tabId).then((r) => {
        if (!r.ok) return
        if (select) pickTab(tabId)
        resend()
      })
    },
    [groupEdit, pickTab, access, keptShown]
  )
  /** A member's label as the strip and the ▾ list show it (a Claude session's own title or name). */
  const memberTitle = (tabId: string): string => {
    const t = state.tabs.find((x) => x.id === tabId)
    return t ? tabLabel(t, own.get(tabId)?.title, own.get(tabId)?.name) : ''
  }
  /** A group's label as its strip tab shows it (the strip's own rule). */
  const groupLabelOf = (g: TabGroup): string => groupLabel(g, memberTitle)
  /** The strip's label of a tab, for the drop preview ("Right of npm dev"). */
  const labelOf = (tabId: string): string => {
    const t = state.tabs.find((x) => x.id === tabId)
    return t ? tabLabel(t, own.get(tabId)?.title, own.get(tabId)?.name) : 'this pane'
  }
  // Pane mode of a strip drag (TabBar): the edge zone under the pointer, previewed in the area.
  const [paneDrop, setPaneDrop] = useState<PaneDrop | null>(null)
  const paneDropRef = useRef<PaneDrop | null>(null)
  // `header`: a pane dragged by its header bar (SplitArea) rather than a strip tab: it rearranges the
  // panes shown with it, its own split or split member (headerDropAllowed).
  const dragToPane = (tabId: string, point: { x: number; y: number } | null, header = false): void => {
    let next: PaneDrop | null = null
    const s = stateRef.current
    if (point && allows.arrange && isPaneKind(s.tabs.find((t) => t.id === tabId)?.kind)) {
      const hit = paneAtPoint(document.querySelector<HTMLElement>('[data-split-area]'), point.x, point.y)
      const allowed = hit && (header ? headerDropAllowed(s.groups, tabId, hit.tabId) : paneDropAllowed(s.groups, tabId, hit.tabId))
      const edge = hit && allowed ? edgeZone(hit.rect, point) : null
      if (hit && edge) next = { at: hit.tabId, edge, label: labelOf(hit.tabId) }
    }
    paneDropRef.current = next
    setPaneDrop((d) => (d?.at === next?.at && d?.edge === next?.edge ? d : next))
  }
  const dropOnPane = (tabId: string, header = false): void => {
    const d = paneDropRef.current
    paneDropRef.current = null
    setPaneDrop(null)
    if (!d) return
    // A header's pane keeps the keys only if it had them (its press picks nothing: a drag of another pane
    // leaves the keys, or their absence, where they were); a strip tab dropped is the person's pick of it.
    const s = stateRef.current
    placeTab(tabId, d.at, d.edge, !header || (s.activeId === tabId && !s.keysOff))
  }
  /** A group's strip tab clicked with no current member here: its last focused member in this view, else its first. */
  const selectGroup = (groupId: string): void => {
    const g = state.groups.find((x) => x.id === groupId)
    if (!g) return
    const leaves = leavesOf(g.root)
    const last = state.lastFocus[groupId]
    const target = last !== undefined && leaves.includes(last) ? last : leaves.find((t) => state.tabs.some((x) => x.id === t))
    if (target) pickTab(target)
  }
  /** Ungroup, the person's own: the pane they are in stays selected, with its keys. */
  const ungroup = (groupId: string): Promise<GroupsReply> => {
    if (!allows.arrange) return Promise.resolve({ ok: false, reason: 'unknown-tab' })
    const active = stateRef.current.activeId
    if (active !== null) intents.current.set(active, 'stay')
    return groupEdit(window.cockpit.invoke('groups.dissolve', { groupId }), active ?? undefined)
  }
  /**
   * A split member's ▾ row: the pane last focused in it in this view (a page-only memory, kept by node
   * id), else its first; the same pane an own close onto that member lands on.
   */
  const memberPane = (memberId: string, groupId?: string): string | undefined => {
    const m = splitMemberById(state.groups, memberId)
    if (!m || (groupId !== undefined && m.group.id !== groupId)) return undefined
    const open = (id: string): boolean => state.tabs.some((t) => t.id === id)
    const first = leavesOf(m.member).find(open)
    return first === undefined ? undefined : rememberedPane(state.groups, state.lastFocus, first, open)
  }
  const selectMember = (groupId: string, memberId: string): void => {
    const pane = memberPane(memberId, groupId)
    if (pane !== undefined) pickTab(pane)
  }
  /**
   * Ungroup split (a split member's row, or the strip tab's while it shows that split): the whole split
   * leaves its tab group, a split of its own after the group's block. The person's own edit, whatever
   * this view shows: a pane of that split stays shown with its keys, as for a pane's Ungroup, and so
   * does another member (the group dissolving under it, when the split was its one other member).
   */
  const ungroupSplit = (groupId: string, memberId: string): void => {
    if (!allows.arrange) return
    const m = splitMemberById(stateRef.current.groups, memberId)
    if (!m || m.group.id !== groupId) return
    const active = stateRef.current.activeId ?? undefined
    if (active !== undefined) intents.current.set(active, 'stay')
    const resend = active !== undefined ? keptShown(active) : () => {}
    void groupEdit(window.cockpit.invoke('groups.remove', { member: memberId }), active).then((r) => {
      if (!r.ok || active === undefined) return
      pickTab(active)
      resend()
    })
  }
  /**
   * Equalize: every split in the group made even. A tab group's own row is never sized (main refuses
   * it: one member shows at a time), so for a tab group that is each split member's splits.
   */
  const equalizeGroup = (groupId: string, memberId?: string): void => {
    if (!allows.arrange) return
    const g = state.groups.find((x) => x.id === groupId)
    if (!g) return
    const roots = !isStack(g) ? [g.root] : membersOf(g).filter((m) => isSplitMember(m) && (memberId === undefined || m.id === memberId))
    for (const root of roots) {
      for (const { splitId, sizes } of equalizeSplits(root)) void groupEdit(window.cockpit.invoke('groups.resize', { groupId, splitId, sizes }))
    }
  }
  /**
   * A group's strip tab was dragged along the strip or moved by its menu: `block` moves the whole
   * group; `toIndex` counts the other tabs only. The strip changes when main's snapshot comes (its order is the one order).
   */
  const moveGroup = (groupId: string, toIndex: number): void => {
    if (!allows.arrange) return
    const g = state.groups.find((x) => x.id === groupId)
    const first = g ? state.tabs.find((t) => leavesOf(g.root).includes(t.id)) : undefined
    if (!g || !first) return
    // `toIndex` counts the main strip's other tabs; main counts the whole order (§13.6).
    const full = fullIndexOf(state.tabs.map((t) => t.id), mainTabs.map((t) => t.id), leavesOf(g.root), toIndex)
    run(window.cockpit.invoke('tabs.reorder', { tabId: first.id, toIndex: full, block: true }))
  }
  /**
   * Group ▸ and Group split ▸ (the owner's): a tab or a whole split makes a new tab group with `with`, or joins the
   * group `into`. The acting view then shows `show`, the right-clicked tab, in its group, as the
   * person's own pick; other views keep what they showed (main moves nothing of theirs).
   */
  const stack = (intent: StackIntent, show: string): void => {
    if (!allows.arrange) return
    void groupEdit(window.cockpit.invoke('groups.stack', intent)).then((r) => {
      if (r.ok) pickTab(show)
    })
  }
  /** A tab group's split member as its ▾ row and the close dialog name it: its panes' titles. */
  const splitLabelOf = (tabId: string): { id: string; label: string } | undefined => {
    const ref = memberOf(state.groups, tabId)
    if (!ref || !isStack(ref.group) || !isSplitMember(ref.member)) return undefined
    return { id: ref.member.id, label: leavesOf(ref.member).map(memberTitle).join(' + ') }
  }
  /**
   * Close a whole group or split (its strip tab's ✕, Close all): always one question listing every
   * tab with its state, whatever the "ask before closing" setting says, since one click here ends up
   * to sixteen sessions. Only the tabs the question listed close (a tab that joins while it is up
   * stays). With `memberId`, only that split member of the tab group (its ▾ row's ✕): the split
   * question for its panes. Never a guest's: closing every member is the owner's arrangement action.
   */
  const closeGroup = (groupId: string, memberId?: string): void => {
    const g = state.groups.find((x) => x.id === groupId)
    if (!g || confirmFor.current !== null || !allows.arrange || settingsShown.current || overlayOpen.current) return
    const member = memberId === undefined ? undefined : splitMemberById(state.groups, memberId)
    if (memberId !== undefined && member?.group.id !== groupId) return
    const members = leavesOf(member?.member ?? g.root).flatMap((id) => state.tabs.find((t) => t.id === id) ?? [])
    // A stack is named by its label; a split only by the person's name ("Close the split and its 2 tabs?"),
    // and a split member has none (a split's name is dropped when it joins a group).
    const stack = isStack(g) && !member
    const label = stack ? groupLabelOf(g) : member ? '' : (g.name ?? '')
    const question = closeGroupQuestion(
      { id: groupId, kind: stack ? 'stack' : 'split', label },
      members,
      (id) => ownRef.current.get(id)?.status,
      (id) => pageFrames().isDirty(id),
      (t) => memberTitle(t.id),
      stack ? splitLabelOf : () => undefined
    )
    if (!question) return
    confirmFor.current = `group:${groupId}`
    confirmDone.current = null
    confirmAsk.current = null
    setConfirm(question)
  }
  /** A pane's rect in pixels in this view: from the layout, so a tab not on screen has one too. */
  const paneSize = useCallback(
    (tabId: string): { w: number; h: number } => paneSizeIn(stateRef.current.groups, tabId, area),
    [area]
  )
  /** Why a split of `tabId` on `edge` cannot be made here, or undefined (D5: the menu disables it with this). */
  const splitBlocked = useCallback(
    (tabId: string, edge: PaneEdge): string | undefined => {
      const cap = splitCapRefusal(stateRef.current.groups, tabId)
      if (cap) return refusalText(cap)
      if (area.width === 0) return undefined
      return splitFits(paneSize(tabId), edge, cellNow()) ? undefined : TOO_SMALL_TO_SPLIT
    },
    [area, cellNow, paneSize]
  )
  // Split right / down: the New tab menu at the new pane's place (D13), with a preview of it.
  const [splitMenu, setSplitMenu] = useState<SplitMenu | null>(null)
  const openSplit = useCallback(
    (anchor: string, edge: 'right' | 'down'): void => {
      if (access !== 'owner') return
      const blocked = splitBlocked(anchor, edge)
      if (blocked) {
        setError(blocked)
        return
      }
      if (stateRef.current.activeId !== anchor) pickTab(anchor)
      loadMenuCommands()
      // The menu sits in the middle of where the new pane will be.
      const host = document.querySelector<HTMLElement>('[data-split-area]')?.getBoundingClientRect()
      const tiling = tilingOf(stateRef.current.groups, anchor)
      const r = (tiling && rectsOf(tiling.root).panes.find((p) => p.tab === anchor)) || { x: 0, y: 0, w: 1, h: 1 }
      const pre = edgePreview(r, edge)
      const x = (host?.left ?? 0) + (pre.x + pre.w / 2) * (host?.width ?? 0) - 90
      const y = (host?.top ?? 0) + (pre.y + pre.h / 2) * (host?.height ?? 0) - 60
      setSplitMenu({ anchor, edge, x: Math.max(8, x), y: Math.max(8, y) })
    },
    [splitBlocked, pickTab, access]
  )
  const createInPane = (menu: SplitMenu, choice: NewPaneChoice): void => {
    rememberSplitChoice(props.project?.id, choice)
    setSplitMenu(null)
    // The cap again at the pick: a tab may have joined the group while the menu was open, and main
    // would leave the new tab plain outside it.
    const cap = splitCapRefusal(stateRef.current.groups, menu.anchor)
    if (cap) {
      setError(refusalText(cap))
      return
    }
    const beside = { tabId: menu.anchor, edge: menu.edge }
    const req = choice.kind === 'command' ? { kind: 'command' as const, level: choice.level, entryId: choice.entryId, beside } : { kind: choice.kind, beside }
    run(
      window.cockpit.invoke('tabs.create', req).then((tab) => {
        // null: a command entry that opens as an overlay after all (main decides); nothing to place.
        if (tab) addPicked(tab)
      })
    )
  }
  // New tab in Group (design-split-pages.md §4): the tab opens beside the focused pane with no menu,
  // placed by main in the same step as the menu choice of Split Right / Down; plain with no `beside`.
  const createBeside = (what: NewTabKind, beside?: { tabId: string; edge: 'right' | 'down' }): void => {
    run(
      window.cockpit.invoke('tabs.create', beside ? { ...what, beside } : what).then((tab) => {
        // null: a command entry that opens as an overlay after all (main decides); nothing to place.
        if (tab) addPicked(tab)
      })
    )
  }
  // Show Tab Beside… (palette): pick a tab; it goes beside the focused pane.
  const [besidePick, setBesidePick] = useState<{ edge: 'right' | 'down' } | null>(null)
  const besideItems = useMemo((): CommandInfo[] => {
    if (!besidePick) return []
    // The tab menu's Split ▸ list from the focused pane (one rule for both).
    if (state.activeId === null) return []
    return splitTargets(state.activeId, mainTabs, state.groups).map((t) => ({ id: t.id, title: tabLabel(t, own.get(t.id)?.title, own.get(t.id)?.name), source: 'core' as const }))
  }, [besidePick, mainTabs, state.activeId, state.groups, own])

  // The strip's "+": main shows the project picker, or focuses the one already open.
  // The web shell has no host picker to show (`projects.showPicker` is `no`-class): its "+" goes to
  // the web picker, the list of the project windows open on the desktop (web/picker.tsx).
  const openProject = (): void => {
    // A guest has one project, the one it was invited to (D-32): no picker to go to.
    if (!allows.ownerTools) return
    if (isWebShell()) location.assign('/')
    else run(window.cockpit.invoke('projects.showPicker'))
  }

  // A drag on the strip, or the tab menu's Move left / right. The local order changes only once
  // main accepted it, so the strip never shows an order main doesn't have.
  const reorder = (tabId: string, toIndex: number): void => {
    if (!allows.arrange) return
    // `toIndex` is a strip's (among its other tabs, TabBar's drag or the panel's): main's reorder
    // takes the full order, so it lands beside the same neighbour (§13.6).
    const s = stateRef.current
    const docked = isDocked(s.tabs.find((t) => t.id === tabId))
    const strip = (docked ? panelTabsOf(s) : mainTabsOf(s)).map((t) => t.id)
    const full = fullIndexOf(s.tabs.map((t) => t.id), strip, [tabId], toIndex)
    run(
      window.cockpit.invoke('tabs.reorder', { tabId, toIndex: full }).then(() => {
        dispatch({ type: 'moved', tabId, toIndex: full })
      })
    )
  }

  // The owner's "Share with <guest>" (design-guests §7): main answers false when nothing changed (the guest
  // left, the invite was used or expired meanwhile), which the strip says in one line; the menu's ticks come
  // from `guests.changed` either way.
  const share = (guestId: string, guestName: string, tabId: string, shared: boolean): void => {
    setError(null)
    window.cockpit.invoke('guests.shareTab', { guestId, tabId, shared }).then(
      (ok) => {
        if (!ok) setError(shareRefusedText(guestName, shared))
      },
      (err: unknown) => setError(ipcErrorMessage(err))
    )
  }

  // The tab menu's Rename. main checks the name; the new one reaches the strip with the next
  // sessions snapshot, so nothing changes here.
  const rename = (tabId: string, name: string | null): void => {
    if (allows.arrange) run(window.cockpit.invoke('tabs.rename', { tabId, name }))
  }

  // The person's flag (tab menu, Toggle Tab Flag command). main checks the patch and answers the flag as
  // it stored it (note cleaned, colour filled in), which is what the strip then shows.
  // The flag is the owner's alone (a guest sees its colour): no write from a guest view.
  const flag = (tabId: string, patch: FlagPatch | null): void => {
    if (!allows.arrange) return
    run(
      window.cockpit.invoke('tabs.flag', { tabId, flag: patch }).then((stored) => {
        dispatch({ type: 'flagged', tabId, flag: stored })
      })
    )
  }
  const toggleFlag = (tabId: string): void => {
    if (!allows.arrange) return
    run(
      window.cockpit.invoke('tabs.toggleFlag', { tabId }).then((stored) => {
        dispatch({ type: 'flagged', tabId, flag: stored })
      })
    )
  }

  // The person's room mark (tab menu): main stores it and tells every view (`tabs.added`), so nothing is applied here.
  // `room` is the membership the menu showed: main refuses the toggle when the tab is in another room by then.
  // Rooms (the mark, the held badge, the room view) stay the owner's (D-3).
  // The person's switch (main checks the catalogue again and refuses an unavailable one; the tab comes back as
  // `tabs.added`), and a marker click, which main hands to the plugin.
  const pluginToggle = (tabId: string, key: string, on: boolean, replies: boolean): void => {
    if (allows.ownerTools) run(window.cockpit.invoke('tabs.pluginToggle', { tabId, key, on, replies }))
  }
  // "Turn on in new tabs": the person's app-wide default (main checks the catalogue again; every window's menu gets the
  // new catalogue). The page never says which switches a new tab starts with: main applies the defaults itself.
  const pluginToggleDefault = (key: string, on: boolean, replies: boolean): void => {
    if (allows.ownerTools) run(window.cockpit.invoke('tabToggles.setDefault', { key, on, replies }))
  }
  const toggleMarker = (tabId: string, key: string): void => {
    if (allows.ownerTools) run(window.cockpit.invoke('tabToggles.click', { tabId, key }))
  }
  // A plugin terminal button: main checks the key against its own catalogue and the tab, then tells the plugin.
  const terminalButton = (tabId: string, key: string): void => {
    if (allows.ownerTools) run(window.cockpit.invoke('terminalButtons.click', { tabId, key }))
  }
  const roomMark = (tabId: string, room: TabRoomRef, mark: boolean): void => {
    if (allows.ownerTools) run(window.cockpit.invoke('tabs.roomMark', { tabId, room, mark }))
  }
  // The held badge: the pointer as the person's own act. A click that put nothing in says why (tab-room.ts), never
  // silence; the badge's count follows from the next sessions snapshot.
  // A `draft` answer offers "Deliver anyway": main cannot see the input box, so the person says whether to add the
  // pointer to what may be in it (overDraft, their own act; main still checks everything else again).
  // `room` is the badge's room (kept for "Deliver anyway" too): a tab that moved to another room answers `no-room`.
  const deliverHeld = (tabId: string, room: TabRoomRef, overDraft = false): void => {
    if (!allows.ownerTools) return
    run(
      window.cockpit.invoke('rooms.deliverHeld', overDraft ? { tabId, room, overDraft: true } : { tabId, room }).then((answer) => {
        if (answer.delivered) return
        setDraftHeld(answer.why === 'draft' ? { tabId, room } : null)
        setError(deliverHeldText(answer.why))
      })
    )
  }

  // The tab menu's "Room...": the room view for the tab's room (its id from the tab record), unless another modal is up.
  const openRoom = (tabId: string): void => {
    const room = stateRef.current.tabs.find((t) => t.id === tabId)?.room
    if (!room || !allows.ownerTools || confirmFor.current !== null || settingsShown.current || overlayOpen.current || modalShown()) return
    roomShown.current = true
    setRoomFor(room.id)
  }

  // The tab menu's Move left / right, within its own strip (the main area's or the panel's).
  const move = (tabId: string, delta: -1 | 1): void => {
    const s = stateRef.current
    if (isDocked(s.tabs.find((t) => t.id === tabId))) {
      const to = stepIndex(panelTabsOf(s).map((t) => t.id), tabId, delta)
      if (to !== undefined) reorder(tabId, to)
      return
    }
    // The main strip steps by strip tabs, as its menu does: a plain tab jumps a whole group, and a
    // member moves its group's block (a plain reorder of a member would take it out of its group).
    const to = stepTarget(stripRuns(mainTabsOf(s), s.groups), stripKeyOf(s.groups, tabId), delta)
    if (to === undefined) return
    const g = groupOf(s.groups, tabId)
    if (g) moveGroup(g.id, to)
    else reorder(tabId, to)
  }

  // main refused a close for unsaved changes this view did not know of yet: the page tab's question,
  // unless something else is up over the window (then dropped, as requestClose drops it).
  const askUnsaved = (tabId: string, done?: CloseDone): void => {
    const tab = stateRef.current.tabs.find((t) => t.id === tabId)
    if (!tab || confirmFor.current !== null || settingsShown.current || overlayOpen.current) {
      done?.(false, true)
      return
    }
    confirmFor.current = tabId
    confirmDone.current = done ?? null
    confirmAsk.current = null
    setConfirm(unsavedQuestion(tab))
  }

  // Every close the USER starts (×, the tab menu, Close Tab by key or palette, the exited banner)
  // comes here; main's own closes (a clean exit, a plugin) never do. A tab with nothing running
  // closes at once; for a running one the setting is read from main at each close (a change made in
  // another window applies too), and a failed read asks, the safe side.
  //
  // A plugin's ctx.sessions.close comes here too (`sessions.closeAsk`), so it can never close a
  // running tab the person would have been asked about: `done` hears whether the tab closed, false
  // for every way the request is dropped or cancelled.
  //
  // `askId`: the plugin close ask this answers (shared with the window's other views); dropped
  // without an answer once main settled it, since another view answered first. For an ask this view
  // never closes the tab: its Close is only the answer (`done(true)`), and main closes the tab once
  // that answer wins (close-asks.ts), so a Close racing another view's Cancel cannot kill the process.
  const requestClose = (tabId: string, done?: CloseDone, askId?: string): void => {
    // A read guest closes nothing (`tabs.close` is write-class): a waiting ask is declined, never answered.
    if (confirmFor.current !== null || !allows.write) {
      done?.(false, true)
      return
    }
    const finish = (): void => {
      if (askId === undefined) close(tabId, done)
      else done?.(true)
    }
    const tab = stateRef.current.tabs.find((t) => t.id === tabId)
    // An ask for a tab this view does not hold is declined, never answered Close: "not here" is not
    // "not running". It comes here only once waiting cannot help: replayed before the list (asked
    // after it, the tab is gone), or a live ask whose tab never reached the strip (close-ask-wait.ts).
    if (!tab && askId !== undefined) {
      done?.(false, true)
      return
    }
    // This view's own page said it is dirty (page-frames.ts): main's TabInfo.dirty for it may not be
    // back yet (typed, then closed at once), and a close that did not ask would drop the text.
    const dirtyHere = (id: string): boolean => pageFrames().isDirty(id)
    if (!tab || !closeMayAsk(tab, tab.kind === 'page' && dirtyHere(tabId))) {
      finish()
      return
    }
    // The setting is the owner's (`settings.confirmTabClose` is guest `no`): a guest is always asked
    // about a running tab, with no "Don't ask again" (CloseTabDialog `offerDontAsk`).
    ;(allows.ownerTools ? window.cockpit.invoke('settings.confirmTabClose') : Promise.resolve(true))
      .catch(() => true)
      .then((enabled) => {
        // Another view answered the ask during the round trip: nothing is left to do here.
        if (askId !== undefined && !liveAsks.current.has(askId)) return
        // What changed during the round trip: a screen or overlay opened over the window (the
        // request is dropped rather than asked under it), another dialog opened, the tab went or
        // its process ended (read again: an exited tab no longer asks).
        if (confirmFor.current !== null || settingsShown.current || overlayOpen.current) {
          done?.(false, true)
          return
        }
        const now = stateRef.current.tabs.find((t) => t.id === tabId)
        if (!now) {
          // Declined, not answered: with several views another one may be about to confirm.
          done?.(false, true)
          return
        }
        const question = closeQuestion(now, ownRef.current.get(tabId)?.status, enabled, now.kind === 'page' && dirtyHere(tabId))
        if (!question) {
          finish()
          return
        }
        // Set before the render, as settingsShown is: a focus frame queued just before (the palette
        // closing as it runs Close Tab) must find the dialog up and leave the terminal alone.
        confirmFor.current = tabId
        confirmDone.current = done ?? null
        confirmAsk.current = askId ?? null
        setConfirm(question)
      })
      .catch((err: unknown) => {
        done?.(false, true)
        setError(ipcErrorMessage(err))
      })
  }

  // Commands (Task 11). Main resolves the key table; the handlers below act through the same tab
  // IPC as the buttons, so the router's project scoping applies to keys and palette alike.
  // main closed a tab on this view's winning Close answer (close-asks.ts): drop it as `close` does.
  const dropClosed = (tabId: string): void => {
    sessions.dispose(tabId)
    dispatch({ type: 'closed', tabId })
  }
  const actions = useRef({ create, createCommand, createBeside, paneSize, splitBlocked, close: requestClose, closeNow: close, toggleFlag, dropClosed })
  useEffect(() => {
    ownRef.current = own
    actions.current = { create, createCommand, createBeside, paneSize, splitBlocked, close: requestClose, closeNow: close, toggleFlag, dropClosed }
    paletteOpen.current = paletteCommands !== null || besidePick !== null || splitMenu !== null
    settingsShown.current = settingsOpen
  })
  // A plugin's ctx.sessions.close (main's `sessions.closeAsk`): the person's own close path, the
  // dialog included, and main hears the outcome. A failed answer only logs: main's wait ends anyway.
  // Every view of the window is asked and the first answer wins (close-asks.ts); main's
  // `sessions.closeSettled` then takes this view's dialog down, unanswered, if it is still up.
  //
  // A view that joins or reconnects mid-ask gets the ask replayed before its `tabs.list` reply: the
  // ask waits for the list (`asksBeforeList`), so it is asked about the tab as it really is. A live
  // ask (`mayWait`) for a tab not in the strip yet waits for it instead (`unlistedAsks`): a plugin's
  // close right after its open must close the tab, as it did before the asks were shared.
  useEffect(() => {
    const live = liveAsks.current
    const waiting = asksBeforeList.current
    const unlisted = new UnlistedCloseAsks((requestId, tabId) => run(requestId, tabId, false))
    unlistedAsks.current = unlisted
    const run = (requestId: string, tabId: string, mayWait: boolean): void => {
      // Settled while it waited for the list or the tab.
      if (!live.has(requestId)) return
      if (mayWait && !stateRef.current.tabs.some((t) => t.id === tabId)) {
        unlisted.park(requestId, tabId)
        return
      }
      actions.current.close(
        tabId,
        (closed, declined, discard) => {
          // Settled meanwhile (another view answered): main would ignore this answer anyway.
          if (!live.delete(requestId)) return
          // Without `discard` (no dialog was shown here) main still refuses a page tab it holds unsaved.
          const answer = declined === true ? { requestId, closed, declined: true } : discard === true ? { requestId, closed, discard: true } : { requestId, closed }
          window.cockpit.invoke('sessions.closeAnswer', answer).then(
            (accepted) => {
              // main closed the tab on this Close (it won the ask): drop it here too.
              if (closed && declined !== true && accepted) actions.current.dropClosed(tabId)
            },
            (err: unknown) => {
              console.warn('answering a plugin close failed', err)
            }
          )
        },
        requestId
      )
    }
    runAsk.current = run
    const offAsk = window.cockpit.on('sessions.closeAsk', ({ requestId, tabId }) => {
      if (live.has(requestId)) return
      live.add(requestId)
      if (stateRef.current.listed) run(requestId, tabId, true)
      else waiting.push({ requestId, tabId })
    })
    const offSettled = window.cockpit.on('sessions.closeSettled', ({ requestId }) => {
      live.delete(requestId)
      if (confirmAsk.current !== requestId || confirmDone.current === null) return
      confirmAsk.current = null
      confirmDone.current = null
      confirmFor.current = null
      confirmGoneBy.current = 'auto'
      setConfirm(null)
    })
    return () => {
      offAsk()
      offSettled()
      live.clear()
      waiting.length = 0
      unlisted.clear()
      unlistedAsks.current = null
      runAsk.current = null
    }
  }, [])
  // The tab list came: the asks that arrived before it are asked now, oldest first.
  useEffect(() => {
    if (!state.listed) return
    const waiting = asksBeforeList.current.splice(0)
    for (const { requestId, tabId } of waiting) runAsk.current?.(requestId, tabId, false)
  }, [state.listed])
  // A tab reached the strip: the live asks waiting for it are asked now (stateRef is current: its
  // effect runs first in the same commit).
  useEffect(() => {
    unlistedAsks.current?.tabsChanged((tabId) => state.tabs.some((t) => t.id === tabId))
  }, [state.tabs])
  /**
   * Give the keyboard back to what the user was in once a palette or overlay goes: the settings
   * screen while it is shown, else the active terminal. Decided when the frame fires, never when
   * it is queued: "Open Settings" in the palette closes the palette (queuing this) before it opens
   * the settings screen, and focusing the terminal then would send the user's next keys (y, Enter)
   * to a Claude session hidden under the screen, where they could answer a permission prompt.
   * Likewise a palette or overlay that opened in between keeps the focus: the frame queued as the
   * settings screen closed (Esc) would otherwise blur a palette opened right after, closing it.
   */
  const focusActive = useCallback((): void => {
    // The close dialog keeps the focus on its own buttons until it is answered.
    if (paletteOpen.current || overlayOpen.current || confirmFor.current !== null || modalShown()) return
    if (settingsShown.current) {
      settingsRoot.current?.focus()
      return
    }
    // The Terminal panel holds this view's keys (§13.3): they go back there, never to the main area.
    if (keysOwnerRef.current === 'panel' && panelShownRef.current) {
      // Not to a panel tab nobody picked (S3's keys-off, review R2-N1): the keyboard goes nowhere then.
      if (!stateRef.current.panelKeysOff) askPanelFocus(null)
      return
    }
    // D3: the keys are off until the person clicks a pane or uses a chord.
    if (stateRef.current.keysOff) return
    const id = stateRef.current.activeId
    if (!id) return
    // A page tab has no terminal (sessions.get would make one): its frame takes the focus.
    if (stateRef.current.tabs.find((t) => t.id === id)?.kind === 'page') pageFrames().focus(id)
    else sessions.get(id).focus()
  }, [sessions, askPanelFocus])
  // A pane focus chord's destination (pane-commands.ts `focusPane`): given the keyboard here, after the
  // commit, by the shell's own call. The chord's 'selected' alone is not enough (the external review's
  // CRITICAL, round 4): typed in a frame whose pick had not committed yet (frame to frame, a window that
  // got no `blur`, a chord close behind the click), the check's pick of the frame and the chord's pick
  // of the pane the state still called active are batched into one render that changes no `focused`
  // prop, so no focus effect runs and the keys stayed in the frame under an outline on Claude. Only
  // the pane focus handler asks (a chord the shell saw, main checked through the frame-to-tab record,
  // the palette, the web shell's forwarded chord with its known limit, page-frames.ts: one that moved
  // the selection already moved the keys); a page's `focus()` or hint never reaches it, and
  // focusActive keeps every modal and the keys-off rule. Each ask is a new object, run once; a selection that moved on before the commit (another
  // pick, a close) is no longer the destination and takes nothing.
  const [paneFocus, setPaneFocus] = useState<{ tabId: string } | null>(null)
  const paneFocusDone = useRef<{ tabId: string } | null>(null)
  useEffect(() => {
    if (paneFocus === null || paneFocusDone.current === paneFocus) return
    paneFocusDone.current = paneFocus
    const s = stateRef.current
    if (s.activeId === paneFocus.tabId && !s.keysOff) focusActive()
  }, [paneFocus, focusActive])
  /** A popup went: give the keyboard back (focusActive) only for the person's close (focus-give-back.ts). */
  const giveBack = useCallback((cause: CloseCause): void => giveBackRule.current?.closed(cause, focusActive), [focusActive])
  // ---- The Terminal panel (design-terminal-panel.md; the body is TerminalPanelBody.tsx) ----
  /** Show the panel on this screen: a hidden one comes back to its remembered zone, a closed one opens, its zone expands (§13.12). */
  const [revealAsk, setRevealAsk] = useState<{ panelKey: string } | null>(null)
  const openTerminalPanel = (): void => {
    layout.commit((l) => showPanel(l, TERMINAL_PANEL_KEY, 'bottom'))
    // Open already, in a side zone the window auto-hid: the layout does not change, so Zones is asked (S6).
    setRevealAsk({ panelKey: TERMINAL_PANEL_KEY })
  }
  /** Close it on this screen (D2: its placement's open state; the zone and the other panels stay). */
  const closeTerminalPanel = (): void =>
    layout.commit((l) => {
      const zone = zoneOf(l, TERMINAL_PANEL_KEY)
      return zone && l.zones[zone].panels.find((p) => p.panelKey === TERMINAL_PANEL_KEY)?.open === true ? togglePanel(l, TERMINAL_PANEL_KEY) : l
    })
  /** The person picked a panel tab (its strip, a switch chord): selected, taken as a click would, given the keys. */
  const panelPick = (tabId: string): void => {
    sessions.takeOnSelect(tabId, [...viewRef.current.visible, tabId])
    dispatch({ type: 'panelSelected', tabId })
    setKeysOwner('panel')
    askPanelFocus(tabId)
  }
  /** A new shell or command tab in the panel (its +, New Terminal, New Shell with the panel's keys). */
  const panelCreate = (what: { kind: 'shell' } | { kind: 'command'; level: TabCommandLevel; entryId: string }): void => {
    // Only the owner has a panel (D5); main refuses `dock` from a guest too.
    if (access !== 'owner') return
    run(
      window.cockpit.invoke('tabs.create', { ...what, dock: 'panel' }).then((tab) => {
        // null: a command entry that opens as an overlay (§1: it still does).
        if (!tab) return
        sessions.takeOnSelect(tab.id, [...viewRef.current.visible, tab.id])
        dispatch({ type: 'added', tab })
        setKeysOwner('panel')
        askPanelFocus(tab.id)
      })
    )
  }
  /**
   * The person's move of a tab between the main area and the panel (§13.11, D11): into the panel it
   * opens the panel here, is selected there and takes the keys; out of it the main area selects it.
   */
  const dockTab = (tabId: string, dock: 'panel' | 'main'): void => {
    if (access !== 'owner') return
    ownDocks.current.add(tabId)
    // Out of its split group first (main removes it): this view's own move, so D3's own rule applies.
    if (dock === 'panel') intents.current.set(tabId, 'leave')
    run(
      window.cockpit
        .invoke('tabs.dock', { tabId, dock })
        .then(() => {
          dispatch({ type: 'docked', tabId, dock, own: true })
          if (dock === 'panel') {
            if (!panelShownRef.current) openTerminalPanel()
            sessions.takeOnSelect(tabId, [...viewRef.current.visible.filter((id) => id !== tabId), tabId])
            setKeysOwner('panel')
            askPanelFocus(tabId)
          } else {
            sessions.takeOnSelect(tabId, withPanelShown([tabId]))
            takeMainKeys.current()
            setPaneFocus({ tabId })
          }
        })
        .finally(() => {
          ownDocks.current.delete(tabId)
          intents.current.delete(tabId)
        })
    )
  }
  /**
   * `terminal.toggle` (§1, §13.3, §13.12): not on screen, it is shown (an empty panel gets a shell) and
   * takes the keys; on screen with the keys, it closes and the keys go back to the main area; on
   * screen without them, it takes them. The command gate already refused it under a modal.
   */
  const toggleTerminal = (): void => {
    if (access !== 'owner') return
    if (!panelShownRef.current) {
      openTerminalPanel()
      if (panelTabsOf(stateRef.current).length === 0) {
        panelCreate({ kind: 'shell' })
        return
      }
      // Showing it is the person's gesture: its tab takes the size here, as a click would.
      const p = stateRef.current.panelActiveId
      if (p !== null) sessions.takeOnSelect(p, [...viewRef.current.visible, p])
      setKeysOwner('panel')
      askPanelFocus(null)
      return
    }
    if (keysOwnerRef.current === 'panel') {
      closeTerminalPanel()
      setKeysOwner('main')
      giveBack('person')
      return
    }
    setKeysOwner('panel')
    askPanelFocus(null)
  }
  /** `terminal.new`: a new shell in the panel, shown and focused. */
  const newTerminal = (): void => {
    if (access !== 'owner') return
    if (!panelShownRef.current) openTerminalPanel()
    panelCreate({ kind: 'shell' })
  }
  const panelActions = useRef({ pick: panelPick, create: panelCreate, dock: dockTab, toggle: toggleTerminal, newTerminal })
  useEffect(() => {
    panelActions.current = { pick: panelPick, create: panelCreate, dock: dockTab, toggle: toggleTerminal, newTerminal }
  })
  /**
   * A press on a strip tab. On the page tab that is the focused pane already it changes no selection,
   * so PageTabArea's select effect does not run again, and the press itself focused the strip's
   * button: a focus within the shell, which ends the frame's own focus (PageFrames.shellFocused) and
   * marks the press's pointer position as followed by shell input. The person's next click into the
   * frame then had no evidence whenever the shell saw no pointer move near it (a touch tap, a pointer
   * that jumped in), and the frame was refused (frame-focus.ts): the keys typed there went to nothing.
   * The frame takes the keyboard here instead, the shell's own call for the person's press on that
   * tab, as SplitArea's press on the focused page pane does. A terminal tab is left as it was.
   */
  const selectFromStrip = useCallback(
    (tabId: string): void => {
      const s = stateRef.current
      const again = !s.keysOff && s.activeId === tabId && s.tabs.find((t) => t.id === tabId)?.kind === 'page'
      pickTab(tabId)
      if (again) giveBack('person')
    },
    [pickTab, giveBack]
  )
  // The split menu went unpicked (Escape, a click elsewhere, both the person's): the keyboard goes
  // back to the pane.
  const closeSplitMenu = (): void => {
    setSplitMenu(null)
    giveBack('person')
  }
  // The tab menu and its editors took the keyboard; give it back once they are gone. In a frame,
  // like every other give-back here: an item's action (Close's dialog) may raise a modal first. The
  // menus and editors close only on the person's click, Escape or Enter (TabBar), never on a blur.
  const refocusAfterMenu = useCallback((): void => {
    giveBack('person')
  }, [giveBack])
  const setSwitcher = useCallback((next: SwitcherState | null): void => {
    switcherRef.current = next
    setSwitcherState(next)
  }, [])
  /**
   * Close the switcher, selecting `pick` when given (a release, Enter, a click) or nothing (Esc, a
   * blur, a modal). `cause`: the person's close gives the keyboard back to the pane; one that came by
   * itself does not (the window's `blur`: a page tab's frame taking the keyboard with its `focus()` is
   * one, and the give-back put the keys into the Claude pane after the check had blurred the frame).
   */
  const endSwitcher = useCallback(
    (pick: string | undefined, cause: CloseCause): void => {
      window.clearTimeout(showTimer.current)
      if (!switcherRef.current) return
      swallow.current = new Set(heldKeys.current)
      heldKeys.current.clear()
      setSwitcher(null)
      if (pick) pickTab(pick)
      giveBack(pick ? 'person' : cause)
    },
    [giveBack, setSwitcher, pickTab]
  )
  /**
   * A switch chord: open the switcher one step from the current tab, or step it when it is open.
   * `sticky` for a chord typed into a web panel's page, whose release this page may never see.
   */
  const switchTabs = useCallback(
    (dir: 1 | -1, sticky: boolean): void => {
      const open = switcherRef.current
      if (open) {
        setSwitcher({ ...open, index: step(open.index, open.order.length, dir) })
        return
      }
      const s = stateRef.current
      const order = s.activeId ? touchRecent(recent.current, s.activeId) : recent.current
      const mods = heldModifiers(chordOf(dir === 1 ? SWITCH_NEXT : SWITCH_PREV))
      const next = openSwitcher(mainTabsOf(s), order.filter((id) => !isDocked(s.tabs.find((t) => t.id === id))), dir, mods, sticky)
      if (!next) return
      setSwitcher(next)
      if (!next.shown) {
        showTimer.current = window.setTimeout(() => {
          const cur = switcherRef.current
          if (cur && !cur.shown) setSwitcher({ ...cur, shown: true })
        }, SHOW_DELAY_MS)
      }
    },
    [setSwitcher]
  )
  // A modal that came up on its own while switching (a close question whose setting read was still
  // on the way, the ccc offer, the settings screen): the switcher goes, or its keys would answer
  // the modal's buttons and a release would switch tabs behind it.
  useEffect(() => {
    if (confirm !== null || offering || discussOpen || roomOpen || settingsOpen) endSwitcher(undefined, 'auto')
  }, [confirm, offering, discussOpen, roomOpen, settingsOpen, endSwitcher])
  // A tab closed or added while the switcher is open: keep the list to the tabs that exist, the
  // highlight on the same tab where it can be, and give up when nothing is left to switch to.
  useEffect(() => {
    const open = switcherRef.current
    if (!open) return
    const ids = new Set(mainTabs.map((t) => t.id))
    const order = open.order.filter((id) => ids.has(id))
    if (order.length === open.order.length) return
    if (order.length < 2) {
      endSwitcher(undefined, 'auto')
      return
    }
    const at = order.indexOf(open.order[open.index] ?? '')
    setSwitcher({ ...open, order, index: at >= 0 ? at : Math.min(open.index, order.length - 1) })
  }, [mainTabs, endSwitcher, setSwitcher])
  const closePalette = useCallback(
    (cause: CloseCause): void => {
      setPaletteCommands(null)
      // The palette took the focus; give it back to the terminal the user was in, when the person
      // closed it. Closed by its field's blur, the keyboard went somewhere else on purpose or by a
      // page's `focus()` (focus-give-back.ts): never back into the terminal.
      giveBack(cause)
    },
    [giveBack]
  )
  const openSettings = useCallback((): void => {
    // The settings screen is the owner's (every `settings.*` channel is guest `no`): no gear, no chord.
    if (!shellAllows(access).ownerTools) return
    settingsShown.current = true
    setPaletteCommands(null)
    setSettingsOpen(true)
  }, [access])
  const closeSettings = useCallback((): void => {
    settingsShown.current = false
    setSettingsOpen(false)
    setSettingsTarget(null)
    giveBack('person')
  }, [giveBack])
  // A panel's gear: Settings at that plugin. Nothing else can be on top (the zones are inert while
  // the screen shows), so a request while it is already open is ignored.
  useEffect(() => {
    const onOpen = (e: Event): void => {
      const target = targetOf(e)
      if (!target || settingsShown.current) return
      setSettingsTarget(target)
      openSettings()
    }
    window.addEventListener(OPEN_PLUGIN_SETTINGS_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_PLUGIN_SETTINGS_EVENT, onOpen)
  }, [openSettings])
  // The one toggle behind both the app.openSettings command and the top strip's gear.
  const toggleSettings = useCallback((): void => {
    if (settingsShown.current) closeSettings()
    else openSettings()
  }, [closeSettings, openSettings])
  // Whether an overlay covers the window, as state: what is under it is made inert (see the JSX).
  const [covered, setCovered] = useState(false)
  const overlaysChanged = useCallback((count: number): void => {
    overlayOpen.current = count > 0
    // An overlay (opened by the CLI or a plugin) covers everything, the palette included: close
    // it rather than leave it under the overlay, where it would still hold Esc and the focus.
    if (count > 0) setPaletteCommands(null)
    // And the tab switcher, which would otherwise pick a tab under the overlay on release.
    if (count > 0) endSwitcher(undefined, 'auto')
    // Likewise the close dialog: dismissed as a Cancel (the tab stays), never answered blind. For
    // a plugin's close it is a decline, not the person's Cancel (close-asks.ts).
    if (count > 0) {
      confirmFor.current = null
      confirmGoneBy.current = 'auto'
      setConfirm(null)
      settleClose(confirmDone, false, true)
    }
    setCovered(count > 0)
  }, [endSwitcher])
  /**
   * The answer to a group's close: every listed member still here closes, as the person's own closes.
   * The question offers no "Don't ask again" (a group close always asks), so the setting is never touched.
   */
  const answerGroupClose = (q: CloseQuestion, choice: 'close' | 'cancel'): void => {
    confirmFor.current = null
    setConfirm(null)
    if (choice !== 'close' || !q.group) return
    for (const { id, discard } of groupCloseTargets(q, (id) => stateRef.current.tabs.some((t) => t.id === id))) {
      actions.current.closeNow(id, undefined, discard)
    }
  }
  const answerClose = useCallback(
    (tabId: string, choice: 'close' | 'cancel', dontAskAgain: boolean): void => {
      // A guest's dialog offers no "Don't ask again": the setting is the owner's.
      const { close: doClose, stopAsking } = closeAnswer(choice, dontAskAgain && shellAllows(access).ownerTools)
      confirmFor.current = null
      setConfirm(null)
      if (stopAsking) {
        window.cockpit
          .invoke('settings.confirmTabCloseSet', { value: false })
          .catch((err: unknown) => setError(ipcErrorMessage(err)))
      }
      const ask = confirmAsk.current
      confirmAsk.current = null
      // A plugin's ask: Close is only this view's answer, main closes the tab if it wins (close-asks.ts).
      // `discard`: asked and answered Close, so main closes it even with unsaved changes (as below).
      if (doClose && ask !== null) settleClose(confirmDone, true, false, true)
      else if (doClose) {
        const done = confirmDone.current ?? undefined
        confirmDone.current = null
        // Asked and answered Close: main closes it even with unsaved changes (`discard`).
        actions.current.closeNow(tabId, done, true)
      } else settleClose(confirmDone, false)
    },
    [access]
  )
  // The close dialog went (answered, its tab gone, an overlay over it) and took the focus with it:
  // give it back from an effect, after the commit that lifted `inert` (as for overlays below).
  const wasConfirming = useRef(false)
  useEffect(() => {
    if (wasConfirming.current && confirm === null) giveBack(confirmGoneBy.current)
    confirmGoneBy.current = 'person'
    wasConfirming.current = confirm !== null
  }, [confirm, giveBack])
  // The room view went (closed by the person): give the keyboard back the same way.
  const wasRoomOpen = useRef(false)
  useEffect(() => {
    if (wasRoomOpen.current && !roomOpen) giveBack('person')
    wasRoomOpen.current = roomOpen
  }, [roomOpen, giveBack])
  const wasDiscussing = useRef(false)
  useEffect(() => {
    if (wasDiscussing.current && !discussOpen) giveBack('person')
    wasDiscussing.current = discussOpen
  }, [discussOpen, giveBack])
  // The shown page tab's page asked for Ask Claude (page-frames.ts takes it only from the frame on
  // screen with the keyboard). Not over another modal, only for the tab this view shows now, and not
  // right after the person cancelled that tab's box (a page asking on every focus would reopen it as
  // the frame gets the keyboard back, and its backdrop would lock the window).
  const discussCooldown = useRef(new DiscussCooldown())
  useEffect(
    () =>
      setPageTabDiscussHandler((tabId) => {
        const modalUp =
          paletteOpen.current || overlayOpen.current || settingsShown.current || confirmFor.current !== null || modalShown()
        // `activeId: tabId`: PageTabArea asks only after checkFrameFocus found this tab's visible frame
        // holding the keyboard and picked its pane (the second of two files the person clicked into);
        // that selection reaches stateRef at the next effect, so the stale activeId (the first file)
        // must not refuse it. With the keys off the check blurs the frame and never asks.
        // Ask Claude runs on the owner's account: never a read guest's (D-22).
        if (!shellAllows(access).write) return
        if (!discussMayOpen(tabId, { modalUp, switcherUp: switcherRef.current !== null, activeId: tabId }, discussCooldown.current)) return
        discussShown.current = true
        setDiscussFor(lastClaude.current === undefined ? { tabId } : { tabId, preferred: lastClaude.current })
      }),
    [access]
  )
  // A frame took the keyboard (design-split-pages.md §4, checkFrameFocus): with the person's evidence
  // its pane is picked as their own act (the outline and `tabs.selected` follow, D18's keys on);
  // without, the frame is blurred and the keyboard goes to nothing, never "back to the focused pane"
  // (often a Claude terminal) nor to where the person typed last (frame-focus.ts), and the view goes
  // keys off (`refuse`): the outline and every command on the active tab stop until the person picks a
  // pane, so a Cmd+W typed next in the belief they are in the file closes nothing. `pick` is only ever
  // called with the tab of a frame holding the keyboard, a page tab, never a terminal. After a
  // refusal `activeId` is still given, so the person's next click into a frame with evidence picks it;
  // D3's keys off gives none (nothing is picked from a frame).
  useEffect(
    () =>
      setFrameFocusHandler({
        activeId: () => {
          const s = stateRef.current
          return s.keysOff && !s.focusRefused ? null : s.activeId
        },
        refused: () => stateRef.current.keysOff && stateRef.current.focusRefused,
        pick: (tabId) => {
          // A page tab's frame is in the main area: the keys are the main area's again.
          setKeysOwner('main')
          dispatch({ type: 'selected', tabId })
        },
        refuse: () => dispatch({ type: 'focusRefused' })
      }),
    [setKeysOwner]
  )
  const wasOffering = useRef(false)
  useEffect(() => {
    if (wasOffering.current && !offering) giveBack('person')
    wasOffering.current = offering
  }, [offering, giveBack])
  // The last overlay went and took the focused element with it (focus is on body, where Esc
  // reaches nothing): the keyboard goes back to the settings screen when it is under it (a cli
  // login runs over it), else to the tab the user was in. Queued from an effect, after the commit
  // that lifted `inert` from them: focus() on an inert element does nothing, and queued straight
  // from overlaysChanged the frame could fire before React re-rendered.
  const wasCovered = useRef(false)
  useEffect(() => {
    if (wasCovered.current && !covered) giveBack('person')
    wasCovered.current = covered
  }, [covered, giveBack])
  // Each of these is drawn by this page above the zones, where a webview panel's native view would
  // paint over it: the views hide while any is up (shell-layers.ts). An overlay main also hides
  // them for on its own (it knows the stack first); the palette and the dialogs only this page sees.
  useShellLayer(
    settingsOpen ||
      covered ||
      confirm !== null ||
      offering ||
      discussOpen ||
      roomOpen ||
      paletteCommands !== null ||
      besidePick !== null ||
      splitMenu !== null ||
      switcher?.shown === true
  )
  // Cmd+Shift+W closes the top core overlay, and with only the settings screen open that is the
  // screen. An overlay opened over it claims the chord on top of this; the handler stack in
  // keybindings.ts gives it back here when that overlay goes.
  useEffect(() => {
    if (!settingsOpen) return
    return registerHandlers({ 'overlay.closeTop': closeSettings })
  }, [settingsOpen, closeSettings])

  useEffect(() => {
    const off = registerHandlers({
      ...mainSelectHandlers({
        // One per strip tab: a group or split counts once and selects the member it stands for.
        mainTabIds: () => {
          const s = stateRef.current
          const main = mainTabsOf(s)
          const held = new Set(main.map((t) => t.id))
          return stripTargets(stripRuns(main, s.groups), currentMembers(s.groups, s.activeId, s.lastFocus, (id) => held.has(id)))
        },
        pick: pickTab,
        create: (kind) => actions.current.create(kind),
        takeMainKeys: () => takeMainKeys.current()
      }),
      [SWITCH_NEXT]: () => switchTabs(1, !fromKey.current),
      [SWITCH_PREV]: () => switchTabs(-1, !fromKey.current),
      // Close Tab and the flag chord, for the frame's tab when a frame's chord names one (D23 R1 keys off).
      ...activeTabHandlers({
        state: () => stateRef.current,
        close: (id) => actions.current.close(id),
        toggleFlag: (id) => actions.current.toggleFlag(id)
      }),
      'palette.open': () => {
        // Only what this view may run (command-gate.ts guestMayRun): a guest's palette lists no dead rows.
        setPaletteCommands((open) => (open ? null : runnableCommands().filter((c) => guestMayRun(c.id, access))))
      },
      'app.openSettings': toggleSettings,
      'app.openFolder': () => {
        window.cockpit.invoke('projects.openFolder').catch(() => {})
      }
    })
    const allowed = (id: string): boolean =>
      commandAllowed(id, {
        confirming: confirmFor.current !== null || modalShown(),
        paletteOpen: paletteOpen.current,
        overlayOpen: overlayOpen.current,
        settingsShown: settingsShown.current,
        access
      })
    // Capture phase on window: a bound chord is taken before the focused element (xterm's hidden
    // textarea included) sees it; an unbound key is not touched and goes to the terminal as usual.
    const onKey = (e: KeyboardEvent): void => {
      // While the switcher is open every key is its own: none may reach the terminal under it (an
      // Enter meant to pick a tab must not answer a Claude prompt), nor fire another command.
      // Likewise the auto-repeat of a pane chord's key forwarded from a frame (HeldChordKeys).
      if (swallow.current.has(e.code) || heldChords.current.swallows(e)) {
        e.preventDefault()
        e.stopPropagation()
        return
      }
      const open = switcherRef.current
      if (open) {
        e.preventDefault()
        e.stopPropagation()
        if (!MODIFIER_KEYS.has(e.key)) heldKeys.current.add(e.code)
        const id = commandForEvent(e)
        if (id === SWITCH_NEXT || id === SWITCH_PREV) switchTabs(id === SWITCH_NEXT ? 1 : -1, false)
        else if (e.key === 'Escape') endSwitcher(undefined, 'person')
        else if (e.key === 'Enter') endSwitcher(open.order[open.index], 'person')
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          setSwitcher({ ...open, index: step(open.index, open.order.length, e.key === 'ArrowDown' ? 1 : -1) })
        }
        return
      }
      if (e.isComposing || e.defaultPrevented) return
      const id = commandForEvent(e)
      if (!id) return
      // Esc belongs to the palette while it is open (its field closes it); taking it here for
      // "pop the top overlay" would leave the palette stuck open. Likewise the close dialog's.
      if ((paletteOpen.current || confirmFor.current !== null || modalShown()) && id === 'overlay.pop') return
      e.preventDefault()
      e.stopPropagation()
      // Holding Cmd+T must not open a tab per repeat. A held Ctrl+Tab steps through the tabs, as
      // in a browser.
      if (allowed(id) && (!e.repeat || id === SWITCH_NEXT || id === SWITCH_PREV)) {
        fromKey.current = true
        try {
          runCommand(id)
        } finally {
          fromKey.current = false
        }
        // The chord that opened the switcher is down too: its Tab may outlast the Ctrl.
        if (switcherRef.current) heldKeys.current.add(e.code)
        // A pane chord may have moved the keys to another terminal: the chord's key, held on
        // (an arrow auto-repeating after Ctrl and Alt came up), must not reach it.
        if (id.startsWith('pane.')) swallow.current.add(e.code)
      }
    }
    window.addEventListener('keydown', onKey, true)
    // Letting go of the chord's modifier picks the highlighted tab (a keyup reports the state
    // after the release). A switcher the user took to with the mouse waits for a click instead.
    const onKeyUp = (e: KeyboardEvent): void => {
      heldKeys.current.delete(e.code)
      swallow.current.delete(e.code)
      heldChords.current.released(e)
      const open = switcherRef.current
      if (open && !open.sticky && released(open.mods, e)) endSwitcher(open.order[open.index], 'person')
    }
    window.addEventListener('keyup', onKeyUp, true)
    // The window lost the keyboard mid-switch (Alt+Tab to another app): the release will never
    // come here, so nothing is picked.
    // Not the person's close: the keyboard went to another app or into a frame of this page (a page
    // tab's `focus()`), and stays there (focus-give-back.ts).
    const onBlur = (): void => {
      endSwitcher(undefined, 'auto')
      // No keyup reaches a window without the keyboard: nothing is held any more.
      swallow.current.clear()
      heldChords.current.clear()
    }
    window.addEventListener('blur', onBlur)
    // A chord typed into a webview panel's page or a page tab's frame, resolved by main (auto-repeats
    // never come). The shell reads which frame has the keyboard now (checkFrameFocus,
    // design-split-pages.md §4): one holding it with no evidence of the person is blurred and the
    // chord dropped. A page tab's chord names the tab main saw it typed in (page-tab-keys.ts
    // PageTabFrameTabs) and runs only while that tab's frame still holds the keyboard: dropped when
    // none does any more (the window `blur`'s check may have blurred it in between) or another frame
    // took it before the chord got here (Cmd+W typed in A must not close B). A webview panel's page
    // holds the keyboard outside the shell's document (`document.hasFocus()` false): no frame, the
    // active tab (frame-focus.ts chordTarget). A pane chord's key is held by its physical code
    // (HeldChordKeys): its auto-repeat goes nowhere.
    const offTrigger = window.cockpit.on('commands.trigger', (msg) => {
      // Not fromKey: a switch chord from a web panel's page opens the switcher sticky, since the
      // modifier may be up before the chord got here.
      const { id, chord, code } = msg
      if (typeof id !== 'string' || !allowed(id)) return
      const source: ChordSource =
        msg.from === 'webview' ? { from: 'webview' } : { from: 'page-tab', tab: typeof msg.tab === 'string' ? msg.tab : undefined }
      const target = chordTarget(checkFrameFocus(), source)
      if (!target) return
      runCommand(id, target)
      if (id.startsWith('pane.') && typeof chord === 'string') heldChords.current.hold(chord, code)
    })
    // The web shell's page tabs forward the app's chords themselves (page-frames.ts, PageTabArea.tsx:
    // already checked to come from the frame with the keyboard, which names its tab): the same gate,
    // and the same hold of a pane chord's key (by the code the page sent, and its name).
    const offForwarded = setForwardedRunner((id, ctx, chord, code) => {
      if (!allowed(id)) return
      runCommand(id, ctx)
      if (id.startsWith('pane.')) heldChords.current.hold(chord, code)
    })
    // Plugin commands run in this window's plugin host, through main; they come and go with the
    // plugins (registered after the host activates, gone when it stops): `commands.updated`. The
    // new-tab menu entries likewise come and go as Settings edits them; theirs open a tab here.
    // Both run through runCommand, so the modal checks above (overlay, settings screen, palette,
    // close dialog) hold for them as for every other chord.
    let offPlugin = (): void => {}
    // The first `commands.list` answer and a `commands.updated` event may arrive in either order:
    // once an update was applied the list answer is an older snapshot and must not replace it
    // (its key table and plugin handlers would be stale until the next change). Also set on
    // unmount, so a late answer registers no handlers nobody will remove.
    let updated = false
    const applyCommands = (view: CommandsView): void => {
      setCommands(view)
      offPlugin()
      offPlugin = registerHandlers({
        ...pluginCommandHandlers(view, (id) => {
          window.cockpit.invoke('commands.run', { id }).catch((err: unknown) => console.warn(`command ${id} failed`, err))
        }),
        ...tabCommandHandlers(view, (level, entryId) => actions.current.createCommand(level, entryId)),
        ...inGroupHandlers(view, {
          state: () => stateRef.current,
          paneSize: (tabId) => actions.current.paneSize(tabId),
          fits: (tabId, edge) => actions.current.splitBlocked(tabId, edge) === undefined,
          create: (what, beside) => actions.current.createBeside(what, beside),
          report: setError
        })
      })
    }
    const offUpdated = window.cockpit.on('commands.updated', (view) => {
      updated = true
      applyCommands(view)
    })
    window.cockpit
      .invoke('commands.list')
      .then((view) => {
        if (!updated) applyCommands(view)
      })
      .catch((err: unknown) => setError(ipcErrorMessage(err)))
    return () => {
      updated = true
      off()
      offTrigger()
      offForwarded()
      offUpdated()
      offPlugin()
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keyup', onKeyUp, true)
      window.removeEventListener('blur', onBlur)
      window.clearTimeout(showTimer.current)
    }
  }, [closeSettings, openSettings, toggleSettings, switchTabs, endSwitcher, setSwitcher, pickTab, access])

  // The Terminal panel's chords (design-terminal-panel.md §6, §13.3): registered for the page's life, by
  // this pane, never by the panel's body (closed, the body is gone, and with no handler the chord would
  // reach xterm, which types it: a NUL for Ctrl+`).
  useEffect(
    () =>
      registerHandlers({
        'terminal.toggle': () => panelActions.current.toggle(),
        'terminal.new': () => panelActions.current.newTerminal()
      }),
    []
  )
  // While the panel holds the keys (and is on screen) Close Tab, the tab switch chords and New Shell
  // act on the panel: overrides on the handler stack, so activeTabHandlers stays the main area's
  // (§6). Registered after the main handlers above and re-run whenever they are (the same deps), so
  // a re-registration of theirs never lands on top of these. Every other command is the main area's.
  useEffect(() => {
    if (keysOwner !== 'panel' || !panelShown) return undefined
    return registerHandlers(
      panelCommandHandlers({
        panel: () => ({ ids: panelTabsOf(stateRef.current).map((t) => t.id), activeId: stateRef.current.panelActiveId }),
        mainKeysOff: () => stateRef.current.keysOff,
        panelKeysOff: () => stateRef.current.panelKeysOff,
        close: (tabId) => actions.current.close(tabId),
        pick: (tabId) => panelActions.current.pick(tabId),
        newShell: () => panelActions.current.create({ kind: 'shell' })
      })
    )
  }, [keysOwner, panelShown, closeSettings, openSettings, toggleSettings, switchTabs, endSwitcher, setSwitcher, pickTab, access])
  // Who holds the keys (§13.3): a focus moving into the panel's body or into the main area (its strip,
  // a pane) decides; anything else (a menu, the palette, a dialog, nothing) leaves it as it is.
  useEffect(() => {
    const onFocusIn = (e: FocusEvent): void => {
      const owner = ownerOfFocus(e.target instanceof Element ? e.target : null)
      if (owner !== undefined) setKeysOwner(owner)
      // A focus in the panel is the person reaching it: its keys are on again (S3).
      if (owner === 'panel' && stateRef.current.panelKeysOff) dispatch({ type: 'panelKeysOn' })
    }
    document.addEventListener('focusin', onFocusIn, true)
    return () => document.removeEventListener('focusin', onFocusIn, true)
  }, [setKeysOwner])
  // A browser view streams the panel's tab only once main is told it shows it (§13.7): when the panel
  // is on screen and its selection changes, and on each show; never while it is hidden.
  useEffect(() => {
    if (!panelShown || state.panelActiveId === null || access !== 'owner') return
    window.cockpit.invoke('tabs.panelSelected', { tabId: state.panelActiveId }).catch((err: unknown) => {
      console.warn('reporting the panel selection failed', err)
    })
  }, [panelShown, state.panelActiveId, access])
  // What the panel's body reads (terminal-panel-context.ts). The functions are made once and reach the
  // current actions through refs, so the body's effects never run again for a new callback.
  const panelFns = useMemo(
    () => ({
      labelOf: (tab: TabInfo) => tabLabel(tab),
      select: (tabId: string) => panelActions.current.pick(tabId),
      createShell: () => panelActions.current.create({ kind: 'shell' }),
      createCommand: (level: TabCommandLevel, entryId: string) => panelActions.current.create({ kind: 'command', level, entryId }),
      loadCommands: () => panelExtras.current.loadCommands(),
      close: (tabId: string) => actions.current.close(tabId),
      restart: (tabId: string) => panelExtras.current.restart(tabId),
      moveToMain: (tabId: string) => panelActions.current.dock(tabId, 'main'),
      reorder: (tabId: string, toIndex: number) => panelExtras.current.reorder(tabId, toIndex),
      move: (tabId: string, delta: -1 | 1) => panelExtras.current.move(tabId, delta),
      shown: (on: boolean) => {
        panelShownRef.current = on
        setPanelShownState(on)
        // The body's unmount gives the keys back to the main area (§13.3), and an ask made for the
        // panel before it went is nobody's (S4).
        if (!on) {
          setKeysOwner('main')
          panelFocus.drop()
        }
      },
      menuClosed: () => panelExtras.current.giveBack()
    }),
    [setKeysOwner, panelFocus]
  )
  const panelExtras = useRef({ loadCommands: loadMenuCommands, restart, reorder, move, giveBack: () => giveBack('person') })
  useEffect(() => {
    panelExtras.current = { loadCommands: loadMenuCommands, restart, reorder, move, giveBack: () => giveBack('person') }
  })
  const panelApi = useMemo(
    (): TerminalPanelApi => ({
      ...panelFns,
      tabs: panelTabs,
      activeId: state.panelActiveId,
      sessions,
      commands: menuCommands,
      canWrite: access === 'owner',
      focusAsks: panelFocus,
      focusSeq
    }),
    [panelFns, panelTabs, state.panelActiveId, sessions, menuCommands, access, panelFocus, focusSeq]
  )

  // The split view's commands (D10). They read the state through refs, like the handlers above, and
  // act through the same group channels as the strip's menus.
  const paneActions = useRef({ openSplit, groupEdit, ungroup, keptShown, area, cellNow })
  useEffect(() => {
    paneActions.current = { openSplit, groupEdit, ungroup, keptShown, area, cellNow }
  })
  useEffect(
    () =>
      registerHandlers(
        paneCommandHandlers({
          state: () => stateRef.current,
          view: () => viewRef.current,
          dispatch,
          place: (intent) => paneActions.current.groupEdit(window.cockpit.invoke('groups.place', intent), intent.tabId),
          remove: (tabId) => paneActions.current.groupEdit(window.cockpit.invoke('groups.remove', { tabId }), tabId),
          dissolve: (groupId) => paneActions.current.ungroup(groupId),
          resize: (groupId, splitId, sizes) => paneActions.current.groupEdit(window.cockpit.invoke('groups.resize', { groupId, splitId, sizes })),
          intend: (tabId, intent) => intents.current.set(tabId, intent),
          keptShown: (tabId) => paneActions.current.keptShown(tabId),
          openSplit: (tabId, edge) => paneActions.current.openSplit(tabId, edge),
          openBeside: (tabId, edge) => {
            const s = stateRef.current
            // The focused tab is the anchor; the pick lists the other tabs (every kind is a pane).
            if (!s.tabs.some((t) => t.id === tabId)) return
            if (mainTabsOf(s).filter((t) => isPaneKind(t.kind)).length > 1) setBesidePick({ edge })
          },
          minShare: (axis) => {
            const { area: a, cellNow: c } = paneActions.current
            return dragMinShare(axis === 'row' ? a.width : a.height, axis, c())
          },
          report: setError,
          focusPane: (tabId) => {
            // A pane focus chord is the person's: the keys come to the main area (R2-S1).
            takeMainKeys.current()
            setPaneFocus({ tabId })
          }
        })
      ),
    []
  )

  return (
    // `in-page-title-bar`: full-window layers (overlays, the settings screen) start under the bar,
    // so they never sit beneath the traffic lights and the window can still be dragged by it.
    <div className={`tabs-pane${inPageTitleBar ? ' in-page-title-bar' : ''}`}>
      {/* Inert under the settings screen and under an overlay: aria-modal alone does not stop Tab
          / Shift+Tab from walking out of the screen or an html overlay into the tab strip and the
          xterm textarea, where typed keys (y, Enter) would reach a terminal the user cannot see
          and could answer a Claude permission prompt. Also under the close dialog, whose Enter
          and Esc must never land in the terminal behind it. The palette and the overlay stack stay
          outside; the settings screen itself goes inert under an overlay (a cli login runs over
          it), and OverlayStack makes every overlay but the top one inert. */}
      <TopStrip
        {...(props.project ? { project: props.project } : {})}
        titleBar={inPageTitleBar}
        fullScreen={fullScreen}
        slots={layout.appSlots}
        onOpenProject={openProject} onOpenSettings={toggleSettings} inert={settingsOpen || covered || confirm !== null || offering || discussOpen || roomOpen} />
      {chrome.updateNotice && <UpdateNotice inert={settingsOpen || covered || confirm !== null || offering || discussOpen || roomOpen} />}
      <TerminalPanelContext.Provider value={panelApi}>
      <Zones controller={layout} revealAsk={revealAsk} inert={settingsOpen || covered || confirm !== null || offering || discussOpen || roomOpen}>
        <TabBar
          tabs={mainTabs}
          // D18: with the keys off no pane is focused, and no tab shows as the selected one either.
          activeId={state.keysOff ? null : state.activeId}
          onSelect={selectFromStrip}
          onClose={requestClose}
          onShare={share}
          onCreate={create}
          onCreateCommand={createCommand}
          commands={menuCommands}
          // The [+] menu's entries are the owner's settings (`tabs.commands` is guest `no`): a guest's menu
          // has Claude and Shell only, with no read that would end in the error line.
          onMenuOpen={allows.ownerTools ? loadMenuCommands : () => {}}
          onRename={rename}
          onFlag={flag}
          onRoomMark={roomMark}
          onDeliverHeld={deliverHeld}
          toggles={toggleCatalog}
          onPluginToggle={pluginToggle}
          onPluginToggleDefault={pluginToggleDefault}
          onToggleMarker={toggleMarker}
          onOpenRoom={openRoom}
          onMenuClosed={refocusAfterMenu}
          onReorder={reorder}
          sessions={own}
          onCancelQueued={cancelQueued}
          groups={state.groups}
          zoom={view.group ? { groupId: view.group.id, ...(view.zoomTab !== undefined ? { zoomTab: view.zoomTab } : {}), auto: view.auto } : undefined}
          current={current}
          onSelectGroup={selectGroup}
          onRenameGroup={(groupId, name) => {
            if (allows.arrange) void groupEdit(window.cockpit.invoke('groups.rename', { groupId, name }))
          }}
          onEqualizeGroup={(groupId) => equalizeGroup(groupId)}
          onEqualizeMember={equalizeGroup}
          onSelectMember={selectMember}
          rememberedPane={(memberId) => memberPane(memberId)}
          onCloseMember={closeGroup}
          onUngroupSplit={ungroupSplit}
          onUngroup={ungroup}
          onCloseGroup={closeGroup}
          onMoveGroup={moveGroup}
          onPaneDrag={dragToPane}
          onPaneDrop={dropOnPane}
          splitBlocked={splitBlocked}
          onSplit={openSplit}
          onShowBeside={(tabId, at, edge) => placeTab(tabId, at, edge, true)}
          // Ungroup (a member's menu, the ▾ list): the tab becomes plain right after its old group or split
          // and stays (or becomes) this view's selection with its keys: the person picked it.
          onStack={stack}
          onMoveOut={(tabId) => {
            if (!allows.arrange) return
            intents.current.set(tabId, 'stay')
            const resend = keptShown(tabId)
            void groupEdit(window.cockpit.invoke('groups.remove', { tabId }), tabId).then((r) => {
              if (!r.ok) return
              pickTab(tabId)
              resend()
            })
          }}
          {...(access === 'owner' ? { onDock: (tabId: string) => dockTab(tabId, 'panel') } : {})}
        />
        {closeNotices.map((n) => (
          <p key={n.tabId} role="status" className="guest-close-notice" data-kind={n.kind} data-testid="guest-close-notice">
            {n.text}
            <button type="button" className="guest-close-dismiss" aria-label="Dismiss" onClick={() => guestCloses.current?.drop(n.tabId)}>
              ×
            </button>
          </p>
        ))}
        {error && (
          <p role="alert" className="tabs-error">
            {error}
            {draftHeld !== null && error === deliverHeldText('draft') && (
              <button type="button" className="tabs-error-action" onClick={() => deliverHeld(draftHeld.tabId, draftHeld.room, true)}>
                {DELIVER_ANYWAY_LABEL}
              </button>
            )}
          </p>
        )}
        <SplitArea
          tabs={mainTabs}
          activeId={state.activeId}
          view={view}
          keysOff={state.keysOff}
          keysInPanel={keysOwner === 'panel' && panelShown}
          sessions={sessions}
          details={own}
          cell={cellNow}
          onArea={setArea}
          onPanePress={(tabId) => dispatch({ type: 'selected', tabId })}
          onResize={(groupId, splitId, sizes) =>
            groupEdit(window.cockpit.invoke('groups.resize', { groupId, splitId, sizes })).then((r) => r.ok)
          }
          onRestart={restart}
          onClose={requestClose}
          drop={splitMenu ? { at: splitMenu.anchor, edge: splitMenu.edge, label: labelOf(splitMenu.anchor) } : paneDrop}
          // SplitArea renders the page tabs' PageTabArea itself: it holds the tree and a live
          // divider drag's sizes, which place the frames (design-split-pages.md §2).
          listed={state.listed}
          inert={settingsOpen || covered || confirm !== null || offering || discussOpen || roomOpen}
          access={access}
          {...(allows.arrange
            ? { onHeaderDrag: (tabId: string, point: { x: number; y: number } | null) => dragToPane(tabId, point, true), onHeaderDrop: (tabId: string) => dropOnPane(tabId, true) }
            : {})}
          buttons={allows.ownerTools ? buttonCatalog : null}
          onButton={terminalButton}
        />
      </Zones>
      </TerminalPanelContext.Provider>
      {paletteCommands && (
        <CommandPalette
          commands={paletteCommands}
          mac={navigator.platform.toLowerCase().includes('mac')}
          // The palette's pick runs past `allowed` (the palette is still up): the role rule again here.
          onRun={(id) => {
            if (guestMayRun(id, access)) runCommand(id)
          }}
          onClose={closePalette}
        />
      )}
      {besidePick && (
        <CommandPalette
          commands={besideItems}
          mac={navigator.platform.toLowerCase().includes('mac')}
          label={besidePick.edge === 'right' ? 'Show tab beside, on the right' : 'Show tab beside, below'}
          placeholder="Type a tab name"
          onRun={(tabId) => {
            const at = stateRef.current.activeId
            if (at && !stateRef.current.keysOff) placeTab(tabId, at, besidePick.edge, false)
          }}
          onClose={(cause) => {
            setBesidePick(null)
            giveBack(cause)
          }}
        />
      )}
      {splitMenu && (
        <NewPaneMenu
          menu={splitMenu}
          commands={menuCommands}
          initial={lastSplitChoice(props.project?.id)}
          onPick={(choice) => createInPane(splitMenu, choice)}
          onClose={closeSplitMenu}
        />
      )}
      {switcher?.shown && (
        <TabSwitcher
          tabs={switcher.order.flatMap((id) => mainTabs.find((t) => t.id === id) ?? [])}
          index={switcher.index}
          sessions={own}
          hintOf={(tabId) => switcherHint(state.groups, tabId, groupLabelOf)}
          onPick={(tabId) => endSwitcher(tabId, 'person')}
          onHover={(index) => {
            const open = switcherRef.current
            // Reaching for a row with the mouse: a release of Ctrl no longer picks, the click does.
            if (open) setSwitcher({ ...open, index, sticky: true })
          }}
          onCancel={() => endSwitcher(undefined, 'person')}
        />
      )}
      {confirm && (confirm.unsaved || (confirm.group && confirm.group.unsaved.length > 0)) && isServerView() && (
        <CloseTabApproval
          key={confirm.tabId}
          question={confirm}
          onAnswer={(choice) => (confirm.group ? answerGroupClose(confirm, choice) : answerClose(confirm.tabId, choice, false))}
        />
      )}
      {confirm && !((confirm.unsaved || (confirm.group && confirm.group.unsaved.length > 0)) && isServerView()) && (
        <CloseTabDialog
          key={confirm.tabId}
          question={confirm}
          offerDontAsk={allows.ownerTools}
          onAnswer={(choice, dontAskAgain) =>
            confirm.group ? answerGroupClose(confirm, choice) : answerClose(confirm.tabId, choice, dontAskAgain)
          }
        />
      )}
      {roomFor !== null && <RoomDialog key={roomFor} roomId={roomFor} live={own} onClose={() => setRoomFor(null)} />}
      {cccOffer && <CccOfferDialog view={cccOffer} onDone={() => setCccOffer(null)} />}
      {claudeOffer && (
        <ClaudeOfferDialog
          view={claudeOffer}
          onDone={() => {
            setClaudeOffer(null)
            setClaudeAsked(true)
          }}
        />
      )}
      {discussFor !== null && discussTab && (
        <PageTabDiscussDialog
          key={discussFor.tabId}
          tab={discussTab}
          claudeTabs={discussTabs}
          {...(discussFor.preferred !== undefined ? { lastClaudeTabId: discussFor.preferred } : {})}
          {...(discussPreselect !== undefined ? { preselect: discussPreselect } : {})}
          onClose={(sent) => {
            if (!sent) discussCooldown.current.cancelled(discussFor.tabId)
            discussShown.current = false
            setDiscussFor(null)
          }}
        />
      )}
      {settingsOpen && <SettingsOverlay target={settingsTarget} rootRef={settingsRoot} onClose={closeSettings} inert={covered} />}
      <OverlayStack onChange={overlaysChanged} discussTabs={discussTabs} activeTabId={state.activeId} />
    </div>
  )
}
