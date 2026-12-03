// The overlay toolbar's logic (design-next §3.2, design.md §4 "Overlay toolbar"), DOM-free so unit tests load it: which
// buttons show in which group of the header, in what order, which fold into the "…" menu, and the loader's "Still loading…"
// clock (§3.4). OverlayToolbar.tsx draws what this decides.
import type { OverlayButtonInfo, OverlayTypeButtonInfo } from '../../shared/ipc'

/** More buttons than this (Discuss and ✕ not counted) fold into a "…" menu. */
export const MAX_TOOLBAR_BUTTONS = 6
/** A type button's notice (`overlays.notice`) shows this long; an error a little longer, to be read. */
export const BUTTON_NOTICE_MS = 4_000
export const BUTTON_ERROR_MS = 6_000
/** The loader adds "Still loading…" after this long (✕ works all along). */
export const STILL_LOADING_MS = 10_000

/** One button in the header or the menu, with where a click goes. */
export type ToolbarEntry =
  | { source: 'opener'; button: OverlayButtonInfo }
  | { source: 'type'; pluginId: string; button: OverlayTypeButtonInfo }

/**
 * The header's groups, left to right (design.md §4 "Overlay toolbar"): the title, `start`, a spacer, Discuss,
 * `labelled`, the "…" menu, a divider, `icons`, ✕.
 */
export interface ToolbarLayout {
  /** After the title, labelled: the opener's `start` buttons, then the type buttons'. */
  start: ToolbarEntry[]
  /** After Discuss, labelled: the buttons with no slot, the opener's then the type buttons. */
  labelled: ToolbarEntry[]
  /** At the right end, icon only: the type buttons' `icon` ones first, then the opener's. */
  icons: ToolbarEntry[]
  /** Folded into the "…" menu, in header order; empty: no menu. */
  menu: ToolbarEntry[]
}

/**
 * The type buttons grouped by plugin in plugin-title order (case-insensitive, then the plugin id
 * so two plugins of the same title keep a fixed order); each plugin's own buttons keep its order.
 */
export function orderTypeButtons(buttons: readonly OverlayTypeButtonInfo[]): OverlayTypeButtonInfo[] {
  return buttons
    .map((button, index) => ({ button, index }))
    .sort((a, b) => {
      if (a.button.pluginId !== b.button.pluginId) {
        const byTitle = a.button.pluginTitle.localeCompare(b.button.pluginTitle, undefined, { sensitivity: 'base' })
        if (byTitle !== 0) return byTitle
        return a.button.pluginId < b.button.pluginId ? -1 : 1
      }
      return a.index - b.index
    })
    .map((e) => e.button)
}

/**
 * The groups and the menu. Up to 6 buttons all show; with more, 5 show and "…" takes the 6th place, so the header
 * never holds more than 6 controls besides Discuss and ✕. What folds first is what the person needs least on this
 * overlay: (1) other plugins' labelled buttons, last first; (2) their `start` buttons; (3) their `icon` buttons;
 * (4) the opener's labelled buttons. The opener's `start` and `icon` buttons never fold (at most 4, so 5 places are
 * always enough): folding the labelled group plainly from its end hid the opener's own Ask behind "…" as soon as one
 * more plugin added a button to a mail window.
 */
export function toolbarLayout(
  opener: readonly OverlayButtonInfo[] | undefined,
  typed: readonly OverlayTypeButtonInfo[] | undefined
): ToolbarLayout {
  const openers = (opener ?? []).map((button): ToolbarEntry => ({ source: 'opener', button }))
  const types = orderTypeButtons(typed ?? []).map((button): ToolbarEntry => ({ source: 'type', pluginId: button.pluginId, button }))
  const inSlot = (list: ToolbarEntry[], slot: 'start' | 'icon' | undefined): ToolbarEntry[] =>
    list.filter((e) => e.button.slot === slot)
  const start = [...inSlot(openers, 'start'), ...inSlot(types, 'start')]
  const labelled = [...inSlot(openers, undefined), ...inSlot(types, undefined)]
  const icons = [...inSlot(types, 'icon'), ...inSlot(openers, 'icon')]
  const all = [...start, ...labelled, ...icons]
  if (all.length <= MAX_TOOLBAR_BUTTONS) return { start, labelled, icons, menu: [] }
  const order = [
    ...inSlot(types, undefined).reverse(),
    ...inSlot(types, 'start').reverse(),
    ...inSlot(types, 'icon').reverse(),
    ...inSlot(openers, undefined).reverse()
  ]
  const folded = new Set(order.slice(0, all.length - (MAX_TOOLBAR_BUTTONS - 1)))
  const shown = (list: ToolbarEntry[]): ToolbarEntry[] => list.filter((e) => !folded.has(e))
  return { start: shown(start), labelled: shown(labelled), icons: shown(icons), menu: all.filter((e) => folded.has(e)) }
}

/**
 * Which dividers the header draws: one before the icons when anything sits before them (start buttons, Discuss, the
 * labelled ones, "…"), and one before a right-hand ✕ when the header has any button or Discuss at all. Both were first
 * keyed on what sits right of the spacer only, which dropped them for an overlay with start buttons alone (no divider
 * before ✕) or with start and icon buttons and nothing else (none before the icons).
 */
export function toolbarDividers(layout: ToolbarLayout, discuss: boolean): { beforeIcons: boolean; beforeClose: boolean } {
  const beforeIconsAny = layout.start.length > 0 || discuss || layout.labelled.length > 0 || layout.menu.length > 0
  return {
    beforeIcons: layout.icons.length > 0 && beforeIconsAny,
    beforeClose: beforeIconsAny || layout.icons.length > 0
  }
}

/** A toggle (`pressed` true or false); a plain button has none. */
export function isToggle(entry: ToolbarEntry): boolean {
  return entry.button.pressed !== undefined
}

/**
 * The shown `start` buttons as the header draws them, in order: adjoining toggles are one segmented control (an issue /
 * mail switch, the current side pressed: the opener's last `start` button and a type button's first may pair up, as
 * in a Jira window opened from a mail), every other button a run of its own. A toggle alone is a plain button drawn
 * pressed or not, so a switch whose other half folded into "…" or went away reads as one button, not half a control.
 */
export function startRuns(start: readonly ToolbarEntry[]): ToolbarEntry[][] {
  const runs: ToolbarEntry[][] = []
  for (const entry of start) {
    const last = runs[runs.length - 1]
    if (last !== undefined && isToggle(entry) && isToggle(last[last.length - 1]!)) last.push(entry)
    else runs.push([entry])
  }
  return runs
}

/** A button that takes no click: busy (it shows a spinner) or disabled. */
export function inert(button: OverlayButtonInfo): boolean {
  return button.busy === true || button.disabled === true
}

/**
 * Call `onStill` once the loader has been up for STILL_LOADING_MS; the returned function cancels it
 * (the loader went, or the overlay closed).
 */
export function stillLoadingTimer(onStill: () => void, ms = STILL_LOADING_MS): () => void {
  const timer = setTimeout(onStill, ms)
  return () => clearTimeout(timer)
}

/**
 * The bounds a url overlay's body reports for its native view. While the toolbar's "…" menu is
 * open they are zero: the view paints above the whole renderer, so the menu (which drops over the
 * body) would be invisible and unclickable under it, Enter on its focused first item would run an
 * action the user cannot see, and a click or Esc in the page would never reach the menu. Zero
 * bounds are how main hides a new view too; the real rect comes back when the menu closes.
 */
export function urlViewBounds(
  rect: { left: number; top: number; width: number; height: number },
  menuOpen: boolean
): { x: number; y: number; width: number; height: number } {
  if (menuOpen) return { x: 0, y: 0, width: 0, height: 0 }
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height }
}
