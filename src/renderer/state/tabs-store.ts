// Renderer-side tab list: a pure reducer, so the selection rules are unit-testable without a DOM.
// main owns the real list and its order (src/main/tabs/tab-manager.ts); this mirrors it after each
// invoke that succeeded, plus the `tabs.exit`, `tabs.added` and `tabs.removed` events. A tab's
// flag comes the same way: main answers `tabs.flag` / `tabs.toggleFlag` with the flag as stored.
import type { TabInfo } from '../../shared/ipc'
import type { TabFlag } from '../../shared/tab-flag'
import { groupOf, isStack, leavesOf, removeLeaf, type GroupsSnapshot } from '../../shared/tab-groups'
import { splitMemberById, successorInGroup, tilingOf } from '../tabs/pane-layout'
import { isDocked } from '../tabs/dock-order'
import {
  applyOrder,
  initialGroupsView,
  keepContiguous,
  memberGoneNext,
  pruneView,
  rememberedPane,
  sameTiling,
  splitMemberIdOf,
  selectionAfterSnapshot,
  type GroupsViewState
} from './groups-state'

type Exit = NonNullable<TabInfo['exit']>

/** An exit main reported, with the generation (TabInfo.gen) of the process that ended. */
export interface GenExit {
  exit: Exit
  gen: number
}

export interface TabsState extends GroupsViewState {
  tabs: TabInfo[]
  /** The selected tab; null only while there are no tabs. */
  activeId: string | null
  /**
   * Exits of a process newer than the tab the renderer holds, or of a tab it has not seen yet.
   * `tabs.create` resolves after the PTY started, so a command that dies at once (a missing shell,
   * `claude` not installed) can send `tabs.exit` first; a restarted process that dies at once can
   * beat the `tabs.restart` reply the same way. Without this the tab would never show its exited
   * banner (and Restart button) again.
   */
  earlyExits: Record<string, GenExit>
  /** The `tabs.list` answer was applied; a later `loaded` repeats an older snapshot. */
  listed: boolean
  /**
   * Tabs this page closed before the list answered. The list may have been taken before the close
   * (main awaits the login env and the restore first) and must not bring a killed tab back.
   */
  closedEarly: string[]
  /**
   * Tabs main closed on a clean exit (`tabs.removed`) before this page held them, by the
   * generation that exited. A process that exits at once can beat the `tabs.create` or
   * `tabs.restart` reply (see earlyExits), and that reply must not bring the closed tab back. Kept
   * until a snapshot of that tab arrives; one that never does costs an id.
   */
  removedEarly: Record<string, number>
  /**
   * The keys are off (`keysOff`) because the shell's focus check refused a frame (frame-focus.ts: a
   * frame held the keyboard with no evidence of the person, blurred, the keys on nothing), not because
   * the focused pane was taken away elsewhere (D3). Only meaningful while `keysOff`. The difference:
   * here a frame the person then clicks into with evidence is picked (their next click works, as with
   * the keys on), while D3's keys off picks nothing from a frame, whatever the evidence.
   */
  focusRefused: boolean
  /**
   * The shown tab this view kept, keys off, because its two-member tab group dissolved elsewhere,
   * with that group's next member. Docking a shown member from another view takes it out of its
   * group first: main publishes that snapshot before `tabs.docked`, and joins the next member for a
   * docked tab (a docked tab counts as gone), so the dock that follows needs the dissolved group's
   * next member. Cleared by the next snapshot, a selection and the dock itself.
   */
  stackLeft?: { tabId: string; next: string }
  /**
   * The selected tab that closed last, read before the close changed this view's groups: the tab
   * group's split member it was a pane of (`member`), the successor this view showed for it (`at`) and
   * the pane the person's own close lands on there (`pane`). Main's `tabs.exitFocus` for that exit
   * comes after the close (and the snapshot) took it out: inside the same member it names the pane that
   * took its space, which the memory must not replace; on another split member, that member's first
   * pane, for which this view takes the one it last used there, even when the tab group dissolved into
   * that split meanwhile (its memory is gone from the groups by then).
   */
  closedFrom?: { tabId: string; member?: string; at?: string; pane?: string }
  /**
   * The Terminal panel's selected tab in this view (design-terminal-panel.md §2 "Selection", §13.10):
   * page-local, never saved, a docked tab or null when the panel has none. `activeId` is the main
   * area's and is never a docked tab (the rule after every step, tabsReducer).
   */
  panelActiveId: string | null
  /**
   * `tabs.docked` events for tabs the page does not hold yet, before the list answered: the list may
   * have been taken before the move, and must not undo it (§13.10). Applied by 'loaded'.
   */
  earlyDocks: Record<string, 'panel' | 'main'>
  /**
   * The panel's own D3 (design-terminal-panel.md §6): its selected tab went or left the panel without
   * this view's own close or move (an exit, another view), so the neighbour now selected is nobody's
   * pick and Close Tab there acts on nothing until the person picks or focuses a panel tab.
   */
  panelKeysOff: boolean
}

/**
 * Every main snapshot of a tab (the list, create and restart replies, `tabs.added`) and every exit
 * is merged by generation instead of replacing what is there: replies and events can arrive in
 * any order, and an older snapshot must not undo a newer fact (a delayed list dropping a tab
 * announced after it was taken, a restart reply clearing the exit of the process it started).
 */
export type TabsAction =
  /**
   * `tabs.list` answered (page load): main's order, then the tabs this page learned of after the
   * snapshot (announced, or created by the user meanwhile); the selection stays when it survives.
   */
  | { type: 'loaded'; tabs: TabInfo[] }
  /** `tabs.create` answered: append and select. */
  | { type: 'added'; tab: TabInfo }
  /**
   * main started a tab on its own (`tabs.added`, a plugin's ctx.sessions.open): append, but keep
   * the selection (the user may be typing in another tab); only an empty window selects it.
   */
  | { type: 'announced'; tab: TabInfo }
  /** `tabs.restart` answered: same id, a newer generation; selection and position unchanged. */
  | { type: 'restarted'; tab: TabInfo }
  /**
   * The tab closed. `own`: the person closed it in this view (×, Cmd+W, the exited banner, Close
   * all), which decides where a group's focus goes (D3); a plugin's close and main's are not.
   */
  | { type: 'closed'; tabId: string; own?: boolean }
  /**
   * main closed the tab itself (`tabs.removed`: process `gen` exited cleanly). Like 'closed' for a
   * tab held at that generation or an older one; remembered for a tab not held yet.
   */
  | { type: 'removed'; tabId: string; gen: number }
  | { type: 'selected'; tabId: string }
  /** Mirror of main's reorder: move to `toIndex`, clamped to the ends. */
  | { type: 'moved'; tabId: string; toIndex: number }
  | { type: 'exited'; tabId: string; exit: Exit; gen: number }
  /**
   * main stored the tab's flag (`null`: cleared), as its `tabs.flag` reply says. Not by
   * generation: a flag belongs to the tab, not to a process, and only this page sets it.
   */
  | { type: 'flagged'; tabId: string; flag: TabFlag | null }
  /**
   * The person typed in another view of the tab (`tabs.typed`, TabInfo.typedBy). Not by generation
   * either: it is about the tab, and main sends it only when the view changes.
   */
  | { type: 'typed'; tabId: string; typedBy: { viewId: string; device: string } | null }
  /**
   * main's groups (`groups.changed`, the `groups.get` reply): applied when newer than the last one.
   * `intent` is this view's own pending edits by tab (selectionAfterSnapshot): `leave` for a close
   * or move out the person made here, `stay` for a placement of the tab they want to keep looking at.
   */
  | { type: 'groups'; snapshot: GroupsSnapshot; intent?: Readonly<Record<string, 'leave' | 'stay'>> }
  /** This view zooms `tabId` in its group (⌘⇧Enter), or unzooms the group (`null`). Per view, never sent. */
  | { type: 'zoom'; groupId: string; tabId: string | null }
  /**
   * main's `tabs.exitFocus`: the pane `closed` ended on the person's own keys in this view (Ctrl+D),
   * so the focus goes to `tabId`, keys on (the D3 exception, ViewSelections.exitFocus). Applied only
   * while this view is keys off after that pane went (dropped here, `tabId` held and in the group the
   * view shows, or the tab its dissolve left plain): a view the person has acted in since keeps theirs.
   */
  | { type: 'exitFocus'; tabId: string; closed: string }
  /** The person clicked a pane or used a chord: the keys are on again after D3 took them off. */
  | { type: 'keysOn' }
  /** The person focused the panel's terminal or strip: the panel's keys are on again. */
  | { type: 'panelKeysOn' }
  /**
   * The shell's focus check blurred a frame for want of evidence (frame-focus.ts checkFrames): the
   * keyboard is on nothing, so the view goes keys off (the final review's MAJOR). With the outline
   * and `activeId` left on the pane beside it (often Claude), the person's next Cmd+W, flag or pane
   * chord, typed believing they were in the file they clicked, acted on that pane: Cmd+W ended the
   * Claude session at once with the close question turned off. Keys off, no command acts on the
   * active tab (D23 R1) until the person picks a pane. A view already keys off stays as it is (D3's
   * stricter kind is never relaxed by a page).
   */
  | { type: 'focusRefused' }
  /**
   * A tab moved between the main tab area and the Terminal panel (`tabs.docked`, or this view's own
   * `tabs.dock` reply). `own`: the person's move in this view (design §13.11): into the panel it
   * becomes the panel's selection, out of it the main area's, keys on. A move from elsewhere changes
   * no selection here, except that a docked-away active tab leaves the main area as a close would,
   * keys off (D3: nothing done elsewhere moves this view's keys).
   */
  | { type: 'docked'; tabId: string; dock: 'panel' | 'main'; own?: boolean }
  /** The person (or the page's own rule) selected a tab of the Terminal panel. */
  | { type: 'panelSelected'; tabId: string }

export const initialTabsState: TabsState = {
  ...initialGroupsView,
  tabs: [],
  activeId: null,
  earlyExits: {},
  listed: false,
  closedEarly: [],
  removedEarly: {},
  focusRefused: false,
  panelActiveId: null,
  earlyDocks: {},
  panelKeysOff: false
}

export function tabsReducer(state: TabsState, action: TabsAction): TabsState {
  let next = panelKeys(state, action, settleDocks(state, settleGroups(state, step(state, action))))
  // `stackLeft` is for the one dock main sends right after the snapshot that set it (one step on
  // main, two events in a row); whatever comes next instead ends it, so a later dock of the same tab
  // (by then a plain tab for main too) never walks a group that is long gone.
  if (state.stackLeft !== undefined && next.stackLeft === state.stackLeft) next = { ...next, stackLeft: undefined }
  // The refusal's kind of keys off ends with the keys off: whatever turned them on again (a pick, a
  // chord, the check picking a frame) or another rule took them off anew (D3, set in its own cases).
  return next.focusRefused && !next.keysOff ? { ...next, focusRefused: false } : next
}

/** The main tab area's tabs (the strip, its count, `tab.select.N`, the split area): no docked tab. */
export function mainTabsOf(state: Pick<TabsState, 'tabs'>): TabInfo[] {
  return state.tabs.filter((t) => !isDocked(t))
}

/** The Terminal panel's tabs, in the one order. */
export function panelTabsOf(state: Pick<TabsState, 'tabs'>): TabInfo[] {
  return state.tabs.filter((t) => isDocked(t))
}

/**
 * The nearest tab of one area to where `from` stood in `before` (it may be gone from `tabs`, or have
 * moved to the other area): the next one to its right in the one order, else to its left; null for none.
 */
function nearestIn(tabs: readonly TabInfo[], before: readonly TabInfo[], from: string, panel: boolean): string | null {
  const held = new Map(tabs.map((t) => [t.id, t]))
  const fits = (id: string): boolean => {
    const t = held.get(id)
    return t !== undefined && isDocked(t) === panel
  }
  const order = before.some((t) => t.id === from) ? before.map((t) => t.id) : tabs.map((t) => t.id)
  const at = order.indexOf(from)
  if (at >= 0) {
    for (let i = at + 1; i < order.length; i++) if (fits(order[i]!)) return order[i]!
    for (let i = at - 1; i >= 0; i--) if (fits(order[i]!)) return order[i]!
  }
  return tabs.find((t) => isDocked(t) === panel)?.id ?? null
}

/**
 * After every step (design-terminal-panel.md §13.10): the main area's selection is never a docked
 * tab (it goes to the nearest main tab, as a close would), and the panel's is a held docked tab
 * whenever the panel has one (the nearest to the one that went, else the first: a reloaded view picks
 * the first docked tab, §13.7).
 */
/**
 * The panel's keys-off (TabsState.panelKeysOff): set when the panel's selected tab went or left the
 * panel by anything but this view's own close or move; cleared by the person's own pick, create or
 * focus there and by main's exit focus (their own Ctrl+D in the panel, §13.4).
 */
function panelKeys(before: TabsState, action: TabsAction, s: TabsState): TabsState {
  const was = before.panelActiveId
  const own = (action.type === 'closed' || action.type === 'docked') && action.own === true
  const left = was !== null && s.panelActiveId !== was && !s.tabs.some((t) => t.id === was && isDocked(t))
  if (left && !own) return s.panelKeysOff ? s : { ...s, panelKeysOff: true }
  const on =
    action.type === 'panelKeysOn' ||
    action.type === 'panelSelected' ||
    (action.type === 'added' && isDocked(action.tab)) ||
    (action.type === 'exitFocus' && s.panelActiveId === action.tabId && isDocked(s.tabs.find((t) => t.id === action.tabId))) ||
    (own && left) ||
    (action.type === 'docked' && action.own === true && action.dock === 'panel')
  return on && s.panelKeysOff ? { ...s, panelKeysOff: false } : s
}

function settleDocks(before: TabsState, s: TabsState): TabsState {
  if (s === before) return s
  let next = s
  const byId = new Map(s.tabs.map((t) => [t.id, t]))
  if (s.activeId !== null && isDocked(byId.get(s.activeId))) {
    next = { ...next, activeId: nearestIn(s.tabs, s.tabs, s.activeId, false) }
  }
  const p = s.panelActiveId
  if (p === null || !isDocked(byId.get(p))) {
    const pick = p === null ? (s.tabs.find((t) => isDocked(t))?.id ?? null) : nearestIn(s.tabs, before.tabs, p, true)
    if (pick !== p) next = { ...next, panelActiveId: pick }
  }
  return next
}

/**
 * After every action: a group's members stay one block in the strip (a tab main placed may arrive
 * after the snapshot that placed it), the selected pane is remembered as its group's last focus,
 * and zooms or focuses of panes that left are dropped.
 */
function settleGroups(before: TabsState, s: TabsState): TabsState {
  if (s === before) return s
  let next = s
  if (s.tabs !== before.tabs || s.groups !== before.groups) {
    const tabs = keepContiguous(s.tabs, s.groups)
    if (tabs !== s.tabs) next = { ...next, tabs }
  }
  if (s.groups !== before.groups) {
    const pruned = pruneView(s.groups, s.zoomed, s.lastFocus)
    if (pruned.zoomed !== s.zoomed || pruned.lastFocus !== s.lastFocus) next = { ...next, ...pruned, lastFocus: stackFocus(before, s, pruned.lastFocus) }
  }
  if (next.activeId !== null && (next.activeId !== before.activeId || s.groups !== before.groups)) {
    const g = groupOf(next.groups, next.activeId)
    if (g && next.lastFocus[g.id] !== next.activeId) next = { ...next, lastFocus: { ...next.lastFocus, [g.id]: next.activeId } }
    // A tab group's split member remembers its own last pane too: picking that member returns to it,
    // and so does the person's own close or exit landing on it. Only a pane the keys were in counts:
    // one shown keys off after a change elsewhere was never focused here.
    const active = next.activeId
    const tiling = g && isStack(g) && active !== null && !next.keysOff ? tilingOf(next.groups, active) : undefined
    if (tiling && active !== null && next.lastFocus[tiling.key] !== active) next = { ...next, lastFocus: { ...next.lastFocus, [tiling.key]: active } }
  }
  return next
}

/**
 * A stack this view does not show lost the member its strip tab stood for (closed or left): the strip
 * tab then stands for that member's successor, as the view would have shown had it been looking, not
 * for the first member (its label would jump). Splits only drop the entry, as before.
 */
function stackFocus(before: TabsState, s: TabsState, lastFocus: Record<string, string>): Record<string, string> {
  let out = lastFocus
  const open = (id: string): boolean => s.tabs.some((t) => t.id === id)
  const order = before.tabs.map((t) => t.id)
  for (const [gid, tab] of Object.entries(before.lastFocus)) {
    if (lastFocus[gid] !== undefined) continue
    const was = before.groups.find((g) => g.id === gid)
    const now = s.groups.find((g) => g.id === gid)
    if (!was || !now || !isStack(was)) continue
    const members = leavesOf(now.root)
    const next = memberGoneNext(before.groups, order, tab, (id) => open(id) && members.includes(id))
    if (next !== undefined) out = { ...out, [gid]: next }
  }
  return out
}

function step(state: TabsState, action: TabsAction): TabsState {
  switch (action.type) {
    case 'loaded': {
      // The list is asked for once per page load (TabsPane attachTabs); a second dispatch (a
      // StrictMode remount reusing the answer) carries the same, by now older, snapshot.
      if (state.listed) return state
      const earlyExits = { ...state.earlyExits }
      const removedEarly = { ...state.removedEarly }
      const known = new Map(state.tabs.map((t) => [t.id, t]))
      const listedIds = new Set(action.tabs.map((t) => t.id))
      const tabs = [
        ...action.tabs
          .filter((t) => !state.closedEarly.includes(t.id) && !removedBefore(t, removedEarly))
          .map((t) => withDock(settle(newer(known.get(t.id), t), earlyExits), state.earlyDocks[t.id])),
        // Not in the list: announced or created after it was taken. A tab that closed since
        // (this page's Close, or main's `tabs.removed`) has already left `state.tabs`, so a tab
        // held here is still alive.
        ...state.tabs.filter((t) => !listedIds.has(t.id))
      ]
      const keep = tabs.some((t) => t.id === state.activeId)
      return {
        ...state,
        tabs,
        activeId: keep ? state.activeId : (tabs[0]?.id ?? null),
        earlyExits,
        listed: true,
        closedEarly: [],
        removedEarly,
        earlyDocks: {}
      }
    }
    case 'added':
    case 'announced': {
      const removedEarly = { ...state.removedEarly }
      if (removedBefore(action.tab, removedEarly)) return { ...state, removedEarly }
      const earlyExits = { ...state.earlyExits }
      const existing = state.tabs.find((t) => t.id === action.tab.id)
      const tab = settle(newer(existing, action.tab), earlyExits)
      const tabs = existing ? state.tabs.map((t) => (t.id === tab.id ? tab : t)) : [...state.tabs, tab]
      // A tab made in or for the Terminal panel is the panel's selection, never the main area's (an
      // own create selects it there; one announced from elsewhere only fills an empty panel).
      if (isDocked(tab)) {
        const panelActiveId = action.type === 'added' ? tab.id : (state.panelActiveId ?? tab.id)
        return { ...state, tabs, panelActiveId, earlyExits }
      }
      const activeId = action.type === 'added' ? tab.id : (state.activeId ?? tab.id)
      return { ...state, tabs, activeId, earlyExits }
    }
    case 'restarted': {
      const existing = state.tabs.find((t) => t.id === action.tab.id)
      // Not held: closed by this page, or by main (a restarted process that exited cleanly at once
      // sends `tabs.removed` before this reply), so there is nothing to restart.
      if (!existing) return state
      const earlyExits = { ...state.earlyExits }
      const tab = settle(newer(existing, action.tab), earlyExits)
      return { ...state, tabs: state.tabs.map((t) => (t.id === tab.id ? tab : t)), earlyExits }
    }
    case 'closed': {
      const index = state.tabs.findIndex((t) => t.id === action.tabId)
      if (index < 0) return state
      const tabs = state.tabs.filter((t) => t.id !== action.tabId)
      const closedEarly = state.listed ? state.closedEarly : [...state.closedEarly, action.tabId]
      // A pane's tab: its leaf goes from this view's copy at once, as main's next snapshot will
      // have it (the same pure op), so the group never draws a pane for a tab that is gone.
      const order = state.tabs.map((t) => t.id)
      const successor = state.activeId === action.tabId ? successorInGroup(state.groups, order, action.tabId) : undefined
      const member = state.activeId === action.tabId ? splitMemberIdOf(state.groups, action.tabId) : undefined
      const openNow = (id: string): boolean => tabs.some((t) => t.id === id)
      // Read on the groups before the close: a tab group dissolving into its other split member by it
      // still has that member and its memory there.
      const pane = successor === undefined ? undefined : rememberedPane(state.groups, state.lastFocus, successor, openNow, member)
      const closedFrom =
        state.activeId !== action.tabId
          ? state.closedFrom
          : { tabId: action.tabId, ...(member !== undefined ? { member } : {}), ...(successor !== undefined && pane !== undefined ? { at: successor, pane } : {}) }
      const pruned = removeLeaf(state.groups, order, action.tabId)
      const groups = pruned.ok ? pruned.groups : state.groups
      if (state.activeId !== action.tabId) return { ...state, tabs, closedEarly, groups }
      if (successor !== undefined) {
        // D3: the person's own close moves the focus to the pane that took its space; any other
        // close leaves this view with no terminal focused until a click or a chord. The own close
        // landing on another split member of its tab group takes the pane this view last used there.
        const activeId = action.own === true && pane !== undefined && (pane === successor || sameTiling(groups, pane, successor)) ? pane : successor
        return { ...state, tabs, closedEarly, closedFrom, groups, activeId, keysOff: action.own !== true, focusRefused: false }
      }
      // The tab that slides into the closed one's place (its right neighbour), else the left one.
      const next = tabs[index] ?? tabs[index - 1]
      return { ...state, tabs, closedEarly, closedFrom, groups, activeId: next?.id ?? null }
    }
    case 'removed': {
      const tab = state.tabs.find((t) => t.id === action.tabId)
      if (!tab) {
        // Not held yet: its create / list / announce snapshot is still on the way.
        const held = state.removedEarly[action.tabId]
        if (held !== undefined && held >= action.gen) return state
        return { ...state, removedEarly: { ...state.removedEarly, [action.tabId]: action.gen } }
      }
      // main closes only the current process's tab and a closed tab never restarts, so a held
      // generation newer than the removal cannot happen; ignored rather than trusted if it does.
      if (action.gen < tab.gen) return state
      const earlyExits = { ...state.earlyExits }
      delete earlyExits[action.tabId]
      return tabsReducer({ ...state, earlyExits }, { type: 'closed', tabId: action.tabId })
    }
    case 'selected': {
      // A docked tab is never the main area's (main ignores a select naming one too, §13.5).
      const target = state.tabs.find((t) => t.id === action.tabId)
      if (!target || isDocked(target)) return state
      // Selecting a member that this view's zoom hides unzooms its group first (design §1 "Zoom").
      const tiling = tilingOf(state.groups, action.tabId)
      const zoomedTab = tiling ? state.zoomed[tiling.key] : undefined
      const unzoom = tiling !== undefined && zoomedTab !== undefined && zoomedTab !== action.tabId
      if (state.activeId === action.tabId && !unzoom && !state.keysOff) return state
      const zoomed = unzoom ? omit(state.zoomed, tiling.key) : state.zoomed
      return { ...state, activeId: action.tabId, zoomed, keysOff: false, stackLeft: undefined }
    }
    case 'groups': {
      const { snapshot } = action
      if (!(snapshot.seq > state.groupsSeq)) return state
      const intent = state.activeId !== null ? action.intent?.[state.activeId] : undefined
      // D22: the page knows which edits it sent itself; one naming any member of the selected tab's
      // group (moving the other pane out, a close here) makes a dissolve this view's own.
      const was = state.activeId !== null ? groupOf(state.groups, state.activeId) : undefined
      const ownEdit = was !== undefined && leavesOf(was.root).some((t) => action.intent?.[t] !== undefined)
      // A Terminal panel tab is gone for a group's next member, as main counts it.
      const docked = (id: string): boolean => isDocked(state.tabs.find((t) => t.id === id))
      const moved = selectionAfterSnapshot(state.groups, snapshot.groups, snapshot.order, state.activeId, intent, ownEdit, docked)
      // A tab this page closed before its list came (closedEarly) may still be in a snapshot taken
      // before the close: it must not come back as a pane.
      let groups = snapshot.groups
      for (const t of state.closedEarly) {
        const r = removeLeaf(groups, snapshot.order, t)
        if (r.ok) groups = r.groups
      }
      const next: TabsState = {
        ...state,
        groups,
        groupsSeq: snapshot.seq,
        tabs: applyOrder(state.tabs, snapshot.order),
        stackLeft: undefined
      }
      // Kept shown, keys off, although it left its tab group: what a dock of it right after would show
      // (main's dock publishes this snapshot first, then `tabs.docked`), read as if it were gone now.
      const kept = state.activeId
      if (kept !== null && was && isStack(was) && moved?.activeId === kept && moved.keysOff) {
        const gone = selectionAfterSnapshot(state.groups, snapshot.groups, snapshot.order, kept, intent, ownEdit, (id) => id === kept || docked(id))
        if (gone !== undefined && gone.activeId !== kept) next.stackLeft = { tabId: kept, next: gone.activeId }
      }
      if (moved && next.tabs.some((t) => t.id === moved.activeId)) {
        const open = (id: string): boolean => snapshot.order.includes(id) && !docked(id)
        // On the groups before the snapshot, as for a close: the member the person lands on as they saw it.
        const from = state.activeId === null ? undefined : splitMemberIdOf(state.groups, state.activeId)
        const remembered = rememberedPane(state.groups, state.lastFocus, moved.activeId, open, from)
        // Read on the groups before; shown only if it still tiles with the successor in the snapshot's.
        const pane = remembered === moved.activeId || sameTiling(groups, remembered, moved.activeId) ? remembered : moved.activeId
        next.activeId = moved.keysOff ? moved.activeId : pane
        // The shown tab closed and the snapshot came first: the close event finds another selection, so the
        // exit's landing is read here.
        if (state.activeId !== null && !snapshot.order.includes(state.activeId)) {
          next.closedFrom = { tabId: state.activeId, ...(from !== undefined ? { member: from } : {}), at: moved.activeId, pane }
        }
        next.keysOff = moved.keysOff
        // A change elsewhere decided the keys (D3): its kind of keys off, never the refusal's.
        next.focusRefused = false
      }
      return next
    }
    case 'zoom': {
      // What tiles: a split by its group id, or a tab group's split member by its node id. A tab
      // member is drawn alone at the full area, and a stack's own row is never drawn: nothing to zoom.
      const key = action.groupId
      const split = state.groups.find((x) => x.id === key && !isStack(x))
      const root = split?.root ?? splitMemberById(state.groups, key)?.member
      if (!root) return state
      if (action.tabId === null) return state.zoomed[key] === undefined ? state : { ...state, zoomed: omit(state.zoomed, key) }
      if (!leavesOf(root).includes(action.tabId)) return state
      return { ...state, zoomed: { ...state.zoomed, [key]: action.tabId } }
    }
    case 'exitFocus': {
      // Inside the Terminal panel (§13.4, D9): the panel's next tab, picked by main's own record of
      // this view's keys there; the shell gives it the keyboard (TabsPane). Never the main area.
      const to = state.tabs.find((t) => t.id === action.tabId)
      if (isDocked(to)) {
        if (state.tabs.some((t) => t.id === action.closed)) return state
        return state.panelActiveId === action.tabId ? state : { ...state, panelActiveId: action.tabId }
      }
      if (!state.keysOff || state.activeId === null) return state
      if (state.tabs.some((t) => t.id === action.closed) || !state.tabs.some((t) => t.id === action.tabId)) return state
      const shown = groupOf(state.groups, state.activeId)
      const same = action.tabId === state.activeId || (shown !== undefined && groupOf(state.groups, action.tabId)?.id === shown.id)
      // Main names another split member's first pane; this view goes to the one it last used there.
      // Inside the exited tab's own member, main's pick is the pane that took its space: kept.
      const open = (id: string): boolean => state.tabs.some((t) => t.id === id && !isDocked(t))
      const gone = state.closedFrom?.tabId === action.closed ? state.closedFrom : undefined
      const pane =
        gone?.at === action.tabId && gone.pane !== undefined && open(gone.pane) && (gone.pane === action.tabId || sameTiling(state.groups, gone.pane, action.tabId))
          ? gone.pane
          : rememberedPane(state.groups, state.lastFocus, action.tabId, open, gone?.member)
      return same ? step(state, { type: 'selected', tabId: pane }) : state
    }
    case 'keysOn':
      return state.keysOff ? { ...state, keysOff: false } : state
    case 'panelKeysOn':
      return state.panelKeysOff ? { ...state, panelKeysOff: false } : state
    case 'docked': {
      const tab = state.tabs.find((t) => t.id === action.tabId)
      // Before the list answered, every move is remembered for it, held tab or not: the list may
      // have been taken before the move and must not undo it (§13.10; a tab held from a create reply
      // or `tabs.added` is in the list too).
      const early = state.listed ? state.earlyDocks : { ...state.earlyDocks, [action.tabId]: action.dock }
      if (!tab) return state.listed ? state : { ...state, earlyDocks: early }
      const moved = withDock(tab, action.dock)
      const tabs = moved === tab ? state.tabs : state.tabs.map((t) => (t.id === tab.id ? moved : t))
      let next: TabsState = { ...state, tabs, earlyDocks: early, stackLeft: undefined }
      if (action.dock === 'panel') {
        if (action.own === true) next = { ...next, panelActiveId: tab.id }
        if (state.activeId === tab.id) {
          // As a close would (the neighbour that slides in; a stack's next member, which the view shows in
          // its place), keys off unless it was this view's own move.
          const g = groupOf(state.groups, tab.id)
          const inMain = (id: string): boolean => tabs.some((t) => t.id === id && !isDocked(t))
          // Its group already dissolved by the snapshot before this event: that group's next member.
          const left = state.stackLeft?.tabId === tab.id && inMain(state.stackLeft.next) ? state.stackLeft.next : undefined
          const order = state.tabs.map((t) => t.id)
          const picked = (g && isStack(g) ? memberGoneNext(state.groups, order, tab.id, inMain) : left) ?? nearestIn(tabs, state.tabs, tab.id, false)
          // The person's own move landing on another split member: the pane this view last used there.
          const from = splitMemberIdOf(state.groups, tab.id)
          const after = picked !== null && action.own === true ? rememberedPane(state.groups, state.lastFocus, picked, inMain, from) : picked
          next = { ...next, activeId: after, keysOff: action.own !== true, focusRefused: false }
        }
      } else if (action.own === true) {
        next = { ...next, activeId: tab.id, keysOff: false, focusRefused: false }
      }
      return next
    }
    case 'panelSelected': {
      const tab = state.tabs.find((t) => t.id === action.tabId)
      if (!tab || !isDocked(tab) || state.panelActiveId === tab.id) return state
      return { ...state, panelActiveId: tab.id }
    }
    case 'focusRefused':
      return state.activeId === null || state.keysOff ? state : { ...state, keysOff: true, focusRefused: true }
    case 'moved': {
      const from = state.tabs.findIndex((t) => t.id === action.tabId)
      if (from < 0) return state
      const to = Math.max(0, Math.min(state.tabs.length - 1, action.toIndex))
      if (to === from) return state
      const tabs = [...state.tabs]
      const [tab] = tabs.splice(from, 1)
      tabs.splice(to, 0, tab!)
      return { ...state, tabs }
    }
    case 'flagged': {
      if (!state.tabs.some((t) => t.id === action.tabId)) return state
      const tabs = state.tabs.map((t) => {
        if (t.id !== action.tabId) return t
        const next = { ...t }
        if (action.flag === null) delete next.flag
        else next.flag = { ...action.flag }
        return next
      })
      return { ...state, tabs }
    }
    case 'typed': {
      if (!state.tabs.some((t) => t.id === action.tabId)) return state
      const tabs = state.tabs.map((t) => {
        if (t.id !== action.tabId) return t
        // null: the typing view is gone.
        if (action.typedBy === null) {
          const rest = { ...t }
          delete rest.typedBy
          return rest
        }
        return { ...t, typedBy: { ...action.typedBy } }
      })
      return { ...state, tabs }
    }
    case 'exited': {
      const tab = state.tabs.find((t) => t.id === action.tabId)
      if (!tab || action.gen > tab.gen) {
        // Its tab, or the snapshot of the process that ended, has not arrived yet: held until then.
        const held = state.earlyExits[action.tabId]
        if (held && held.gen > action.gen) return state
        return {
          ...state,
          earlyExits: { ...state.earlyExits, [action.tabId]: { exit: action.exit, gen: action.gen } }
        }
      }
      // An earlier process of a tab that has been restarted since.
      if (action.gen < tab.gen) return state
      return {
        ...state,
        tabs: state.tabs.map((t) => (t.id === action.tabId ? { ...t, exit: action.exit } : t))
      }
    }
  }
}

/**
 * `tab` in the area `dock` says (undefined: as it is). Docking clears the flag (main clears it too,
 * §13.14: no flags on panel tabs).
 */
function withDock(tab: TabInfo, dock: 'panel' | 'main' | undefined): TabInfo {
  if (dock === undefined || (dock === 'panel') === isDocked(tab)) return tab
  const next = { ...tab }
  if (dock === 'panel') {
    next.dock = 'panel'
    delete next.flag
  } else delete next.dock
  return next
}

function omit(rec: Record<string, string>, key: string): Record<string, string> {
  const out = { ...rec }
  delete out[key]
  return out
}

/**
 * The newer of two snapshots of one tab: the later generation, and within one generation the one
 * with the exit (a process that ended stays ended; a snapshot without it was taken before).
 */
function newer(existing: TabInfo | undefined, incoming: TabInfo): TabInfo {
  if (!existing || incoming.gen > existing.gen) return incoming
  if (incoming.gen < existing.gen) return existing
  return existing.exit && !incoming.exit ? { ...incoming, exit: existing.exit } : incoming
}

/**
 * Whether main already removed this snapshot's tab (`tabs.removed` for this generation or a later
 * one), consuming the record: the snapshot was taken before the removal.
 */
function removedBefore(tab: TabInfo, removed: Record<string, number>): boolean {
  const gen = removed[tab.id]
  if (gen === undefined) return false
  delete removed[tab.id]
  return gen >= tab.gen
}

/**
 * Fold a held exit into a tab that just arrived or moved to a newer generation, consuming it from
 * `early`. One of an older generation is dropped; one of a newer generation stays held.
 */
function settle(tab: TabInfo, early: Record<string, GenExit>): TabInfo {
  const held = early[tab.id]
  if (!held || held.gen > tab.gen) return tab
  delete early[tab.id]
  if (held.gen < tab.gen || tab.exit) return tab
  return { ...tab, exit: held.exit }
}
