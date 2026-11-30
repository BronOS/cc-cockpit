// The terminal entry of uploads (design-upload.md §4.1, §4.3): files dropped on, or pasted into, a
// Claude or shell tab of the web shell become an upload whose folder core's chooser asks for, and the
// uploaded paths are pasted into that tab when it is done.
//
//   - Drop: a drag whose `dataTransfer.types` holds `Files` highlights the pane; the drop counts as a
//     click on that pane (it selects it) and `preventDefault` keeps the browser from opening the file.
//     Dropped folders are told by their entry during the event, skipped and named in the result.
//   - Paste: an upload only when the clipboard holds files and no `text/plain` (named by `pastedName`). A copy
//     from Excel, Word or a browser's Copy image carries text beside the image, and there the text is what
//     the person meant (Task 1: an image alone gives one file and no text/plain; image plus text gives one
//     file with text/plain). Seen on the terminal's container in the capture phase, registered after the
//     session's own-act listener (terminal-session.ts), so the paste still counts as the person's act
//     there (`stopPropagation` stops the event's way down to xterm's textarea, not the other listeners of
//     this element), and xterm's own paste never sees it.
//   - Plugin command tabs, page tabs and a read guest's view take nothing (`takesUploads`): their drops
//     fall to the shell's window-level cancel (`cancelUnhandledFileDrops`, §3.6), their pastes to xterm.
//
// The desktop page has no uploads (nothing to copy: the file is already on this machine). There a drop on
// a Claude or shell tab pastes the dropped files' and folders' paths into it, as Terminal.app does
// (`pastesDroppedPaths`, the entry's `paths`): each path from the preload's `pathForFile` (Electron's
// `webUtils.getPathForFile`; a page has no other way to it), escaped and refused by the upload paste's own
// rule (shared/uploads.ts `pasteText`, design-upload.md §4.3), then handed to that tab's xterm `paste`,
// so it is the person's own input exactly as Cmd+V would be: bracketed when the program asked for it, through
// `tabs.input` (the tab becomes typed), never an Enter. Its status gate is uploads' Paste path rule, not the
// automatic paste's `waiting` (the drop is the person's act now, nothing comes back later): never while Claude
// asks for a permission (`dropPasteHold`, read at the drop). Only the browser's own drop (`isTrusted`), and only
// when the pane is what lies under the drop point. The drop counts as a click on the pane, as an upload's
// does. Its file pastes stay xterm's. Command, page and Terminal panel tabs and server mode's hidden page take nothing; a drop the
// desktop page takes nowhere does nothing (Electron does not navigate on a drop, and main's `will-navigate`
// block, create-window.ts, stands behind it), so the desktop installs no window-level cancel.
//
// Module-level seams, as upload-request.ts's for panel frames: the upload controller (web/main.tsx, one
// per page, outside React) registers the sink (`onTerminalUpload`), and TabsPane (inside React, remounted
// on a reconnect) registers what only it knows: whether this view is keys-off and the terminal the paste
// goes into, with its paste mode (`registerTerminalPane`). Unregistered, nothing uploads and every paste is held.
//
// DOM-light: the container is an EventTarget plus `classList`, the events are read by their fields, so
// unit tests run it in plain Node.

import { isFilesDrag, splitTransfer, type UploadTransferLike } from '../../sdk/panel-core'
import type { TabKind } from '../../shared/types'
import type { TabStatus } from '../../shared/ipc'
import {
  claudePasteHold,
  pastedName,
  pasteText,
  UPLOAD_PASTE_ENDED_TEXT,
  UPLOAD_PASTE_PERMISSION_TEXT,
  UPLOAD_PASTE_UNSAFE_TEXT
} from '../../shared/uploads'
import type { ViewAccess } from '../../shared/views'
import type { UploadNotice } from '../notices/upload-model'
import type { UploadFile } from '../web/upload-controller'
import { folderNamesForNotice } from '../web/upload-request'

/** The class that highlights a pane while a `Files` drag is over it. */
export const DROP_TARGET_CLASS = 'terminal-drop-target'

/** Whether a terminal of `kind` takes drops and file pastes in this view (§4.1): a Claude or shell tab of the web shell, not a read guest's. */
export function takesUploads(kind: TabKind, webShell: boolean, access: ViewAccess): boolean {
  return webShell && access !== 'read' && (kind === 'claude' || kind === 'shell')
}

/**
 * Whether a terminal of `kind` pastes dropped paths in this page: a Claude or shell tab of the desktop page
 * (not the web shell, which uploads instead, and never server mode's hidden page, where nobody drops).
 */
export function pastesDroppedPaths(kind: TabKind, webShell: boolean, hiddenPage: boolean): boolean {
  return !webShell && !hiddenPage && (kind === 'claude' || kind === 'shell')
}

/**
 * A desktop drop's paths in drop order, read now (inside the `drop` event: after it the items are gone).
 * Every file item, folders included (a terminal app pastes a folder's path too; `splitTransfer` would keep
 * only its name). Items, not `files`, as `splitTransfer` reads them: a string item has no file. A File with no
 * path (`pathOf` answers '': made by a script, not dropped from the OS) is left out.
 */
export function droppedPaths(transfer: UploadTransferLike, pathOf: (file: unknown) => string): string[] {
  const paths: string[] = []
  const items = transfer.items
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if (!item || item.kind !== 'file') continue
    const file = item.getAsFile()
    if (file === null || file === undefined) continue
    const path = pathOf(file)
    if (typeof path === 'string' && path !== '') paths.push(path)
  }
  return paths
}

/**
 * What a drop on a terminal does in this page, TerminalView's one decision: an upload (the web shell's
 * Claude and shell tabs, not a read view's), the paths pasted (the desktop page's, where the preload has
 * `pathForFile`), or nothing (command and page tabs, a Terminal panel terminal: `panel`, hidden page).
 */
export function terminalDropMode(o: {
  kind: TabKind
  /** A Terminal panel terminal (TerminalView's `uploads` false, design-terminal-panel.md §13.17). */
  panel: boolean
  webShell: boolean
  access: ViewAccess
  hiddenPage: boolean
  /** The preload's `pathForFile` is there (the desktop page only). */
  hasPathForFile: boolean
}): 'upload' | 'paths' | undefined {
  if (o.panel) return undefined
  if (takesUploads(o.kind, o.webShell, o.access)) return 'upload'
  if (o.hasPathForFile && pastesDroppedPaths(o.kind, o.webShell, o.hiddenPage)) return 'paths'
  return undefined
}

/** Said after a permission hold: the drop is not kept for later, the person drops again. */
export const DROP_AGAIN_TEXT = '; drop again once it is answered'

/**
 * Why a desktop drop on this tab is not pasted now, or undefined to paste: uploads' Paste path rule (design-
 * upload.md §4.3, `claudePasteHold` manual), since a drop is likewise the person's own act at that moment.
 * A Claude tab takes it in any status but `needs-permission` (a keystroke could answer the question) and
 * `ended`, and not before it has a status; a shell tab has no status gate; an exited tab takes nothing.
 * Read at the drop, never at the dragover: Claude may ask while the button is held.
 */
export function dropPasteHold(t: { kind: TabKind; exited: boolean; status?: TabStatus }): string | undefined {
  if (t.exited || t.status === 'ended') return UPLOAD_PASTE_ENDED_TEXT
  if (t.kind !== 'claude') return undefined
  const hold = claudePasteHold(t.status, true)
  return hold === UPLOAD_PASTE_PERMISSION_TEXT ? `${hold}${DROP_AGAIN_TEXT}` : hold
}

/** The id of the desktop's refused-drop notice: one at a time, a new refusal replaces it. */
export const DROP_REFUSED_NOTICE_ID = 'terminal-drop-refused'

/** The notice a refused desktop drop shows (`uploadUi`'s layer, which the desktop page draws too): no Paste path, no Copy. */
export function dropRefusedNotice(reason: string): UploadNotice {
  return { kind: 'result', id: DROP_REFUSED_NOTICE_ID, text: `Not pasted: ${reason}`, sticky: true }
}

/** A `File`, or what the shell needs of one (a fake in tests). */
interface FileLike {
  readonly name: string
  readonly size: number
  readonly type: string
  slice(start: number, end: number): Blob
}

/** The fields of a paste's `clipboardData` read here. */
export interface ClipboardLike {
  readonly types: ArrayLike<string>
  readonly files: ArrayLike<FileLike>
}

/**
 * A paste's files when the paste is an upload (files, and no `text/plain` among the types: any paste with
 * text stays a text paste, unchanged), each named `pasted-YYYYMMDD-HHMMSS.<ext>` from `now` and its type
 * (browsers call every clipboard image `image.png`; main numbers repeats). Undefined otherwise.
 */
export function pastedFiles(data: ClipboardLike | null | undefined, now: Date): UploadFile[] | undefined {
  if (!data || data.files.length === 0) return undefined
  for (let i = 0; i < data.types.length; i++) if (data.types[i] === 'text/plain') return undefined
  const out: UploadFile[] = []
  for (let i = 0; i < data.files.length; i++) {
    const file = data.files[i]
    if (!file) continue
    // The bytes are the clipboard's File's; only the name is the shell's.
    out.push({ name: pastedName(file.type, now), size: file.size, slice: (start, end) => file.slice(start, end) })
  }
  return out.length > 0 ? out : undefined
}

/**
 * A drop's files and its folders' names, read now (inside the `drop` event: after it the items are gone).
 * A folder name lands in core's notice: it passes the file name rules or is left out, as a panel's does.
 */
export function droppedFiles(transfer: UploadTransferLike): { files: UploadFile[]; folders: string[] } {
  const split = splitTransfer(transfer)
  const files = split.files.filter((f): f is File => typeof f === 'object' && f !== null && typeof (f as Partial<FileLike>).slice === 'function')
  const folders = folderNamesForNotice(split.folders)
  return { files, folders }
}

// ---------------------------------------------------------------------------------------------------
// The seams.

/** What the upload controller takes from the terminal entry (UploadController.startForTab). */
export type TerminalUploadHandler = (tabId: string, files: readonly UploadFile[], opts: { folders?: readonly string[] }) => void

let handler: TerminalUploadHandler | undefined

/** The upload controller's entry (one per page); returns the unregister. None: drops and pastes do nothing here. */
export function onTerminalUpload(fn: TerminalUploadHandler): () => void {
  handler = fn
  return () => {
    if (handler === fn) handler = undefined
  }
}

/** What TabsPane knows and the controller needs at the paste (design §4.3). */
export interface TerminalPane {
  /** This view is keys-off (state/tabs-store.ts): no command, and no paste, acts on a pane. */
  keysOff(): boolean
  /**
   * The tab's terminal here, about to take the paste main writes (TerminalSession.pasteMode: the person's
   * act, and whether it is in bracketed-paste mode); undefined when there is none, or keys-off.
   */
  pasteMode(tabId: string): { bracketed: boolean } | undefined
}

let pane: TerminalPane | undefined

/**
 * TabsPane's pane over its live tab state (`read`, its state ref, read at each call) and the sessions'
 * paste mode. Only the view's selected tab while its keys are on: the paths must not go into a terminal not
 * shown (keys-off read again here, right before the call). Main checks the view's selection once more, in
 * the step that writes the text.
 */
export function terminalPaneOf(
  read: () => { readonly activeId: string | null; readonly keysOff: boolean },
  pasteMode: (tabId: string) => { bracketed: boolean } | undefined
): TerminalPane {
  return {
    keysOff: () => read().keysOff,
    pasteMode: (tabId) => {
      const s = read()
      return s.activeId === tabId && !s.keysOff ? pasteMode(tabId) : undefined
    }
  }
}

/** TabsPane's mount; returns the unregister (a remount registers its own). */
export function registerTerminalPane(p: TerminalPane): () => void {
  pane = p
  return () => {
    if (pane === p) pane = undefined
  }
}

/**
 * The controller's keys-off check, before either paste call (§4.3: the person's own view guarding its
 * own terminal, not a boundary). Keys-off is view-wide: while it holds, no pane of this view has the
 * keys. No pane mounted counts as keys-off: there is nothing to paste into.
 */
export function terminalKeysOff(): boolean {
  return pane === undefined || pane.keysOff()
}

/** The controller's paste mode, through the mounted pane, which reads keys-off again (`terminalPaneOf`). */
export function terminalPasteMode(tabId: string): { bracketed: boolean } | undefined {
  return pane?.pasteMode(tabId)
}

// ---------------------------------------------------------------------------------------------------
// The container's listeners.

/** The container as this reads it: an element, by its listeners and class list. */
export interface DropContainer extends EventTarget {
  readonly classList: { add(name: string): void; remove(name: string): void }
  contains?(other: unknown): boolean
}

/**
 * The desktop's path drop as the view sets it up: the preload's `pathForFile` and where a refusal is said.
 * The session adds the paste into its own terminal and the hit test (`TerminalEntry.paths`).
 */
export interface PathDrop {
  pathOf(file: unknown): string
  /** The tab's hold at the drop (`dropPasteHold` over its live status), undefined to paste. */
  pasteHold(): string | undefined
  refused(reason: string): void
}

/** What the session adds: its xterm's `paste`, and the element under a point (`document.elementFromPoint`). */
export interface PathDropIn extends PathDrop {
  paste(text: string): void
  hit(x: number, y: number): unknown
}

/**
 * A terminal that takes drops: its tab, and the click a drop counts as (select the pane, take as a press).
 * With `paths` (the desktop page) a drop pastes the paths through `paste` (xterm's own, on that terminal)
 * and a paste is left to xterm; without it a drop or a file paste is an upload.
 */
export interface TerminalEntry {
  tabId: string
  select(): void
  paths?: PathDropIn
}

/** What TerminalView hands the session (`TerminalSession.attach`), which adds the paste. */
export interface PaneEntry {
  tabId: string
  select(): void
  paths?: PathDrop
}

/**
 * Whether a drop is the browser's own (`isTrusted`), not a script's `dispatchEvent`. The desktop's path drop
 * takes only those: a synthetic drop carrying an OS-backed File held from an earlier drop would otherwise
 * type its path as the person's input (external review). Not covered, accepted: core's own top-frame code
 * holding such a File can ask `pathForFile` at any time; no plugin code runs in the top frame (plugin pages
 * are sandboxed frames with no bridge), so that would be core itself. Swapped only by unit tests (Node's
 * events are never trusted).
 */
let trustedDrop = (e: Event): boolean => e.isTrusted === true

/** Unit tests: stand in for the browser's input (`undefined` puts `isTrusted` back). */
export function setDropTrustForTest(fn: ((e: Event) => boolean) | undefined): void {
  trustedDrop = fn ?? ((e: Event): boolean => e.isTrusted === true)
}

type DragLike = Event & {
  dataTransfer?: (UploadTransferLike & { types?: ArrayLike<string>; dropEffect?: string }) | null
  relatedTarget?: unknown
  clientX?: number
  clientY?: number
}
type PasteLike = Event & { clipboardData?: ClipboardLike | null }

/**
 * Adds the drop and file-paste listeners to a terminal's container (capture: before xterm's own on its
 * elements); returns their removal. The session calls it after its own-act listener (the order is the
 * point, see the header). Each listener checks for the controller's sink at the event: with none (the
 * page not wired yet) a drop is still cancelled, so the browser never opens the file over the shell.
 */
export function attachTerminalEntry(container: DropContainer, entry: TerminalEntry, now: () => Date = () => new Date()): () => void {
  const highlight = (on: boolean): void => {
    if (on) container.classList.add(DROP_TARGET_CLASS)
    else container.classList.remove(DROP_TARGET_CLASS)
  }
  const onDragOver = (event: Event): void => {
    const e = event as DragLike
    if (!isFilesDrag(e.dataTransfer?.types)) return
    // Cancelled `dragover` is what lets the drop land here (and nothing else takes it).
    e.preventDefault()
    e.stopPropagation()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    highlight(true)
  }
  const onDragLeave = (event: Event): void => {
    const e = event as DragLike
    // Moving onto a child of the pane (xterm's rows) leaves the container too: only leaving it counts.
    const into = e.relatedTarget
    if (into !== null && into !== undefined && typeof container.contains === 'function' && container.contains(into)) return
    highlight(false)
  }
  const onDrop = (event: Event): void => {
    const e = event as DragLike
    highlight(false)
    if (!e.dataTransfer || !isFilesDrag(e.dataTransfer.types)) return
    e.preventDefault()
    e.stopPropagation()
    const paths = entry.paths
    if (paths) {
      if (!trustedDrop(e)) return
      // Chromium delivers `drop` to the drag's last target, and that pane may since have been replaced (another
      // tab selected in its place, still mounted and hidden) or covered (an overlay opened) while the button was
      // held (external review): the paths would go into a terminal the person no longer sees. So the element
      // under the drop point, now, must be this pane or inside it; a hidden pane is never hit, a covered one's
      // cover is. Otherwise nothing, not even the click on the pane (the cancel above still stands).
      const under = paths.hit(e.clientX ?? Number.NaN, e.clientY ?? Number.NaN)
      if (under === null || under === undefined || typeof container.contains !== 'function' || !container.contains(under)) return
      const dropped = droppedPaths(e.dataTransfer, paths.pathOf)
      if (dropped.length === 0) return
      entry.select()
      // The status at the drop (`dropPasteHold`): during a permission question nothing goes in.
      const hold = paths.pasteHold()
      if (hold !== undefined) {
        paths.refused(hold)
        return
      }
      // The upload paste's rule (design-upload.md §4.3): a control, bidi or invisible character or a lone
      // surrogate anywhere in a path and nothing is pasted (an `ESC [201~` in a folder name would end the
      // bracketed paste early and a later CR would submit the line). Nothing to offer instead: no Copy.
      const text = pasteText(dropped)
      if (text === null) paths.refused(UPLOAD_PASTE_UNSAFE_TEXT)
      else paths.paste(text)
      return
    }
    const { files, folders } = droppedFiles(e.dataTransfer)
    if (!handler || (files.length === 0 && folders.length === 0)) return
    entry.select()
    handler(entry.tabId, files, folders.length > 0 ? { folders } : {})
  }
  const onPaste = (event: Event): void => {
    const e = event as PasteLike
    const files = pastedFiles(e.clipboardData, now())
    if (!files || !handler) return
    e.preventDefault()
    e.stopPropagation()
    handler(entry.tabId, files, {})
  }
  const onDragEnd = (): void => highlight(false)
  // Removed through one signal, not six `removeEventListener(..., true)` calls: on CI's Node 26.8.1 the
  // matching removals left these capture listeners on the unit tests' container (a Node `EventTarget`), so a
  // detached terminal still took pastes (v0.26.0's first release run; Node 26.13.1 passed). An abort removes
  // every listener it registered with no matching of type, listener and capture, in Chromium as in Node.
  const listening = new AbortController()
  const opts = { capture: true, signal: listening.signal }
  container.addEventListener('dragenter', onDragOver, opts)
  container.addEventListener('dragover', onDragOver, opts)
  container.addEventListener('dragleave', onDragLeave, opts)
  container.addEventListener('drop', onDrop, opts)
  container.addEventListener('dragend', onDragEnd, opts)
  // The desktop's file paste stays xterm's (no uploads there).
  if (!entry.paths) container.addEventListener('paste', onPaste, opts)
  return () => {
    highlight(false)
    listening.abort()
  }
}

/**
 * The web shell's default for a `Files` drag nobody took (§3.6): in a plain browser a file dropped where
 * no handler takes it opens in the tab, which replaces the shell and kills its running uploads. Bubble
 * phase on the window, so a terminal's own handling comes first (a drag it cancelled is left alone).
 * Every other `Files` drag, whatever its target: the SDK's rule (`cancelsFilesDrag`) spares a file input,
 * a text field and a contenteditable, which suits a panel page with its own file input, but the shell
 * has no file input, and a file dropped on one of its text fields (settings, the palette, xterm's
 * helper textarea in a tab that takes no uploads) would open in the tab too. Returns the removal.
 */
export function cancelUnhandledFileDrops(target: EventTarget): () => void {
  const cancel = (event: Event): void => {
    const e = event as DragLike
    if (e.defaultPrevented || !isFilesDrag(e.dataTransfer?.types)) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'none'
  }
  target.addEventListener('dragover', cancel)
  target.addEventListener('drop', cancel)
  return () => {
    target.removeEventListener('dragover', cancel)
    target.removeEventListener('drop', cancel)
  }
}
