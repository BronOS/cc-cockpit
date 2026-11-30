// A real Stop's reply, handed to the plugins the person switched on for it (design.md §3 "Plugin tab toggles").
//
// The hook handler calls this synchronously for a Stop main did not block (and for a blocked one that the room stop
// turned back into a plain Stop), after the registry applied it. Nothing here may throw onto the hook path (the
// handler catches, as for the room stop) and nothing waits: the reply goes to the window's host as one event per
// switch. What is read: main's own mirror of the tab's switches (SessionRegistry entry, written only from
// TabManager.setPluginToggle) and `last_assistant_message` of the payload the hook already brought; capped at
// MAX_REPLY_BYTES so a host message stays far below its 1 MiB cap. A Stop payload over 1 MiB reaches main as null
// (the CLI's stdin cap), so such a reply delivers nothing. Never wired in server mode: the sound would play on the
// server.
import { errorText } from '../../shared/error-text'
import { replyOfStop, type TabToggleOn } from '../../shared/tab-toggles'
import { warnLog } from '../warn-log'
import type { HookReplies } from './hook-handler'

export interface ReplySinkDeps {
  /** The tab's session entry as main holds it (SessionRegistry.get): its project, session id and switches. */
  entry(tabId: string): { projectId: string; status: string; sessionId?: string; toggles?: readonly TabToggleOn[] } | undefined
  /** HostManager.deliverReply: sends only when the toggle is live in the project's host and declares `replies`. */
  deliver(projectId: string, tabId: string, key: string, reply: { sessionId?: string; text: string; truncated: boolean }): boolean
  log?: (message: string) => void
}

export function createReplySink(deps: ReplySinkDeps): HookReplies {
  const log = deps.log ?? warnLog
  return (tabId, payload) => {
    const entry = deps.entry(tabId)
    // Only switches turned on under a manifest that declared `replies`: one turned on for a marker alone never carries
    // text, even after an update starts declaring it (the person switches it again).
    const on = (entry?.toggles ?? []).filter((t) => t.replies)
    if (entry === undefined || on.length === 0) return
    // A live session's only. The registry answers "applied" for any tab it has, but the reducer ignores a late Stop of
    // a process that already exited (the entry stays ended): its text is not a reply of this tab now.
    if (entry.status === 'ended') return
    const reply = replyOfStop(payload)
    if (reply === undefined) return
    for (const t of on) {
      try {
        deps.deliver(entry.projectId, tabId, t.key, { ...(entry.sessionId !== undefined ? { sessionId: entry.sessionId } : {}), ...reply })
      } catch (err) {
        log(`reply of tab ${tabId} to ${t.key} failed: ${errorText(err)}`)
      }
    }
  }
}
