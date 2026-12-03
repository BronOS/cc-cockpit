// The tab menu's items (TabBar.tsx), DOM-free so unit tests pin what each tab and view gets: a plain
// tab, a tab group's or a split's member (its menu opens from the group's strip tab, followed by the
// group's own items), and a guest's view. TabBar draws each item; this file decides which and in
// what order, and the lists of the Split ▸ and Group ▸ submenus.
import type { TabInfo } from '../../shared/ipc'
import { GROUP_CAPS, groupOf, isPaneKind, isStack, leavesOf, memberOf, type PaneSplit, type TabGroup } from '../../shared/tab-groups'
import type { TabControls } from '../guests/tab-access-model'

/** Why Group ▸ lists a full tab group greyed (its cap, shared/tab-groups.ts GROUP_CAPS). */
export const STACK_FULL_TEXT = `A group holds at most ${GROUP_CAPS.maxStack} tabs.`

/** One item of a tab's own menu, in the order drawn. */
export type TabMenuItemId =
  | 'move-left'
  | 'move-right'
  | 'rename'
  | 'split'
  | 'group'
  | 'group-split'
  | 'ungroup'
  | 'equalize-member'
  | 'ungroup-split'
  | 'close-split'
  | 'dock'
  | 'room'
  | 'toggles'
  | 'share'
  | 'flag'
  | 'close'

export interface TabMenuItemSpec {
  id: TabMenuItemId
  disabled?: boolean
}

/**
 * The items of a tab's own menu. `canDock`: Move to Terminal panel is offered; `step`: whether Move left / right has somewhere to go
 * (by strip entries: a member's menu moves its whole group). Room, toggles and share are listed
 * whenever the view's controls have them: they draw nothing for a tab with no entries of their kind.
 */
export function tabMenuItems(
  tab: TabInfo,
  groups: readonly TabGroup[],
  controls: TabControls,
  opts: { canDock: boolean; step: { left: boolean; right: boolean } }
): TabMenuItemSpec[] {
  const items: TabMenuItemSpec[] = []
  const has = (id: Parameters<TabControls['menu']['has']>[0]): boolean => controls.menu.has(id)
  const group = groupOf(groups, tab.id)
  if (has('move')) {
    items.push({ id: 'move-left', disabled: !opts.step.left }, { id: 'move-right', disabled: !opts.step.right })
  }
  if (has('rename') && tab.kind === 'claude') items.push({ id: 'rename' })
  if (has('split') && isPaneKind(tab.kind)) items.push({ id: 'split' })
  // Grouping is the owner's (an arrangement, like the group items): a member gets Ungroup (a pane of a tab group's
  // split member leaves the whole group), a plain pane tab Group ▸ (to make or join a tab group; a split is joined
  // with Split ▸), and a pane of a plain split Group split ▸ too (the whole split joins or makes a tab group).
  if (controls.groupMenu && group) {
    items.push({ id: 'ungroup' })
    if (!isStack(group)) items.push({ id: 'group-split' })
  } else if (controls.groupMenu && isPaneKind(tab.kind)) items.push({ id: 'group' })
  if (opts.canDock && (tab.kind === 'shell' || tab.kind === 'command')) items.push({ id: 'dock' })
  for (const id of ['room', 'toggles', 'share', 'flag', 'close'] as const) if (has(id)) items.push({ id })
  return items
}

/** One item of a group's own section (the ▾ list's foot and the group tab's menu). */
export interface GroupItem {
  id: 'rename-group' | 'equalize' | 'ungroup-all' | 'close-all'
  label: string
}

/** The group's own items, the owner's only: rename, equalize (a split), ungroup all, close all. */
export function groupItems(group: TabGroup, members: number, controls: TabControls): GroupItem[] {
  if (!controls.groupMenu) return []
  const stack = isStack(group)
  return [
    { id: 'rename-group', label: stack ? 'Rename group…' : 'Rename split…' },
    ...(stack ? [] : [{ id: 'equalize', label: 'Equalize' } as const]),
    { id: 'ungroup-all', label: 'Ungroup all' },
    { id: 'close-all', label: `Close all (${members} ${members === 1 ? 'tab' : 'tabs'})…` }
  ]
}

/**
 * A split member's own menu (its ▾ row's right-click): Split ▸ for its panes (placing inside the member), then the
 * owner's Equalize, Ungroup split (the whole split leaves the group as its own split) and Close split…. No flag,
 * rename or room items: they are a tab's, and the row is several. A guest gets no group items and no close here.
 */
export function splitMemberItems(controls: TabControls): TabMenuItemSpec[] {
  const items: TabMenuItemSpec[] = []
  if (controls.menu.has('split')) items.push({ id: 'split' })
  if (controls.groupMenu) items.push({ id: 'equalize-member' }, { id: 'ungroup-split' })
  if (controls.groupMenu && controls.closeButton) items.push({ id: 'close-split' })
  return items
}

/**
 * Split ▸'s list of the other tabs (each brought to the right of or below the right-clicked one); the palette's Show Tab
 * Beside… lists the same, from the focused pane (one rule, so the two never offer different tabs). For a plain tab or a
 * split's pane: every pane tab but this one, leaving out tab group members (a group member is reached through its
 * group). For a tab group's member (a tab, or a pane of a split member): every other pane tab, its siblings included (a
 * tab member, or a sibling split member's pane), never a pane of its own split member (it is beside it already).
 */
export function splitTargets(tabId: string, tabs: readonly TabInfo[], groups: readonly TabGroup[]): TabInfo[] {
  const at = memberOf(groups, tabId)
  const inStack = at !== undefined && isStack(at.group)
  return tabs.filter((t) => {
    if (t.id === tabId || !isPaneKind(t.kind)) return false
    const g = groupOf(groups, t.id)
    if (!g || !isStack(g)) return true
    if (!inStack) return false
    if (g.id !== at.group.id) return true
    // The same tab group: any member but its own.
    return memberOf(groups, t.id)?.index !== at.index
  })
}

/**
 * Why Split ▸ cannot bring `other` (undefined: a new tab) beside `at`: `at` is in a tab group already holding its 16 tabs
 * and `other` is not one of them (a new tab or one from outside would be the 17th; a sibling only moves within). The key
 * command refuses the same with the same words (pane-commands.ts).
 */
export function besideBlocked(at: string, other: string | undefined, groups: readonly TabGroup[]): string | undefined {
  const g = groupOf(groups, at)
  if (!g || !isStack(g) || leavesOf(g.root).length < GROUP_CAPS.maxStack) return undefined
  return other !== undefined && leavesOf(g.root).includes(other) ? undefined : STACK_FULL_TEXT
}

/** A group's tabs (a split member's panes count one each, as its cap does). */
const tabsIn = (group: TabGroup): number => leavesOf(group.root).length

/**
 * Group ▸'s lists for a plain tab: the tab groups to join (a full one greyed), and what to make a new one with: plain
 * tabs and whole splits (the split becomes the new group's member, never full: a split's 8 panes and this tab are under
 * the group's 16), in strip order.
 */
export function groupTargets(
  tabId: string,
  tabs: readonly TabInfo[],
  groups: readonly TabGroup[]
): {
  join: Array<{ group: TabGroup; count: number; full: boolean }>
  with: TabInfo[]
  splits: Array<{ group: TabGroup; count: number }>
} {
  const join = groups
    .filter((g) => isStack(g))
    .map((group) => ({ group, count: tabsIn(group), full: tabsIn(group) + 1 > GROUP_CAPS.maxStack }))
    // In strip order, as the person sees them.
    .sort((a, b) => firstIndex(tabs, a.group) - firstIndex(tabs, b.group))
  const splits = groups
    .filter((g) => !isStack(g))
    .map((group) => ({ group, count: tabsIn(group) }))
    .sort((a, b) => firstIndex(tabs, a.group) - firstIndex(tabs, b.group))
  const plain = tabs.filter((t) => t.id !== tabId && isPaneKind(t.kind) && !groupOf(groups, t.id))
  return { join, with: plain, splits }
}

/**
 * Group split ▸'s lists for a plain split (its pane's menu or its strip tab's): the tab groups it can join as one
 * member (full when its panes would pass the group's tab cap) and the plain tabs to make a new group with.
 */
export function splitGroupTargets(
  split: TabGroup,
  tabs: readonly TabInfo[],
  groups: readonly TabGroup[]
): { join: Array<{ group: TabGroup; count: number; full: boolean }>; with: TabInfo[] } {
  const size = tabsIn(split)
  const join = groups
    .filter((g) => isStack(g))
    .map((group) => ({ group, count: tabsIn(group), full: tabsIn(group) + size > GROUP_CAPS.maxStack }))
    .sort((a, b) => firstIndex(tabs, a.group) - firstIndex(tabs, b.group))
  const plain = tabs.filter((t) => isPaneKind(t.kind) && !groupOf(groups, t.id))
  return { join, with: plain }
}

/** The split member holding `tabId` (its node), or undefined for a tab member or a tab outside tab groups. */
export function splitMemberOf(groups: readonly TabGroup[], tabId: string): { group: TabGroup; member: PaneSplit } | undefined {
  const m = memberOf(groups, tabId)
  return m && isStack(m.group) && !('tab' in m.member) ? { group: m.group, member: m.member } : undefined
}

function firstIndex(tabs: readonly TabInfo[], group: TabGroup): number {
  const members = new Set(leavesOf(group.root))
  const i = tabs.findIndex((t) => members.has(t.id))
  return i < 0 ? tabs.length : i
}
