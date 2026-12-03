// The split view's commands (D10 chords and the palette; ids in main/commands/command-registry.ts),
// as handlers over a small context, so the rules (what a chord does in a zoomed group, with the keys
// off, at the group's edge) are unit-tested without a window. TabsPane gives the context.
import type { CommandsView, GroupsReply } from '../../shared/ipc'
import { parseInGroupCommandId, parseTabCommandId } from '../../shared/tab-commands'
import { TOGGLE_FLAG_COMMAND } from '../../shared/tab-flag'
import { chordFromEvent, splitChord, type KeyEventLike } from '../../shared/keys'
import type { CommandContext, CommandHandler } from '../commands/keybindings'
import { GROUP_CAPS, groupOf, isSplitMember, isStack, leavesOf, memberOf, neighbour, type GroupRefusalReason, type PaneEdge, type PlaceIntent, type TabGroup } from '../../shared/tab-groups'
import type { PaneView } from '../state/groups-state'
import type { TabsAction, TabsState } from '../state/tabs-store'
import { equalizeSplits, nudgePane } from './pane-layout'

/** How far one resize chord moves a divider, as a share of its split. */
export const RESIZE_STEP = 0.05

export interface PaneCommandContext {
  state(): TabsState
  /** What this view shows now (paneView with the automatic zoom applied). */
  view(): PaneView
  dispatch(action: TabsAction): void
  place(intent: PlaceIntent): Promise<GroupsReply>
  remove(tabId: string): Promise<GroupsReply>
  dissolve(groupId: string): Promise<GroupsReply>
  resize(groupId: string, splitId: string, sizes: number[]): Promise<GroupsReply>
  /** This view's own edit of `tabId` is on the way (selectionAfterSnapshot's intent). */
  intend(tabId: string, intent: 'leave' | 'stay'): void
  /**
   * Read before this view's own edit that keeps showing `tabId` (its Ungroup): what to call once the
   * edit is in, so main hears again that the view shows it (main moved its record of this view to the
   * group's next member when the member left, as for a change made elsewhere).
   */
  keptShown(tabId: string): () => void
  /** Split right / down of `tabId`: the New tab menu at the new pane (D13). */
  openSplit(tabId: string, edge: 'right' | 'down'): void
  /** Show Tab Beside…: a tab picker; the pick goes beside `tabId`. */
  openBeside(tabId: string, edge: 'right' | 'down'): void
  /** The smallest share a pane may get along `axis` in this view (D5: 20x5 cells, 10%). */
  minShare(axis: 'row' | 'column'): number
  /** Tell the person why nothing happened (the strip's error line). */
  report(message: string): void
  /**
   * A pane focus chord settled on `tabId`: once this view's selection has committed, the keyboard goes
   * to that pane (its terminal, or its frame) if it is still the focused one, by the shell's own focus
   * call. Asked even when the selection ends where it began (the external review's CRITICAL, round 4):
   * the check before a frame's chord picks the frame's pane, the chord then selects the pane the state
   * still called active, React batches the two, no `focused` prop changes, no focus effect runs, and
   * the keys stayed in the frame while the outline showed the destination.
   */
  focusPane(tabId: string): void
}

/** What the active tab's own commands act through (TabsPane's actions). */
export interface ActiveTabContext {
  state(): TabsState
  close(tabId: string): void
  toggleFlag(tabId: string): void
}

/**
 * Close Tab (Cmd+W) and the flag chord, for the focused pane: the tab a chord typed in a page frame
 * names (`run.tabId`, design-split-pages.md §4), else the view's `activeId`. Cmd+W in the file pane
 * beside Claude closes the file, never the Claude pane the state still calls active (the shell's
 * pick of the file reaches the state only at the next render, the chord runs now). D23 R1: while the
 * keys are off (D18) the active tab is one the person did not pick and the strip shows none
 * selected; neither acts on it.
 */
export function activeTabHandlers(ctx: ActiveTabContext): Record<string, CommandHandler> {
  const onTab =
    (act: (tabId: string) => void) =>
    (run?: CommandContext): void => {
      const s = ctx.state()
      const id = run?.tabId ?? s.activeId
      if (id && !s.keysOff) act(id)
    }
  return { 'tab.close': onTab(ctx.close), [TOGGLE_FLAG_COMMAND]: onTab(ctx.toggleFlag) }
}

/** The key of a key event without its modifiers, spelled as a chord names it (`left`, `h`), or null for a lone modifier. */
function keyOfEvent(e: KeyEventLike): string | null {
  const chord = chordFromEvent(e)
  return chord === null ? null : (splitChord(chord)?.key ?? null)
}

/** A KeyboardEvent `code` as Chromium spells one (`KeyH`, `ArrowLeft`, `Digit1`). */
const KEY_CODE_PATTERN = /^[A-Za-z0-9]{1,32}$/

/**
 * The keys of pane chords that came from outside the shell's document (main's `commands.trigger`
 * from a page tab's frame or a webview panel, the web shell's forwarded chords), held so their
 * auto-repeat is swallowed (the external review's MAJOR). The shell's own keydown path holds the
 * chord's `code` until its keyup (TabsPane `swallow`); a forwarded one holds the physical `code` that
 * came with it and the key its canonical text names: Ctrl+Alt+Left held in a file pane moves the keys
 * to the terminal, the person lets go of Ctrl and Alt first, and the arrow's repeats now reach the
 * shell's document, where without this they would go into the terminal (a Claude prompt's cursor, its
 * choices). The code is what holds on any layout (round 2: on Dvorak Ctrl+Alt+H is the chord `h`, by
 * the code, and the same key repeats as `d` once the modifiers are up); the name covers a chord that
 * came with no usable code (a page in the web shell sent none). Matching either swallows more
 * repeats, never fewer: the safe side. Only repeats are swallowed: the keyup may have gone to the
 * frame, never to the shell, so a fresh press of the key (no repeat) ends the hold and is the
 * person's, as is a keyup or a window blur.
 */
export class HeldChordKeys {
  private held: Array<{ key: string | undefined; code: string | undefined }> = []

  /**
   * A pane chord forwarded to the shell ran: hold its key (`ctrl+alt+left` holds `left`) and the
   * physical `code` it was typed with, when one came that looks like a code.
   */
  hold(chord: string, code?: unknown): void {
    const named = splitChord(chord)?.key
    const key = named ? named : undefined
    const physical = typeof code === 'string' && KEY_CODE_PATTERN.test(code) ? code : undefined
    if (key === undefined && physical === undefined) return
    // The same chord pressed twice in a frame (its keyups went to the frame, never here) holds it once:
    // a duplicate would outlive the fresh press that ends the hold (round 3's MAJOR, with `swallows`).
    if (this.held.some((h) => h.key === key && h.code === physical)) return
    this.held.push({ key, code: physical })
  }

  /**
   * Whether this keydown is an auto-repeat of a held key (swallow it); a fresh press ends the hold,
   * every record it matches: one left behind would swallow the repeats of the person's own press
   * (round 3's MAJOR: the chord typed twice in a frame, then a click on a terminal and an arrow held
   * there).
   */
  swallows(e: KeyEventLike & { repeat: boolean }): boolean {
    if (this.held.length === 0) return false
    const matches = this.matches(e)
    if (!this.held.some(matches)) return false
    if (e.repeat) return true
    this.held = this.held.filter((h) => !matches(h))
    return false
  }

  /** A keyup in the shell's document: that key is no longer held. */
  released(e: KeyEventLike): void {
    if (this.held.length === 0) return
    const matches = this.matches(e)
    this.held = this.held.filter((h) => !matches(h))
  }

  /** The window lost the keyboard: no keyup will come here, nothing is held. */
  clear(): void {
    this.held = []
  }

  private matches(e: KeyEventLike): (h: { key: string | undefined; code: string | undefined }) => boolean {
    const key = keyOfEvent(e)
    return (h) => (h.code !== undefined && e.code === h.code) || (h.key !== undefined && key === h.key)
  }
}

/** What a new-tab command opens, as `tabs.create` takes it (without `beside`). */
export type NewTabKind = { kind: 'claude' } | { kind: 'shell' } | { kind: 'command'; level: 'app' | 'project'; entryId: string }

/** The tab a new-tab command id opens: New Claude Tab, New Shell Tab, a menu entry's command; else undefined. */
export function newTabOfCommand(id: string): NewTabKind | undefined {
  if (id === 'tab.newClaude') return { kind: 'claude' }
  if (id === 'tab.newShell') return { kind: 'shell' }
  const entry = parseTabCommandId(id)
  return entry ? { kind: 'command', level: entry.level, entryId: entry.entryId } : undefined
}

/** What New tab in Group acts through (TabsPane). */
export interface InGroupContext {
  state(): TabsState
  /** The pane's rect in pixels as this view draws it (TabsPane's paneSize). */
  paneSize(tabId: string): { w: number; h: number }
  /** Whether splitting `tabId` on `edge` leaves both halves big enough here (splitFits, D5). */
  fits(tabId: string, edge: 'right' | 'down'): boolean
  /** Open the tab; with `beside`, placed there by main in the same step (Split Right / Down's menu path). */
  create(what: NewTabKind, beside?: { tabId: string; edge: 'right' | 'down' }): void
  /** Tell the person why nothing happened (the strip's error line). */
  report(message: string): void
}

/**
 * Where New tab in Group puts the new pane beside a pane of `size` (pixels): to the right when it is
 * wider than tall, since cells are about twice as tall as wide and pixels are what the person sees;
 * else below. The other edge when that one does not fit; undefined when neither does.
 */
export function inGroupEdge(size: { w: number; h: number }, fits: (edge: 'right' | 'down') => boolean): 'right' | 'down' | undefined {
  const first = size.w > size.h ? 'right' : 'down'
  const second = first === 'right' ? 'down' : 'right'
  if (fits(first)) return first
  return fits(second) ? second : undefined
}

export const TOO_SMALL_TO_SPLIT = 'Too small to split: each pane needs at least 20 columns and 5 rows.'

/**
 * Why a new tab beside `tabId` cannot be placed (Split right / down's New tab menu and chords, New tab in
 * Split): the new tab joins `tabId`'s split, a tab group's split member, or a tab member made a split
 * member in place, and in a tab group it counts in the group's tabs as well: 16 tabs a group, 8 panes a
 * split. Checked before anything opens: main creates the tab first and would leave it a plain tab outside
 * the group, with no word, when the placing is then refused.
 */
export function splitCapRefusal(groups: readonly TabGroup[], tabId: string): GroupRefusalReason | undefined {
  const ref = memberOf(groups, tabId)
  if (!ref) return undefined
  if (isStack(ref.group) && leavesOf(ref.group.root).length >= GROUP_CAPS.maxStack) return 'stack-full'
  if (isSplitMember(ref.member) && leavesOf(ref.member).length >= GROUP_CAPS.maxPanes) return 'full'
  return undefined
}

/**
 * The "… in Group" commands of the table (`tab.inGroup.<base>`, design-split-pages.md §4 "New tab in
 * Group"): open the base's tab beside the focused pane (the frame's tab a chord names, else
 * `activeId`) with no menu. A plain focused tab forms a new group. Refused on the strip's error line,
 * with nothing opened, when the group is full or neither edge fits (main would otherwise open the
 * tab plain). With the keys off (D18, D23 R1) nothing, like every command on the active tab. With no
 * tab at all there is nothing to be beside, so the tab opens plain, as its base would.
 * Rebuilt from each table like tabCommandHandlers, so a removed entry's derived command goes too.
 */
export function inGroupHandlers(view: CommandsView, ctx: InGroupContext): Record<string, CommandHandler> {
  const out: Record<string, CommandHandler> = {}
  for (const c of view.commands) {
    const base = parseInGroupCommandId(c.id)
    const what = base === undefined ? undefined : newTabOfCommand(base)
    if (!what) continue
    out[c.id] = (run?: CommandContext): void => {
      const s = ctx.state()
      if (s.keysOff) return
      const target = run?.tabId ?? s.activeId
      if (target === null) {
        ctx.create(what)
        return
      }
      const cap = splitCapRefusal(s.groups, target)
      if (cap) {
        ctx.report(refusalText(cap))
        return
      }
      const edge = inGroupEdge(ctx.paneSize(target), (e) => ctx.fits(target, e))
      if (!edge) {
        ctx.report(TOO_SMALL_TO_SPLIT)
        return
      }
      ctx.create(what, { tabId: target, edge })
    }
  }
  return out
}

const ARROWS: ReadonlyArray<[string, PaneEdge]> = [
  ['Left', 'left'],
  ['Right', 'right'],
  ['Up', 'up'],
  ['Down', 'down']
]

/** What a refusal from main means to the person. */
export function refusalText(reason: GroupRefusalReason): string {
  switch (reason) {
    case 'full':
      return `A split holds at most ${GROUP_CAPS.maxPanes} panes.`
    case 'stack-full':
      return `A group holds at most ${GROUP_CAPS.maxStack} tabs.`
    case 'too-deep':
      return `Panes nest at most ${GROUP_CAPS.maxDepth} splits deep.`
    case 'too-many-groups':
      return `A project holds at most ${GROUP_CAPS.maxGroups} groups and splits.`
    case 'same-tab':
      return 'A tab cannot be grouped or split with itself.'
    case 'grouped':
      return 'That tab is already in a group or a split (Ungroup it first).'
    case 'not-a-stack':
      return 'Tabs join a group, not a split (use Split ▸ for a split).'
    case 'in-stack':
      return 'That tab is in a group (Ungroup it first).'
    case 'unknown-tab':
    case 'unknown-group':
    case 'unknown-split':
      return 'That tab or group is gone (changed in another view?).'
    case 'not-a-pane':
      return 'That tab cannot be grouped or split.'
    case 'docked':
      return 'A Terminal panel tab cannot be grouped or split.'
    case 'bad-name':
      return 'That name cannot be used (1-60 characters, no control characters).'
    default:
      return 'The panes could not be changed.'
  }
}

/**
 * Every pane command's handler. Each acts on "the focused pane": the tab a chord typed in a page
 * frame names (`run.tabId`, design-split-pages.md §4; the shell picked that pane just before, but its
 * state reaches `ctx.state()` only at the next render), else the view's `activeId`.
 */
export function paneCommandHandlers(ctx: PaneCommandContext): Record<string, CommandHandler> {
  const focused = (run?: CommandContext): string | null => run?.tabId ?? ctx.state().activeId
  const done = (p: Promise<GroupsReply>): void => {
    p.then(
      (r) => {
        if (!r.ok) ctx.report(refusalText(r.reason))
      },
      (err: unknown) => ctx.report(err instanceof Error ? err.message : String(err))
    )
  }
  const split =
    (edge: 'right' | 'down', open: (tabId: string, edge: 'right' | 'down') => void) =>
    (run?: CommandContext): void => {
      const id = focused(run)
      if (id !== null) open(id, edge)
    }
  const handlers: Record<string, CommandHandler> = {
    'pane.splitRight': split('right', ctx.openSplit),
    'pane.splitDown': split('down', ctx.openSplit),
    'pane.showBesideRight': split('right', ctx.openBeside),
    'pane.showBesideDown': split('down', ctx.openBeside),
    // Ungroup: the focused tab leaves its group or split and, as the menu's Ungroup, stays the view's
    // selection with its keys (the person's own act on the tab they look at). A pane of a tab group's
    // split member leaves the whole group, a plain tab after its block.
    'pane.moveOut': (run) => {
      const activeId = focused(run)
      if (activeId === null || !groupOf(ctx.state().groups, activeId)) return
      ctx.intend(activeId, 'stay')
      const resend = ctx.keptShown(activeId)
      done(
        ctx.remove(activeId).then((r) => {
          if (r.ok) resend()
          return r
        })
      )
    },
    'pane.zoom': (run) => {
      const activeId = focused(run)
      const view = ctx.view()
      if (activeId === null || !view.group) return
      if (view.auto) {
        ctx.report('This view is too small to show these panes side by side; it shows the focused one.')
        return
      }
      ctx.dispatch({ type: 'zoom', groupId: view.zoomKey ?? view.group.id, tabId: view.zoomTab === undefined ? activeId : null })
    },
    'pane.equalize': () => {
      const group = ctx.view().group
      if (!group) return
      for (const { splitId, sizes } of equalizeSplits(group.root)) done(ctx.resize(group.id, splitId, sizes))
    },
    // Ungroup All: the split or tab group the view shows (for a split member's pane, its tab group:
    // the strip tab's Ungroup all, which makes the member a split of its own).
    'pane.ungroup': () => {
      const view = ctx.view()
      const group = view.stack ?? view.group
      if (group) done(ctx.dissolve(group.id))
    }
  }
  // D23 R1: while the keys are off (D18), activeId names a pane the person did not pick and the strip
  // shows nothing selected, so a command acting on "the focused pane" does nothing: a ⌘⇧X or a split
  // meant for the pane that left must not land on the one that took its space (and move-out would
  // even hand the keys to a third). Focus chords are the way back; Equalize and Ungroup act on the
  // group the view shows, which the person sees.
  const onFocused = (handler: CommandHandler) => (run?: CommandContext): void => {
    if (!ctx.state().keysOff) handler(run)
  }
  for (const name of ['pane.splitRight', 'pane.splitDown', 'pane.showBesideRight', 'pane.showBesideDown', 'pane.moveOut', 'pane.zoom']) {
    handlers[name] = onFocused(handlers[name]!)
  }
  for (const [name, dir] of ARROWS) {
    // Focus: the spatial neighbour, no wrap. A chord also turns the keys back on after D3 took them
    // off (staying on the same pane at the group's edge), and unzooms first: the person is moving
    // between panes, which a zoom hides. Wherever it lands the keyboard is then given to that pane
    // (`focusPane`), never left to the selection's effects alone: after the chord the keys are where
    // the outline is, never in the frame it came from. At the edge with the keys on nothing moves: the
    // chord came from that pane (its frame checked to hold the keys) or from a webview panel's page,
    // which keeps them as before.
    handlers[`pane.focus${name}`] = (run) => {
      const s = ctx.state()
      const at = focused(run)
      const view = ctx.view()
      if (at === null) return
      if (!view.group) {
        if (s.keysOff) {
          ctx.dispatch({ type: 'keysOn' })
          ctx.focusPane(at)
        }
        return
      }
      if (view.zoomTab !== undefined && !view.auto) ctx.dispatch({ type: 'zoom', groupId: view.zoomKey ?? view.group.id, tabId: null })
      const target = neighbour(view.group.root, at, dir)
      if (target !== undefined) {
        ctx.dispatch({ type: 'selected', tabId: target })
        ctx.focusPane(target)
      } else if (s.keysOff) {
        ctx.dispatch({ type: 'keysOn' })
        ctx.focusPane(at)
      }
    }
    handlers[`pane.resize${name}`] = onFocused((run) => {
      const at = focused(run)
      const view = ctx.view()
      if (at === null || !view.group || view.zoomTab !== undefined) return
      const axis = dir === 'left' || dir === 'right' ? 'row' : 'column'
      const next = nudgePane(view.group.root, at, dir, RESIZE_STEP, ctx.minShare(axis))
      if (next) done(ctx.resize(view.group.id, next.splitId, next.sizes))
    })
    // Move Pane: the focused pane goes to the far side of its neighbour that way (a swap for two).
    handlers[`pane.move${name}`] = onFocused((run) => {
      const at = focused(run)
      const view = ctx.view()
      if (at === null || !view.group) return
      const target = neighbour(view.group.root, at, dir)
      if (target === undefined) return
      ctx.intend(at, 'stay')
      done(ctx.place({ tabId: at, at: target, edge: dir }))
    })
  }
  return handlers
}
