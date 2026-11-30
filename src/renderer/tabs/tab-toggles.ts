// The tab strip's plugin switches (design.md §3 "Plugin tab toggles"), DOM-free so unit tests load them: TabBar.tsx
// draws from these. A Claude tab's menu gets one section per plugin (its name as the caption, its toggles as checkbox
// items, greyed with the reason while the plugin says one cannot work yet); a tab with a switch on shows the toggle's
// marker, which pulses while the plugin says it is busy and hands a click to the plugin.
//
// Two sources: TabInfo.pluginToggles is the tab record (main writes it only on the person's `tabs.pluginToggle`), the
// catalogue (`tabToggles.list` / `tabToggles.changed`) is what the window's running plugins declare now. A stored switch
// counts as on only while the catalogue has its toggle with the same `replies` it was switched on under: a plugin that
// went, or an update that made a toggle start reading replies, shows it off until the person turns it on again (main
// delivers by the same rule, reply-sink.ts and host-api.ts). Desktop page only: a browser view never gets the catalogue.
//
// Under each switch a second checkbox, "Turn on in new tabs", is the person's app-wide default (the catalogue's
// `defaults`, main's tab-toggle-defaults.ts): ticked only while a default has the key under the bit the toggle declares
// now, the rule main applies it by. It never touches the switch of the tab whose menu shows it.
import type { TabInfo } from '../../shared/ipc'
import { splitTabToggleKey, type TabToggleCatalog, type TabToggleIcon, type TabToggleItem } from '../../shared/tab-toggles'

export interface ToggleMenuItem {
  key: string
  label: string
  checked: boolean
  /** The toggle's `replies` as the catalogue said when this was drawn: the click sends it, and main refuses a stale one. */
  replies: boolean
  /** Why it cannot be switched on (greyed and disabled); never set on a checked item, which can always be switched off. */
  disabledReason?: string
  /**
   * The plugin's reason on a switch that is on while the toggle cannot work (its voices were removed, say): drawn
   * checked and greyed with the reason, and still clickable, so the person can untick it (design.md §3).
   */
  unavailableReason?: string
  /** "Turn on in new tabs" is ticked for this switch (a default under the toggle's current `replies` bit). */
  defaultOn: boolean
}

export interface ToggleMenuSection {
  pluginId: string
  /** The plugin's manifest name, drawn as the section's caption. */
  caption: string
  items: ToggleMenuItem[]
}

export interface ToggleMarker {
  key: string
  icon: TabToggleIcon
  busy: boolean
  /** The marker's tooltip and accessible name: the toggle, its plugin, and what a click does. */
  label: string
  /** The short words for the tab's accessible description ("Read aloud on, working"). */
  words: string
}

/** Whether the stored switch `key` counts as on against the catalogue's item. */
function isOn(tab: TabInfo, item: TabToggleItem): boolean {
  return (tab.pluginToggles ?? []).some((t) => t.key === item.key && t.replies === item.replies)
}

/** The menu sections for a tab: none for a tab that is not a Claude tab or before the catalogue arrived. */
export function toggleMenuSections(tab: TabInfo, catalog: TabToggleCatalog | null): ToggleMenuSection[] {
  if (catalog === null || tab.kind !== 'claude') return []
  const sections: ToggleMenuSection[] = []
  for (const item of catalog.items) {
    const split = splitTabToggleKey(item.key)
    if (split === undefined) continue
    let section = sections.find((s) => s.pluginId === split.pluginId)
    if (section === undefined) {
      section = { pluginId: split.pluginId, caption: item.pluginName, items: [] }
      sections.push(section)
    }
    const checked = isOn(tab, item)
    section.items.push({
      key: item.key,
      label: item.title,
      checked,
      replies: item.replies,
      defaultOn: (catalog.defaults ?? []).some((d) => d.key === item.key && d.replies === item.replies),
      ...(item.unavailable === undefined ? {} : checked ? { unavailableReason: item.unavailable } : { disabledReason: item.unavailable })
    })
  }
  return sections
}

/** The markers a tab shows: one per switch that is on, in the catalogue's order. */
export function toggleMarkers(tab: TabInfo, catalog: TabToggleCatalog | null): ToggleMarker[] {
  if (catalog === null || tab.kind !== 'claude' || (tab.pluginToggles ?? []).length === 0) return []
  return catalog.items
    .filter((item) => isOn(tab, item))
    .map((item) => {
      const busy = catalog.busy.some((b) => b.tabId === tab.id && b.key === item.key)
      // The titles are the plugin's text, checked by main as plain text; React sets them as attributes, never markup.
      const words = `${item.title} on${busy ? ', working' : ''}`
      return { key: item.key, icon: item.icon, busy, words, label: `${item.title} (${item.pluginName}) is on${busy ? ', working' : ''}.\nClick to tell ${item.pluginName}.` }
    })
}

/** The words a marker adds to the tab's accessible description. */
export function markerWords(markers: readonly ToggleMarker[]): string | undefined {
  if (markers.length === 0) return undefined
  return markers.map((m) => m.words).join(', ')
}
