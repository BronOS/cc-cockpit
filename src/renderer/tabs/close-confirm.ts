// "Ask before closing a tab that is still running" (AppSettings.confirmTabClose, design §3 Close).
// Pure, so the decision is unit-testable without a DOM; TabsPane asks it on every close the USER
// starts (the × button, the tab menu's Close, Close Tab by key or palette, the exited banner's
// Close). Closes that are not a user's click never come here: main's clean-exit close
// (`tabs.removed`), main's own, a window closing (which asks in main, windows/unsaved-dialog.ts). A
// plugin's ctx.sessions.close does (`sessions.closeAsk`).
//
// A page tab runs no process: it asks only when its page holds unsaved changes in any view
// (TabInfo.dirty, kept per view by main; design-editor.md §1 "Dirty and close"), and then whatever
// the setting says, since what a close loses there is the person's text.
import type { TabInfo, TabStatus } from '../../shared/ipc'
import { statusLabel } from '../status/strip-order'
import { tabLabel } from './tab-label'

/** One member of a group or split as the close question lists it. */
export interface CloseMember {
  tabId: string
  title: string
  /** Its state in words: a Claude tab's status, "running" / "exited", or a page's "unsaved changes" / "page". */
  state: string
  /** A Claude member's status, for its dot (the mock-up's list marks each member as the strip does). */
  status?: TabStatus
  /**
   * The glyph of a member with no dot, the one the strip and the ▾ list draw for its kind (a page's
   * icon is the name main checked, never the plugin's): every row has a mark, so the names line up.
   */
  mark: 'claude' | 'shell' | 'command' | 'page' | 'file'
  /** The tab group's split member this tab is a pane of: the dialog lists it indented under that member's ◫ row. */
  split?: { id: string; label: string }
}

/** What the dialog asks about one tab. */
export interface CloseQuestion {
  tabId: string
  /** The tab's label, as the tab bar shows it; for a group or split, its label (empty for an unnamed split). */
  title: string
  /** A Claude tab's status in words ("working", "waiting for input"); absent for other tabs. */
  status?: string
  /** A page tab with unsaved changes in some view: the ask is about those, not a process. */
  unsaved?: true
  /**
   * Closing a whole group or split (its strip tab's ✕, Close all): one question listing every member
   * with its state. `tabId` is then the first member. Only the members listed here are closed, so a
   * tab that joins while the dialog is up stays open.
   */
  group?: {
    groupId: string
    kind: 'stack' | 'split'
    tabIds: string[]
    members: CloseMember[]
    /**
     * Claude members that are working or asking for permission: closing stops what they are in the
     * middle of, so the dialog warns by name. A shell's process may be busy too, but nothing tells a
     * prompt from a running job; it is listed as "running".
     */
    busy: string[]
    /** Page members with unsaved changes (ids, and their labels in `unsavedTitles`): Close discards exactly these. */
    unsaved: string[]
    unsavedTitles: string[]
  }
}

/** The Claude statuses that mean Claude is in the middle of something a close would stop. */
const BUSY: ReadonlySet<TabStatus> = new Set<TabStatus>(['working', 'needs-permission'])

/** A member's state in words for the group close question. */
function memberState(tab: TabInfo, status: TabStatus | undefined, dirty: boolean): string {
  if (tab.kind === 'page') return dirty ? 'unsaved changes' : 'page'
  if (tab.notStarted) return 'not started'
  if (!tabIsRunning(tab)) return 'exited'
  if (tab.kind === 'claude' && status) return statusLabel(status)
  return 'running'
}

/**
 * The question before a group or split closes with every member. Always asked, whatever the
 * "ask before closing" setting says, and never with "Don't ask again": one click there ends up to
 * sixteen sessions, which the person should see listed first. `label` is the group's label as the
 * strip shows it (a split's own name, or empty for an unnamed split). `members` in member order;
 * `statusOf` the Claude tabs' statuses; `localDirty`: this view's own page of the tab says it is
 * dirty (PageFrames.isDirty), which `tab.dirty` (main's round trip) may not show yet; `labelOf` the
 * member's label as the strip and the ▾ list show it (a Claude session's own title or name); `splitOf`
 * a tab group's split member a tab is a pane of (its node id and its `A + B` label). The title and the
 * button count tabs, a split member's panes one each. Null only for a group with no member held here
 * (nothing to close).
 */
export function closeGroupQuestion(
  group: { id: string; kind: 'stack' | 'split'; label: string },
  members: readonly TabInfo[],
  statusOf: (tabId: string) => TabStatus | undefined,
  localDirty: (tabId: string) => boolean = () => false,
  labelOf: (tab: TabInfo) => string = (tab) => tabLabel(tab),
  splitOf: (tabId: string) => { id: string; label: string } | undefined = () => undefined
): CloseQuestion | null {
  const first = members[0]
  if (!first) return null
  const dirty = (t: TabInfo): boolean => t.kind === 'page' && (t.dirty === true || localDirty(t.id))
  const unsavedTabs = members.filter(dirty)
  const busy = members.filter((t) => t.kind === 'claude' && tabIsRunning(t) && BUSY.has(statusOf(t.id) ?? 'idle'))
  return {
    tabId: first.id,
    title: group.label,
    group: {
      groupId: group.id,
      kind: group.kind,
      tabIds: members.map((t) => t.id),
      members: members.map((t) => {
        const status = t.kind === 'claude' ? statusOf(t.id) : undefined
        const split = splitOf(t.id)
        return { tabId: t.id, title: labelOf(t), state: memberState(t, status, dirty(t)), mark: markOf(t), ...(status ? { status } : {}), ...(split ? { split } : {}) }
      }),
      busy: busy.map(labelOf),
      unsaved: unsavedTabs.map((t) => t.id),
      unsavedTitles: unsavedTabs.map(labelOf)
    }
  }
}

function markOf(t: TabInfo): CloseMember['mark'] {
  if (t.kind === 'page') return t.page?.icon === 'file' ? 'file' : 'page'
  return t.kind === 'shell' || t.kind === 'command' ? t.kind : 'claude'
}

/** "1 tab", "3 tabs" (a guest's filtered view can leave one member of a group listed). */
function tabsWord(n: number): string {
  return n === 1 ? '1 tab' : `${n} tabs`
}

/** The dialog's title: the tab, or the group or split with its member count. */
export function closeQuestionTitle(q: CloseQuestion): string {
  if (!q.group) return `Close “${q.title}”?`
  const n = q.group.tabIds.length
  const named = q.title !== '' ? ` "${q.title}"` : ''
  return `Close the ${q.group.kind === 'stack' ? 'group' : 'split'}${named} and its ${tabsWord(n)}?`
}

/** The close button's words: a group's says how many tabs go, and that unsaved text is discarded. */
export function closeButtonText(q: CloseQuestion): string {
  if (q.unsaved) return 'Discard and Close'
  if (!q.group) return 'Close'
  const n = q.group.tabIds.length
  return q.group.unsaved.length > 0 ? `Discard and close ${tabsWord(n)}` : `Close ${tabsWord(n)}`
}

/**
 * The tab's process is alive. An exited tab carries `exit`, and so does a restored command tab
 * that never ran (`notStarted`, gen 0): neither has anything a close could kill. Nor does a page tab.
 */
export function tabIsRunning(tab: TabInfo): boolean {
  // A page tab runs no process; whether closing it loses anything is its dirty state (core's ask).
  if (tab.kind === 'page') return false
  return tab.exit === undefined
}

/**
 * Whether a close of `tab` may ask at all (then the setting is read): a process runs in it, or it is
 * a page tab with unsaved changes. `localDirty`: this view's own page of the tab said it is dirty
 * (PageFrames.isDirty), which `tab.dirty` (main's round trip) may not show yet.
 */
export function closeMayAsk(tab: TabInfo, localDirty = false): boolean {
  return tabIsRunning(tab) || (tab.kind === 'page' && (tab.dirty === true || localDirty))
}

/**
 * What a user's close of `tab` must ask, or null to close at once: the setting is off, the tab is
 * gone (main answers the close as it does for any unknown id), or nothing runs in it. `status` is
 * the Claude tab's status from the window's own sessions, when it has one. A page tab asks when it
 * has unsaved changes, whatever the setting (which is about running processes).
 */
export function closeQuestion(
  tab: TabInfo | undefined,
  status: TabStatus | undefined,
  enabled: boolean,
  localDirty = false
): CloseQuestion | null {
  if (tab?.kind === 'page') return tab.dirty === true || localDirty ? unsavedQuestion(tab) : null
  if (!enabled || !tab || !tabIsRunning(tab)) return null
  return {
    tabId: tab.id,
    title: tabLabel(tab),
    ...(tab.kind === 'claude' && status ? { status: statusLabel(status) } : {})
  }
}

/** The ask for a page tab with unsaved changes (also when main refused a close for them: `tabs.close`). */
export function unsavedQuestion(tab: TabInfo): CloseQuestion {
  return { tabId: tab.id, title: tabLabel(tab), unsaved: true }
}

/** The sentence under the dialog's title. */
export function closeQuestionText(q: CloseQuestion): string {
  if (q.unsaved) return 'It has unsaved changes. Closing it discards them.'
  if (q.group) {
    // The list above says each member's state; the sentence only names what a close would lose.
    const parts: string[] = []
    const b = q.group.busy
    if (b.length > 0) parts.push(`▲ ${b.join(', ')} ${b.length === 1 ? 'is' : 'are'} still busy; closing stops ${b.length === 1 ? 'it' : 'them'}.`)
    const u = q.group.unsavedTitles
    if (u.length > 0) parts.push(`${u.join(', ')} ${u.length === 1 ? 'has' : 'have'} unsaved changes; closing discards them.`)
    return parts.join(' ')
  }
  return q.status
    ? `Claude is ${q.status} in this tab. Closing it ends the session.`
    : 'Its process is still running. Closing the tab ends it.'
}

/** What the dialog's answer does: close the tab, and turn the setting off ("Don't ask again"). */
export interface CloseAnswer {
  close: boolean
  /** Send `settings.confirmTabCloseSet { value: false }`. */
  stopAsking: boolean
}

/**
 * "Don't ask again" counts only with Close: Cancel (button, Esc, a click outside) leaves both the
 * tab and the setting as they were, since a dismissal is the user backing out of the whole dialog.
 */
export function closeAnswer(choice: 'close' | 'cancel', dontAskAgain: boolean): CloseAnswer {
  return choice === 'close' ? { close: true, stopAsking: dontAskAgain } : { close: false, stopAsking: false }
}

/**
 * What Close all does after a "Close": the group's members still open, each with `discard` for
 * exactly the unsaved ones the question listed. The rest close plainly, so one main still holds
 * unsaved (dirty in another view) is refused and asked about alone.
 */
export function groupCloseTargets(q: CloseQuestion, isOpen: (id: string) => boolean): { id: string; discard: boolean }[] {
  if (!q.group) return []
  const discard = new Set(q.group.unsaved)
  return q.group.tabIds.filter(isOpen).map((id) => ({ id, discard: discard.has(id) }))
}
