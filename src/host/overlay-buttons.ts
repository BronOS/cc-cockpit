// The host's registry of `ctx.overlay.buttons(type, provider)` (design-next §3.3): buttons a plugin
// adds to every overlay of a type, whoever opened it (the Editor's "Edit" on a `file`, Gmail's
// "Mark read" on its own `inbox-item`).
//
// Registration is code and stays host-local, so a provider can look at the data and at its
// plugin's state. When a typed overlay opens in this host's window, main asks once
// (`overlay.buttons { key, info }`); every provider for the type is called with the overlay's info,
// each bounded to PROVIDER_TIMEOUT_MS (a slow or throwing one is skipped and logged in its own
// plugin's log, so one broken plugin never holds up the toolbar), and the answer is plain data:
// each button with the id of the plugin whose ctx registered the provider. That id comes from the
// registration, never from what a provider returns. The `run` functions stay here, keyed by
// overlay key, plugin and button id; a click comes back as `overlay.buttonClick { key, pluginId,
// buttonId, info, view?, from }` and runs the one main named with the info and `from` (who clicked: view,
// access, a guest's person; main fills it from the connection it bound, and a missing or malformed one refuses
// the click, never reads as the owner). Main asks again after every click and on the
// opener's setButtons, and once more after an answer that skipped a provider (`partial`); each answer replaces the
// overlay's runs unless a newer one already did (answers apply in the order they were asked, as main's do).
//
// `key` is main's per-overlay key for this, not the overlay id (that never leaves main). Main sends
// `overlay.ended { key }` when the overlay goes, and the runs go with it; a plugin's ctx that ends
// (reload, unload, deactivate) takes its providers and runs along (removePlugin).
//
// What a provider is told came from the opener (another plugin, the CLI), so it is untrusted input
// for the provider: each gets its own frozen copy, and the guide asks a provider to check the data
// (a source checks that the id is one of its own, the Editor resolves the path inside the project).
// `opener` is the exception: main fills it from the plugin it accepted the open for (typeQuery in
// overlay-manager.ts), so a source can refuse its buttons on an overlay another plugin opened for
// one of its items.
import type { Disposer, JsonValue, OverlayInfo, OverlayTypeButton, ViewFrom } from '../sdk/types'
import { errorText } from '../shared/error-text'
import { viewIdOf } from '../shared/views'
import { dispatchInView } from './ctx/origin-view'
import { viewFromOf } from './ctx/views'
import { within } from '../shared/timeout'
import {
  MAX_OVERLAY_BUTTONS,
  isOverlayTypeName,
  buttonNotice,
  parseOverlayButtons,
  type CleanOverlayButton,
  type CleanTypeButton,
  type TypeButtonOutcome,
  type TypeButtonsAnswer
} from '../shared/overlay-buttons'

/** How long one provider may take to answer (design-next §3.3); a slower one is skipped. */
export const PROVIDER_TIMEOUT_MS = 500
/** Main's key for an overlay: a UUID in practice; capped so a bad one cannot bloat the maps. */
const MAX_KEY_LENGTH = 100
const MAX_TITLE_LENGTH = 200
const MAX_OPENER_LENGTH = 200

type Provider = (o: OverlayInfo) => OverlayTypeButton[] | Promise<OverlayTypeButton[]>
// `from`: who clicked (docs/design-overlay-views.md §3, main's word). A run written for one argument still works.
type Run = OverlayTypeButton['run']

interface Registration {
  readonly pluginId: string
  readonly type: string
  readonly provider: Provider
}

/**
 * The overlay as main describes it to the providers, checked: a fresh copy, deep-frozen, so every
 * provider and run gets the same object and none can change what the next one sees (a write to
 * it throws in strict mode, or is ignored).
 */
function infoOf(value: unknown): OverlayInfo {
  const { type, title, opener } = (value ?? {}) as Record<string, unknown>
  const { name, data } = (type ?? {}) as Record<string, unknown>
  if (!isOverlayTypeName(name)) throw new Error('overlay.buttons: bad type name')
  if (typeof title !== 'string' || title.length > MAX_TITLE_LENGTH) throw new Error('overlay.buttons: bad title')
  if (typeof opener !== 'string' || opener.length > MAX_OPENER_LENGTH) throw new Error('overlay.buttons: bad opener')
  let copy: JsonValue
  try {
    // Plain JSON only (main sends its clean copy; checked again, as everything from the port).
    copy = JSON.parse(JSON.stringify(data ?? null)) as JsonValue
  } catch {
    throw new Error('overlay.buttons: type data is not JSON')
  }
  return deepFreeze({ type: { name, data: copy }, title, opener })
}

function keyOf(value: unknown, what: string): string {
  if (typeof value !== 'string' || value === '' || value.length > MAX_KEY_LENGTH) throw new Error(`${what}: bad key`)
  return value
}

function deepFreeze<T>(v: T): T {
  if (typeof v === 'object' && v !== null) {
    for (const inner of Object.values(v)) deepFreeze(inner)
    Object.freeze(v)
  }
  return v
}

export class OverlayButtonRegistry {
  /** In registration order: a plugin's buttons keep the order of its providers. */
  private registrations: Registration[] = []
  /** Overlay key -> `<pluginId>/<buttonId>` -> its run, as of the latest answer for that overlay. */
  private readonly runs = new Map<string, Map<string, Run>>()
  /**
   * Overlay key -> its list calls: `asked` numbers each call, `stored` is the call whose runs are stored. A call stores
   * its runs unless a newer one already did, so an older answer still counts while the newer call is under way (main
   * shows it too: its newer ask may fail). `ended` drops the entry: an answer that comes back after the overlay ended
   * finds another entry (or none) and stores nothing, so no run outlives its overlay.
   */
  private readonly asks = new Map<string, { asked: number; stored: number }>()

  constructor(
    private readonly log: (pluginId: string, message: string) => void,
    private readonly timeoutMs = PROVIDER_TIMEOUT_MS
  ) {}

  /** ctx.overlay.buttons: the caller checked the plugin is alive; the arguments are checked here. */
  register(pluginId: string, type: string, provider: Provider): Disposer {
    if (!isOverlayTypeName(type)) {
      throw new TypeError(
        `overlay.buttons: type ${JSON.stringify(String(type)).slice(0, 60)} must be a lower-case noun of letters, digits and "-" (at most 64)`
      )
    }
    if (typeof provider !== 'function') throw new TypeError('overlay.buttons needs a provider function')
    // Its own object: the same function registered twice is two registrations, each with its disposer.
    const entry: Registration = { pluginId, type, provider }
    this.registrations.push(entry)
    return () => {
      this.registrations = this.registrations.filter((r) => r !== entry)
    }
  }

  /** The plugin's ctx ended: its providers and the runs of its buttons go. */
  removePlugin(pluginId: string): void {
    this.registrations = this.registrations.filter((r) => r.pluginId !== pluginId)
    const prefix = `${pluginId}/`
    for (const runs of this.runs.values()) for (const id of [...runs.keys()]) if (id.startsWith(prefix)) runs.delete(id)
  }

  /**
   * main's `overlay.buttons { key, info }`: every provider for the type, at once, each bounded. The
   * buttons are grouped per plugin in registration order, at most MAX_OVERLAY_BUTTONS per plugin
   * (the opener's cap), a later duplicate id of the same plugin dropped; a provider whose answer is
   * not a valid list (or has a button without a `run`) is skipped whole, logged in its plugin's log, and makes the
   * answer `partial` (main asks once more).
   */
  async list(params: unknown): Promise<TypeButtonsAnswer> {
    const { key: rawKey, info: rawInfo } = (params ?? {}) as Record<string, unknown>
    const key = keyOf(rawKey, 'overlay.buttons')
    const info = infoOf(rawInfo)
    let entry = this.asks.get(key)
    if (!entry) {
      entry = { asked: 0, stored: 0 }
      this.asks.set(key, entry)
    }
    const seq = ++entry.asked
    const asked = this.registrations.filter((r) => r.type === info.type.name)
    const answers = await Promise.all(asked.map((r) => this.ask(r, info)))
    const buttons: CleanTypeButton[] = []
    const runs = new Map<string, Run>()
    const perPlugin = new Map<string, number>()
    answers.forEach((answer, i) => {
      const reg = asked[i]!
      // A ctx that ended while its provider was answering: nobody would hear the click.
      if (!answer || !this.registrations.includes(reg)) return
      for (const { button, run } of answer) {
        const id = `${reg.pluginId}/${button.id}`
        if (runs.has(id)) {
          this.log(reg.pluginId, `overlay.buttons(${info.type.name}): button id "${button.id}" is used twice; the later one is dropped`)
          continue
        }
        const count = perPlugin.get(reg.pluginId) ?? 0
        if (count >= MAX_OVERLAY_BUTTONS) {
          this.log(reg.pluginId, `overlay.buttons(${info.type.name}): more than ${MAX_OVERLAY_BUTTONS} buttons; "${button.id}" is dropped`)
          continue
        }
        perPlugin.set(reg.pluginId, count + 1)
        runs.set(id, run)
        buttons.push({ ...button, pluginId: reg.pluginId })
      }
    })
    if (this.asks.get(key) === entry && seq > entry.stored) {
      entry.stored = seq
      this.runs.set(key, runs)
    }
    // A ctx that ended meanwhile is not a skip: asking again would not bring its buttons back.
    const partial = answers.some((answer, i) => answer === undefined && this.registrations.includes(asked[i]!))
    return { buttons, partial }
  }

  /**
   * main's `overlay.buttonClick { key, pluginId, buttonId, info, view?, from }`: run that button with the
   * overlay's info and `from` (a fresh object per click), in the clicking view. What its run answered: `close` for
   * `{ close: true }`, `notice` for `{ notice: text }` (buttonNotice: plain, one line, capped), null for neither. A run
   * that throws is logged in its plugin's log and answered as `{ error: its message }`, which main shows the clicking
   * view as it does a notice (a refusal the person should see, "Only the owner can switch"). A click main sent wrong
   * (an unknown key, button or view) still throws: that is main's to log, not the person's to read.
   */
  async click(params: unknown): Promise<TypeButtonOutcome | null> {
    const { key: rawKey, pluginId, buttonId, info: rawInfo, view: rawView, from: rawFrom } = (params ?? {}) as Record<string, unknown>
    const key = keyOf(rawKey, 'overlay.buttonClick')
    if (typeof pluginId !== 'string' || typeof buttonId !== 'string') throw new Error('overlay.buttonClick: bad button')
    // The remote view whose toolbar was clicked; one main did not mint is refused, never read as the desktop's.
    const view = viewIdOf(rawView)
    if (rawView !== undefined && view === undefined) throw new Error('overlay.buttonClick: bad view')
    const from: ViewFrom | undefined = viewFromOf(rawFrom, view)
    if (!from) throw new Error('overlay.buttonClick: bad from')
    const info = infoOf(rawInfo)
    const run = this.runs.get(key)?.get(`${pluginId}/${buttonId}`)
    if (!run) throw new Error(`overlay.buttonClick: ${pluginId} has no button "${buttonId}" on that overlay now`)
    let result: unknown
    try {
      // Through a resolved promise: a run that throws synchronously lands in the same catch.
      // In the clicking view (origin-view.ts): what the run opens or focuses shows on that screen.
      result = await Promise.resolve().then(() => dispatchInView(view, () => run(info, { ...from }), () => undefined))
    } catch (err) {
      this.log(pluginId, `overlay button "${buttonId}" failed: ${errorText(err)}`)
      return { error: buttonNotice(errorText(err)) ?? `${buttonId} failed` }
    }
    const answer = typeof result === 'object' && result !== null ? (result as { close?: unknown; notice?: unknown }) : {}
    const out: TypeButtonOutcome = {}
    if (answer.close === true) out.close = true
    if (answer.notice !== undefined) {
      const notice = buttonNotice(answer.notice)
      if (notice !== undefined) out.notice = notice
      else this.log(pluginId, `overlay button "${buttonId}": notice must be a non-empty string; nothing is shown`)
    }
    return out.close || out.notice !== undefined ? out : null
  }

  /** main's `overlay.ended { key }`: the overlay went; its runs go (and a list still running stores none). */
  ended(params: unknown): void {
    const key = (params as { key?: unknown } | null)?.key
    if (typeof key !== 'string') return
    this.runs.delete(key)
    this.asks.delete(key)
  }

  /** One provider's answer, checked: undefined when it threw, timed out or answered junk (logged). */
  private async ask(reg: Registration, info: OverlayInfo): Promise<{ button: CleanOverlayButton; run: Run }[] | undefined> {
    const what = `overlay.buttons(${reg.type})`
    let raw: unknown
    try {
      raw = await within(
        Promise.resolve().then(() => reg.provider(info)),
        this.timeoutMs,
        `${what} took longer than ${this.timeoutMs} ms`
      )
    } catch (err) {
      this.log(reg.pluginId, `${what}: the provider is skipped: ${errorText(err)}`)
      return undefined
    }
    try {
      const clean = parseOverlayButtons(raw, what)
      const list = raw as Record<string, unknown>[]
      return clean.map((button, i) => {
        const run = list[i]!.run
        if (typeof run !== 'function') throw new TypeError(`${what}: button "${button.id}" has no run function`)
        return { button, run: run as Run }
      })
    } catch (err) {
      this.log(reg.pluginId, `${what}: the provider's answer is skipped: ${errorText(err)}`)
      return undefined
    }
  }
}
