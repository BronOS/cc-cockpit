// The plugin terminal buttons over a Claude tab's terminal (design.md §3 "Plugin terminal buttons"), DOM-free so unit
// tests load them: TerminalView.tsx draws from these. The catalogue (`terminalButtons.list` / `terminalButtons.changed`)
// is what the window's running plugins declare now; the desktop page alone asks for it (a browser view, a guest and
// server mode's hidden page never draw any, and main refuses them the channels), and a click sends the key it drew,
// which main checks again.
import type { TabKind } from '../../shared/types'
import type { TerminalButtonCatalog, TerminalButtonIcon, TerminalButtonPosition } from '../../shared/terminal-buttons'

/** A button's box (px): square, small enough to sit over the terminal's right edge without hiding much. */
export const TERMINAL_BUTTON_SIZE = 30
/** Between two buttons, across and between wrapped rows (px). */
export const TERMINAL_BUTTON_GAP = 6
/** The row's distance from the pane's right edge (px). */
export const TERMINAL_BUTTONS_RIGHT = 16
/** The row sits this many terminal rows up from the pane's bottom, plus TERMINAL_BUTTONS_LIFT: above Claude Code's prompt box and footer. */
export const TERMINAL_BUTTONS_ROWS_UP = 4
export const TERMINAL_BUTTONS_LIFT = 12

export interface TerminalButtonView {
  key: string
  icon: TerminalButtonIcon
  position: TerminalButtonPosition
  /** The accessible name: the plugin's title (plain text, checked by main). */
  name: string
  /** The tooltip: the title and the plugin that gets the click. */
  tooltip: string
}

/**
 * The buttons a terminal pane draws, in the catalogue's order (the first is the rightmost): none for a tab that is not a
 * Claude tab, a terminal in the Terminal panel, or before the catalogue arrived.
 */
export function terminalButtonsFor(kind: TabKind, catalog: TerminalButtonCatalog | null): TerminalButtonView[] {
  if (catalog === null || kind !== 'claude') return []
  return catalog.items.map((item) => ({
    key: item.key,
    icon: item.icon,
    // An older main's item has none: the default corner.
    position: item.position ?? 'bottom-right',
    name: item.title,
    // React sets these as attributes, never markup.
    tooltip: `${item.title} (${item.pluginName})`
  }))
}


/** The row's `bottom`: TERMINAL_BUTTONS_ROWS_UP rows of the pane's terminal plus the lift (a 17 px row until measured). */
export function buttonsBottom(): string {
  return `calc(${TERMINAL_BUTTONS_ROWS_UP} * var(--cc-term-row, 17px) + ${TERMINAL_BUTTONS_LIFT}px)`
}

/** The top-right row's distance from the pane's top (px); below "Typed last on <device>" while that note shows. */
export const TERMINAL_BUTTONS_TOP = 10
export const TERMINAL_BUTTONS_TOP_BELOW_TYPED = 36

/** The buttons of one corner, in catalogue order (the first is the outermost: the corner's own right edge). */
export function buttonsAt(buttons: readonly TerminalButtonView[], position: TerminalButtonPosition): TerminalButtonView[] {
  return buttons.filter((b) => b.position === position)
}
