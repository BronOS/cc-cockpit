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
  /** A pane of a tab group's split member: that member's node id (the row is drawn indented under its heading). */
  inSplit?: string
}

/**
 * A tab group's split member's heading in the ▾ list ("◫ Split"): it stands for the split (a click shows it, its menu
 * is the split's), and its panes follow as their own rows, each a member row like any other.
 */
export interface SplitHeading {
  heading: { node: string; panes: string[] }
  /** Its panes' labels joined with " + ": what the heading's accessible name says the split holds. */
  label: string
  /** The strip tab stands for one of its panes (the split is the group's shown member). */
  current: boolean
}

/** One row of the ▾ list: a member (a tab member, a split's pane, or a pane under a split heading), or a heading. */
export type ListRow = MemberRow | SplitHeading

export const isHeading = (row: ListRow): row is SplitHeading => 'heading' in row

/** A split heading's accessible name: "Split A + B", and the current word when the split is the shown member. */
export function splitHeadingName(row: SplitHeading, current: string): string {
  return `Split ${row.label}${row.current ? `, ${current}` : ''}`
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
): ListRow[] {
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
  // A split's rows are its panes; a tab group's, its members: a split member is its heading, then its panes' rows.
  const members: PaneNode[] = isStack(group) ? membersOf(group) : leavesOf(group.root).map((tab) => ({ tab }))
  return members.flatMap((member): ListRow[] => {
    if (!isSplitMember(member)) {
      const row = tabRow(memberTab(member))
      return row ? [row] : []
    }
    const panes = leavesOf(member).flatMap((id) => {
      const row = tabRow(id)
      return row ? [{ ...row, inSplit: member.id }] : []
    })
    if (panes.length === 0) return []
    const heading: SplitHeading = {
      heading: { node: member.id, panes: panes.map((p) => p.tabId) },
      label: panes.map((p) => p.label).join(' + '),
      current: panes.some((p) => p.current)
    }
    return [heading, ...panes]
  })
}

/**
 * A row's accessible name: label, status, the current word, then its marks. A page's unsaved changes are said once: its
 * status words already are "unsaved changes" (memberStatusWords), so the dirty mark adds nothing there.
 */
export function memberRowName(row: MemberRow, current: string): string {
  const words = [
    row.label,
    row.statusWords,
    row.current ? current : undefined,
    row.flag ? `flagged ${FLAG_COLOR_LABEL[row.flag].toLowerCase()}${row.flagNote ? `: ${row.flagNote}` : ''}` : undefined,
    row.dirty && row.statusWords !== 'unsaved changes' ? 'unsaved changes' : undefined,
    row.unseen ? 'not seen yet' : undefined,
    row.room !== undefined ? `room member ${row.room}` : undefined,
    row.held?.words,
    row.toggles
  ]
  return words.filter((w) => w !== undefined).join(', ')
}
