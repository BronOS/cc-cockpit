// The Terminal panel's part of the key rules (design-terminal-panel.md §6, §13.3, D10), DOM-free so
// unit tests run it: which area a focus moving lands in, and what Close Tab, the tab switch chords and
// New Shell do while the panel holds the keys. TabsPane registers these handlers on the stack only
// then; every other command, and these with the main area's keys, are the main area's as before.
import type { CommandContext, CommandHandler } from '../commands/keybindings'
import { SWITCH_NEXT, SWITCH_PREV } from './tab-switcher'

/** Which area holds a view's keys. */
export type KeysOwner = 'main' | 'panel'

/** The part of an Element this reads (`closest`), so tests pass a fake. */
export interface FocusTarget {
  closest(selector: string): unknown
}

/**
 * The area a focus moving to `target` gives the keys to: the panel's body (its terminal, strip and
 * menus, all inside `[data-terminal-panel]`), or the main area (`.zones-centre`: its strip and panes);
 * anything else (a popup, the palette, a dialog, nothing) changes nothing (undefined).
 */
export function ownerOfFocus(target: FocusTarget | null): KeysOwner | undefined {
  if (!target) return undefined
  if (target.closest('[data-terminal-panel]')) return 'panel'
  if (target.closest('.zones-centre')) return 'main'
  return undefined
}

/**
 * Whether a main-area pane is the one with this view's keys: the main selection, the main keys on, and
 * the Terminal panel not holding them (M1: a main tab going while the panel had the keys moved its
 * neighbour's `focused`, and its focus effect took the keyboard out of the panel into a Claude prompt).
 */
export function mainPaneFocused(tabId: string, activeId: string | null, keysOff: boolean, keysInPanel: boolean): boolean {
  return tabId === activeId && !keysOff && !keysInPanel
}

export interface MainSelectContext {
  /**
   * What the main strip's tabs select, in order (docked tabs are not counted, §1): one per strip tab, a
   * group or split counting once (its shown or focused member).
   */
  mainTabIds(): readonly string[]
  /** The person's selection of a main tab (TabsPane pickTab). */
  pick(tabId: string): void
  /** The person's new main tab (TabsPane create). */
  create(kind: 'claude' | 'shell'): void
  /** The keys go to the main area (TabsPane setKeysOwner('main')). */
  takeMainKeys(): void
}

/**
 * The main area's selecting chords: `tab.select.1`..`9`, New Claude and New Shell. Each is the person
 * asking for a main tab, so the keys come to the main area first, even while the Terminal panel holds
 * them (review R2-S1: M1's gate kept them in the panel, the main tab selected under an unfocused
 * terminal). With the panel's keys, the panel's own New Shell sits above this one on the handler stack.
 */
export function mainSelectHandlers(ctx: MainSelectContext): Record<string, CommandHandler> {
  const handlers: Record<string, CommandHandler> = {}
  for (let n = 1; n <= 9; n++) {
    handlers[`tab.select.${n}`] = () => {
      const id = ctx.mainTabIds()[n - 1]
      if (id === undefined) return
      ctx.takeMainKeys()
      ctx.pick(id)
    }
  }
  for (const kind of ['claude', 'shell'] as const) {
    handlers[kind === 'claude' ? 'tab.newClaude' : 'tab.newShell'] = () => {
      ctx.takeMainKeys()
      ctx.create(kind)
    }
  }
  return handlers
}

/** The tab a plain step in the panel's strip goes to (wrapping), or undefined for an empty panel. */
export function panelStep(ids: readonly string[], current: string | null, dir: 1 | -1): string | undefined {
  if (ids.length === 0) return undefined
  const at = current === null ? -1 : ids.indexOf(current)
  if (at < 0) return dir === 1 ? ids[0] : ids[ids.length - 1]
  return ids[(at + dir + ids.length) % ids.length]
}

export interface PanelKeysContext {
  /** The panel's tabs in strip order and its selection. */
  panel(): { ids: readonly string[]; activeId: string | null }
  /** The main area's keys are off (D3): a frame's chord acts on nothing then. */
  mainKeysOff(): boolean
  /** The panel's own keys-off (TabsState.panelKeysOff): its selection is nobody's pick. */
  panelKeysOff(): boolean
  /** The person's close (asks about a running process). */
  close(tabId: string): void
  /** The person picked a panel tab (selected, taken, focused). */
  pick(tabId: string): void
  /** A new shell in the panel. */
  newShell(): void
}

/**
 * The overrides while the panel holds the keys: Close Tab closes the panel's selected tab (a chord a
 * page tab's frame forwarded names its own tab: that one, by the main area's rule), the switch chords
 * step the panel's strip (no switcher), New Shell opens one in the panel.
 */
export function panelCommandHandlers(ctx: PanelKeysContext): Record<string, CommandHandler> {
  const step =
    (dir: 1 | -1) =>
    (): void => {
      const { ids, activeId } = ctx.panel()
      const next = panelStep(ids, activeId, dir)
      if (next !== undefined && next !== activeId) ctx.pick(next)
    }
  return {
    'tab.close': (run?: CommandContext) => {
      if (run?.tabId !== undefined) {
        if (!ctx.mainKeysOff()) ctx.close(run.tabId)
        return
      }
      // The panel's selection moved by itself (its tab exited, another view): never closed unpicked (S3).
      if (ctx.panelKeysOff()) return
      const { activeId } = ctx.panel()
      if (activeId !== null) ctx.close(activeId)
    },
    [SWITCH_NEXT]: step(1),
    [SWITCH_PREV]: step(-1),
    'tab.newShell': () => ctx.newShell()
  }
}
