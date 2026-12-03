// The tab strip's groups (design-tab-groups.md §3, §6): a tab group (a stack, one member shown at a
// time) and a split each take ONE strip tab, drawn for the member this view's strip tab stands for,
// with a ▾ list of every member. Pure, so the entries, the words and the drag arithmetic are
// unit-tested without a DOM.
import type { TabInfo, TabStatus } from '../../shared/ipc'
import { groupOf, isSplitMember, isStack, leavesOf, membersOf, type PaneNode, type TabGroup } from '../../shared/tab-groups'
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

/** A member's label: a tab's title, or a split member's panes' titles joined with " + " (as a split's label). */
export function memberLabel(member: PaneNode, titleOf: (tabId: string) => string): string {
  return leavesOf(member).map(titleOf).join(' + ')
}

/**
 * A group's label: the person's name; else, for a tab group, its first member's label (a new group
 * is unnamed and reads as the tab it was made from until the person renames it; a split member reads
 * "A + B"), and for a split its panes' titles joined with " + " (the strip cuts it with an ellipsis).
 */
export function groupLabel(group: TabGroup, titleOf: (tabId: string) => string): string {
  if (group.name !== undefined) return group.name
  if (isStack(group)) {
    const first = membersOf(group)[0]
    return first ? memberLabel(first, titleOf) : 'Group'
  }
  return leavesOf(group.root).map(titleOf).join(' + ')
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
  /** "▾ n": a tab group's members (a split member counts one), a split's panes. */
  count: number
  /** Its tabs, every pane counted (Close all's "n tabs"). */
  tabs: number
  /** The `!` on "▾ n": a tab this view does not show needs permission. */
  alert: boolean
  /** Those tabs in words (the accessible description), so a screen reader hears what the `!` shows. */
  asks?: string
  /** A zoomed split, or a tab group's zoomed shown split member: "zoomed, n hidden" (drawn as ⤢ before the caret). */
  zoomText?: string
  /** The tab's accessible name: kind, text, its tabs, and zoomed. */
  name: string
  /** The caret's accessible name. */
  caretLabel: string
}

/**
 * The words of a group's strip tab. `current` is the tab the strip tab stands for (in a tab group, a pane of the
 * shown member; in a split, its focused or last focused pane). `view`: what this view draws (see below).
 *
 * The alert is raised only by a tab the view does NOT show that needs permission: a tab group's other members' tabs,
 * the hidden panes of its shown split member while this view zooms it, and every pane of it while it draws another group; a split's every pane while the view draws
 * something else, and a zoomed split's hidden panes while it draws it. Waiting for input does not count: it is a
 * Claude tab's resting state, and an alert lit by it would be lit nearly always (a team run's every member).
 */
export function stripTabWords(
  group: TabGroup,
  opts: {
    current: string
    /**
     * The group this view draws and the pane it zooms (TabsPane's `zoom`), or undefined: decides which split panes are
     * on screen. Taken from what the view shows, not from the highlighted tab, which is null while its keys are off.
     */
    view: { groupId: string; zoomTab?: string } | undefined
    statusOf: (tabId: string) => TabStatus | undefined
    titleOf: (tabId: string) => string
  }
): StripTabWords {
  const stack = isStack(group)
  const tabs = leavesOf(group.root)
  const label = groupLabel(group, opts.titleOf)
  const onScreen = opts.view?.groupId === group.id
  const zoomTab = onScreen ? opts.view?.zoomTab : undefined
  let hidden: string[]
  let count: number
  let text = label
  let zoomed: boolean
  let zoomHidden: number
  if (stack) {
    const members = membersOf(group)
    const at = Math.max(0, members.findIndex((m) => leavesOf(m).includes(opts.current)))
    const shown = members[at]
    const shownTabs = shown ? leavesOf(shown) : []
    // A zoom names a pane of the shown member only when that member is a split.
    zoomed = shown !== undefined && isSplitMember(shown) && zoomTab !== undefined && shownTabs.includes(zoomTab)
    zoomHidden = zoomed ? shownTabs.length - 1 : 0
    // Off screen, a shown split member counts as a split does: every pane, the one the tab stands for included (a
    // tab member's own status is the tab's dot instead).
    const offSplit = !onScreen && shown !== undefined && isSplitMember(shown)
    hidden = tabs.filter((t) => !shownTabs.includes(t) || (zoomed && t !== zoomTab) || offSplit)
    count = members.length
    if (at > 0 && shown) text = `${label} · ${memberLabel(shown, opts.titleOf)}`
  } else {
    zoomed = zoomTab !== undefined && tabs.includes(zoomTab)
    zoomHidden = zoomed ? tabs.length - 1 : 0
    hidden = !onScreen ? tabs : zoomed ? tabs.filter((t) => t !== zoomTab) : []
    count = tabs.length
  }
  const asking = hidden.filter((t) => opts.statusOf(t) === 'needs-permission')
  const zoomText = zoomed ? `zoomed, ${zoomHidden} hidden` : undefined
  const kindWord = stack ? 'Group' : 'Split'
  return {
    kind: stack ? 'stack' : 'split',
    glyph: stack ? '❐' : '◫',
    label,
    text,
    count,
    tabs: tabs.length,
    alert: asking.length > 0,
    ...(asking.length > 0 ? { asks: asking.map((t) => `${opts.titleOf(t)} ${statusLabel('needs-permission')}`).join(', ') } : {}),
    ...(zoomText !== undefined ? { zoomText } : {}),
    name: `${kindWord} ${text}, ${tabs.length} tabs${zoomed ? ', zoomed' : ''}`,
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
