// The tab strip's groups (design-tab-groups.md §3, §6): a tab group (a stack, one member shown at a
// time) and a split each take ONE strip tab, drawn for the member this view's strip tab stands for,
// with a ▾ list of every member. Pure, so the entries, the words and the drag arithmetic are
// unit-tested without a DOM.
import type { TabInfo, TabStatus } from '../../shared/ipc'
import { groupOf, isStack, leavesOf, type TabGroup } from '../../shared/tab-groups'
import { statusLabel } from '../status/strip-order'

/**
 * One strip entry: one plain tab, or a group with its members (in the tab order, which main keeps
 * contiguous). A group's entry sits where its first member is.
 */
export interface StripRun {
  group?: TabGroup
  tabs: TabInfo[]
}

/**
 * The strip in entries: one per plain tab, one per group. A group whose members are not contiguous
 * for a moment (a snapshot and a tab event crossing) still gives ONE entry, at its first member, so
 * the strip never shows the same group twice; the next snapshot puts the members back together.
 */
export function stripRuns(tabs: readonly TabInfo[], groups: readonly TabGroup[]): StripRun[] {
  const out: StripRun[] = []
  const byGroup = new Map<string, StripRun>()
  for (const tab of tabs) {
    const g = groupOf(groups, tab.id)
    if (!g) {
      out.push({ tabs: [tab] })
      continue
    }
    const run = byGroup.get(g.id)
    if (run) run.tabs.push(tab)
    else {
      const next: StripRun = { group: g, tabs: [tab] }
      byGroup.set(g.id, next)
      out.push(next)
    }
  }
  return out
}

/** An entry's key in the strip (its element's `data-strip-key`): the tab's id, or `group:<id>`. */
export function stripKey(run: StripRun): string {
  return run.group ? `group:${run.group.id}` : run.tabs[0]!.id
}

/** The key of the entry that holds `tabId` (a member's group, or the tab itself). */
export function stripKeyOf(groups: readonly TabGroup[], tabId: string): string {
  const g = groupOf(groups, tabId)
  return g ? `group:${g.id}` : tabId
}

/** A group's name as the strip shows it before any member: the person's name, else "Split". */
export function groupTitle(group: TabGroup): string {
  return group.name ?? 'Split'
}

/**
 * A group's label: the person's name; else, for a tab group, its first member's title (a new group
 * is unnamed and reads as the tab it was made from until the person renames it), and for a split
 * its members' titles joined with " + " (the strip cuts it with an ellipsis).
 */
export function groupLabel(group: TabGroup, titleOf: (tabId: string) => string): string {
  if (group.name !== undefined) return group.name
  const members = leavesOf(group.root)
  if (isStack(group)) return members.length > 0 ? titleOf(members[0]!) : 'Group'
  return members.map(titleOf).join(' + ')
}

/** What a group's strip tab says, visibly and to assistive tech. */
export interface StripTabWords {
  kind: 'stack' | 'split'
  /** ❐ for a tab group, ◫ for a split: the kind told by shape, never only by colour. */
  glyph: string
  /** The group's label (no shown-member suffix): the ▾ list's header and the caret's name use it. */
  label: string
  /** The tab's text: a tab group adds " · <shown member>" when that is not its first member. */
  text: string
  /** Members, for "▾ n". */
  count: number
  /** The `!` on "▾ n": a member this view does not show needs permission. */
  alert: boolean
  /** Those members in words (the accessible description), so a screen reader hears what the `!` shows. */
  asks?: string
  /** A zoomed split: "zoomed, n hidden" (drawn as ⤢ before the caret). */
  zoomText?: string
  /** The tab's accessible name: kind, text, count, and zoomed. */
  name: string
  /** The caret's accessible name. */
  caretLabel: string
}

/**
 * The words of a group's strip tab. `current` is the member the tab stands for (a tab group's
 * shown member; a split's focused or last focused pane). `active`: the group is the view's active
 * strip tab. `zoomTab`: this view zooms the split on that pane.
 *
 * The alert is raised only by a member the view does NOT show that needs permission: a tab group's
 * other members; a split's every member while the split is not the active strip tab, and a zoomed
 * split's hidden panes even while it is. Waiting for input does not count: it is a Claude tab's
 * resting state, and an alert lit by it would be lit nearly always (a team run's every member).
 */
export function stripTabWords(
  group: TabGroup,
  opts: {
    current: string
    active: boolean
    zoomTab?: string
    statusOf: (tabId: string) => TabStatus | undefined
    titleOf: (tabId: string) => string
  }
): StripTabWords {
  const stack = isStack(group)
  const members = leavesOf(group.root)
  const label = groupLabel(group, opts.titleOf)
  const zoomed = !stack && opts.zoomTab !== undefined && members.includes(opts.zoomTab)
  const hidden = stack
    ? members.filter((t) => t !== opts.current)
    : !opts.active
      ? members
      : zoomed
        ? members.filter((t) => t !== opts.zoomTab)
        : []
  const asking = hidden.filter((t) => opts.statusOf(t) === 'needs-permission')
  const text = stack && members[0] !== undefined && opts.current !== members[0] ? `${label} · ${opts.titleOf(opts.current)}` : label
  const zoomText = zoomed ? `zoomed, ${members.length - 1} hidden` : undefined
  const kindWord = stack ? 'Group' : 'Split'
  return {
    kind: stack ? 'stack' : 'split',
    glyph: stack ? '❐' : '◫',
    label,
    text,
    count: members.length,
    alert: asking.length > 0,
    ...(asking.length > 0 ? { asks: asking.map((t) => `${opts.titleOf(t)} ${statusLabel('needs-permission')}`).join(', ') } : {}),
    ...(zoomText !== undefined ? { zoomText } : {}),
    name: `${kindWord} ${text}, ${members.length} tabs${zoomed ? ', zoomed' : ''}`,
    caretLabel: `Members of ${label}`
  }
}

/**
 * Where a strip drop lands in the tab order. `others` are the strip's entries without the dragged
 * one, left to right, and `stripIndex` the drop's position among them (tab-drag.ts dropIndex over
 * their centres). The answer counts the TABS before that position, which is what main's
 * `tabs.reorder` takes: the index after the dragged tab (or block) was taken out. Counting entries
 * instead would drop a tab inside a group: with [G(a,b,c), X, Y, Z], Z dropped between X and Y is
 * strip position 2 but order position 4.
 */
export function orderIndexOf(stripIndex: number, others: readonly StripRun[]): number {
  let index = 0
  for (let i = 0; i < Math.min(stripIndex, others.length); i++) index += others[i]!.tabs.length
  return index
}

/**
 * Move left / right of the tab menu, by strip entries: a plain tab steps over a whole group, and a
 * group's entry moves as a block. The tab-order index for main's reorder (as orderIndexOf), or
 * undefined at the strip's end on that side.
 */
export function stepTarget(runs: readonly StripRun[], key: string, delta: -1 | 1): number | undefined {
  const from = runs.findIndex((r) => stripKey(r) === key)
  if (from < 0) return undefined
  const to = from + delta
  const others = runs.filter((_, i) => i !== from)
  if (to < 0 || to > others.length) return undefined
  return orderIndexOf(to, others)
}

/**
 * The flag colour an entry stands for at the strip's edge hint and in the overflow button: the
 * current member's, else the first flagged member's, so a flagged member hidden in a group is still
 * hinted when its group scrolls out of view.
 */
export function entryFlag<C extends string>(tabs: readonly { id: string; flag?: { color: C } }[], current: string): C | undefined {
  return tabs.find((t) => t.id === current)?.flag?.color ?? tabs.find((t) => t.flag !== undefined)?.flag?.color
}

// ── Kept until the pane's tests stop importing them; nothing in the app calls them any more. ──

/** The statuses a person must not miss, in words (role 6: never colour alone). */
const ASK: ReadonlySet<TabStatus> = new Set<TabStatus>(['waiting', 'needs-permission'])

/**
 * The handle's visible text, the segment's accessible label and its description. Shown: the name,
 * and "⤢ zoomed (n hidden)" when this view zooms the group (own or automatic). Label (D19's exact
 * form, the tests' hook): "Group <name or 'unnamed'>, <n> tabs[, zoomed]". Description: every member
 * waiting or needing permission, in words, so a screen reader hears what the dots show.
 */
export function handleWords(
  group: TabGroup,
  zoom: { zoomTab?: string; auto: boolean } | undefined,
  statusOf: (tabId: string) => TabStatus | undefined,
  labelOf: (tabId: string) => string
): { text: string; zoomText?: string; label: string; asks?: string } {
  const members = leavesOf(group.root)
  const hidden = zoom?.zoomTab !== undefined ? members.length - 1 : 0
  const zoomText = zoom?.zoomTab !== undefined ? `zoomed (${hidden} hidden)` : undefined
  const asks = members.flatMap((t) => {
    const s = statusOf(t)
    return s && ASK.has(s) ? [`${labelOf(t)} ${statusLabel(s)}`] : []
  })
  const label = `Group ${group.name ?? 'unnamed'}, ${members.length} tabs${zoomText ? ', zoomed' : ''}`
  return {
    text: groupTitle(group),
    ...(zoomText ? { zoomText } : {}),
    label,
    ...(asks.length > 0 ? { asks: asks.join(', ') } : {})
  }
}

/**
 * Whether a member dropped at `pointerX` left its segment (D9: dragging a member out detaches it;
 * inside the segment nothing reorders). `segment` is the segment's box on screen, the dragged
 * member's own slot included.
 */
export function leftSegment(segment: { left: number; right: number }, pointerX: number): boolean {
  return pointerX < segment.left || pointerX > segment.right
}
