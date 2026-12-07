// A plugin's terminal buttons (design.md §3 "Plugin terminal buttons"): a manifest's `contributes.terminalButtons`, drawn
// by core as small icon buttons over each Claude terminal pane of the owner's desktop window, and the person's click on
// one, which main hands to that plugin alone (`ctx.terminalButtons.onClick`).
//
// Simpler than a tab toggle (tab-toggles.ts): a button has no state, so nothing is stored, restored, swept on uninstall
// or kept per tab. What it shares with a toggle is who may press it: the click comes only from the shell page's
// `terminalButtons.click` (main/ipc/terminal-button-handlers.ts), never a host API, hook or `ccc` path, so a plugin
// cannot fake the person's click for itself or another plugin. Everything here is pure: main, the host and the renderer
// read the same rules.
import { plainTitleProblem } from './tab-toggles'

/** A button's id in its manifest: short, lowercase, unique in the plugin (the tab toggle's rule). */
export const TERMINAL_BUTTON_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/
// No cap on how many a plugin declares (the owner's decision, 2026-12-07): core gives the tool, the plugin decides how
// many it needs, and a person whose view a plugin crowds uninstalls it. Core only lays them out: the row wraps upward
// when it runs out of the pane's width (styles.css `.terminal-buttons`), so none is ever dropped or hidden.
export const MAX_TERMINAL_BUTTON_TITLE = 40
/** The tab kinds a button may name. Only Claude tabs for now (Annotate reads Claude's last reply). */
export const TERMINAL_BUTTON_KINDS = ['claude'] as const
/**
 * The icons, core's own drawings: a plugin names one and never ships a file, so no plugin content reaches the shell
 * page (as with a toggle's marker).
 */
export const TERMINAL_BUTTON_ICONS = ['annotate', 'chat', 'dot'] as const
export type TerminalButtonIcon = (typeof TERMINAL_BUTTON_ICONS)[number]
/**
 * Where in the pane a button sits, the plugin's choice per button: `bottom-right` (the default), a row 4 terminal rows up
 * from the bottom (above Claude Code's prompt box) that wraps upward, or `top-right`, a row at the pane's top that wraps
 * downward (below "Typed last on <device>" while that shows).
 */
export const TERMINAL_BUTTON_POSITIONS = ['bottom-right', 'top-right'] as const
export type TerminalButtonPosition = (typeof TERMINAL_BUTTON_POSITIONS)[number]
export const DEFAULT_TERMINAL_BUTTON_POSITION: TerminalButtonPosition = 'bottom-right'

/** One entry of `contributes.terminalButtons`, as the manifest declares it. */
export interface TerminalButtonContribution {
  id: string
  /** Plain text: the tooltip and the accessible name. */
  title: string
  icon: TerminalButtonIcon
  kinds: Array<(typeof TERMINAL_BUTTON_KINDS)[number]>
  /** Default `bottom-right`. */
  position?: TerminalButtonPosition
}

/** One button of the window's catalogue (`terminalButtons.list` / `terminalButtons.changed`): a running plugin's. */
export interface TerminalButtonItem {
  /** `<pluginId>/<buttonId>`. */
  key: string
  pluginName: string
  title: string
  icon: TerminalButtonIcon
  /** Always set: the manifest's, else DEFAULT_TERMINAL_BUTTON_POSITION. */
  position: TerminalButtonPosition
}

/** The window's catalogue, in drawing order (by plugin name, then manifest order: terminalButtonOrder). */
export interface TerminalButtonCatalog {
  items: TerminalButtonItem[]
}

export function terminalButtonKey(pluginId: string, buttonId: string): string {
  return `${pluginId}/${buttonId}`
}

/** A key's plugin and button ids (a plugin id holds no slash), or undefined for anything else. */
export function splitTerminalButtonKey(key: unknown): { pluginId: string; buttonId: string } | undefined {
  if (typeof key !== 'string' || key.length > 140) return undefined
  const at = key.lastIndexOf('/')
  if (at <= 0) return undefined
  const pluginId = key.slice(0, at)
  const buttonId = key.slice(at + 1)
  if (pluginId.includes('/') || !TERMINAL_BUTTON_ID_PATTERN.test(buttonId)) return undefined
  return { pluginId, buttonId }
}

export function isTerminalButtonIcon(value: unknown): value is TerminalButtonIcon {
  return typeof value === 'string' && (TERMINAL_BUTTON_ICONS as readonly string[]).includes(value)
}

/** A button title's problem (plain text, not blank), or null. The schema pinned the length. */
export function terminalButtonTitleProblem(title: string): string | null {
  const problem = plainTitleProblem(title)
  if (problem !== null) return problem
  // A tooltip and accessible name with nothing in it would leave the icon unexplained.
  return title.trim() === '' ? 'must not be blank' : null
}

/**
 * The catalogue's order: by plugin name (case-insensitive, then the id, so two plugins of one name keep a fixed order),
 * each plugin's buttons in manifest order. Stable, so the input's per-plugin order is kept.
 */
export function terminalButtonOrder(
  plugins: ReadonlyArray<{ id: string; name: string; buttons: readonly TerminalButtonContribution[] }>
): TerminalButtonItem[] {
  const sorted = [...plugins].sort((a, b) => {
    const byName = a.name.localeCompare(b.name, 'en', { sensitivity: 'base' })
    return byName !== 0 ? byName : a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
  return sorted.flatMap((p) =>
    p.buttons.map((b) => ({
      key: terminalButtonKey(p.id, b.id),
      pluginName: p.name,
      title: b.title,
      icon: b.icon,
      position: b.position ?? DEFAULT_TERMINAL_BUTTON_POSITION
    }))
  )
}

/** Why main will not hand a click on: the key is not in the window's live catalogue, or the tab is not a Claude tab of it. */
export type TerminalButtonClickCheck = { ok: true; pluginId: string; buttonId: string } | { ok: false; why: 'gone' | 'not-claude' }

/**
 * The one gate for a click (`terminalButtons.click`): the key is drawn now (its plugin runs in this window's host and
 * declares it) and the tab is a Claude tab of this window (`kind` undefined: unknown or another project's tab). A click
 * that waited while the plugin went does nothing.
 */
export function terminalButtonClickCheck(catalog: TerminalButtonCatalog, key: string, kind: string | undefined): TerminalButtonClickCheck {
  const split = splitTerminalButtonKey(key)
  if (split === undefined || !catalog.items.some((i) => i.key === key)) return { ok: false, why: 'gone' }
  if (kind !== 'claude') return { ok: false, why: 'not-claude' }
  return { ok: true, pluginId: split.pluginId, buttonId: split.buttonId }
}
