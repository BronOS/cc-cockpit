// A plugin's tab switch (design.md §3 "Plugin tab toggles"): a manifest's `contributes.tabToggles`, drawn by the app in
// a Claude tab's menu under the plugin's name, and the reply text main hands the plugin while the switch is on there.
//
// The switch is the person's alone, like the tab flag (tab-flag.ts) and the room mark (tab-room.ts): main's
// TabManager.setPluginToggle is its only writer on an open tab, reached only from the shell page's `tabs.pluginToggle`;
// a new tab the person opens from the desktop page also starts with the switches they ticked "Turn on in new tabs" for
// (main's defaults, applied at creation through the same gate, switchOnCheck), and every other tab starts off. A key is
// `<pluginId>/<toggleId>`, kept in the tab record with the `replies` bit the person switched it on under: a plugin
// update that turns a switch which never carried text into one that does gets nothing until the person switches it
// again. Everything here is pure: main, the host and the renderer read the same rules.
import { HIDDEN_TEXT } from './session-name'

/** A toggle's id in its manifest: short, lowercase, unique in the plugin. */
export const TAB_TOGGLE_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/
/** At most this many toggles per plugin: each is a line in every Claude tab's menu. */
export const MAX_TAB_TOGGLES = 2
export const MAX_TAB_TOGGLE_TITLE = 40
/** The tab kinds a toggle may name. Only Claude tabs for now: replies are the one thing a toggle carries. */
export const TAB_TOGGLE_KINDS = ['claude'] as const
/**
 * The marker icons, core's own drawings: a plugin names one, never ships a file, so no plugin content reaches the
 * shell page (unlike a panel header's icon, which may be a plugin's .svg).
 */
export const TAB_TOGGLE_ICONS = ['speaker', 'dot'] as const
export type TabToggleIcon = (typeof TAB_TOGGLE_ICONS)[number]
export const DEFAULT_TAB_TOGGLE_ICON: TabToggleIcon = 'dot'
/** `ctx.tabToggles.setUnavailable`'s reason, shown in the greyed menu item. */
export const MAX_UNAVAILABLE_REASON = 120
/** The reply text a plugin gets, in UTF-8 bytes (a host message is capped at 1 MiB, and a reply is read, not stored). */
export const MAX_REPLY_BYTES = 64 * 1024
/** Keys a saved tab may carry (a hand-edited record cannot pile more in than the manifests could declare). */
export const MAX_SAVED_TAB_TOGGLES = 32

/** One entry of `contributes.tabToggles`, as the manifest declares it. */
export interface TabToggleContribution {
  id: string
  title: string
  kinds: Array<(typeof TAB_TOGGLE_KINDS)[number]>
  /** The plugin gets the tab's replies (`ctx.sessions.onReply`) while the switch is on there. Default false. */
  replies?: boolean
  icon?: TabToggleIcon
}

/** A switch that is on in a tab: its key and the `replies` bit of the manifest it was switched on under. */
export interface TabToggleOn {
  key: string
  replies: boolean
}

/**
 * One line of the menu's catalogue (`tabToggles.list` / `tabToggles.changed`): a toggle of a plugin running in the
 * window's host. `unavailable` is the plugin's reason it cannot work yet (the item is greyed; switching on is refused).
 */
export interface TabToggleItem {
  key: string
  pluginName: string
  title: string
  icon: TabToggleIcon
  replies: boolean
  unavailable?: string
}

/**
 * The window's catalogue: the items, and the (tab, key) pairs whose marker pulses. `defaults` are the switches the
 * person ticked "Turn on in new tabs" for (app-wide, `app.json` › `tabToggleDefaults`, main/tabs/tab-toggle-defaults.ts),
 * each with the `replies` bit it was ticked under; main adds them for the desktop page's menu, absent means none.
 */
export interface TabToggleCatalog {
  items: TabToggleItem[]
  busy: Array<{ tabId: string; key: string }>
  defaults?: TabToggleOn[]
}

/** Why main will not switch `key` on now (switchOnCheck): the item is gone, unavailable, or shown under another bit. */
export type SwitchOnCheck =
  | { ok: true; item: TabToggleItem }
  | { ok: false; why: 'gone' | 'no-bit' | 'changed' }
  | { ok: false; why: 'unavailable'; reason: string }

/**
 * The one gate for switching a toggle on in a tab, the person's click (`tabs.pluginToggle`) and a default applied to a
 * new tab alike: the toggle is in the window's live catalogue (its plugin runs in this window's host and declares it),
 * the plugin has not called it unavailable, and `shown` (the bit the menu drew, or the one a default was ticked under)
 * equals the bit the running manifest declares, so a switch that reads replies is never turned on under a choice made
 * when it did not. Checked in this order, which the click's error texts follow.
 */
export function switchOnCheck(catalog: TabToggleCatalog, key: string, shown: unknown): SwitchOnCheck {
  const item = catalog.items.find((i) => i.key === key)
  if (item === undefined) return { ok: false, why: 'gone' }
  if (item.unavailable !== undefined) return { ok: false, why: 'unavailable', reason: item.unavailable }
  if (typeof shown !== 'boolean') return { ok: false, why: 'no-bit' }
  if (shown !== item.replies) return { ok: false, why: 'changed' }
  return { ok: true, item }
}

export function tabToggleKey(pluginId: string, toggleId: string): string {
  return `${pluginId}/${toggleId}`
}

/** A key's plugin and toggle ids (a plugin id holds no slash), or undefined for anything else. */
export function splitTabToggleKey(key: unknown): { pluginId: string; toggleId: string } | undefined {
  if (typeof key !== 'string' || key.length > 140) return undefined
  const at = key.lastIndexOf('/')
  if (at <= 0) return undefined
  const pluginId = key.slice(0, at)
  const toggleId = key.slice(at + 1)
  if (pluginId.includes('/') || !TAB_TOGGLE_ID_PATTERN.test(toggleId)) return undefined
  return { pluginId, toggleId }
}

export function isTabToggleIcon(value: unknown): value is TabToggleIcon {
  return typeof value === 'string' && (TAB_TOGGLE_ICONS as readonly string[]).includes(value)
}

/** Plain text a person reads: no control, bidi or invisible characters (session-name.ts HIDDEN_TEXT). */
export function plainTitleProblem(text: string): string | null {
  return HIDDEN_TEXT.test(text) ? 'must be plain text (no control or invisible characters)' : null
}

/**
 * A saved tab's switches, read leniently (the record is user-writable): `keys` the record's `pluginToggles`,
 * `replies` its `pluginToggleReplies` (the keys switched on under a `replies: true` manifest). A damaged entry is
 * dropped, never the tab; duplicates once; at most MAX_SAVED_TAB_TOGGLES.
 */
export function savedTabToggles(keys: unknown, replies: unknown): TabToggleOn[] {
  if (!Array.isArray(keys)) return []
  const withReplies = new Set(Array.isArray(replies) ? replies.filter((k): k is string => typeof k === 'string') : [])
  const out: TabToggleOn[] = []
  const seen = new Set<string>()
  for (const key of keys) {
    if (out.length >= MAX_SAVED_TAB_TOGGLES) break
    if (splitTabToggleKey(key) === undefined || seen.has(key as string)) continue
    seen.add(key as string)
    out.push({ key: key as string, replies: withReplies.has(key as string) })
  }
  return out
}

/** The record's two fields for a tab's switches (none: neither field). */
export function tabToggleRecordFields(on: readonly TabToggleOn[]): { pluginToggles?: string[]; pluginToggleReplies?: string[] } {
  if (on.length === 0) return {}
  const replies = on.filter((t) => t.replies).map((t) => t.key)
  return { pluginToggles: on.map((t) => t.key), ...(replies.length > 0 ? { pluginToggleReplies: replies } : {}) }
}

/**
 * Take one plugin's keys out of a saved tab record, in place (its `pluginToggles` and `pluginToggleReplies`, the
 * fields tabToggleRecordFields writes); true when anything went. For uninstall: a record nobody has open (its folder
 * was missing at launch) or a plan still queued would otherwise bring the switch back to a plugin installed later
 * under the same id, which the person never turned on.
 */
export function dropSavedPluginToggles(record: Record<string, unknown>, pluginId: string): boolean {
  let changed = false
  for (const field of ['pluginToggles', 'pluginToggleReplies'] as const) {
    const list = record[field]
    if (!Array.isArray(list)) continue
    const rest = list.filter((k) => typeof k !== 'string' || splitTabToggleKey(k)?.pluginId !== pluginId)
    if (rest.length === list.length) continue
    changed = true
    if (rest.length === 0) delete record[field]
    else record[field] = rest
  }
  return changed
}

export function sameTabToggles(a: readonly TabToggleOn[] | undefined, b: readonly TabToggleOn[] | undefined): boolean {
  const x = a ?? []
  const y = b ?? []
  return x.length === y.length && x.every((t, i) => t.key === y[i]?.key && t.replies === y[i]?.replies)
}

/**
 * The reply a Stop payload carries (`last_assistant_message`, Claude Code's own field), capped at MAX_REPLY_BYTES of
 * UTF-8 and cut on a character boundary. Undefined for anything that is not a non-empty string (an older Claude Code,
 * a payload main could not parse): nothing is delivered then.
 */
export function replyOfStop(payload: unknown, maxBytes: number = MAX_REPLY_BYTES): { text: string; truncated: boolean } | undefined {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return undefined
  const text = (payload as Record<string, unknown>).last_assistant_message
  if (typeof text !== 'string' || text.trim() === '') return undefined
  return capUtf8(text, maxBytes)
}

/** `text` in at most `maxBytes` of UTF-8, never splitting a character; `truncated` when anything was cut. */
export function capUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  // A UTF-16 unit is at most 3 bytes: a string this short cannot be over (the common case costs no encode).
  if (text.length * 3 <= maxBytes) return { text, truncated: false }
  const bytes = new TextEncoder().encode(text)
  if (bytes.length <= maxBytes) return { text, truncated: false }
  let end = maxBytes
  // Back over continuation bytes (10xxxxxx) to the start of the character the cut fell in.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--
  return { text: new TextDecoder().decode(bytes.subarray(0, end)), truncated: true }
}

/** A `setUnavailable` reason: plain text, 1 to MAX_UNAVAILABLE_REASON characters, or null to clear. */
export function checkUnavailableReason(reason: unknown): { ok: true; value: string | null } | { ok: false; reason: string } {
  if (reason === null) return { ok: true, value: null }
  if (typeof reason !== 'string') return { ok: false, reason: 'reason must be a string or null' }
  const value = reason.trim()
  if (value.length === 0 || value.length > MAX_UNAVAILABLE_REASON) {
    return { ok: false, reason: `reason must be 1 to ${MAX_UNAVAILABLE_REASON} characters` }
  }
  const problem = plainTitleProblem(value)
  return problem === null ? { ok: true, value } : { ok: false, reason: `reason ${problem}` }
}
