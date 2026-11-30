// Tab status as a pure reducer: `(entry, event) -> entry` (plan: Technical Details > Tab status
// and session registry; design §3). No Electron, no I/O, no clock: the registry feeds it hook
// events in the order main received them and PTY exits.
//
// Ordering. Hook events carry no timestamp or sequence number. They arrive in Claude's order only
// because every hook in hooks.json is synchronous (hooks-file.ts: Claude waits for `ccc`, which
// exits after its write is in the kernel). So the caller must apply this reducer synchronously at
// dispatch, before any `await`, and nothing here sorts or compares times. If `async` is ever
// switched on for a hook, this file needs a reliable ordering first.
//
// Deliberately absent: any "ignore tool events while needs-permission / waiting" rule.
// `PreToolUse` fires BEFORE the permission check, so after an approval the next event is the
// tool's `PostToolUse` (file tools only, per the matcher) or the next tool's `PreToolUse`; if
// those were ignored the tab would stay in needs-permission for the rest of the turn. A rule like
// that would only paper over a reordering that synchronous hooks already rule out.
//
// Leaving needs-permission at the approval itself. Claude has no hook for a dialog being answered
// (claude 2.1.314 lists PermissionRequest, which fires when the dialog opens, and
// PermissionDenied, for an auto-mode refusal; nothing on approval), and PostToolUse fires when the
// tool ENDS. So after the user approves a 10-minute `npm test`, no hook arrives for 10 minutes and
// the strip would keep sorting the tab first as blocked on the user. Registering PostToolUse for
// every tool (a review suggestion) would not help that case and would cost ~90 ms per tool call.
// The one signal main has is the keystroke that answers the dialog, typed in the tab's terminal:
// the `answer` event (isAnswerKey). Both states are non-sendable, so a wrong guess can never make
// the gate type anything; the next Notification(permission_prompt) puts the tab back.
//
// Dialog tools (AskUserQuestion, ExitPlanMode: shared/hooks.ts DIALOG_TOOLS). Their call is a
// dialog the user answers, so their PreToolUse enters needs-permission right away (the incident:
// the strip showed "working · AskUserQuestion" while Claude sat blocked on a question, and a
// plugin's send would have been typed into it had the status been waiting). No Notification
// arrives for them, so the PreToolUse is the only signal. They leave it on their own PostToolUse
// (registered for them: the tool ends the moment the dialog is answered) or on any later hook,
// like a permission prompt, but NOT on an answer key: a question dialog with several questions
// takes one Enter per question plus a submit screen, and a multi-select toggles with Enter, so
// the first key proves nothing. The known gap: a PreToolUse/PostToolUse of a BACKGROUND subagent
// while the dialog is up moves the tab to working (no ignore rule, as above). Working is not
// sendable either, so this costs display accuracy, never a keystroke.
import { SESSION_ID } from '../tabs/claude-argv'
import { isPlainObject } from '../../shared/guards'
import { isDialogTool, type HookEvent } from '../../shared/hooks'
import { cleanHarnessMarkup } from './harness-markup'
import { unwrapPastes } from './paste-wrappers'
import type { TabStatus } from '../../shared/ipc'
import type { TabKind } from '../../shared/types'
import type { TabFlag } from '../../shared/tab-flag'
import type { TabToggleOn } from '../../shared/tab-toggles'

export type { TabStatus }

/**
 * Who handed a text to the send gate. `plugin`: a plugin's `ctx.sessions.send` (host-api), which
 * the person's takeover of the tab (SessionEntry.typed) refuses and whose queued texts it drops.
 * `core`: main's own senders acting for the person (Discuss with Claude, the e2e test hook): the
 * person started them, so typing in the tab neither refuses nor drops them.
 * `room`: the fixed room pointer (rooms/room-delivery.ts, design-rooms.md §2), never a message's
 * text. It is pasted at once or not at all (send-gate.ts sendNow) and never waits in the queue:
 * the room's own queue holds the messages, so a pointer that could not go in now is simply not sent.
 */
export type SendOrigin = 'plugin' | 'core' | 'room'

/** Text queued for a tab until the send gate may deliver it (send-gate.ts). */
export interface QueuedText {
  id: string
  text: string
  origin: SendOrigin
  /**
   * The write guest whose Discuss sent it (03e A). Its access is read again when the gate is about to paste it
   * (SessionRegistry `guestMayDeliver`): kicked, made read-only or the tab unshared meanwhile, it is dropped.
   */
  guestId?: string
}

export interface SessionEntry {
  tabId: string
  projectId: string
  /** Only Claude tabs have a registry entry (a shell tab has no status to track). */
  kind: TabKind
  cwd: string
  sessionId?: string
  status: TabStatus
  tool?: string
  lastPrompt?: string
  /**
   * The last few prompts (lastPrompt's history, oldest first, at most MAX_RECENT_PROMPTS), only for
   * the session gist (session-gist.ts). Never sent anywhere as is: detailOf and the other views list
   * their fields one by one.
   */
  recentPrompts?: string[]
  /** The topic Claude put in the terminal title (terminal-title.ts), the tab's name when set. */
  title?: string
  /** The name the person gave the tab (shared/session-name.ts); wins over `title`. */
  name?: string
  /** The one-line summary of the session gist setting (session-gist.ts); set by main only. */
  gist?: string
  /** Free-form notes (plugins add them in later tasks); capped at MAX_NOTES x MAX_NOTE_CHARS. */
  notes: string[]
  steps?: { done: number; total: number }
  /** Files changed this tab, in the order first reported, as reported (never resolved). */
  files: string[]
  queue: QueuedText[]
  /**
   * A paste was written and its UserPromptSubmit has not arrived yet: nothing more may be typed
   * (send-gate.ts). The reducer never touches it; the gate step after each event does.
   */
  delivering: boolean
  /**
   * SessionStart just made the tab `waiting`: nothing may be typed until the registry's settle
   * timer clears it (send-gate.ts SESSION_START_SETTLE_MS), since the hook can run a moment before
   * Claude's input box takes a paste. Like `delivering`, the reducer never touches it; the gate does.
   */
  settling?: boolean
  /** Set by a PTY exit; an ended entry with an exit code is final (see reduce). */
  exitCode?: number
  /**
   * The person typed or pasted into the tab's terminal (SessionInfo.typed, Autopilot v2 "Core
   * change" 2): set by SessionRegistry.userInput on the first chunk terminal-reports.ts calls the
   * person's, never cleared while the tab exists (a restart keeps it), never persisted. The reducer
   * never touches it.
   */
  typed: boolean
  /**
   * The person's flag on the tab (shared/tab-flag.ts), mirrored from the tab manager, which owns it
   * and is its only writer (TabManager.setFlag, from the shell's IPC): SessionInfo.flag. The
   * reducer never touches it.
   */
  flag?: TabFlag
  /**
   * The plugin switches the person turned on in the tab (shared/tab-toggles.ts), each with its `replies` bit,
   * mirrored from the tab manager, their owner and only writer (TabManager.setPluginToggle): host-api hands each
   * plugin its own as SessionInfo.toggles. The reducer never touches them.
   */
  toggles?: TabToggleOn[]
  /**
   * The session's cost (USD) and context fill (0-100) from its status line (`ccc statusline`,
   * shared/rate-limits.ts checked them): SessionInfo.costUsd / contextPercent. Set by
   * SessionRegistry.setUsage only; cleared when the process ends (exited below), so a dead tab never
   * shows the numbers of its last run.
   */
  costUsd?: number
  contextPercent?: number
  /**
   * The draft bit (design-rooms.md §2 "The mark"): the person's input reached the tab since its last
   * UserPromptSubmit, so its input box may hold a half-typed prompt. Set by SessionRegistry.userInput
   * (the path that sets `typed`), except for a key a permission prompt or dialog takes while one is
   * up (isDialogKey); cleared by the reducer on UserPromptSubmit. While set, a marked member gets no
   * room pointer pasted by the gate (the paste would be glued to the draft and submitted with it),
   * and the badge's click delivers only on the person's "Deliver anyway". Never persisted.
   */
  draft?: boolean
  /**
   * The tab's room membership as SessionInfo.room shows it, and how many room messages wait for it
   * (SessionInfo.held, present only when some do). Mirrored by the room delivery (SessionRegistry
   * setRoom), which reads the room registry, the authority; the reducer never touches them.
   */
  room?: SessionRoom
  held?: number
  /**
   * The ack id of the blocked Stop (ReducerEvent `blocked`) the tab is in, until the next event: set by that Stop,
   * dropped by any later hook or the exit. SessionRegistry.unblockStop turns the blocked Stop into a plain one only
   * while it is still the tab's last event (`ccc` closed without acking: it never printed the block, so Claude
   * stopped). Never persisted, never in SessionInfo.
   */
  blockedStop?: string
  /**
   * Claude Code said it has sat at its input prompt (an `idle_prompt` Notification, about 60 s in) while the tab
   * still shows `working`. The status does not move (notificationStatus: idle_prompt never makes a working tab
   * `waiting`, the one state the app types into), so this flag records it and nothing else: only keep awake reads it
   * (main/power/keep-awake.ts), which stops counting the tab. The case: a turn the person interrupts with Esc fires no
   * Stop, so the tab would show `working` until its next prompt and hold the computer awake all night. Set by the
   * reducer only; dropped by any later hook but a Notification, by the answer key, and whenever the status leaves
   * `working` (reduce). Never persisted, never in SessionInfo, SessionDetail or a summary (each lists its fields).
   */
  idleAtPrompt?: true
}

/** SessionInfo.room: the room's title, the member's name and its coordinator flag. */
export interface SessionRoom {
  title: string
  name: string
  coordinator: boolean
}

/** Caps for text a hook (or a plugin) hands us: a token only proves WHICH tab sent it. */
export const MAX_PROMPT_CHARS = 2048
/** How many prompts `recentPrompts` keeps (what a gist is written from). */
export const MAX_RECENT_PROMPTS = 5
export const MAX_TOOL_CHARS = 100
export const MAX_FILES = 500
export const MAX_NOTES = 20
export const MAX_NOTE_CHARS = 500
/** Largest `total` (and `done`) of `ccc session steps`: a progress counter, not a data channel. */
export const MAX_STEPS = 1_000_000
/** Not in the plan: 500 files of up to 1 MiB each (the request line cap) would still be 500 MiB. */
export const MAX_PATH_CHARS = 4096

export type ReducerEvent =
  /**
   * `blocked` (Stop only): main answered this Stop with the room pointer as a `decision: block`
   * (rooms/room-stop.ts), with this ack id. Claude Code then continues the turn, so the Stop is not
   * a Stop: the tab stays `working` and the gate delivers nothing (send-gate.ts afterEvent).
   */
  | { type: 'hook'; event: HookEvent; payload: unknown; blocked?: string }
  | { type: 'exit'; code: number }
  /** The user pressed a key that answers a permission dialog (isAnswerKey). */
  | { type: 'answer' }

/**
 * Whether one renderer input chunk is a key that answers Claude's permission dialog: Enter
 * (confirms the highlighted option) or a lone digit 1-9 (picks an option). xterm sends a typed key
 * as its own chunk, so the whole chunk must be that key: arrow keys (`ESC [ A`), focus reports
 * (`ESC [ I`, sent just by switching to the tab) and mouse reports only move or look, and a paste
 * is not an answer. Esc is left out on purpose: it denies and drops Claude back to its prompt, and
 * `working` would then hide a tab that is waiting for the user, which `needs-permission` at least
 * flags until the next turn. An Enter on "No" has the same gap; accepted.
 */
export function isAnswerKey(data: string): boolean {
  return data === '\r' || /^[1-9]$/.test(data)
}

/** The arrow keys, in xterm's normal (CSI) and application (SS3) cursor modes: they move a dialog's highlight. */
const ARROW_KEYS: ReadonlySet<string> = new Set(['\x1b[A', '\x1b[B', '\x1b[C', '\x1b[D', '\x1bOA', '\x1bOB', '\x1bOC', '\x1bOD'])

/**
 * Whether one renderer input chunk, typed while the tab shows a permission prompt or a dialog tool (`needs-permission`),
 * is a key that dialog takes and that leaves nothing in the input box: an answer key (isAnswerKey) or an arrow key
 * moving the highlight. Such a chunk does not set the draft bit (SessionRegistry.userInput): the incident was a person
 * who approved a tool with Enter, and the bit then held every room pointer, the badge's too, with an empty box until
 * they typed and sent a prompt. Every other key still sets it, Esc included (it denies and gives the box back, which
 * may still hold what was typed while Claude worked), and so does text typed into a dialog's free-text option: the
 * rule may only ever miss a draft that cannot exist, never one that may.
 */
export function isDialogKey(data: string): boolean {
  return isAnswerKey(data) || ARROW_KEYS.has(data)
}

/** A fresh entry for a tab whose process was just started. */
export function newEntry(init: {
  tabId: string
  projectId: string
  kind: TabKind
  cwd: string
  sessionId?: string
  name?: string
  /** A restart carries the old entry's flag (SessionRegistry.tabStarted); a new tab starts at false. */
  typed?: boolean
  /** The tab's flag as the tab manager holds it (a restored or restarted tab is born with it). */
  flag?: TabFlag
  /** The tab's plugin switches as the tab manager holds them (a restored or restarted tab is born with them). */
  toggles?: readonly TabToggleOn[]
}): SessionEntry {
  const entry: SessionEntry = {
    tabId: init.tabId,
    projectId: init.projectId,
    kind: init.kind,
    cwd: init.cwd,
    status: 'starting',
    notes: [],
    files: [],
    queue: [],
    delivering: false,
    typed: init.typed ?? false
  }
  if (init.sessionId !== undefined) entry.sessionId = init.sessionId
  if (init.name !== undefined) entry.name = init.name
  if (init.flag !== undefined) entry.flag = { ...init.flag }
  if (init.toggles !== undefined && init.toggles.length > 0) entry.toggles = init.toggles.map((t) => ({ ...t }))
  return entry
}

export function reduce(entry: SessionEntry, event: ReducerEvent): SessionEntry {
  // SessionEntry.idleAtPrompt: any sign that the turn went on (a hook other than a Notification, the key that
  // answered a prompt) drops it, and so does any status but `working`, where it means nothing.
  const goesOn = event.type === 'answer' || (event.type === 'hook' && event.event !== 'Notification')
  const next = reduceStatus(goesOn && entry.idleAtPrompt ? withoutIdleAtPrompt(entry) : entry, event)
  return next.idleAtPrompt && next.status !== 'working' ? withoutIdleAtPrompt(next) : next
}

function withoutIdleAtPrompt(entry: SessionEntry): SessionEntry {
  const next = { ...entry }
  delete next.idleAtPrompt
  return next
}

function reduceStatus(entry: SessionEntry, event: ReducerEvent): SessionEntry {
  if (event.type === 'exit') return exited(entry, event.code)
  // Only out of needs-permission: from any other status the key was ordinary typing (a prompt's
  // Enter is followed by UserPromptSubmit anyway), and an ended entry stays ended. Not out of a
  // dialog tool's needs-permission either: one key may not finish that dialog (header).
  if (event.type === 'answer') {
    return entry.status === 'needs-permission' && !isDialogTool(entry.tool)
      ? { ...entry, status: 'working' }
      : entry
  }
  // An entry that ended with an exit code belongs to a dead process: nothing a late hook says
  // revives it (a restart makes a new entry). One that ended through SessionEnd alone may still
  // continue: `/clear` fires SessionEnd and then SessionStart in the same process.
  if (entry.status === 'ended') {
    if (entry.exitCode !== undefined || event.event !== 'SessionStart') return entry
  }
  // Any hook after a blocked Stop ends it: the turn went on (or stopped again), so the block can no longer be undone.
  if (entry.blockedStop !== undefined) {
    entry = { ...entry }
    delete entry.blockedStop
  }
  const payload = isPlainObject(event.payload) ? event.payload : {}

  switch (event.event) {
    case 'SessionStart': {
      // Auto-compaction fires SessionStart with `source: "compact"` in the middle of a turn (the
      // hook has no matcher, so every source reaches us). The turn goes on, so a working tab
      // stays working with its tool: `idle` would show it as quiet until the next PreToolUse or
      // Stop, possibly a long model turn later. Verified in claude 2.1.314 (no live session):
      // the source enum is startup|resume|clear|compact|fork, and the compact call passes no
      // session id, so the payload carries the live session's own id and
      // TabManager.sessionStarted sees a repeat (no resume-id change). Only `working` is kept:
      // when a manual `/compact` fires it relative to the prompt is not established, so other
      // statuses go to the non-sendable `idle` as before.
      //
      // A `compact` while `waiting` also keeps `waiting`. The incident (guest-invite team run,
      // 2026-11-19): three tabs sat at their prompt after a finished turn and compacted outside a
      // turn (nobody typed; the trigger is unknown). The session was at its prompt before and
      // after, but the reducer made them `idle`, and no `idle_prompt` Notification came for 30+
      // minutes, so queued texts and room messages never arrived until the person typed. The
      // settle window still opens (send-gate.ts: SessionStart that left the tab waiting). Every
      // other source/status pair (starting, idle, needs-permission, ended) stays as above.
      //
      // startup, resume and clear leave Claude at its input prompt: `waiting`, the sendable state
      // (the gate still holds text through a short settle window, send-gate.ts). Checked in claude
      // 2.1.318 with logging hooks in a real terminal: the trust-folder dialog and the project
      // MCP-server approval (.mcp.json) both come BEFORE SessionStart (it fires only once they are
      // answered), and `--resume <id>` goes straight to the prompt. The incident: SessionStart used
      // to set the non-sendable `idle`, on the old belief that the trust dialog could still be up,
      // and a session with no turn yet never left it (no idle_prompt Notification came in 100+ s),
      // so a send to a fresh or resumed tab sat queued until the person typed a prompt. Any other
      // source (compact outside a turn, fork, a future or missing one) stays `idle`: where it lands
      // relative to the prompt is not established.
      const compactKeep = payload.source === 'compact' && (entry.status === 'working' || entry.status === 'waiting')
      const atPrompt = payload.source === 'startup' || payload.source === 'resume' || payload.source === 'clear'
      const next: SessionEntry = compactKeep
        ? { ...entry }
        : { ...entry, status: atPrompt ? 'waiting' : 'idle', tool: undefined }
      const id = payload.session_id
      // Same check as claude-argv: a bad id stored here would make the tab impossible to restart.
      if (typeof id === 'string' && SESSION_ID.test(id)) next.sessionId = id
      return next
    }
    case 'UserPromptSubmit': {
      const next: SessionEntry = { ...entry, status: 'working', tool: undefined }
      // The input box was just submitted, so whatever the person had typed in it is gone with it.
      delete next.draft
      const prompt = payload.prompt
      if (typeof prompt !== 'string') return next
      // Harness markup first, then pastes, then the cap: a long paste or block would lose its
      // closing tag to the cut, and the opener would then stay. A turn made only of harness
      // blocks (a background task's notification, a system reminder) is not the person's prompt,
      // so the previous one stays (harness-markup.ts). The order means a harness block the person
      // PASTED is cut too; that is the rarer case.
      const cleaned = cleanHarnessMarkup(prompt)
      if (cleaned === undefined) return next
      const text = cap(unwrapPastes(cleaned), MAX_PROMPT_CHARS)
      next.lastPrompt = text
      next.recentPrompts = [...(entry.recentPrompts ?? []), text].slice(-MAX_RECENT_PROMPTS)
      return next
    }
    case 'PreToolUse': {
      const tool = payload.tool_name
      // A dialog tool blocks on the user from this very event (header): never `working`, and
      // never anything sendable.
      const next: SessionEntry = { ...entry, status: isDialogTool(tool) ? 'needs-permission' : 'working' }
      if (typeof tool === 'string' && tool !== '') next.tool = cap(tool, MAX_TOOL_CHARS)
      return next
    }
    case 'PostToolUse': {
      const next: SessionEntry = { ...entry, status: 'working' }
      // The dialog was answered and Claude goes on thinking: "working · AskUserQuestion" would
      // read as the question still being up. Other tools keep their name until the next one, as
      // before (a file tool's PostToolUse is the only other one registered).
      if (isDialogTool(payload.tool_name) && entry.tool === payload.tool_name) next.tool = undefined
      const file = changedFile(payload)
      if (file !== undefined && !entry.files.includes(file) && entry.files.length < MAX_FILES) {
        next.files = [...entry.files, file]
      }
      return next
    }
    case 'Notification': {
      const status = notificationStatus(payload, entry.status)
      if (status !== undefined) return { ...entry, status }
      // Claude sits at its prompt while the tab shows working (an interrupted turn): recorded, status unchanged
      // (SessionEntry.idleAtPrompt). A changed entry, so onChange subscribers (keep awake) hear it.
      if (payload.notification_type === 'idle_prompt' && entry.status === 'working' && entry.idleAtPrompt !== true) {
        return { ...entry, idleAtPrompt: true }
      }
      return entry
    }
    case 'Stop':
      // A Stop main answered with the room pointer (design-rooms.md §2 "The Stop pointer") is not a
      // Stop: Claude Code continues the turn with the block's reason, so the tab is still working.
      // `waiting` here would let the gate (or a plugin's send) type into a turn in progress. It stays
      // `working` even when `ccc`'s ack never comes (room-stop.ts says why): only a later hook moves it, or
      // SessionRegistry.unblockStop when `ccc` closed the connection without acking (it never printed).
      if (event.blocked !== undefined) return { ...entry, status: 'working', tool: undefined, blockedStop: event.blocked }
      return { ...entry, status: 'waiting', tool: undefined }
    case 'SessionEnd':
      return { ...entry, status: 'ended', tool: undefined }
    default:
      // Not a HookEvent (the socket handler refuses those first); a future Claude event must
      // not move a tab by guesswork.
      return entry
  }
}

function exited(entry: SessionEntry, code: number): SessionEntry {
  if (entry.status === 'ended' && entry.exitCode !== undefined) return entry
  return {
    ...entry,
    status: 'ended',
    tool: undefined,
    exitCode: code,
    costUsd: undefined,
    contextPercent: undefined,
    blockedStop: undefined
  }
}

/**
 * Which status a Notification asks for, or undefined to leave it alone.
 *
 * Verified against claude 2.1.312 (the hook input schema embedded in the binary; no network and
 * no live session): the Notification input is `{ hook_event_name, message, title?,
 * notification_type }`, `notification_type` a string. Values seen in that binary: `permission_prompt`
 * and `idle_prompt` (the two we act on), `worker_permission_prompt`, `agent_needs_input`,
 * `elicitation_*`, `auth_*`, `computer_use_*`, `agent_completed`, `plugin_notification`,
 * `push_notification`. Only a field that is absent falls back to matching "permission" in
 * `message`; a present but unknown kind leaves the status unchanged, so a new kind can never make
 * a tab look permission-blocked (or, worse, sendable) by accident.
 */
function notificationStatus(payload: Record<string, unknown>, from: TabStatus): TabStatus | undefined {
  const kind = payload.notification_type
  if (typeof kind === 'string') {
    if (kind === 'permission_prompt') return 'needs-permission'
    // idle_prompt only promotes a quiet tab: it must never move needs-permission (or working)
    // to waiting, the one state in which the app types into the session. An interrupted prompt
    // recovers through the next Stop/UserPromptSubmit instead.
    if (kind === 'idle_prompt') {
      return from === 'starting' || from === 'idle' || from === 'waiting' ? 'waiting' : undefined
    }
    return undefined
  }
  const message = payload.message
  if (kind === undefined && typeof message === 'string' && /permission/i.test(message)) {
    return 'needs-permission'
  }
  return undefined
}

/**
 * The file a PostToolUse changed: `tool_input.file_path`, or `tool_input.notebook_path` for
 * NotebookEdit (its input has no `file_path`). Non-string, empty and absurdly long values are
 * ignored, not coerced. The path is kept exactly as reported: it is only displayed, and anything
 * that later runs a command on it passes it after `--` (a path may start with `-`).
 */
function changedFile(payload: Record<string, unknown>): string | undefined {
  const input = payload.tool_input
  if (!isPlainObject(input)) return undefined
  const path = payload.tool_name === 'NotebookEdit' ? input.notebook_path : input.file_path
  if (typeof path !== 'string' || path === '' || path.length > MAX_PATH_CHARS) return undefined
  return path
}

/**
 * Append a note (`ccc session note`). Text is trimmed and cut to MAX_NOTE_CHARS; blank text is
 * refused (throws). At MAX_NOTES the OLDEST note goes, so the list always ends with the newest
 * (the CLI's contract: "notes capped at 20, newest last").
 */
export function withNote(entry: SessionEntry, text: string): SessionEntry {
  const note = cap(text.trim(), MAX_NOTE_CHARS)
  if (note === '') throw new Error('note is empty')
  return { ...entry, notes: [...entry.notes, note].slice(-MAX_NOTES) }
}

/** Set the progress counter (`ccc session steps 3/5`); throws unless 0 <= done <= total, total >= 1. */
export function withSteps(entry: SessionEntry, done: unknown, total: unknown): SessionEntry {
  if (
    !Number.isSafeInteger(done) ||
    !Number.isSafeInteger(total) ||
    (done as number) < 0 ||
    (total as number) < 1 ||
    (done as number) > (total as number) ||
    (total as number) > MAX_STEPS
  ) {
    throw new Error(`steps must be done/total with 0 <= done <= total <= ${MAX_STEPS}`)
  }
  return { ...entry, steps: { done: done as number, total: total as number } }
}

/** Cut to `max` UTF-16 units without leaving half of a surrogate pair at the end. */
export function cap(text: string, max: number): string {
  if (text.length <= max) return text
  const last = text.charCodeAt(max - 1)
  const end = last >= 0xd800 && last <= 0xdbff ? max - 1 : max
  return text.slice(0, end)
}
