// The tab menu's items (TabBar.tsx), DOM-free so unit tests pin what each tab and view gets: a plain
// tab, a tab group's or a split's member (its menu opens from the group's strip tab, followed by the
// group's own items), and a guest's view. TabBar draws each item; this file decides which and in
// what order, and the lists of the Split ▸ and Group ▸ submenus.
import type { TabInfo } from '../../shared/ipc'
import { groupOf, isPaneKind, leavesOf, type TabGroup } from '../../shared/tab-groups'
import type { TabControls } from '../guests/tab-access-model'
import { isStackGroup } from './strip-groups'

/** A tab group's member limit (shared/tab-groups.ts); Group ▸ lists a full group greyed with this reason. */
export const MAX_STACK_MEMBERS = 16
export const STACK_FULL_TEXT = `A group holds at most ${MAX_STACK_MEMBERS} tabs.`

/** One item of a tab's own menu, in the order drawn. */
export type TabMenuItemId =
  | 'move-left'
  | 'move-right'
  | 'rename'
  | 'split'
  | 'group'
  | 'ungroup'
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
 * The items of a tab's own menu. `canStack`: the view can make groups (TabBar has the handler);
 * `canDock`: Move to Terminal panel is offered; `step`: whether Move left / right has somewhere to go
 * (by strip entries: a member's menu moves its whole group). Room, toggles and share are listed
 * whenever the view's controls have them: they draw nothing for a tab with no entries of their kind.
 */
export function tabMenuItems(
  tab: TabInfo,
  groups: readonly TabGroup[],
  controls: TabControls,
  opts: { canStack: boolean; canDock: boolean; step: { left: boolean; right: boolean } }
): TabMenuItemSpec[] {
  const items: TabMenuItemSpec[] = []
  const has = (id: Parameters<TabControls['menu']['has']>[0]): boolean => controls.menu.has(id)
  const group = groupOf(groups, tab.id)
  if (has('move')) {
    items.push({ id: 'move-left', disabled: !opts.step.left }, { id: 'move-right', disabled: !opts.step.right })
  }
  if (has('rename') && tab.kind === 'claude') items.push({ id: 'rename' })
  if (has('split') && isPaneKind(tab.kind)) items.push({ id: 'split' })
  // Grouping is the owner's (an arrangement, like the group items): a member gets Ungroup, a plain
  // pane tab Group ▸ (to make or join a tab group; a split is joined with Split ▸).
  if (controls.groupMenu && group) items.push({ id: 'ungroup' })
  else if (controls.groupMenu && opts.canStack && isPaneKind(tab.kind)) items.push({ id: 'group' })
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
  const stack = isStackGroup(group)
  return [
    { id: 'rename-group', label: stack ? 'Rename group…' : 'Rename split…' },
    ...(stack ? [] : [{ id: 'equalize', label: 'Equalize' } as const]),
    { id: 'ungroup-all', label: 'Ungroup all' },
    { id: 'close-all', label: `Close all (${members} ${members === 1 ? 'tab' : 'tabs'})…` }
  ]
}

/**
 * Split ▸'s list of the other tabs (each brought to the right of or below the right-clicked one):
 * every pane tab but this one, leaving out tab group members (a tab is in a group, a split or
 * neither; a group member is reached through its group).
 */
export function splitTargets(tabId: string, tabs: readonly TabInfo[], groups: readonly TabGroup[]): TabInfo[] {
  return tabs.filter((t) => {
    if (t.id === tabId || !isPaneKind(t.kind)) return false
    const g = groupOf(groups, t.id)
    return !g || !isStackGroup(g)
  })
}

/** Group ▸'s lists: the tab groups to join (a full one greyed) and the plain tabs to make a new one with. */
export function groupTargets(
  tabId: string,
  tabs: readonly TabInfo[],
  groups: readonly TabGroup[]
): { join: Array<{ group: TabGroup; count: number; full: boolean }>; with: TabInfo[] } {
  const join = groups
    .filter(isStackGroup)
    .map((group) => {
      const count = leavesOf(group.root).length
      return { group, count, full: count >= MAX_STACK_MEMBERS }
    })
    // In strip order, as the person sees them.
    .sort((a, b) => firstIndex(tabs, a.group) - firstIndex(tabs, b.group))
  const plain = tabs.filter((t) => t.id !== tabId && isPaneKind(t.kind) && !groupOf(groups, t.id))
  return { join, with: plain }
}

function firstIndex(tabs: readonly TabInfo[], group: TabGroup): number {
  const members = new Set(leavesOf(group.root))
  const i = tabs.findIndex((t) => members.has(t.id))
  return i < 0 ? tabs.length : i
}
