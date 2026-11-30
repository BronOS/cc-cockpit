// The person's "Turn on in new tabs" for a plugin switch (design.md §3 "Plugin tab toggles"): app-wide, kept in
// `app.json` › `tabToggleDefaults` as `{ key, replies }` entries (the `replies` bit main read from the manifest when the
// person ticked it), and applied by main to a Claude tab the person opens from the desktop page, nowhere else.
//
// Who writes: only the person, through the desktop page's `tabToggles.setDefault` (toggle-handlers.ts, wired in
// index.ts: top frame, owner, not remote, not server mode). `setTabToggleDefault` is the one writer, and an uninstall
// (`removePlugin`) the one sweep; no host API, hook, `ccc` or plugin path names either (no-plugin-tab-toggle.test.ts).
// A default reads replies the person never saw otherwise: a plugin that could tick one would get the replies of every
// new tab.
//
// Where it applies (defaultsToApply): a new Claude tab from the person's own `tabs.create` on the desktop page (the +
// button, the new-tab menu, a shortcut, split beside), never in server mode. A tab a plugin opens (ctx.sessions.open,
// rooms, Autopilot), Discuss's New session, Ask's Continue in a tab, a guest's, a browser view's, the first tab a window
// opens with, and every restore and restart start as they did: off, or with their saved switches. Each default passes
// the click's own gate (switchOnCheck: the plugin live in this window, the toggle not unavailable, the running
// manifest's `replies` equal to the stored bit); one that fails is skipped for that tab, silently. The page never
// names the keys: main reads them here at creation. A default whose plugin a running host declares otherwise (another
// `replies`, or the toggle gone) is dropped for good (dropUndeclared), like a stored switch (TabManager.setDeclaredToggles).
//
// The file is user-writable, so a read never trusts it: a damaged entry is dropped (a key that is not
// `<pluginId>/<toggleId>`, a `replies` that is not a boolean), a repeated key counts once, and at most
// MAX_SAVED_TAB_TOGGLES are read, as many as a tab may carry.
import { isPlainObject } from '../../shared/guards'
import { MAX_SAVED_TAB_TOGGLES, splitTabToggleKey, switchOnCheck, type TabToggleCatalog, type TabToggleOn } from '../../shared/tab-toggles'

interface AppDefaultsData {
  tabToggleDefaults?: unknown
}

/** The slice of the app.json file (ProjectRegistry.app, a JsonFile) the defaults live in. */
export interface AppDefaultsFile {
  readonly data: AppDefaultsData
  /** The file loaded read-only (EACCES, or a newer schemaVersion): a write would be lost, so a change refuses. */
  readonly readOnly?: boolean
  update(mutate: (app: AppDefaultsData) => void): void
}

/** The stored defaults as they count: valid entries only, each key once, at most MAX_SAVED_TAB_TOGGLES. */
export function readTabToggleDefaults(stored: unknown): TabToggleOn[] {
  if (!Array.isArray(stored)) return []
  const out: TabToggleOn[] = []
  const seen = new Set<string>()
  for (const entry of stored) {
    if (out.length >= MAX_SAVED_TAB_TOGGLES) break
    if (!isPlainObject(entry)) continue
    const { key, replies } = entry
    if (splitTabToggleKey(key) === undefined || typeof replies !== 'boolean' || seen.has(key as string)) continue
    seen.add(key as string)
    out.push({ key: key as string, replies })
  }
  return out
}

/**
 * The switches a new Claude tab starts with: the defaults that pass the click's gate in the window's live catalogue,
 * each with the bit the running manifest declares (equal to the stored one, or it is skipped). Empty unless the person
 * opened the tab from the desktop page (`person`: main decided it from the view it bound, never a payload), outside
 * server mode, for a Claude tab, opened by no guest.
 */
export function defaultsToApply(opts: {
  server: boolean
  person: boolean
  kind: string
  openedByGuest?: string
  defaults: readonly TabToggleOn[]
  catalog: TabToggleCatalog
}): TabToggleOn[] {
  if (opts.server || !opts.person || opts.kind !== 'claude' || opts.openedByGuest !== undefined) return []
  const out: TabToggleOn[] = []
  for (const d of opts.defaults) {
    const check = switchOnCheck(opts.catalog, d.key, d.replies)
    if (check.ok) out.push({ key: d.key, replies: check.item.replies })
  }
  return out
}

export class TabToggleDefaults {
  constructor(private readonly file: AppDefaultsFile) {}

  /** The defaults as they count now (read leniently on every call: the file may have been edited by hand). */
  list(): TabToggleOn[] {
    return readTabToggleDefaults(this.file.data.tabToggleDefaults)
  }

  /**
   * The person ticked (`on`) or unticked "Turn on in new tabs" for `key`: the ONE writer, reached only from
   * `tabToggles.setDefault` (toggle-handlers.ts checked the caller, and that the toggle is in the window's catalogue
   * under `replies`, main's bit). Throws for a bad key, for one too many, and when app.json cannot be written (a
   * default that would be lost at restart is refused now, not reported as set). Returns whether it is a default now.
   */
  setTabToggleDefault(key: string, on: boolean, replies: boolean): boolean {
    if (splitTabToggleKey(key) === undefined) throw new Error('not a plugin switch key')
    const rest = this.list().filter((d) => d.key !== key)
    if (on && rest.length >= MAX_SAVED_TAB_TOGGLES) throw new Error('too many plugin switches turned on in new tabs')
    this.store(on ? [...rest, { key, replies }] : rest)
    return on
  }

  /**
   * Plugin `pluginId` was uninstalled: its defaults go for good, so a plugin installed later under the same id (another
   * repository's, say) never finds its switch turned on in new tabs by a choice made for the old one.
   */
  removePlugin(pluginId: string): boolean {
    const list = this.list()
    const rest = list.filter((d) => splitTabToggleKey(d.key)?.pluginId !== pluginId)
    if (rest.length === list.length) return false
    // Best effort like the other uninstall sweeps: a read-only file keeps the entry, and it never applies to a plugin
    // that is not running anyway (the gate wants it live in the window); a write lost here matters only on a reinstall.
    if (this.file.readOnly === true) return false
    this.store(rest)
    return true
  }

  /**
   * A running host's declarations (HostManager.declaredToggles, at every catalogue build of any window, beside
   * TabManager.setDeclaredToggles): a default naming a plugin that host runs but a toggle it no longer declares, or
   * declares under another `replies` than it was ticked under, is dropped for good, as the switch itself is. Only
   * ignoring it kept it stored, and an update back to the old bit or id would have turned a reader on in new tabs with
   * no tick (v1 ticked, v2 changes the bit, v3 reverts). A plugin missing from the map (not running there: disabled,
   * starting, another project's) keeps its defaults. Main's own drop, like an uninstall's: it only takes one away.
   * True when anything went.
   */
  dropUndeclared(declared: ReadonlyMap<string, readonly { id: string; replies: boolean }[]>): boolean {
    if (declared.size === 0) return false
    const list = this.list()
    const rest = list.filter((d) => {
      const split = splitTabToggleKey(d.key)
      const decls = split === undefined ? undefined : declared.get(split.pluginId)
      return decls === undefined || decls.some((t) => t.id === split?.toggleId && t.replies === d.replies)
    })
    if (rest.length === list.length) return false
    // Best effort like removePlugin: with app.json read-only the entry stays, and the creation gate still refuses it
    // while the running declaration differs.
    if (this.file.readOnly === true) return false
    this.store(rest)
    return true
  }

  /** Written whole from the cleaned list, so a damaged entry is replaced, never merged into; empty leaves the file. */
  private store(next: TabToggleOn[]): void {
    if (this.file.readOnly === true) throw new Error('the default cannot be saved: app.json cannot be written (see the log)')
    this.file.update((a) => {
      if (next.length === 0) delete a.tabToggleDefaults
      else a.tabToggleDefaults = next.map((d) => ({ key: d.key, replies: d.replies }))
    })
  }
}
