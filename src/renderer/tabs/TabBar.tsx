import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { SessionDetail, TabCommandMenu, TabInfo, TabStatus } from '../../shared/ipc'
import type { TabCommandLevel } from '../../shared/types'
import { splitChord } from '../../shared/keys'
import type { TabRoomRef } from '../../shared/tab-room'
import { FLAG_COLOR_LABEL, FLAG_COLORS, MAX_FLAG_NOTE_CHARS, type FlagColor, type FlagPatch } from '../../shared/tab-flag'
import { chordKeys, chordOf } from '../commands/keybindings'
import { usePrefs } from '../prefs/prefs-store'
import { QueuedChip } from '../status/QueuedChip'
import { StatusDot } from '../status/StatusDot'
import { useShellLayer } from '../zones/use-shell-layer'
import { acquireDrag } from '../zones/shell-layers'
import { ChevronDownGlyph, CloseGlyph, CommandGlyph, FileGlyph, PageGlyph, PlusGlyph, ShellGlyph } from '../window-icons'
import { groupOf, isPaneKind, isStack, leavesOf, type PaneEdge, type StackIntent, type TabGroup } from '../../shared/tab-groups'
import { PANE_MODE_PX, splitMemberById } from './pane-layout'
import {
  entryFlag,
  groupLabel,
  orderIndexOf,
  stepTarget,
  stripKey,
  stripKeyOf,
  stripRuns,
  stripTabWords,
  type StripRun,
  type StripTabWords
} from './strip-groups'
import { commandTooltip, openedByGuestLine, pageTabMarks, tabLabel } from './tab-label'
import { DRAG_THRESHOLD, dropIndex, dropMarker } from './tab-drag'
import { allEntriesOrder, hiddenFlags, type OverflowState, overflowState, scrollToReveal, wheelScrollsSideways } from './tab-overflow'
import { nextAttention, sameIds, statusesOf } from './tab-flags'
import { heldBadge, roomMarker, roomMenuItems } from './tab-room'
import { markerWords, toggleMarkers, toggleMenuSections } from './tab-toggles'
import type { TabToggleCatalog, TabToggleIcon } from '../../shared/tab-toggles'
import { FlagSwatch } from './FlagSwatch'
import { currentGuest, viewAccessHint } from '../shell-kind'
import { PresenceAvatars } from '../guests/PresenceAvatars'
import { avatarsForTab, presenceLines, selfPersonId } from '../guests/presence-model'
import { guestNameOf, shareItems, tabControls } from '../guests/tab-access-model'
import { canWidenGuests, useGuests, usePresence, useProjectId } from '../guests/use-guests'
import { currentWord, isHeading, memberListHeader, memberRows, memberRowName, splitHeadingName } from './member-list'
import {
  besideBlocked,
  groupItems,
  groupTargets,
  splitGroupTargets,
  splitMemberItems,
  splitMemberOf,
  splitTargets,
  STACK_FULL_TEXT,
  tabMenuItems,
  type GroupItem,
  type TabMenuItemId
} from './tab-menu'

/** The submenus beside the tab menu: Split ▸, Group ▸ and Group split ▸. */
type SubKind = 'split' | 'group' | 'group-split'

/** A strip entry being dragged: where it started, how far it moved, where it would land (strip positions). */
interface TabDrag {
  /** The entry's strip key (strip-groups.ts stripKey). */
  key: string
  /** The plain tab dragged, or the member a group's tab stands for. */
  tabId: string
  pointerId: number
  /** The entry's index in the strip, and where it would land among the other entries. */
  from: number
  startX: number
  dx: number
  toIndex: number
  /** A group's or split's tab is dragged: the whole block moves. */
  groupId?: string
  /** Pane mode: the pointer is well below the strip, over the terminal area (design §1). */
  pane?: boolean
}

/** What the [+] menu lists after Claude and Shell: the user's entries, app-wide then project. */
const COMMAND_GROUPS: Array<{ level: TabCommandLevel; name: string }> = [
  { level: 'app', name: 'App commands' },
  { level: 'project', name: 'Project commands' }
]

const mac = (): boolean => navigator.platform.toLowerCase().includes('mac')

/** The width of the strip's edge fade (the mask in styles.css): a tab whose centre is under it counts as hidden. */
const FADE_PX = 22

/**
 * Arrow keys walk a menu's enabled entries, wrapping, Home and End jump to the ends (a menu's own
 * convention; Escape is the window's). Left and Right walk too, so the flag colour row, laid out
 * sideways, reads naturally.
 */
function walkMenu(e: React.KeyboardEvent<HTMLElement>, sideways: boolean): void {
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)')]
  const at = items.indexOf(document.activeElement as HTMLElement)
  const go = (i: number): void => {
    e.preventDefault()
    items[(i + items.length) % items.length]?.focus()
  }
  if (e.key === 'ArrowDown' || (sideways && e.key === 'ArrowRight')) go(at + 1)
  else if (e.key === 'ArrowUp' || (sideways && e.key === 'ArrowLeft')) go(at < 0 ? -1 : at - 1)
  else if (e.key === 'Home') go(0)
  else if (e.key === 'End') go(-1)
}

/** A canonical chord (`shift+meta+l`) as aria-keyshortcuts writes it (`Shift+Meta+L`); `+` is `Plus` there. */
function ariaShortcut(chord: string): string | undefined {
  const parts = splitChord(chord)
  if (!parts) return undefined
  const cap = (p: string): string => (p === '+' ? 'Plus' : p.charAt(0).toUpperCase() + p.slice(1))
  return [...parts.mods, parts.key].map(cap).join('+')
}

/**
 * A chord as keycaps, one per key (⇧ ⌘ T). Hidden from assistive tech, which reads the row's
 * aria-keyshortcuts instead. On macOS the caps carry exactly displayChord's text (it joins with
 * nothing there); elsewhere the `+` stays between them as text, so the row's text reads as before.
 */
function Keys(props: { chord: string }): React.JSX.Element {
  const isMac = mac()
  const keys = chordKeys(props.chord, isMac)
  return (
    <span className="keys" aria-hidden="true">
      {keys.map((k, i) => (
        <span key={i} className="key-part">
          {i > 0 && !isMac && <span className="key-sep">+</span>}
          <kbd>{k}</kbd>
        </span>
      ))}
    </span>
  )
}

/**
 * The [+] menu's left-hand mark: where the entry opens. Every row carries one (Claude and Shell are
 * tabs too) so labels line up and the overlay rows stand out by shape, not by an extra word.
 * Drawn with currentColor so it follows the theme; hidden from assistive tech, which gets
 * `aria-description` on overlay rows instead.
 */
function OpenIcon(props: { open: 'tab' | 'overlay' }): React.JSX.Element {
  return (
    <svg
      className="menu-icon"
      data-open={props.open}
      viewBox="0 0 16 16"
      width="14"
      height="14"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinejoin="round"
    >
      {props.open === 'tab' ? (
        // A window with a tab raised on its top-left edge.
        <path d="M1.5 5.5h13v8h-13zM1.5 5.5v-3h6v3" />
      ) : (
        // Two panes, the front one laid over the back one.
        <>
          <rect x="1.5" y="1.5" width="9" height="9" opacity="0.55" />
          <rect x="5.5" y="5.5" width="9" height="9" />
        </>
      )}
    </svg>
  )
}

function CoreEntry(props: { id: string; label: string; onClick: () => void }): React.JSX.Element {
  const key = chordOf(props.id)
  return (
    <button
      type="button"
      role="menuitem"
      className="menu-entry"
      onClick={props.onClick}
      aria-keyshortcuts={key ? ariaShortcut(key) : undefined}
    >
      <OpenIcon open="tab" />
      <span className="menu-label">{props.label}</span>
      {key && <Keys chord={key} />}
    </button>
  )
}

/**
 * The tab strip: select, close, a [+] menu (Claude / shell, then the user's command entries),
 * drag a tab left or right to reorder, and a context menu that does the same (move left / right)
 * for keyboard and assistive-tech users.
 *
 * Guests (design-guests §10, spec-review 24): what the strip offers follows this view's access as the
 * shell hints it (guests/tab-access-model.ts `tabControls`): a read guest gets no [+], no tab menu, no
 * drag, no close; a write guest gets [+] with Claude and Shell only and Close, nothing else. Hidden,
 * never greyed out; main refuses every such call to a guest whatever is drawn. Every view shows
 * presence on the tabs (avatars of the others looking at a tab, typing, who typed last); the owner's
 * tooltip names a tab a guest opened, and its tab menu has "Share with <guest>" for each
 * selected-tabs guest of the project (`guests.shareTab`).
 *
 * The drag uses pointer events, not HTML5 drag and drop: a native drag session goes through the
 * window system (on Wayland, the compositor), shows a ghost image we don't control and can start a
 * drop into other apps, while a tab only ever moves within its own strip.
 */
export function TabBar(props: {
  tabs: TabInfo[]
  activeId: string | null
  onSelect: (tabId: string) => void
  onClose: (tabId: string) => void
  /** The owner's "Share with <guest>" toggle (`guests.shareTab`); TabsPane shows main's refusal. */
  onShare: (guestId: string, guestName: string, tabId: string, shared: boolean) => void
  onCreate: (kind: 'claude' | 'shell') => void
  /** A user entry of the [+] menu, by level and id: main looks its command up. */
  onCreateCommand: (level: TabCommandLevel, entryId: string) => void
  /** The user entries, as last read; null until the menu was first opened. */
  commands: TabCommandMenu | null
  /** The [+] menu is opening: read the entries again (they change in Settings). */
  onMenuOpen: () => void
  /** Name a Claude tab, or `null` for Claude's own title (main checks the name). */
  onRename: (tabId: string, name: string | null) => void
  /** The person's flag: a colour, a note, both, or `null` to clear (main checks and stores it). */
  onFlag: (tabId: string, patch: FlagPatch | null) => void
  /**
   * The person's room mark on a member tab (tab-room.ts; main stores it, the tab comes back as `tabs.added`). `room`:
   * the membership the entry showed, so main refuses the toggle once the tab is in another room.
   */
  onRoomMark: (tabId: string, room: TabRoomRef, mark: boolean) => void
  /** The held badge's click: the room pointer as the person's own act, for the room the badge was drawn for. */
  onDeliverHeld: (tabId: string, room: TabRoomRef) => void
  /** "Room..." in a member tab's menu; absent: the entry is not shown. */
  onOpenRoom?: (tabId: string) => void
  /**
   * The window's plugin tab toggles (tab-toggles.ts), on the owner's desktop page only; null: none drawn (a browser view,
   * the hidden page, or before the first answer).
   */
  toggles: TabToggleCatalog | null
  /** The person flips a plugin switch in the tab menu (main stores it; the tab comes back as `tabs.added`). */
  onPluginToggle: (tabId: string, key: string, on: boolean, replies: boolean) => void
  /** The person ticks or unticks "Turn on in new tabs" for a switch (main stores it; the catalogue comes back). */
  onPluginToggleDefault: (key: string, on: boolean, replies: boolean) => void
  /** A click on a switch's marker: main hands it to the plugin. */
  onToggleMarker: (tabId: string, key: string) => void
  /**
   * The tab menu or one of its editors (rename, flag note) closed: they took the keyboard, so the
   * pane gives it back to the active terminal (TabsPane focusActive, which knows what is modal).
   */
  onMenuClosed: () => void
  /** A drag ended: put the tab at `toIndex` (its index after being taken out, as main's reorder). */
  onReorder: (tabId: string, toIndex: number) => void
  /** Status of the window's Claude tabs by tab id (shell tabs have none). */
  sessions: ReadonlyMap<string, SessionDetail>
  onCancelQueued: (tabId: string, itemId: string) => void
  /**
   * The project's groups (main's snapshot): a tab group (one member shown at a time) and a split each
   * take one strip tab, with a ▾ list of their members.
   */
  groups: readonly TabGroup[]
  /**
   * Group id → the member this view's strip tab stands for: a tab group's shown member; a split's
   * focused pane while it is the active tab, else its last focused one. A group missing here (a
   * snapshot and the pane's answer crossing) stands for its active member, else its first.
   */
  current: ReadonlyMap<string, string>
  /** The split this view shows and its zoom, for the split tab's ⤢ and its hidden panes. */
  zoom: { groupId: string; zoomTab?: string; auto: boolean } | undefined
  /** Show a group at this view's last focused member there (when `current` has no answer). */
  onSelectGroup: (groupId: string) => void
  onRenameGroup: (groupId: string, name: string | null) => void
  onEqualizeGroup: (groupId: string) => void
  /** Ungroup all: the group dissolves, every member a plain tab. */
  onUngroup: (groupId: string) => void
  /** Close all: every member, after one question. */
  onCloseGroup: (groupId: string) => void
  /** A group's tab was dragged, or moved by its menu: the block goes to `toIndex` among the other tabs. */
  onMoveGroup: (groupId: string, toIndex: number) => void
  /**
   * Group ▸ and Group split ▸ (the owner's): a tab or a whole split (`group`) makes a new tab group with a plain tab
   * (`with`), or joins a tab group (`into`). `show`: the right-clicked tab, which the acting view then shows. Offered to
   * the owner only (the view's controls), like every group item.
   */
  onStack: (intent: StackIntent, show: string) => void
  /** A split member's row › Ungroup split: the whole split leaves the tab group, as its own split. */
  onUngroupSplit: (groupId: string, memberId: string) => void
  /** A split member's row ✕ and Close split…: its panes close after the split question. */
  onCloseMember: (groupId: string, memberId: string) => void
  /** A split member's row picked: the tab group shows that split at its last focused pane, else its first. */
  onSelectMember: (groupId: string, memberId: string) => void
  /** A split member's row › Equalize: that split's panes get even shares. */
  onEqualizeMember: (groupId: string, memberId: string) => void
  /** A split member's last focused pane in this view (a row menu's Split ▸ places beside it). Undefined: its shown or first pane. */
  rememberedPane: (memberId: string) => string | undefined
  /** Pane mode of a drag: the pointer over the terminal area (null: left it, or cancelled). */
  onPaneDrag: (tabId: string, point: { x: number; y: number } | null) => void
  /** Released in pane mode: place the tab at the previewed edge, if any. */
  onPaneDrop: (tabId: string) => void
  /** Why a split of the tab cannot be made (D5: the entry is disabled with this reason), or undefined. */
  splitBlocked: (tabId: string, edge: PaneEdge) => string | undefined
  /** Split ▸ › New tab: a new tab at `edge` of `tabId`'s pane. */
  onSplit: (tabId: string, edge: 'right' | 'down') => void
  /** `tabId` goes at `edge` of `at`'s pane (Split ▸ › another tab: `tabId` is that tab, `at` the right-clicked one). */
  onShowBeside: (tabId: string, at: string, edge: 'right' | 'down') => void
  /** Ungroup: the member becomes a plain tab, right after its old group. */
  onMoveOut: (tabId: string) => void
  /** "Move to Terminal panel" on a shell or command tab (design-terminal-panel.md §1); absent: not offered (a guest's view). */
  onDock?: (tabId: string) => void
}): React.JSX.Element {
  const { tabs, activeId, groups, onPaneDrag } = props
  // Settings › Appearance › Tabs; pushed by main, so every window's strip follows a pick.
  const { tabCloseSide } = usePrefs()
  // Guests: the controls this view's access gets (a hint), presence for every view, and for the owner the
  // project's guests (the "Share with" entries). The hint is fixed for the page's life: a role switch
  // reconnects the guest's page with a fresh `ready` (design §10).
  const access = viewAccessHint()
  const controls = tabControls(access)
  const presence = usePresence()
  const selfId = selfPersonId(currentGuest()?.id)
  const guests = useGuests(access === 'owner')
  const projectId = useProjectId()
  const [createOpen, setCreateOpen] = useState(false)
  // The all-tabs list (shown only while tabs are hidden, see `overflow`).
  const [allOpen, setAllOpen] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  // The tab menu. `groupId`: opened on a group's strip tab, so the group's own items follow the
  // member's (the member has no strip tab of its own to right-click).
  // `fromRow`: opened on a ▾ row; the list stays open under it, and Escape or a click outside closes this menu alone.
  // `member`: opened on a split member's row (its menu, not a tab's: `tabId` is the row's first pane); `anchor`: the
  // pane its Split ▸ places beside (the member's last focused pane).
  const [menu, setMenu] = useState<{ tabId: string; x: number; y: number; groupId?: string; fromRow?: true; member?: string; anchor?: string } | null>(
    null
  )
  // The Rename entry swaps the context menu for a one-line editor at the same place.
  const [renaming, setRenaming] = useState<{ tabId: string; x: number; y: number; value: string } | null>(null)
  // "Edit note…" swaps it for a one-line note editor the same way.
  const [noting, setNoting] = useState<{ tabId: string; x: number; y: number; value: string } | null>(null)
  // Split ▸ or Group ▸: a submenu beside the tab menu, which stays open.
  // `flipAt`: no room on the right, so the submenu goes left of the menu, whose left edge this is; its own
  // width is known only once drawn (a layout effect places it then, before paint).
  const [sub, setSub] = useState<{ kind: SubKind; x: number; y: number; flipAt?: number } | null>(null)
  // A group's ▾ list (its members, then the group's items), anchored under its strip tab.
  // `active`: the view's active tab when the list opened; a row menu's action that selects a tab outside the group closes it.
  const [memberList, setMemberList] = useState<{ groupId: string; x: number; y: number; byKey: boolean; active: string | null } | null>(null)
  // Rename group… / Rename split…: a one-line editor.
  const [groupRenaming, setGroupRenaming] = useState<{ groupId: string; x: number; y: number; value: string } | null>(null)

  // The ▾ list is drawn while its group exists and the view's active tab is the one it opened with or one of the group's
  // (a row menu's action that selected another tab ends it). One that is not drawn holds nothing open; its stale state
  // goes at the next open or dismiss.
  const listShown =
    memberList !== null &&
    groups.some(
      (g) => g.id === memberList.groupId && (activeId === memberList.active || (activeId !== null && leavesOf(g.root).includes(activeId)))
    )
  // A list hidden is a list closed: kept, it would come back by itself when the selection returns to its group.
  if (memberList !== null && !listShown) setMemberList(null)
  // A row menu's state for the window's listeners, which are set up once per open spell.
  // When that menu closes (Escape, a click outside, an action), the keys go back to its row, else the list's current row,
  // while the list is still drawn (the menu took them when it opened).
  const rowMenu = useRef<string | null>(null)
  useEffect(() => {
    const back = rowMenu.current
    // The row it was opened on: a split member's by its node id (its first pane can change), a tab's by its id.
    rowMenu.current = menu?.fromRow ? (menu.member !== undefined ? `[data-member-split="${CSS.escape(menu.member)}"]` : `[data-member-row="${CSS.escape(menu.tabId)}"]`) : null
    // Rename and Edit note… close the menu to open their editor: the row taking the focus back would steal its keys.
    if (menu !== null || back === null || renaming !== null || noting !== null) return
    const list = listMenuRef.current
    ;(
      list?.querySelector<HTMLElement>(back) ?? list?.querySelector<HTMLElement>('[aria-current="true"]')
    )?.focus()
  }, [menu, renaming, noting])
  // Any click elsewhere or Escape closes whichever menu is open; over a ▾ row, only that row's menu.
  const anyOpen = createOpen || allOpen || menu !== null || renaming !== null || noting !== null || listShown || groupRenaming !== null
  // A webview panel's native view would paint over the menu (shell-layers.ts).
  useShellLayer(anyOpen)
  useEffect(() => {
    if (!anyOpen) return
    const dismiss = (): void => {
      if (rowMenu.current !== null) {
        setMenu(null)
        setSub(null)
        return
      }
      setCreateOpen(false)
      setAllOpen(false)
      setMenu(null)
      setSub(null)
      setRenaming(null)
      setNoting(null)
      setMemberList(null)
      setGroupRenaming(null)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') dismiss()
    }
    window.addEventListener('click', dismiss)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('click', dismiss)
      window.removeEventListener('keydown', onKey)
    }
  }, [anyOpen])

  // A split member's row menu stands on the member's first pane now (its first one may have closed while the member
  // lives on); any other menu, on its tab.
  const menuSplitNode = menu?.member !== undefined ? splitMemberById(groups, menu.member)?.member : undefined
  const menuTab = menu ? tabs.find((t) => t.id === (menuSplitNode ? leavesOf(menuSplitNode)[0] : menu.tabId)) : undefined

  // The tab menu takes the keyboard when it opens (its first entry), so it works from Shift+F10 or
  // the context-menu key as well as from a right click; the editors take it with autoFocus. Once
  // the last of them goes, the pane gives the keyboard back to the terminal (onMenuClosed), else
  // it would be left on <body>, where typing reaches nothing. A ▾ list opened from the keyboard and
  // closed with Escape gives it back to its ▾ instead (caretReturn), as a menu button does.
  const ctxRef = useRef<HTMLDivElement>(null)
  const subRef = useRef<HTMLDivElement>(null)
  const listMenuRef = useRef<HTMLDivElement>(null)
  const caretReturn = useRef<string | null>(null)
  const menuOpenId = menu ? `${menu.tabId}:${menu.groupId ?? ''}:${menu.x}:${menu.y}` : undefined
  // The menu opens at the pointer or beside a ▾ row; near the window's right or bottom edge it would run off it, so it
  // is moved in before it paints (its own box, written on the element: the next render keeps the same style values).
  useLayoutEffect(() => {
    const el = ctxRef.current
    if (menuOpenId === undefined || !el) return
    const box = el.getBoundingClientRect()
    const view = el.ownerDocument.documentElement
    const margin = 4
    if (box.right > view.clientWidth - margin) el.style.left = `${Math.max(margin, view.clientWidth - margin - box.width)}px`
    if (box.bottom > view.clientHeight - margin) el.style.top = `${Math.max(margin, view.clientHeight - margin - box.height)}px`
  }, [menuOpenId])
  useEffect(() => {
    if (menuOpenId === undefined) return
    ctxRef.current?.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)')?.focus()
  }, [menuOpenId])
  // A submenu takes the keyboard at its first entry; closed with ←, it hands it back to its opener.
  const subKind = sub?.kind
  useEffect(() => {
    if (subKind === undefined) return
    subRef.current?.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)')?.focus()
  }, [subKind])
  // The ▾ list takes it at the current member's row.
  const listOpenId = memberList?.groupId
  useEffect(() => {
    if (listOpenId === undefined) return
    const el = listMenuRef.current
    ;(el?.querySelector<HTMLElement>('[aria-current="true"]') ?? el?.querySelector<HTMLElement>('[role^="menuitem"]'))?.focus()
  }, [listOpenId])
  // A ▾ list no longer drawn (listShown) is closed for this, so the pane's give-back runs as for any close.
  const tookFocus = menu !== null || renaming !== null || noting !== null || listShown || groupRenaming !== null
  const hadFocus = useRef(false)
  const onMenuClosed = props.onMenuClosed
  useEffect(() => {
    if (hadFocus.current && !tookFocus) {
      const back = caretReturn.current
      caretReturn.current = null
      const caret = back !== null ? listRef.current?.querySelector<HTMLElement>(`[data-group-caret="${CSS.escape(back)}"]`) : null
      if (caret) caret.focus()
      else onMenuClosed()
    }
    hadFocus.current = tookFocus
  }, [tookFocus, onMenuClosed])

  // Flagged Claude tabs that became waiting for input while another tab was shown pulse until the
  // person selects them (tab-flags.ts nextAttention). `seen` is each tab's status at the last pass.
  const seen = useRef(new Map<string, TabStatus>())
  const [attention, setAttention] = useState<ReadonlySet<string>>(() => new Set())
  const sessions = props.sessions
  useEffect(() => {
    const statusOf = (id: string): TabStatus | undefined => sessions.get(id)?.status
    const before = seen.current
    seen.current = statusesOf(tabs, statusOf)
    setAttention((a) => {
      const next = nextAttention(a, before, tabs, statusOf, activeId)
      return sameIds(a, next) ? a : next
    })
  }, [tabs, sessions, activeId])

  // Dragging. `press` is a primary-button press on a tab label that has not moved far enough to be
  // a drag yet (below DRAG_THRESHOLD it stays a click); `drag` is set once it has, and drives the
  // rendering (the tab follows the pointer, a marker shows where it would land).
  // Tabs hidden past either edge of the strip: drives the edge fades and the all-tabs button.
  const [overflow, setOverflow] = useState<OverflowState>({ start: false, end: false })
  // The flag colour each edge hints at, when a flagged tab is hidden past it (hiddenFlags): a
  // flagged tab may scroll out of a crowded strip, but never without a mark saying it is there.
  const [flagHints, setFlagHints] = useState<{ start?: FlagColor; end?: FlagColor }>({})
  const measure = (): void => {
    const el = listRef.current
    if (!el) return
    const next = overflowState(el.scrollLeft, el.clientWidth, el.scrollWidth)
    setOverflow((o) => (o.start === next.start && o.end === next.end ? o : next))
    const b = el.getBoundingClientRect()
    // Per strip entry: a group's hint is its current member's flag, else a flagged member's, so a
    // flagged member hidden in a group still marks the edge its group scrolled past.
    const flagged = [...el.querySelectorAll<HTMLElement>('[data-strip-key][data-flag-hint]')].map((t) => {
      const r = t.getBoundingClientRect()
      return { left: r.left, right: r.right, color: t.dataset.flagHint as FlagColor }
    })
    const hints = next.start || next.end ? hiddenFlags(b.left, b.right, flagged, FADE_PX) : {}
    setFlagHints((h) => (h.start === hints.start && h.end === hints.end ? h : hints))
  }
  // Re-measure on scroll (the listener below), when the strip is resized (a zone opens or closes,
  // the window changes) and when tabs come or go.
  useEffect(() => {
    const el = listRef.current
    if (!el) return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // The wheel: a mouse wheel is vertical and the strip only scrolls sideways, so it would do
  // nothing there. Native and non-passive (React's onWheel is passive and cannot preventDefault).
  useEffect(() => {
    const el = listRef.current
    if (!el) return
    const onWheel = (e: WheelEvent): void => {
      if (!wheelScrollsSideways(e.deltaX, e.deltaY, el.scrollWidth > el.clientWidth)) return
      e.preventDefault()
      el.scrollLeft += e.deltaY
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])
  // The active tab is brought into view whenever it changes or a tab is added (the new tab is
  // active; Ctrl+Tab and a click in the Sessions panel change it from outside the strip). A group's
  // member has no strip tab of its own: its group's is revealed.
  useEffect(() => {
    const el = listRef.current
    if (!el || activeId === null) return
    const key = stripKeyOf(groups, activeId)
    const tabEl = [...el.querySelectorAll<HTMLElement>('[data-strip-key]')].find((t) => t.dataset.stripKey === key)
    if (!tabEl) return
    // Offsets inside the scrolled content: both rects are in the viewport, scrollLeft links them.
    const l = tabEl.getBoundingClientRect()
    const b = el.getBoundingClientRect()
    const left = l.left - b.left + el.scrollLeft
    el.scrollLeft = scrollToReveal(el.scrollLeft, el.clientWidth, left, left + l.width, 16)
    measure()
  }, [activeId, tabs.length, groups])
  // A flag set or cleared changes the hints (and a flagged tab's minimum width, styles.css).
  const flagKey = tabs.map((t) => t.flag?.color ?? '').join(',')
  useEffect(() => {
    measure()
  }, [flagKey])
  const press = useRef<{ key: string; tabId: string; pointerId: number; startX: number; startY: number; groupId?: string } | null>(null)
  const [drag, setDrag] = useState<TabDrag | null>(null)
  const dragRef = useRef<TabDrag | null>(null)
  const setDragBoth = (d: TabDrag | null): void => {
    dragRef.current = d
    setDrag(d)
  }

  // The strip's entries: one per plain tab, one per group or split (strip-groups.ts).
  const runs = stripRuns(tabs, groups)
  // The member a group's strip tab stands for: TabsPane's answer for this view, else the group's
  // active member, else its first.
  const currentOf = (run: StripRun): string => {
    const g = run.group
    const c = g ? props.current.get(g.id) : undefined
    if (c !== undefined && run.tabs.some((t) => t.id === c)) return c
    return (run.tabs.find((t) => t.id === activeId) ?? run.tabs[0]!).id
  }

  // The other entries' keys and x centres, read from the DOM at each move: the strip scrolls
  // sideways, and a tab can be added or close (a plugin, a clean exit) while the pointer is down.
  const othersOf = (key: string): { keys: string[]; centres: number[] } => {
    const keys: string[] = []
    const centres: number[] = []
    for (const el of listRef.current?.querySelectorAll<HTMLElement>('[data-strip-key]') ?? []) {
      const k = el.dataset.stripKey
      if (k === undefined || k === key) continue
      const r = el.getBoundingClientRect()
      keys.push(k)
      centres.push(r.left + r.width / 2)
    }
    return { keys, centres }
  }

  // Escape while dragging puts the tab back; the menus' own Escape handler is not running then
  // (a drag starts only with no menu open, see onPointerDown).
  const dragging = drag !== null
  useEffect(() => {
    if (!dragging) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        const d = dragRef.current
        if (d?.pane) onPaneDrag(d.tabId, null)
        press.current = null
        setDragBoth(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [dragging, onPaneDrag])
  // Page frames ignore the pointer while a strip drag is up (it may end over one in pane mode).
  useEffect(() => (dragging ? acquireDrag() : undefined), [dragging])

  /** A press on a strip tab's label: a plain tab, or a group's tab (`groupId`: the block moves). */
  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>, key: string, tabId: string, groupId?: string): void => {
    if (e.button !== 0 || anyOpen || !controls.drag) return
    press.current = { key, tabId, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, ...(groupId ? { groupId } : {}) }
  }

  const onPointerMove = (e: React.PointerEvent<HTMLButtonElement>): void => {
    const p = press.current
    if (!p || p.pointerId !== e.pointerId) return
    const dx = e.clientX - p.startX
    let d = dragRef.current
    if (!d) {
      if (Math.abs(dx) < DRAG_THRESHOLD && Math.abs(e.clientY - p.startY) < DRAG_THRESHOLD) return
      const from = runs.findIndex((r) => stripKey(r) === p.key)
      if (from < 0) return
      // Keep the pointer's events on this label even when it leaves the strip, so the release is
      // seen wherever it happens.
      e.currentTarget.setPointerCapture(e.pointerId)
      d = { key: p.key, tabId: p.tabId, pointerId: p.pointerId, from, startX: p.startX, dx, toIndex: from, ...(p.groupId ? { groupId: p.groupId } : {}) }
    }
    // Well below the strip a plain tab's drag turns into pane mode: the terminal area shows where it
    // would go (design §1). A group's or split's tab only moves its block along the strip: Group ▸
    // and Split ▸ are the ways into another arrangement.
    const strip = listRef.current?.getBoundingClientRect()
    const paneable = isPaneKind(tabs.find((t) => t.id === d.tabId)?.kind)
    const pane = d.groupId === undefined && paneable && strip !== undefined && e.clientY > strip.bottom + PANE_MODE_PX
    if (pane) props.onPaneDrag(d.tabId, { x: e.clientX, y: e.clientY })
    else if (d.pane) props.onPaneDrag(d.tabId, null)
    const { centres } = othersOf(d.key)
    setDragBoth({ ...d, dx, toIndex: dropIndex(centres, e.clientX), pane })
  }

  const endDrag = (e: React.PointerEvent<HTMLButtonElement>, drop: boolean): void => {
    if (press.current?.pointerId !== e.pointerId) return
    press.current = null
    const d = dragRef.current
    if (!d) return
    setDragBoth(null)
    if (d.pane) {
      if (drop) props.onPaneDrop(d.tabId)
      else props.onPaneDrag(d.tabId, null)
      return
    }
    if (!drop || d.toIndex === d.from) return
    // Strip positions count entries; main's reorder counts tabs (a group is several).
    const others = runs.filter((r) => stripKey(r) !== d.key)
    const toIndex = orderIndexOf(d.toIndex, others)
    if (d.groupId !== undefined) props.onMoveGroup(d.groupId, toIndex)
    else props.onReorder(d.tabId, toIndex)
  }

  /** Move left / right of the tab menu: by strip entries, a group's member moving its whole block. */
  const step = (tabId: string, delta: -1 | 1): void => {
    const to = stepTarget(runs, stripKeyOf(groups, tabId), delta)
    if (to === undefined) return
    const g = groupOf(groups, tabId)
    if (g) props.onMoveGroup(g.id, to)
    else props.onReorder(tabId, to)
  }

  // From the props, not the DOM: the strip renders its entries in this order. None in pane mode.
  const marker =
    drag && !drag.pane
      ? dropMarker(
          runs.map(stripKey).filter((k) => k !== drag.key),
          drag.from,
          drag.toIndex
        )
      : null
  const statusOf = (id: string): TabStatus | undefined => props.sessions.get(id)?.status
  const labelOfId = (id: string): string => {
    const t = tabs.find((x) => x.id === id)
    const st = props.sessions.get(id)
    return t ? tabLabel(t, st?.title, st?.name) : 'tab'
  }
  const wordsOf = (run: StripRun, current: string): StripTabWords =>
    stripTabWords(run.group!, {
      current,
      // What this view draws, never the highlighted tab: activeId is null while the view's keys are off, and a split
      // on screen then would count its panes as hidden.
      view: props.zoom,
      statusOf,
      titleOf: labelOfId
    })
  const menuGroup = menu?.groupId !== undefined ? groups.find((g) => g.id === menu.groupId) : undefined
  const listGroup = memberList ? groups.find((g) => g.id === memberList.groupId) : undefined
  const listRun = listGroup ? runs.find((r) => r.group === listGroup) : undefined

  /**
   * A ▾ row's right-click (or Shift+F10, the context-menu key): that member's own tab menu, the one its tab would give
   * (acting on that member, not the shown one), with the group's section. It opens at the row, over the list's right
   * edge, and the list stays open with the row marked; closing the menu gives the keys back to the row. A read guest
   * has none.
   */
  const openRowMenu = (tabId: string, rowEl: HTMLElement, split?: { member: string; anchor: string }): void => {
    if (controls.menu.size === 0 || !listGroup) return
    if (split && splitMemberItems(controls).length === 0) return
    const row = rowEl.getBoundingClientRect()
    const list = (rowEl.closest<HTMLElement>('[data-member-list]') ?? rowEl).getBoundingClientRect()
    setSub(null)
    setMenu({ tabId, x: list.right - 12, y: row.top, groupId: listGroup.id, fromRow: true, ...(split ?? {}) })
  }

  /** Opens Split ▸ or Group ▸ beside the tab menu, level with its opener (flipped left at the window's edge). */
  const openSub = (kind: SubKind, opener: HTMLElement): void => {
    const item = opener.getBoundingClientRect()
    const box = ctxRef.current?.getBoundingClientRect() ?? item
    // A guess for the right-hand check only; a flipped submenu is placed by its drawn width below.
    const width = 280
    if (box.right + width > window.innerWidth) setSub({ kind, x: Math.max(0, box.left - width), y: item.top - 5, flipAt: box.left })
    else setSub({ kind, x: box.right - 2, y: item.top - 5 })
  }
  useLayoutEffect(() => {
    const el = subRef.current
    if (!sub || sub.flipAt === undefined || !el) return
    setSub({ kind: sub.kind, y: sub.y, x: Math.max(0, sub.flipAt - el.offsetWidth + 2) })
  }, [sub])
  /** The submenu opener's keys: Enter, Space or → open it (the menu walks the rest). */
  const subOpenerKeys = (e: React.KeyboardEvent<HTMLButtonElement>, kind: SubKind): void => {
    if (e.key !== 'ArrowRight' && e.key !== 'Enter' && e.key !== ' ') return
    e.preventDefault()
    e.stopPropagation()
    openSub(kind, e.currentTarget)
  }
  /** The submenu's keys: ← goes back to its opener, the rest walk its entries. */
  const subKeys = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault()
      const kind = sub?.kind
      setSub(null)
      if (kind) ctxRef.current?.querySelector<HTMLElement>(`[data-sub-opener="${kind}"]`)?.focus()
      return
    }
    walkMenu(e, false)
  }

  /** A group item of the ▾ list or the group tab's menu. */
  const groupAction = (e: React.MouseEvent, item: GroupItem, group: TabGroup, at: { x: number; y: number }): void => {
    if (item.id === 'rename-group') {
      // Else the window's click listener closes the editor this opens.
      e.stopPropagation()
      setGroupRenaming({ groupId: group.id, x: at.x, y: at.y, value: group.name ?? '' })
      setMenu(null)
      setSub(null)
      setMemberList(null)
    } else if (item.id === 'equalize') props.onEqualizeGroup(group.id)
    else if (item.id === 'ungroup-all') props.onUngroup(group.id)
    else props.onCloseGroup(group.id)
  }
  const groupButtons = (group: TabGroup, members: number, at: { x: number; y: number }): React.JSX.Element[] =>
    groupItems(group, members, controls).map((item) => (
      <button key={item.id} type="button" role="menuitem" data-group-item={item.id} onClick={(e) => groupAction(e, item, group, at)}>
        {item.label}
      </button>
    ))

  // The tab menu's items for its tab (tab-menu.ts): Move left / right have somewhere to go by strip entries.
  // A split member's row has its own short menu (tab-menu.ts splitMemberItems), the rest a tab's.
  const menuItemList = menu?.member !== undefined
    ? splitMemberItems(controls)
    : menuTab
    ? tabMenuItems(menuTab, groups, controls, {
        canDock: props.onDock !== undefined,
        step: {
          left: stepTarget(runs, stripKeyOf(groups, menuTab.id), -1) !== undefined,
          right: stepTarget(runs, stripKeyOf(groups, menuTab.id), 1) !== undefined
        }
      })
    : []
  const has = (id: TabMenuItemId): boolean => menuItemList.some((i) => i.id === id)
  const menuDisabled = (id: TabMenuItemId): boolean => menuItemList.find((i) => i.id === id)?.disabled === true
  // The split member a row's menu is for, and its panes (Close split… counts them).
  const menuMember = menu?.member !== undefined ? splitMemberById(groups, menu.member) : undefined
  // A row menu whose split member went (ungrouped, closed, or left one pane) goes with it.
  if (menu?.member !== undefined && !menuMember) {
    setMenu(null)
    setSub(null)
  }
  // The pane Split ▸ places beside: a split member row's anchor while it is still one of the member's panes (else the
  // member's first), or the right-clicked tab.
  const memberPanes = menuMember ? leavesOf(menuMember.member) : []
  const splitAt = menuMember
    ? menu?.anchor !== undefined && memberPanes.includes(menu.anchor)
      ? menu.anchor
      : memberPanes[0]!
    : (menu?.tabId ?? '')

  /** A tab's kind mark: a Claude tab's status dot, else its kind's glyph (none yet for a Claude tab with no status). */
  const kindMark = (tab: TabInfo): React.JSX.Element | null => {
    const status = props.sessions.get(tab.id)
    if (status) return <StatusDot status={status.status} {...(status.tool ? { tool: status.tool } : {})} />
    if (tab.kind === 'shell') return <ShellGlyph size={14} className="tab-kind" />
    if (tab.kind === 'command') return <CommandGlyph size={14} className="tab-kind" />
    // A page tab's icon is a NAME main checked (shared/page-tabs.ts), drawn as one of the shell's
    // own glyphs, never anything the plugin sent.
    if (tab.kind === 'page') return tab.page?.icon === 'file' ? <FileGlyph size={14} className="tab-kind" /> : <PageGlyph size={14} className="tab-kind" />
    return null
  }

  /** Opens or closes a group's ▾ list under its strip tab. `byKey`: from the keyboard (Escape then returns there). */
  const toggleList = (groupId: string, anchor: HTMLElement, byKey: boolean): void => {
    setMenu(null)
    setSub(null)
    setCreateOpen(false)
    setAllOpen(false)
    if (memberList?.groupId === groupId) {
      setMemberList(null)
      return
    }
    const r = (anchor.closest<HTMLElement>('.tab') ?? anchor).getBoundingClientRect()
    setMemberList({ groupId, x: r.left, y: r.bottom + 4, byKey, active: activeId })
  }
  /** The ▾ list's keys: Escape (the window's listener closes it) goes back to the ▾ when the keyboard opened it. */
  const listKeys = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'Escape') caretReturn.current = memberList?.byKey ? memberList.groupId : null
    else walkMenu(e, false)
  }

  /**
   * One strip entry. A group or split is ONE tab element standing for its current member: that
   * member's `data-tab-id` (drop hit-testing, the flag hint, reveal) and its own marks, as a plain
   * tab carries its own; the members the view does not show carry theirs on their ▾ rows.
   */
  const renderEntry = (run: StripRun): React.JSX.Element => {
    const group = run.group
    const current = group ? currentOf(run) : run.tabs[0]!.id
    const tab = run.tabs.find((t) => t.id === current) ?? run.tabs[0]!
    const key = stripKey(run)
    const words = group ? wordsOf(run, current) : undefined
    // A split's tab draws no status dot: its label names several tabs, so one dot would not say whose.
    const split = words?.kind === 'split'
    const isActive = group ? run.tabs.some((t) => t.id === activeId) : tab.id === activeId
    const status = props.sessions.get(tab.id)
    const label = tabLabel(tab, status?.title, status?.name)
    // In the DOM where it shows (not CSS `order`), so Tab moves through a tab's buttons in
    // the order the eye reads them.
    // A read guest has no close (tab-access-model.ts); a write guest's close of the owner's tab asks the owner (D-9).
    // A group's ✕ closes every member: an arrangement action, the owner's (a write guest closes members one
    // by one, from the ▾ list or the member's menu).
    const close =
      group && words ? (
        controls.closeButton && controls.groupMenu ? (
          <button
            type="button"
            className="tab-close"
            aria-label={`Close all of ${words.label} (${words.tabs} tabs)`}
            onClick={() => props.onCloseGroup(group.id)}
          >
            <CloseGlyph size={12} />
          </button>
        ) : null
      ) : controls.closeButton ? (
        <button type="button" className="tab-close" aria-label={`Close ${label}`} onClick={() => props.onClose(tab.id)}>
          <CloseGlyph size={12} />
        </button>
      ) : null
    const dragged = drag?.key === key
    const markEdge = marker?.tabId === key ? marker.edge : undefined
    // A command tab: what it runs, where, and which plugin opened it (tab-label.ts commandTooltip).
    const where = commandTooltip(tab) ?? (status?.title ? `${status.title}\n${tab.cwd}` : tab.cwd)
    // Guests: who opened it (a write guest, D-21) and who is here, typing, typed last (presence).
    const here = presenceLines(presence, tab.id, selfId)
    const guestLines = [openedByGuestLine(tab, (id) => guestNameOf(id, guests, presence, currentGuest())), ...here].filter((l) => l !== undefined)
    const avatars = avatarsForTab(presence, tab.id, selfId)
    const flag = tab.flag
    const room = roomMarker(tab, status)
    const held = heldBadge(tab, status)
    const markers = toggleMarkers(tab, props.toggles)
    return (
    <div
      key={key}
      data-strip-key={key}
      data-tab-id={tab.id}
      data-group-id={group?.id}
      data-group-kind={words?.kind}
      data-drop={markEdge}
      // The stripe (styles.css .tab[data-flag]) and, while it waits for the person, its pulse.
      data-flag={flag?.color}
      data-flag-hint={entryFlag(run.tabs, current)}
      data-attention={attention.has(tab.id) || undefined}
      className={`tab${isActive ? ' active' : ''}${tab.exit && !split ? ' exited' : ''}${dragged ? ' dragged' : ''}`}
      style={dragged ? { transform: `translateX(${drag.dx}px)` } : undefined}
    >
      {tabCloseSide === 'left' && close}
      <button
        type="button"
        role="tab"
        aria-selected={isActive}
        className="tab-label"
        // The note is the tooltip's first line: the reminder is what the person flagged it for.
        title={[words ? `${words.text} (${words.tabs} tabs)` : undefined, flag?.note, where, ...guestLines].filter((l) => l !== undefined && l !== '').join('\n')}
        aria-label={words?.name}
        aria-description={
          [
            words?.asks,
            words?.zoomText,
            flag ? `flagged ${FLAG_COLOR_LABEL[flag.color].toLowerCase()}${flag.note ? `: ${flag.note}` : ''}` : undefined,
            room?.tooltip.replace(/\n/g, ', '),
            markerWords(markers),
            ...pageTabMarks(tab),
            ...guestLines
          ]
            .filter((d) => d !== undefined)
            .join(', ') || undefined
        }
        // A group's tab shows its current member; with no answer from the pane for it, the pane picks
        // (its last focused member there).
        onClick={() => (group && props.current.get(group.id) === undefined ? props.onSelectGroup(group.id) : props.onSelect(current))}
        onPointerDown={(e) => onPointerDown(e, key, tab.id, group?.id)}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => endDrag(e, true)}
        onPointerCancel={(e) => endDrag(e, false)}
        onLostPointerCapture={(e) => endDrag(e, false)}
        onContextMenu={(e) => {
          e.preventDefault()
          // A read guest has no tab menu at all.
          if (controls.menu.size === 0) return
          setCreateOpen(false)
          setSub(null)
          setMemberList(null)
          setMenu({ tabId: tab.id, x: e.clientX, y: e.clientY, ...(group ? { groupId: group.id } : {}) })
        }}
      >
        {/* A group's kind by shape (❐ a tab group, ◫ a split), never colour alone. */}
        {words && (
          <span className="tab-group-glyph" aria-hidden="true">
            {words.glyph}
          </span>
        )}
        {/* The mark before the label says the tab's kind: a Claude tab's status dot (with a
            pulse while it works), a prompt for a shell, a window for a command entry, a page's icon.
            A Claude tab with no status yet shows nothing there, as before. */}
        {!split && kindMark(tab)}
        <span className="tab-text">
          {words ? words.text : label}
          {split ? '' : tab.notStarted ? ' (not started)' : tab.exit ? ' (exited)' : ''}
        </span>
        {/* Core's marks (design-editor.md §1): unsaved text in some view, and opened while you
            were elsewhere. Neither is a flag, which is the person's alone. */}
        {tab.dirty && <span className="tab-dirty" aria-hidden="true" />}
        {tab.unseen && <span className="tab-unseen" aria-hidden="true" />}
        {/* The room marker (design-rooms.md §5): the member's name; room, role and mark in its tooltip. */}
        {room && (
          <span className="tab-room" title={room.tooltip} aria-hidden="true">
            {room.name}
          </span>
        )}
        {/* Presence (design-guests §10): the others looking at this tab; said in words in aria-description. */}
        <PresenceAvatars avatars={avatars} />
      </button>
      {/* A plugin switch that is on (tab-toggles.ts): its marker, pulsing while the plugin works; a click goes to the
          plugin (to stop what it plays, say) and never selects the tab. */}
      {markers.map((m) => (
        <button
          key={m.key}
          type="button"
          className="tab-toggle-marker"
          data-busy={m.busy || undefined}
          title={m.label}
          aria-label={m.label.replace(/\n/g, ' ')}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            props.onToggleMarker(tab.id, m.key)
          }}
        >
          <ToggleIcon icon={m.icon} />
        </button>
      ))}
      {held && controls.roomControls && (
        <button
          type="button"
          className="tab-held"
          title={held.tooltip}
          aria-label={held.label}
          onClick={() => props.onDeliverHeld(tab.id, held.room)}
        >
          {held.text}
        </button>
      )}
      {status && controls.roomControls && (
        <QueuedChip
          queue={status.queue}
          onCancel={(itemId) => props.onCancelQueued(tab.id, itemId)}
        />
      )}
      {/* A zoomed split: its other panes are hidden in this view (the words are in the tab's description). */}
      {words?.zoomText !== undefined && (
        <span className="tab-group-zoom" title={words.zoomText} aria-hidden="true">
          ⤢
        </span>
      )}
      {/* "▾ n": the members, a menu (every view may open it and switch). The `!` is a shape on it: a member
          this view does not show needs permission. */}
      {group && words && (
        <button
          type="button"
          className="tab-caret"
          data-group-caret={group.id}
          aria-label={words.caretLabel}
          aria-description={words.asks}
          aria-haspopup="menu"
          aria-expanded={memberList?.groupId === group.id}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            // Else the window's click listener closes the list this opens.
            e.stopPropagation()
            // With a row's menu open, a click here closes that menu only, as a click on a row does.
            if (menu?.fromRow) {
              setMenu(null)
              setSub(null)
              return
            }
            // detail 0: Enter or Space on the button, not a pointer.
            toggleList(group.id, e.currentTarget, e.detail === 0)
          }}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowDown') return
            e.preventDefault()
            if (memberList?.groupId !== group.id) toggleList(group.id, e.currentTarget, true)
          }}
        >
          <span aria-hidden="true">▾ {words.count}</span>
          {words.alert && (
            <span className="tab-group-alert" data-group-alert="" aria-hidden="true">
              !
            </span>
          )}
        </button>
      )}
      {tabCloseSide === 'right' && close}
    </div>
    )
  }
  /** One tab's row in the overflow list ("All tabs"); `member`: under its group, indented. */
  const allTabRow = (tab: TabInfo, member: boolean): React.JSX.Element => {
    const status = props.sessions.get(tab.id)
    return (
      <button
        key={tab.id}
        type="button"
        role="menuitem"
        className={`menu-entry${member ? ' all-tabs-member' : ''}${tab.id === activeId ? ' active' : ''}`}
        aria-current={tab.id === activeId ? 'true' : undefined}
        ref={(el) => {
          // Focus the current tab when the list opens, so Enter / arrows start there.
          if (el && tab.id === activeId && document.activeElement === document.body) el.focus()
        }}
        onClick={() => props.onSelect(tab.id)}
        data-flag={tab.flag?.color}
        aria-description={tab.flag ? `flagged${tab.flag.note ? `: ${tab.flag.note}` : ''}` : undefined}
      >
        {status && <StatusDot status={status.status} {...(status.tool ? { tool: status.tool } : {})} />}
        <span className="menu-label">{tabLabel(tab, status?.title, status?.name)}</span>
        {tab.dirty && <span className="tab-dirty" aria-hidden="true" />}
        {tab.unseen && <span className="tab-unseen" aria-hidden="true" />}
        {tab.flag && (
          <span className="menu-flag" aria-hidden="true">
            {tab.flag.note && <span className="menu-flag-note">{tab.flag.note}</span>}
            <FlagSwatch color={tab.flag.color} />
          </span>
        )}
      </button>
    )
  }

  return (
    <div className="tab-bar" data-close-side={tabCloseSide}>
      <div className="tab-strip">
      {flagHints.start && <span className="tab-flag-hint" data-side="start" data-flag={flagHints.start} aria-hidden="true" />}
      {flagHints.end && <span className="tab-flag-hint" data-side="end" data-flag={flagHints.end} aria-hidden="true" />}
      <div
        ref={listRef}
        role="tablist"
        className={`tab-list${drag ? ' dragging' : ''}`}
        data-fade-start={overflow.start || undefined}
        data-fade-end={overflow.end || undefined}
        onScroll={measure}
      >
        {runs.map(renderEntry)}
      </div>
      </div>
      {(overflow.start || overflow.end || allOpen) && (
        <div className="tab-all">
          <button
            type="button"
            aria-label="All tabs"
            aria-haspopup="menu"
            aria-expanded={allOpen}
            // A flagged tab is hidden: the button carries its colour too (a dot), since the edge
            // hint alone is easy to miss next to the fade.
            data-flag={flagHints.start ?? flagHints.end}
            onClick={(e) => {
              e.stopPropagation()
              setMenu(null)
              setCreateOpen(false)
              setAllOpen(!allOpen)
            }}
          >
            <ChevronDownGlyph size={15} />
          </button>
          {allOpen && (
            <div
              className="menu"
              role="menu"
              aria-label="All tabs"
              // Arrow keys walk the entries (a menu's own convention); Escape is the window's.
              onKeyDown={(e) => walkMenu(e, false)}
            >
              {/* One row per strip entry, flagged ones first (tab-overflow.ts allEntriesOrder): what the person must
                  not lose. A group's members are listed under it, indented, each with its own marks. */}
              {allEntriesOrder(runs).map((run) => {
                if (!run.group) return allTabRow(run.tabs[0]!, false)
                const current = currentOf(run)
                const words = wordsOf(run, current)
                return (
                  <Fragment key={stripKey(run)}>
                    <button
                      type="button"
                      role="menuitem"
                      className={`menu-entry all-tabs-group${run.tabs.some((t) => t.id === activeId) ? ' active' : ''}`}
                      aria-label={words.name}
                      onClick={() => props.onSelect(current)}
                    >
                      <span className="tab-group-glyph" aria-hidden="true">
                        {words.glyph}
                      </span>
                      <span className="menu-label">{words.text}</span>
                      <span className="menu-count" aria-hidden="true">
                        {words.count}
                      </span>
                    </button>
                    {run.tabs.map((t) => allTabRow(t, true))}
                  </Fragment>
                )
              })}
            </div>
          )}
        </div>
      )}
      {/* A read guest has no [+]; a write guest's lists Claude and Shell only (D-21: the owner's process,
          and the command entries are the owner's own commands, which it does not even read for a guest). */}
      {controls.newTab !== 'none' && (
        <div className="tab-new">
          <button
            type="button"
            aria-label="New tab"
            aria-haspopup="menu"
            aria-expanded={createOpen}
            onClick={(e) => {
              // Stop the click reaching the window listener, which would close the menu again.
              e.stopPropagation()
              setMenu(null)
              if (!createOpen && controls.newTab === 'all') props.onMenuOpen()
              setCreateOpen(!createOpen)
            }}
          >
            <PlusGlyph size={15} />
          </button>
          {createOpen && (
            <div className="menu" role="menu">
              <CoreEntry id="tab.newClaude" label="Claude" onClick={() => props.onCreate('claude')} />
              <CoreEntry id="tab.newShell" label="Shell" onClick={() => props.onCreate('shell')} />
              {controls.newTab === 'all' && COMMAND_GROUPS.map(({ level, name }) => {
                const items = props.commands?.[level] ?? []
                if (items.length === 0) return null
                return (
                  <div key={level} role="group" aria-label={name} className="menu-group">
                    <div role="separator" className="menu-separator" />
                    {/* The group's name shown too; hidden from assistive tech, which already
                        gets it from aria-label (it would be read twice). */}
                    <div className="menu-caption" aria-hidden="true">
                      {name}
                    </div>
                    {items.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        role="menuitem"
                        className="menu-entry"
                        data-level={level}
                        data-entry={item.id}
                        data-open={item.open}
                        onClick={() => props.onCreateCommand(level, item.id)}
                        aria-keyshortcuts={item.key ? ariaShortcut(item.key) : undefined}
                        aria-description={item.open === 'overlay' ? 'opens as an overlay' : undefined}
                      >
                        <OpenIcon open={item.open === 'overlay' ? 'overlay' : 'tab'} />
                        <span className="menu-label">{item.label}</span>
                        {/* Hidden from the accessible name (the label alone names the item);
                            aria-keyshortcuts carries the chord for assistive tech. */}
                        {item.key && <Keys chord={item.key} />}
                      </button>
                    ))}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}
      {menu && menuTab && (
        <div
          ref={ctxRef}
          className={`menu context-menu${menu.fromRow ? ' over-list' : ''}`}
          role="menu"
          aria-label="Tab"
          style={{ left: menu.x, top: menu.y }}
          onKeyDown={(e) => walkMenu(e, true)}
        >
          {/* Which items show follows this view's access (tab-access-model.ts) and the tab (tab-menu.ts): all
              for the owner, Close alone for a write guest; a read guest never gets here (no menu). On a group's tab
              this is its current member's own menu, the group's items after it. */}
          {has('move-left') && (
            <>
              <button type="button" role="menuitem" disabled={menuDisabled('move-left')} onClick={() => step(menu.tabId, -1)}>
                Move left
              </button>
              <button type="button" role="menuitem" disabled={menuDisabled('move-right')} onClick={() => step(menu.tabId, 1)}>
                Move right
              </button>
            </>
          )}
          {has('rename') && (
            <button
              type="button"
              role="menuitem"
              onClick={(e) => {
                // Else the window's click listener closes the editor this opens.
                e.stopPropagation()
                const sid = menu.tabId
                const current = props.sessions.get(sid)
                setRenaming({ tabId: sid, x: menu.x, y: menu.y, value: current?.name ?? current?.title ?? '' })
                setMenu(null)
                setSub(null)
              }}
            >
              Rename
            </button>
          )}
          {/* Split ▸ (a new tab, or another tab, beside this one; design §1) and Group ▸ (a tab group with another
              plain tab, or into a group) open beside the menu; a member gets Ungroup instead of Group ▸. */}
          {!menu.member && (has('split') || has('group') || has('ungroup') || has('group-split')) && <div role="separator" className="menu-separator" />}
          {has('split') && (
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={sub?.kind === 'split'}
              data-sub-opener="split"
              onClick={(e) => {
                // Else the window's click listener closes the menu this opens beside.
                e.stopPropagation()
                openSub('split', e.currentTarget)
              }}
              onKeyDown={(e) => subOpenerKeys(e, 'split')}
            >
              Split ▸
            </button>
          )}
          {has('group') && (
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={sub?.kind === 'group'}
              data-sub-opener="group"
              onClick={(e) => {
                e.stopPropagation()
                openSub('group', e.currentTarget)
              }}
              onKeyDown={(e) => subOpenerKeys(e, 'group')}
            >
              Group ▸
            </button>
          )}
          {has('ungroup') && (
            <button type="button" role="menuitem" onClick={() => props.onMoveOut(menu.tabId)}>
              Ungroup
            </button>
          )}
          {/* A plain split's pane: the whole split makes or joins a tab group (it becomes one member there). */}
          {has('group-split') && (
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={sub?.kind === 'group-split'}
              data-sub-opener="group-split"
              onClick={(e) => {
                e.stopPropagation()
                openSub('group-split', e.currentTarget)
              }}
              onKeyDown={(e) => subOpenerKeys(e, 'group-split')}
            >
              Group split ▸
            </button>
          )}
          {/* A split member's row: the member's own items (its panes' tab menus are on the strip tab while it is shown). */}
          {has('equalize-member') && menuMember && (
            <button type="button" role="menuitem" onClick={() => props.onEqualizeMember(menuMember.group.id, menuMember.member.id)}>
              Equalize
            </button>
          )}
          {has('ungroup-split') && menuMember && (
            <button type="button" role="menuitem" onClick={() => props.onUngroupSplit(menuMember.group.id, menuMember.member.id)}>
              Ungroup split
            </button>
          )}
          {has('close-split') && menuMember && (
            <>
              <div role="separator" className="menu-separator" />
              <button type="button" role="menuitem" onClick={() => props.onCloseMember(menuMember.group.id, menuMember.member.id)}>
                {`Close split… (${leavesOf(menuMember.member).length} tabs)`}
              </button>
            </>
          )}
          {/* The Terminal panel (design-terminal-panel.md §1): a shell or command tab moves there, keeping its session. */}
          {has('dock') && (
            <>
              <div role="separator" className="menu-separator" />
              <button type="button" role="menuitem" onClick={() => props.onDock?.(menu.tabId)}>
                Move to Terminal panel
              </button>
            </>
          )}
          {/* A member tab's room entries (tab-room.ts): the person's mark, and the room view. */}
          {(has('room') ? roomMenuItems(menuTab, { roomView: props.onOpenRoom !== undefined }) : []).map((item, i) => (
            <Fragment key={item.id}>
              {i === 0 && <div role="separator" className="menu-separator" />}
              {item.id === 'mark' ? (
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={item.checked}
                  title={item.description}
                  aria-description={item.description}
                  onClick={() => props.onRoomMark(menu.tabId, item.room, !item.checked)}
                >
                  <span className="menu-check" aria-hidden="true">
                    {item.checked ? '✓' : ''}
                  </span>
                  {item.label}
                </button>
              ) : (
                <button type="button" role="menuitem" onClick={() => props.onOpenRoom?.(menu.tabId)}>
                  {item.label}
                </button>
              )}
            </Fragment>
          ))}
          {/* The plugins' switches (tab-toggles.ts): a section per plugin, its name as the caption. A greyed item says
              why it cannot be switched on; one that is on can always be switched off. */}
          {(has('toggles') ? toggleMenuSections(menuTab, props.toggles) : []).map((section) => (
            <Fragment key={section.pluginId}>
              <div role="separator" className="menu-separator" />
              <div className="menu-caption" aria-hidden="true">
                {section.caption}
              </div>
              {section.items.map((item) => (
                <Fragment key={item.key}>
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={item.checked}
                    aria-label={`${item.label} (${section.caption})`}
                    disabled={item.disabledReason !== undefined}
                    {...(item.disabledReason !== undefined ? { title: item.disabledReason, 'aria-description': item.disabledReason } : {})}
                    {...(item.unavailableReason !== undefined
                      ? { title: item.unavailableReason, 'aria-description': item.unavailableReason, 'data-unavailable': 'true' }
                      : {})}
                    onClick={() => props.onPluginToggle(menu.tabId, item.key, !item.checked, item.replies)}
                  >
                    <span className="menu-check" aria-hidden="true">
                      {item.checked ? '✓' : ''}
                    </span>
                    {item.label}
                  </button>
                  {/* The person's default for new tabs (app-wide): never this tab's switch. Its accessible name quotes
                      the switch so it never contains the switch item's own name. Always clickable: main gates it per
                      new tab (unavailable then means that tab starts without it). */}
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    className="menu-sub"
                    aria-checked={item.defaultOn}
                    aria-label={`Turn "${item.label}" on in new tabs (${section.caption})`}
                    onClick={() => props.onPluginToggleDefault(item.key, !item.defaultOn, item.replies)}
                  >
                    <span className="menu-check" aria-hidden="true">
                      {item.defaultOn ? '✓' : ''}
                    </span>
                    Turn on in new tabs
                  </button>
                </Fragment>
              ))}
            </Fragment>
          ))}
          {/* The owner's "Share with <guest>" (design-guests §7): one per selected-tabs guest of the project,
              checked by the guest's scope in `guests.changed`, which main sends again after the toggle. */}
          {(has('share') ? shareItems(guests, projectId, menuTab, canWidenGuests()) : []).map((item, i) => (
            <Fragment key={item.guestId}>
              {i === 0 && <div role="separator" className="menu-separator" />}
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={item.checked}
                onClick={() => {
                  // A refusal (the guest left, the invite went meanwhile) changes nothing; TabsPane says so in one line.
                  props.onShare(item.guestId, item.name, menu.tabId, !item.checked)
                }}
              >
                <span className="menu-check" aria-hidden="true">
                  {item.checked ? '✓' : ''}
                </span>
                {item.label}
              </button>
            </Fragment>
          ))}
          {has('flag') && (
            <>
              <div role="separator" className="menu-separator" />
              {/* The person's flag (shared/tab-flag.ts), on any tab kind: a colour row, the note, clear. */}
              <div role="group" aria-label="Flag" className="menu-flag-row">
                <span className="menu-caption" aria-hidden="true">
                  Flag
                </span>
                {FLAG_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    role="menuitemradio"
                    aria-checked={menuTab.flag?.color === color}
                    aria-label={`Flag ${FLAG_COLOR_LABEL[color]}`}
                    title={FLAG_COLOR_LABEL[color]}
                    className="flag-choice"
                    data-flag={color}
                    onClick={() => props.onFlag(menu.tabId, { color })}
                  >
                    <FlagSwatch color={color} />
                  </button>
                ))}
              </div>
              <button
                type="button"
                role="menuitem"
                onClick={(e) => {
                  // Else the window's click listener closes the editor this opens.
                  e.stopPropagation()
                  setNoting({ tabId: menu.tabId, x: menu.x, y: menu.y, value: menuTab.flag?.note ?? '' })
                  setMenu(null)
                }}
              >
                Edit note…
              </button>
              <button type="button" role="menuitem" disabled={!menuTab.flag} onClick={() => props.onFlag(menu.tabId, null)}>
                Clear flag
              </button>
            </>
          )}
          {has('close') && (
            <>
              {controls.menu.size > 1 && <div role="separator" className="menu-separator" />}
              <button type="button" role="menuitem" onClick={() => props.onClose(menu.tabId)}>
                Close
              </button>
            </>
          )}
          {/* Opened on a group's strip tab: the group's own items, as at the foot of its ▾ list. */}
          {/* A row's menu leaves it out: the ▾ list beside it shows the same group items. */}
          {menuGroup && controls.groupMenu && !menu.fromRow && (
            <>
              <div role="separator" className="menu-separator" />
              <div className="menu-caption group-caption" aria-hidden="true">
                {memberListHeader(menuGroup, groupLabel(menuGroup, labelOfId)).text}
              </div>
              {groupButtons(menuGroup, runs.find((r) => r.group === menuGroup)?.tabs.length ?? 0, { x: menu.x, y: menu.y })}
            </>
          )}
        </div>
      )}
      {menu && menuTab && sub?.kind === 'split' && (
        <div
          ref={subRef}
          className={`menu context-menu menu-beside submenu${menu.fromRow ? ' over-list' : ''}`}
          role="menu"
          aria-label="Split"
          style={{ left: sub.x, top: sub.y }}
          onKeyDown={subKeys}
        >
          {/* New tab, then each other tab: it comes to the right of or below the right-clicked tab, which stays. A
              split too small to make is disabled with the reason (D5). */}
          {(() => {
            // Too small (D5), or the 17th tab of a full tab group.
            const full = besideBlocked(splitAt, undefined, groups)
            const right = props.splitBlocked(splitAt, 'right') ?? full
            const down = props.splitBlocked(splitAt, 'down') ?? full
            return (
              <div className="menu-beside-row">
                <span className="menu-label" aria-hidden="true">
                  New tab
                </span>
                <button
                  type="button"
                  role="menuitem"
                  aria-label="New tab to the right"
                  title={right ?? 'Right'}
                  aria-description={right}
                  disabled={right !== undefined}
                  onClick={() => props.onSplit(splitAt, 'right')}
                >
                  →
                </button>
                <button
                  type="button"
                  role="menuitem"
                  aria-label="New tab below"
                  title={down ?? 'Below'}
                  aria-description={down}
                  disabled={down !== undefined}
                  onClick={() => props.onSplit(splitAt, 'down')}
                >
                  ↓
                </button>
              </div>
            )
          })()}
          {splitTargets(splitAt, tabs, groups).map((t, i) => {
            const label = labelOfId(t.id)
            const blocked = besideBlocked(splitAt, t.id, groups)
            return (
              <Fragment key={t.id}>
                {i === 0 && <div role="separator" className="menu-separator" />}
                <div className="menu-beside-row">
                  <span className="menu-label" aria-hidden="true">
                    {label}
                  </span>
                  <button
                    type="button"
                    role="menuitem"
                    aria-label={`${label} to the right`}
                    title={blocked ?? 'Right'}
                    aria-description={blocked}
                    disabled={blocked !== undefined}
                    onClick={() => props.onShowBeside(t.id, splitAt, 'right')}
                  >
                    →
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    aria-label={`${label} below`}
                    title={blocked ?? 'Below'}
                    aria-description={blocked}
                    disabled={blocked !== undefined}
                    onClick={() => props.onShowBeside(t.id, splitAt, 'down')}
                  >
                    ↓
                  </button>
                </div>
              </Fragment>
            )
          })}
        </div>
      )}
      {menu && menuTab && sub?.kind === 'group' && (
        <div
          ref={subRef}
          className={`menu context-menu submenu${menu.fromRow ? ' over-list' : ''}`}
          role="menu"
          aria-label="Group"
          style={{ left: sub.x, top: sub.y }}
          onKeyDown={subKeys}
        >
          {(() => {
            const targets = groupTargets(menuTab.id, tabs, groups)
            const onStack = props.onStack
            if (targets.join.length === 0 && targets.with.length === 0 && targets.splits.length === 0) {
              return (
                <button type="button" role="menuitem" disabled>
                  No other plain tabs or groups
                </button>
              )
            }
            return (
              <>
                {targets.join.length > 0 && (
                  <div className="menu-caption group-caption" aria-hidden="true">
                    Add to group
                  </div>
                )}
                {targets.join.map(({ group, count, full }) => (
                  <button
                    key={group.id}
                    type="button"
                    role="menuitem"
                    className="menu-entry"
                    disabled={full}
                    title={full ? STACK_FULL_TEXT : undefined}
                    aria-description={full ? STACK_FULL_TEXT : undefined}
                    onClick={() => onStack({ tabId: menuTab.id, into: group.id }, menuTab.id)}
                  >
                    <span className="tab-group-glyph" aria-hidden="true">
                      ❐
                    </span>
                    <span className="menu-label">{groupLabel(group, labelOfId)}</span>
                    <span className="menu-count">{count} tabs</span>
                  </button>
                ))}
                {(targets.with.length > 0 || targets.splits.length > 0) && (
                  <div className="menu-caption group-caption" aria-hidden="true">
                    New group with
                  </div>
                )}
                {targets.with.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    role="menuitem"
                    className="menu-entry"
                    onClick={() => onStack({ tabId: menuTab.id, with: t.id }, menuTab.id)}
                  >
                    {kindMark(t)}
                    <span className="menu-label">{labelOfId(t.id)}</span>
                  </button>
                ))}
                {/* A whole split: it becomes the new group's first member, this tab the second. */}
                {targets.splits.map(({ group, count }) => (
                  <button
                    key={group.id}
                    type="button"
                    role="menuitem"
                    className="menu-entry"
                    data-group-split={group.id}
                    onClick={() => onStack({ group: group.id, with: menuTab.id }, menuTab.id)}
                  >
                    <span className="tab-group-glyph" aria-hidden="true">
                      ◫
                    </span>
                    <span className="menu-label">{groupLabel(group, labelOfId)}</span>
                    <span className="menu-count">{count} tabs</span>
                  </button>
                ))}
              </>
            )
          })()}
        </div>
      )}
      {menu && menuTab && sub?.kind === 'group-split' && (
        <div
          ref={subRef}
          className={`menu context-menu submenu${menu.fromRow ? ' over-list' : ''}`}
          role="menu"
          aria-label="Group split"
          style={{ left: sub.x, top: sub.y }}
          onKeyDown={subKeys}
        >
          {/* The right-clicked pane's split, whole: into a tab group (one member there, full when its panes would pass
              the group's tab cap), or a new tab group with a plain tab. */}
          {(() => {
            const split = groupOf(groups, menuTab.id)
            if (!split || isStack(split)) return null
            const targets = splitGroupTargets(split, tabs, groups)
            if (targets.join.length === 0 && targets.with.length === 0) {
              return (
                <button type="button" role="menuitem" disabled>
                  No plain tabs or groups
                </button>
              )
            }
            return (
              <>
                {targets.join.length > 0 && (
                  <div className="menu-caption group-caption" aria-hidden="true">
                    Add to group
                  </div>
                )}
                {targets.join.map(({ group, count, full }) => (
                  <button
                    key={group.id}
                    type="button"
                    role="menuitem"
                    className="menu-entry"
                    disabled={full}
                    title={full ? STACK_FULL_TEXT : undefined}
                    aria-description={full ? STACK_FULL_TEXT : undefined}
                    onClick={() => props.onStack({ group: split.id, into: group.id }, menuTab.id)}
                  >
                    <span className="tab-group-glyph" aria-hidden="true">
                      ❐
                    </span>
                    <span className="menu-label">{groupLabel(group, labelOfId)}</span>
                    <span className="menu-count">{count} tabs</span>
                  </button>
                ))}
                {targets.with.length > 0 && (
                  <div className="menu-caption group-caption" aria-hidden="true">
                    New group with
                  </div>
                )}
                {targets.with.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    role="menuitem"
                    className="menu-entry"
                    onClick={() => props.onStack({ group: split.id, with: t.id }, menuTab.id)}
                  >
                    {kindMark(t)}
                    <span className="menu-label">{labelOfId(t.id)}</span>
                  </button>
                ))}
              </>
            )
          })()}
        </div>
      )}
      {memberList && listShown && listGroup && listRun && (() => {
        const current = currentOf(listRun)
        const label = wordsOf(listRun, current).label
        const header = memberListHeader(listGroup, label)
        const rows = memberRows(listGroup, tabs, current, props.sessions, props.toggles)
        const now = currentWord(listGroup)
        const at = { x: memberList.x, y: memberList.y }
        return (
          <div
            ref={listMenuRef}
            className="menu context-menu member-list"
            role="menu"
            aria-label={header.name}
            data-member-list={listGroup.id}
            style={{ left: at.x, top: at.y }}
            onKeyDown={listKeys}
          >
            <div className="menu-caption member-list-header" aria-hidden="true">
              {header.text}
            </div>
            {/* A row picks the member: a tab group shows it, a split focuses its pane. Its marks are the member's
                own (the strip tab carries only the current member's); its ✕ closes that member alone, with the
                usual one-tab question. */}
            {rows.map((row) => {
              // With a row's menu open, a click on a row or its ✕ closes that menu only (as a click anywhere else
              // does), kept from the window's listener: by then the menu is gone, and it would close the list too.
              const closesMenuOnly = (e: React.MouseEvent): boolean => {
                if (!menu?.fromRow) return false
                e.stopPropagation()
                setMenu(null)
                setSub(null)
                return true
              }
              // A row's ✕: the list stays open, but this row goes, so the keys move to the next row (else the one
              // before, else the group's ▾), not to <body> with the row.
              // A heading's ✕ takes its panes' rows too, so the keys skip them (`goes`: that split's node id).
              const focusAfterClose = (el: HTMLElement, goes?: string): void => {
                const here = el.closest('.member-row')
                const row = (x: Element | null | undefined): x is HTMLElement =>
                  x instanceof HTMLElement && x.classList.contains('member-row') && (goes === undefined || x.dataset.inSplit !== goes)
                let next = here?.nextElementSibling
                while (next && !row(next) && next.classList.contains('member-row')) next = next.nextElementSibling
                const near = [next, here?.previousElementSibling].find(row)
                const caret = el.ownerDocument.querySelector<HTMLElement>(`[data-group-caret="${CSS.escape(listGroup.id)}"]`)
                ;(near ?? caret)?.focus()
              }
              const rowKeys = (e: React.KeyboardEvent<HTMLElement>, menuOf: (el: HTMLElement) => void, pick: () => void, close: (() => void) | undefined): void => {
                if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
                  e.preventDefault()
                  menuOf(e.currentTarget)
                } else if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  pick()
                  setMemberList(null)
                } else if (e.key === 'Delete' && close) {
                  e.preventDefault()
                  setMemberList(null)
                  close()
                }
              }
              const closeButton = (label: string, close: (() => void) | undefined, goes?: string): React.JSX.Element =>
                close ? (
                  <button
                    type="button"
                    className="member-close"
                    tabIndex={-1}
                    aria-label={`Close ${label}`}
                    onClick={(e) => {
                      // Its own click only: bubbling to the row would pick (show) what it is closing.
                      e.stopPropagation()
                      if (closesMenuOnly(e)) return
                      focusAfterClose(e.currentTarget, goes)
                      close()
                    }}
                  >
                    <CloseGlyph size={11} />
                  </button>
                ) : (
                  // A row with no ✕ (a guest's) keeps the ✕'s slot empty, so its flag stays in the flag column and
                  // never reads as the close control.
                  <span className="member-close-slot" aria-hidden="true" />
                )

              // A split member's heading ("◫ Split"): it stands for the split. A click shows it at its last focused
              // pane; its menu is the split's (Split ▸, Equalize, Ungroup split, Close split…); its ✕ is Close split….
              if (isHeading(row)) {
                const { node, panes } = row.heading
                const pick = (): void => props.onSelectMember(listGroup.id, node)
                const kept = props.rememberedPane(node)
                // The pane its Split ▸ places beside: the member's last focused pane, else its shown one, else its first.
                const anchor = kept !== undefined && panes.includes(kept) ? kept : panes.includes(current) ? current : panes[0]!
                const menuOf = (el: HTMLElement): void => openRowMenu(panes[0]!, el, { member: node, anchor })
                const close = controls.groupMenu && controls.closeButton ? (): void => props.onCloseMember(listGroup.id, node) : undefined
                return (
                  <div
                    key={`split:${node}`}
                    role="menuitem"
                    tabIndex={-1}
                    className={`member-row member-split-heading${row.current ? ' current-split' : ''}${menu?.fromRow && menu.member === node ? ' menu-open' : ''}`}
                    data-member-split={node}
                    aria-label={splitHeadingName(row, now)}
                    onClick={(e) => {
                      if (!closesMenuOnly(e)) pick()
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      menuOf(e.currentTarget)
                    }}
                    onKeyDown={(e) => rowKeys(e, menuOf, pick, close)}
                  >
                    <span className="tab-group-glyph" aria-hidden="true">
                      ◫
                    </span>
                    <span className="member-name">Split</span>
                    <span className="member-status">{row.current && <span className="member-current">{now}</span>}</span>
                    {closeButton(`split ${row.label}`, close, node)}
                  </div>
                )
              }

              // A member row: a tab member, a split's pane, or a pane under a split heading (indented). A click shows
              // it (a pane: its split, focused on it); its menu is the tab's own; its ✕ closes that tab alone.
              const tab = tabs.find((t) => t.id === row.tabId)
              if (!tab) return null
              const pick = (): void => props.onSelect(row.tabId)
              const menuOf = (el: HTMLElement): void => openRowMenu(row.tabId, el)
              const close = controls.closeButton ? (): void => props.onClose(row.tabId) : undefined
              // A pane under a heading says "focused" when it has this view's keys; keys-off (nothing focused here:
              // TabBar gets no activeId then) it is only the shown member's current pane, so "shown".
              const word = row.inSplit !== undefined && activeId === row.tabId ? 'focused' : now
              return (
                <div
                  key={row.tabId}
                  role="menuitem"
                  tabIndex={-1}
                  className={`member-row${row.inSplit !== undefined ? ' member-pane' : ''}${row.current ? ' current' : ''}${menu?.fromRow && menu.member === undefined && menu.tabId === row.tabId ? ' menu-open' : ''}`}
                  data-member-row={row.tabId}
                  data-in-split={row.inSplit}
                  data-flag={row.flag}
                  aria-current={row.current ? 'true' : undefined}
                  aria-label={memberRowName(row, word)}
                  onClick={(e) => {
                    if (!closesMenuOnly(e)) pick()
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    menuOf(e.currentTarget)
                  }}
                  onKeyDown={(e) => rowKeys(e, menuOf, pick, close)}
                >
                  {kindMark(tab)}
                  <span className="member-name">{row.label}</span>
                  <span className="member-status">
                    {row.statusWords}
                    {/* "· shown" on a tab group's current row; a split's focused pane says nothing here, its row is
                        marked already (and its accessible name keeps "focused"). */}
                    {row.current && word !== 'focused' && <span className="member-current"> · {word}</span>}
                  </span>
                  {row.dirty && <span className="tab-dirty" aria-hidden="true" />}
                  {row.unseen && <span className="tab-unseen" aria-hidden="true" />}
                  {row.room !== undefined && (
                    <span className="tab-room" aria-hidden="true">
                      {row.room}
                    </span>
                  )}
                  {row.held && (
                    <span className="member-held" title={row.held.words} aria-hidden="true">
                      {row.held.text}
                    </span>
                  )}
                  <PresenceAvatars avatars={avatarsForTab(presence, row.tabId, selfId)} />
                  {row.flag && <FlagSwatch color={row.flag} />}
                  {closeButton(row.label, close)}
                </div>
              )
            })}
            {controls.groupMenu && (
              <>
                <div role="separator" className="menu-separator" />
                {/* The shown member: a tab leaves the group; a split member leaves it whole, as its own split. */}
                {(() => {
                  const shownSplit = splitMemberOf(groups, current)
                  if (shownSplit) {
                    return (
                      <button type="button" role="menuitem" onClick={() => props.onUngroupSplit(shownSplit.group.id, shownSplit.member.id)}>
                        Ungroup split {leavesOf(shownSplit.member).map(labelOfId).join(' + ')}
                      </button>
                    )
                  }
                  return (
                    <button type="button" role="menuitem" onClick={() => props.onMoveOut(current)}>
                      Ungroup {labelOfId(current)}
                    </button>
                  )
                })()}
                {/* Close all counts tabs: a split member's panes each. */}
                {groupButtons(listGroup, leavesOf(listGroup.root).length, at)}
              </>
            )}
          </div>
        )
      })()}
      {groupRenaming && (
        <form
          className="menu context-menu tab-rename"
          role="dialog"
          aria-label="Group name"
          style={{ left: groupRenaming.x, top: groupRenaming.y }}
          // The window's click listener would close the editor under the pointer.
          onClick={(e) => e.stopPropagation()}
          onSubmit={(e) => {
            e.preventDefault()
            // Empty: no name (the label goes back to the members' titles). main checks the name.
            const name = groupRenaming.value.trim()
            props.onRenameGroup(groupRenaming.groupId, name === '' ? null : name)
            setGroupRenaming(null)
          }}
        >
          <input
            autoFocus
            aria-label="Group name"
            placeholder={(() => {
              const g = groups.find((x) => x.id === groupRenaming.groupId)
              return g && isStack(g) ? "Name (empty: the first tab's title)" : "Name (empty: the tabs' titles)"
            })()}
            maxLength={60}
            value={groupRenaming.value}
            onChange={(e) => setGroupRenaming({ ...groupRenaming, value: e.target.value })}
          />
        </form>
      )}
      {noting && (
        <form
          className="menu context-menu tab-rename tab-flag-note"
          role="dialog"
          aria-label="Flag note"
          style={{ left: noting.x, top: noting.y }}
          // The window's click listener would close the editor under the pointer.
          onClick={(e) => e.stopPropagation()}
          onSubmit={(e) => {
            e.preventDefault()
            const note = noting.value.trim()
            const flagged = tabs.find((t) => t.id === noting.tabId)?.flag !== undefined
            // An empty note on an unflagged tab sets nothing; otherwise main keeps the colour (or
            // takes the last-used one for an unflagged tab) and stores the note cleaned.
            if (note !== '' || flagged) props.onFlag(noting.tabId, { note: note === '' ? null : note })
            setNoting(null)
          }}
        >
          <input
            autoFocus
            aria-label="Note"
            placeholder="Note (empty: none)"
            maxLength={MAX_FLAG_NOTE_CHARS}
            value={noting.value}
            onChange={(e) => setNoting({ ...noting, value: e.target.value })}
          />
          <div className="menu-hint" aria-hidden="true">
            Enter saves · Esc cancels
          </div>
        </form>
      )}
      {renaming && (
        <form
          className="menu context-menu tab-rename"
          style={{ left: renaming.x, top: renaming.y }}
          // The window's click listener would close the editor under the pointer.
          onClick={(e) => e.stopPropagation()}
          onSubmit={(e) => {
            e.preventDefault()
            // Empty goes back to Claude's own title.
            const name = renaming.value.trim()
            props.onRename(renaming.tabId, name === '' ? null : name)
            setRenaming(null)
          }}
        >
          <input
            autoFocus
            aria-label="Tab name"
            placeholder="Name (empty: Claude's title)"
            maxLength={60}
            value={renaming.value}
            onChange={(e) => setRenaming({ ...renaming, value: e.target.value })}
          />
        </form>
      )}
    </div>
  )
}

/**
 * A toggle's marker: one of the shell's own glyphs, picked by a NAME main checked (TAB_TOGGLE_ICONS), never anything the
 * plugin drew.
 */
function ToggleIcon({ icon }: { icon: TabToggleIcon }): React.JSX.Element {
  if (icon === 'speaker') {
    return (
      <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <path d="M2 6h3l4-3v10l-4-3H2z" fill="currentColor" />
        <path d="M11 5.5a3.5 3.5 0 0 1 0 5M12.5 3.5a6 6 0 0 1 0 9" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    )
  }
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false">
      <circle cx="5" cy="5" r="3.5" fill="currentColor" />
    </svg>
  )
}