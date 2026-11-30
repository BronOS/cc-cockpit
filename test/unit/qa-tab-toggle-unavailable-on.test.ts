// QA (Verify, the Speak run): design.md §5 "Interfaces", tab toggles: "an unavailable toggle that is on shows checked
// and greyed and can still be unticked". Found in the real app: after Speak's Remove all (voices gone, the plugin set
// the toggle unavailable with "Install the voices first (Settings › Plugins › Speak)"), a tab that had Read replies
// aloud on still showed it checked, drawn exactly like an available one, with no reason anywhere; only after unticking
// did the menu grey it with the reason. `toggleMenuSections` (src/renderer/tabs/tab-toggles.ts) sets `disabledReason`
// only on an unchecked item, so the menu model of a checked one never carries the plugin's reason. The shape the fix
// picks is the dev's; this only asks that the reason reaches the checked item, which stays switchable off.
import { describe, expect, it } from 'vitest'
import type { TabInfo } from '../../src/shared/ipc'
import type { TabToggleCatalog } from '../../src/shared/tab-toggles'
import { toggleMenuSections } from '../../src/renderer/tabs/tab-toggles'

const REASON = 'Install the voices first (Settings › Plugins › Speak)'
const catalog: TabToggleCatalog = {
  items: [{ key: 'bronos.speak/speak', pluginName: 'Speak', title: 'Read replies aloud', icon: 'speaker', replies: true, unavailable: REASON }],
  busy: []
} as TabToggleCatalog
const tabOn = { id: 't1', kind: 'claude', cwd: '/p', gen: 1, pluginToggles: [{ key: 'bronos.speak/speak', replies: true }] } as TabInfo

describe('a switch that is on while its plugin says it cannot work', () => {
  it('stays checked and carries the reason (greyed), and is not disabled: it can still be unticked', () => {
    const [item] = toggleMenuSections(tabOn, catalog)[0]!.items
    expect(item!.checked).toBe(true)
    expect(JSON.stringify(item)).toContain(REASON)
    // Switching it off must stay possible: the menu disables a button only through disabledReason today.
    expect(item!.disabledReason).toBeUndefined()
  })
})
