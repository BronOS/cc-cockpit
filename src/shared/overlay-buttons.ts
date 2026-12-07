// The extras an overlay spec may carry beyond its kind (design-next §3.1): a `type` saying what the
// overlay shows, the opener's own `buttons`, `ready` (when the loader goes) and `discuss`. One rule
// for both sides, as for the panel header: the host checks a call here so the plugin gets a
// TypeError at its call site, and main checks the same request again with the same function
// (parseOverlaySpec), because main never trusts what a host sends. The renderer gets only main's
// clean copy and draws every string as React text.
//
// Unknown keys are dropped from the clean copy, so a later release can add some and an older app
// ignores them. Kept free of Node and DOM imports: the host bundle, main and the tests import it.
import { isNotesKey, MAX_NOTES_KEY } from './notes-limits'
import { panelHeaderIconProblem, plain } from './panel-header'

export const MAX_OVERLAY_BUTTONS = 4
export const MAX_OVERLAY_BUTTON_LABEL = 40
/** The type's data as JSON text. Bounded because it travels to every button provider. */
export const MAX_OVERLAY_TYPE_DATA = 4096
/** The spec's `about`, as long as a title may be (main's MAX_TITLE_LENGTH). */
export const MAX_OVERLAY_ABOUT = 200
/** A tab id is a uuid; the cap only keeps a hostile string out of the clean copy. */
const MAX_DISCUSS_TAB_ID = 100
/** Plain and short: it travels back in every click and keys the button in main. No backtracking. */
const BUTTON_ID_RE = /^[A-Za-z0-9._-]{1,40}$/
const TYPE_NAME_RE = /^[a-z][a-z0-9-]{0,63}$/

/** An overlay type name: a lower-case noun of letters, digits and "-", at most 64 (ctx.overlay.buttons checks it too). */
export function isOverlayTypeName(name: unknown): name is string {
  return typeof name === 'string' && TYPE_NAME_RE.test(name)
}

/**
 * Where a button sits in the overlay header (design.md §4 "Overlay toolbar"): `start` after the title, labelled;
 * `icon` at the right end, icon only (the label is its tooltip and accessible name; needs `icon`); absent: the
 * labelled group after Discuss.
 */
export type OverlayButtonSlot = 'start' | 'icon'

/** One button as the host sends it and main stores it. */
export interface CleanOverlayButton {
  id: string
  label: string
  icon?: string
  slot?: OverlayButtonSlot
  primary?: true
  disabled?: true
  busy?: true
  /**
   * A toggle: drawn pressed when true, `aria-pressed` either way; absent, a plain button. Kept as given, `false`
   * included, because `false` says "a toggle, not pressed" (two adjoining `start` toggles draw as one segmented
   * control, the pressed half marked).
   */
  pressed?: boolean
}

/** A button another plugin adds for the overlay's type, as the host answers it and main keeps it. */
export type CleanTypeButton = CleanOverlayButton & { pluginId: string }

/**
 * The window host's answer to `overlay.buttons`: the type buttons, and `partial` when a provider was skipped (slow,
 * throwing or a bad answer). Main asks once more after a partial answer: what an overlay shows is otherwise kept until
 * the next ask (a click, the opener's setButtons), so one provider that missed its 500 ms in a busy moment left its
 * buttons off the toolbar for good.
 */
export interface TypeButtonsAnswer {
  buttons: CleanTypeButton[]
  partial: boolean
}

/** A type button's notice or error as the clicking view shows it, at most this long (cut with "…"). */
export const MAX_BUTTON_NOTICE = 200

/**
 * What a type button's click says to the view that clicked it: `notice`, the text its `run` returned (`{ notice }`), or
 * `error`, the message of what it threw. Shown there as a short toast; either is plain text, one line (`buttonNotice`).
 */
export interface TypeButtonOutcome {
  close?: true
  notice?: string
  error?: string
}

/**
 * Text a type button's click may show (a notice or an error's message): control characters and runs of white space
 * become one space, trimmed, cut to MAX_BUTTON_NOTICE with "…". Undefined for a non-string or nothing left: nothing
 * shows. Cut rather than refused, unlike a note: it is a passing toast, and an error's message is in the log whole.
 */
export function buttonNotice(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = plain(value).replace(/\s+/g, ' ').trim()
  if (text === '') return undefined
  return text.length > MAX_BUTTON_NOTICE ? `${text.slice(0, MAX_BUTTON_NOTICE - 1)}…` : text
}

/** How long a toolbar click may run (design-next §3.3): the button is idle again after this. */
export const OVERLAY_CLICK_TIMEOUT_MS = 30_000

/**
 * A floor on the plugin ids one overlay call may name as its sources (provenance, docs/design-overlay-views.md §4:
 * a service caller chain or `handle.addSources`). Never a trim: `via` only narrows who sees an overlay, so a cut
 * list would fail open. The host filters to its own plugins and dedupes first (a list bounded by its plugin count)
 * and, with no such filter, throws past this at the call site; main refuses a list longer than this or than its
 * host's plugin count, whichever is larger, and never truncates.
 */
export const MAX_OVERLAY_SOURCES = 32

export interface CleanOverlayType {
  name: string
  /** Plain JSON, already round-tripped through JSON text. */
  data: unknown
}

/**
 * The spec's `discuss` object, checked: `tabId` preselects that Claude tab, and `main: 'tab'` (only with a `tabId`)
 * makes the header's main part send there instead of starting a new session (design.md §4 "Overlay toolbar"). `main:
 * 'new'`, the default, is dropped.
 */
export interface CleanOverlayDiscuss {
  tabId?: string
  main?: 'tab'
}

/** The checked extras; a key is present only when the caller set it. */
export interface CleanOverlayExtras {
  type?: CleanOverlayType
  buttons?: CleanOverlayButton[]
  ready?: 'load' | 'manual'
  discuss?: false | CleanOverlayDiscuss
  /** The overlay's notes key (shared/design.md §3), as the opener gave it: main namespaces it with the opener's plugin. */
  notes?: { key: string }
  /** How the header draws the title: `'source'`, small and subtle (it names where the item comes from); absent, bold. */
  titleStyle?: OverlayTitleStyle
  /**
   * What the overlay is about, in plain text (control characters made spaces, trimmed, 1 to 200 characters): core
   * names the overlay to Claude by it (Discuss's `About:` line). Absent: the title. A title that names the source
   * (`titleStyle: 'source'`, "✉ Gmail") says nothing about the item, so its opener sends the subject here.
   */
  about?: string
}

/**
 * `'source'`: the title names the source ("✉ Gmail", "◆ Jira"), not the item, which the page shows itself; the header
 * draws it small and subtle so the item's own heading is not said twice. An older app drops the key with the others it
 * does not know (main's parse keeps only known keys, host-api forwards a fixed list), so a plugin may always send it.
 */
export type OverlayTitleStyle = 'source'

/** What the caller knows about the opener beyond the spec (main's own word, never the spec's). */
export interface OverlayExtrasContext {
  /**
   * The opener's manifest says `overlays.perView`. Notes (and Ask, which rides on them) are perView only, so `false`
   * refuses a spec with `notes`. Main always says (OverlayManager.start, from host-api's manifest read); the host's
   * early check may leave it out, and main refuses then anyway.
   */
  perView?: boolean
}

function fail(message: string): never {
  throw new TypeError(`overlay: ${message}`)
}

/**
 * The buttons as stored (an empty list is fine: it clears them). Throws a TypeError naming the
 * broken limit: more than 4, an id that is not 1 to 40 of `A-Z a-z 0-9 . _ -`, a duplicate id, a
 * label that is empty or over 40 characters, an icon that is neither a core name nor a relative
 * `.svg` path (the panel header's rule), a flag (`primary`, `disabled`, `busy`, `pressed`) that is not boolean, a `slot` that is not `'start'` or `'icon'`, an
 * `'icon'` slot without an `icon`. An older app drops `slot` with the other keys it does not know (the labels then
 * show in its own order), so a plugin may always send it.
 */
export function parseOverlayButtons(value: unknown, what = 'buttons'): CleanOverlayButton[] {
  if (!Array.isArray(value)) fail(`${what} must be an array`)
  if (value.length > MAX_OVERLAY_BUTTONS) fail(`${what}: at most ${MAX_OVERLAY_BUTTONS} buttons`)
  const ids = new Set<string>()
  const list: CleanOverlayButton[] = []
  for (const raw of value as unknown[]) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) fail(`${what}: each button must be an object`)
    const { id, label, icon, slot, primary, disabled, busy, pressed } = raw as Record<string, unknown>
    if (typeof id !== 'string' || !BUTTON_ID_RE.test(id)) {
      fail(`${what}: button id ${JSON.stringify(String(id)).slice(0, 60)} must be 1 to 40 letters, digits, ".", "_" or "-"`)
    }
    if (ids.has(id)) fail(`${what}: button id "${id}" is used twice`)
    ids.add(id)
    if (typeof label !== 'string' || plain(label).trim() === '') fail(`${what}: button "${id}": label must be a non-empty string`)
    if (label.length > MAX_OVERLAY_BUTTON_LABEL) {
      fail(`${what}: button "${id}": label is longer than ${MAX_OVERLAY_BUTTON_LABEL} characters`)
    }
    const button: CleanOverlayButton = { id, label: plain(label).trim() }
    if (icon !== undefined) {
      if (typeof icon !== 'string') fail(`${what}: button "${id}": icon must be a string`)
      const problem = panelHeaderIconProblem(icon)
      if (problem !== null) fail(`${what}: button "${id}": ${problem}`)
      button.icon = icon
    }
    if (slot !== undefined) {
      if (slot !== 'start' && slot !== 'icon') {
        fail(`${what}: button "${id}": slot must be "start" or "icon"`)
      }
      // An icon-only button with no icon would be an empty square (it falls back to its label only when the
      // icon fails to draw: a missing file, or a CLI opener's .svg dropped by main).
      if (slot === 'icon' && icon === undefined) fail(`${what}: button "${id}": slot "icon" needs an icon`)
      button.slot = slot
    }
    for (const [key, flag] of [['primary', primary], ['disabled', disabled], ['busy', busy], ['pressed', pressed]] as const) {
      if (flag !== undefined && typeof flag !== 'boolean') fail(`${what}: button "${id}": ${key} must be a boolean`)
    }
    if (primary === true) button.primary = true
    if (disabled === true) button.disabled = true
    if (busy === true) button.busy = true
    // An older app drops it with the other keys it does not know: the button then shows plain.
    if (typeof pressed === 'boolean') button.pressed = pressed
    list.push(button)
  }
  return list
}

function parseType(value: unknown): CleanOverlayType {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail('type must be an object { name, data }')
  const { name, data } = value as Record<string, unknown>
  if (!isOverlayTypeName(name)) {
    fail(`type name ${JSON.stringify(String(name)).slice(0, 60)} must be a lower-case noun of letters, digits and "-" (at most 64)`)
  }
  let text: string | undefined
  try {
    text = JSON.stringify(data)
  } catch {
    fail('type data is not JSON')
  }
  if (text === undefined) fail('type data must be plain JSON (use null for none)')
  if (text.length > MAX_OVERLAY_TYPE_DATA) fail(`type data is longer than ${MAX_OVERLAY_TYPE_DATA} characters of JSON`)
  return { name, data: JSON.parse(text) as unknown }
}

/**
 * The extras of an overlay spec `s` of the given kind, cleaned. `ready` is html only: the other
 * kinds have no page to call `ready()`. Throws a TypeError ("overlay: ...") for anything else.
 */
export function parseOverlayExtras(s: Record<string, unknown>, kind: string, context: OverlayExtrasContext = {}): CleanOverlayExtras {
  const out: CleanOverlayExtras = {}
  if (s.type !== undefined) out.type = parseType(s.type)
  if (s.buttons !== undefined) out.buttons = parseOverlayButtons(s.buttons)
  if (s.ready !== undefined) {
    if (s.ready !== 'load' && s.ready !== 'manual') fail('ready must be "load" or "manual"')
    if (kind !== 'html') fail('ready applies to html overlays only')
    out.ready = s.ready
  }
  if (s.discuss !== undefined) {
    if (s.discuss === false) {
      out.discuss = false
    } else {
      if (typeof s.discuss !== 'object' || s.discuss === null || Array.isArray(s.discuss)) {
        fail('discuss must be false or an object { tabId?, main? }')
      }
      const { tabId, main } = s.discuss as Record<string, unknown>
      if (tabId !== undefined && (typeof tabId !== 'string' || tabId === '' || tabId.length > MAX_DISCUSS_TAB_ID)) {
        fail('discuss.tabId must be a non-empty string')
      }
      // Opt-in, and refused when unknown: a typo must not leave the main part starting new sessions the opener meant
      // to go to its tab (or the other way round).
      if (main !== undefined && main !== 'tab' && main !== 'new') fail('discuss.main must be "tab" or "new"')
      if (main === 'tab' && tabId === undefined) fail('discuss.main "tab" needs discuss.tabId')
      const discuss: CleanOverlayDiscuss = tabId === undefined ? {} : { tabId }
      if (main === 'tab') discuss.main = 'tab'
      out.discuss = discuss
    }
  }
  if (s.about !== undefined) {
    if (typeof s.about !== 'string') fail('about must be a string')
    const about = plain(s.about).trim()
    if (about === '' || about.length > MAX_OVERLAY_ABOUT) fail(`about must be 1 to ${MAX_OVERLAY_ABOUT} characters of text`)
    out.about = about
  }
  if (s.titleStyle !== undefined) {
    if (s.titleStyle !== 'source') fail('titleStyle must be "source"')
    out.titleStyle = s.titleStyle
  }
  // Fail closed (00 contract): any doubt refuses the whole open, never an overlay opened without its notes, whose
  // page would then lose what the person writes.
  if (s.notes !== undefined) {
    if (typeof s.notes !== 'object' || s.notes === null || Array.isArray(s.notes)) fail('notes must be an object { key }')
    const { key } = s.notes as Record<string, unknown>
    if (!isNotesKey(key)) fail(`notes.key must be 1 to ${MAX_NOTES_KEY} letters, digits or . _ : @ # + = ~ / -`)
    // A plugin page only (`file` at the host, its cc-plugin:// `src` in main): an inline page has no copies of its own.
    if (kind !== 'html' || s.html !== undefined) fail('notes applies to an html overlay of a plugin page (file) only')
    if (context.perView === false) fail('notes needs a plugin with "overlays": { "perView": true } in its manifest')
    out.notes = { key }
  }
  return out
}
