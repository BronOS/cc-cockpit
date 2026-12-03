// The ▾ list of a group's strip tab (design-tab-groups.md §3): a header, then one row per member
// with its status in words and its own marks, the current member said in words too. Pure, so the
// rows are unit-tested without a DOM; TabBar draws them.
import type { SessionDetail, TabInfo, TabStatus } from '../../shared/ipc'
import type { TabKind } from '../../shared/types'
import { isSplitMember, isStack, leavesOf, membersOf, memberTab, type PaneNode, type TabGroup } from '../../shared/tab-groups'
import { FLAG_COLOR_LABEL, type FlagColor } from '../../shared/tab-flag'
import type { TabToggleCatalog } from '../../shared/tab-toggles'
import { statusLabel } from '../status/strip-order'
import { tabLabel } from './tab-label'
import { heldBadge, roomMarker } from './tab-room'
import { markerWords, toggleMarkers } from './tab-toggles'

/** One member's row. */
export interface MemberRow {
  tabId: string
  kind: TabKind
  label: string
  /** A Claude member's status (the row's dot); none for the other kinds, whose glyph says the kind. */
  status?: TabStatus
  /** The status in words, for every kind: what the dot or glyph shows, never colour alone. */
  statusWords: string
  /** The member this view's strip tab stands for. */
  current: boolean
  /** The person's flag colour and note, as on a plain tab. */
  flag?: FlagColor
  flagNote?: string
  dirty: boolean
  unseen: boolean
  /** The room member's name (the tab's room marker). */
  room?: string
  /** Held room messages, as the badge's text and its words: a mark here, delivered from the tab itself. */
  held?: { text: string; words: string }
  /** The plugin switches that are on, in words. */
  toggles?: string
  /**
   * A tab group's split member: its node id and panes (reading order). The row stands for the split (`tabId` is its
   * first pane, the member's representative): its status is its most urgent pane's (`lead`, whose dot the row draws),
   * its marks are shown once each if any pane has them, and `markPanes` names the pane each mark is on.
   */
  split?: { node: string; panes: string[]; lead: string }
  markPanes?: { flag?: string; dirty?: string; unseen?: string; room?: string; held?: string }
}

/**
 * A member's status in words: a Claude tab's status; a shell or command tab running, exited or not
 * started; a page tab "unsaved changes" or "page".
 */
export function memberStatusWords(tab: TabInfo, detail: SessionDetail | undefined): string {
  if (tab.kind === 'claude') return detail ? statusLabel(detail.status) : 'starting'
  if (tab.kind === 'page') return tab.dirty ? 'unsaved changes' : 'page'
  if (tab.notStarted) return 'not started'
  return tab.exit ? 'exited' : 'running'
}

/** "shown" for a tab group's current member, "focused" for a split's. */
export function currentWord(group: TabGroup): 'shown' | 'focused' {
  return isStack(group) ? 'shown' : 'focused'
}

/**
 * The header and the menu's accessible name. `label` is strip-groups.ts groupLabel. A split's
 * header names it only when the person did (its default label is the members' names, listed below).
 */
export function memberListHeader(group: TabGroup, label: string): { text: string; name: string } {
  if (isStack(group)) return { text: `❐ Group "${label}"`, name: `Group ${label}` }
  return { text: group.name !== undefined ? `◫ Split "${group.name}"` : '◫ Split', name: `Split ${label}` }
}

/** The rows, in member order (a member this view cannot see is not in `tabs` and gets no row). */
export function memberRows(
  group: TabGroup,
  tabs: readonly TabInfo[],
  current: string,
  sessions: ReadonlyMap<string, SessionDetail>,
  toggles: TabToggleCatalog | null
): MemberRow[] {
  const tabRow = (id: string): MemberRow | undefined => {
    const tab = tabs.find((t) => t.id === id)
    if (!tab) return undefined
    const detail = sessions.get(id)
    const room = roomMarker(tab, detail)
    const held = heldBadge(tab, detail)
    const words = markerWords(toggleMarkers(tab, toggles))
    return {
      tabId: id,
      kind: tab.kind,
      label: tabLabel(tab, detail?.title, detail?.name),
      statusWords: memberStatusWords(tab, detail),
      current: id === current,
      dirty: tab.dirty === true,
      unseen: tab.unseen === true,
      ...(detail ? { status: detail.status } : {}),
      ...(tab.flag ? { flag: tab.flag.color, ...(tab.flag.note ? { flagNote: tab.flag.note } : {}) } : {}),
      ...(room ? { room: room.name } : {}),
      // The badge's first tooltip line is the count in words ("2 room messages waiting"); its click
      // text is the strip's, not a row's.
      ...(held ? { held: { text: held.text, words: held.tooltip.split('\n')[0]! } } : {}),
      ...(words !== undefined ? { toggles: words } : {})
    }
  }
  // A split's rows are its panes; a tab group's, its members (a split member is one row).
  const members: PaneNode[] = isStack(group) ? membersOf(group) : leavesOf(group.root).map((tab) => ({ tab }))
  return members.flatMap((member): MemberRow[] => {
    if (!isSplitMember(member)) {
      const row = tabRow(memberTab(member))
      return row ? [row] : []
    }
    const panes = leavesOf(member).flatMap((id) => {
      const row = tabRow(id)
      return row ? [row] : []
    })
    return panes.length > 0 ? [splitRow(member.id, panes)] : []
  })
}

/** How urgent a status is for a split member's row (lower first); a pane with no status comes last. */
const URGENCY: Record<TabStatus, number> = { 'needs-permission': 0, working: 1, waiting: 2, starting: 3, idle: 4, ended: 5 }

/** One row for a split member, from its panes' rows (reading order). */
function splitRow(node: string, panes: readonly MemberRow[]): MemberRow {
  const lead = [...panes].sort((a, b) => (a.status ? URGENCY[a.status] : 9) - (b.status ? URGENCY[b.status] : 9))[0]!
  const same = panes.every((p) => p.statusWords === lead.statusWords)
  const flagged = panes.find((p) => p.flag !== undefined)
  const dirty = panes.find((p) => p.dirty)
  const unseen = panes.find((p) => p.unseen)
  const room = panes.find((p) => p.room !== undefined)
  const held = panes.find((p) => p.held !== undefined)
  const markPanes = {
    ...(flagged ? { flag: flagged.label } : {}),
    ...(dirty ? { dirty: dirty.label } : {}),
    ...(unseen ? { unseen: unseen.label } : {}),
    ...(room ? { room: room.label } : {}),
    ...(held ? { held: held.label } : {})
  }
  return {
    tabId: panes[0]!.tabId,
    kind: lead.kind,
    label: panes.map((p) => p.label).join(' + '),
    statusWords: same || panes.length === 1 ? lead.statusWords : `${lead.statusWords} (${lead.label})`,
    current: panes.some((p) => p.current),
    dirty: dirty !== undefined,
    unseen: unseen !== undefined,
    split: { node, panes: panes.map((p) => p.tabId), lead: lead.tabId },
    ...(lead.status ? { status: lead.status } : {}),
    ...(flagged?.flag ? { flag: flagged.flag, ...(flagged.flagNote ? { flagNote: flagged.flagNote } : {}) } : {}),
    ...(room?.room !== undefined ? { room: room.room } : {}),
    ...(held?.held ? { held: held.held } : {}),
    ...(Object.keys(markPanes).length > 0 ? { markPanes } : {})
  }
}

/**
 * A row's accessible name: label, status, the current word, then its marks. A page's unsaved changes are said once: its
 * status words already are "unsaved changes" (memberStatusWords), so the dirty mark adds nothing there.
 */
export function memberRowName(row: MemberRow, current: string): string {
  // A split member's mark says which of its panes it is on.
  const on = (pane: string | undefined): string => (row.split && pane !== undefined ? ` on ${pane}` : '')
  const words = [
    row.label,
    row.statusWords,
    row.current ? current : undefined,
    row.flag ? `flagged ${FLAG_COLOR_LABEL[row.flag].toLowerCase()}${row.flagNote ? `: ${row.flagNote}` : ''}${on(row.markPanes?.flag)}` : undefined,
    row.dirty && !row.statusWords.startsWith('unsaved changes') ? `unsaved changes${on(row.markPanes?.dirty)}` : undefined,
    row.unseen ? `not seen yet${on(row.markPanes?.unseen)}` : undefined,
    row.room !== undefined ? `room member ${row.room}${on(row.markPanes?.room)}` : undefined,
    row.held ? `${row.held.words}${on(row.markPanes?.held)}` : undefined,
    row.toggles
  ]
  return words.filter((w) => w !== undefined).join(', ')
}
