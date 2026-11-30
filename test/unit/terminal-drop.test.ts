// The terminal entry of uploads (src/renderer/tabs/terminal-drop.ts, design-upload.md §4.1, §4.3, §3.6):
// which terminals take uploads (a Claude or shell tab of the web shell, never a read guest's view or a
// command or page tab), the paste rule (files and no text/plain: an image alone uploads, text plus image
// stays text; Task 1's clipboard results), a drop's folders skipped and named, the container's listeners
// (highlight, the drop as a click on the pane, the paste stopped before xterm), the shell's default
// cancel of a `Files` drop nobody took, and the keys-off and paste seams the upload controller reads at
// the paste. Plain Node: the container is an EventTarget, the events carry their fields by hand.
// The desktop page's drop (no uploads there): a Claude or shell tab pastes the dropped paths, escaped and
// refused by the upload paste's rule, through that terminal's own xterm `paste`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  attachTerminalEntry,
  cancelUnhandledFileDrops,
  DROP_TARGET_CLASS,
  droppedFiles,
  droppedPaths,
  dropPasteHold,
  DROP_AGAIN_TEXT,
  DROP_REFUSED_NOTICE_ID,
  dropRefusedNotice,
  onTerminalUpload,
  pastedFiles,
  registerTerminalPane,
  terminalPaneOf,
  terminalPasteMode,
  takesUploads,
  terminalDropMode,
  terminalKeysOff,
  pastesDroppedPaths,
  setDropTrustForTest,
  type ClipboardLike,
  type DropContainer
} from '../../src/renderer/tabs/terminal-drop'
import { KEYS_OFF_HELD, UploadController, type UploadControllerDeps, type UploadFile } from '../../src/renderer/web/upload-controller'
import { UploadUi } from '../../src/renderer/notices/upload-model'
import {
  pastedName,
  UPLOAD_PASTE_ENDED_TEXT,
  UPLOAD_PASTE_NOT_WAITING_TEXT,
  UPLOAD_PASTE_PERMISSION_TEXT,
  UPLOAD_PASTE_UNSAFE_TEXT
} from '../../src/shared/uploads'
import { Terminal } from '@xterm/xterm'

const NOW = new Date(2026, 10, 22, 9, 5, 7)

/** A clipboard or dropped File as the shell reads it (name, size, type, slice). */
function fakeFile(name: string, type = 'image/png', size = 3) {
  return { name, size, type, slice: vi.fn((start: number, end: number) => new Blob([`${name}:${start}-${end}`])) }
}

const clipboard = (types: string[], files: ReturnType<typeof fakeFile>[]): ClipboardLike => ({ types, files })

/** A drop's item: a file, or a folder (its entry says so; its own File rejects every read). */
const fileItem = (file: ReturnType<typeof fakeFile>) => ({ kind: 'file', getAsFile: () => file, webkitGetAsEntry: () => ({ isDirectory: false, name: file.name }) })
const folderItem = (name: string) => ({ kind: 'file', getAsFile: () => fakeFile(name, ''), webkitGetAsEntry: () => ({ isDirectory: true, name }) })
const stringItem = { kind: 'string', getAsFile: () => null }

function container(): DropContainer & { classes: Set<string>; inside: Set<unknown> } {
  const classes = new Set<string>()
  const inside = new Set<unknown>()
  const el = Object.assign(new EventTarget(), {
    classes,
    inside,
    classList: { add: (n: string) => void classes.add(n), remove: (n: string) => void classes.delete(n) },
    // As a DOM node's: itself and what is inside it.
    contains: (other: unknown) => other === el || inside.has(other)
  })
  return el
}

/** A DOM-like event with its own fields (dataTransfer, clipboardData, relatedTarget). */
function event(type: string, fields: Record<string, unknown> = {}): Event & { stopped: boolean } {
  const e = new Event(type, { cancelable: true }) as Event & { stopped: boolean }
  e.stopped = false
  const stop = e.stopPropagation.bind(e)
  e.stopPropagation = () => {
    e.stopped = true
    stop()
  }
  return Object.assign(e, fields)
}

const filesDrag = (items: unknown[] = []) => ({ types: ['Files'], items, dropEffect: 'none' })

let offs: Array<() => void> = []
afterEach(() => {
  for (const off of offs) off()
  offs = []
})

describe('takesUploads (design §4.1)', () => {
  it('a Claude or shell tab of the web shell, for the owner and a write guest only', () => {
    for (const kind of ['claude', 'shell'] as const) {
      expect(takesUploads(kind, true, 'owner')).toBe(true)
      expect(takesUploads(kind, true, 'write')).toBe(true)
      expect(takesUploads(kind, true, 'read')).toBe(false)
      expect(takesUploads(kind, false, 'owner')).toBe(false)
    }
    // Plugin command tabs and page tabs take nothing.
    expect(takesUploads('command', true, 'owner')).toBe(false)
    expect(takesUploads('page', true, 'owner')).toBe(false)
  })
})

describe('pastedFiles: a paste is an upload only with files and no text/plain (design §4.1, Task 1)', () => {
  it('an image alone uploads, named from the device clock and its type; the bytes stay the clipboard File', () => {
    const image = fakeFile('image.png')
    const files = pastedFiles(clipboard(['Files'], [image]), NOW)
    expect(files?.map((f) => [f.name, f.size])).toEqual([[pastedName('image/png', NOW), 3]])
    expect(files?.[0]?.name).toMatch(/^pasted-20261122-090507\.png$/)
    files?.[0]?.slice(0, 2)
    expect(image.slice).toHaveBeenCalledWith(0, 2)
  })

  it('text plus an image stays a text paste (Excel, Word, a browser Copy image); text alone too; no clipboard is nothing', () => {
    expect(pastedFiles(clipboard(['text/plain', 'text/html', 'Files'], [fakeFile('image.png')]), NOW)).toBeUndefined()
    expect(pastedFiles(clipboard(['Files', 'text/plain'], [fakeFile('image.png')]), NOW)).toBeUndefined()
    expect(pastedFiles(clipboard(['text/plain'], []), NOW)).toBeUndefined()
    expect(pastedFiles(null, NOW)).toBeUndefined()
  })
})

describe('droppedFiles: folders skipped and named (design §5.3)', () => {
  it('keeps the files, names the folders, skips string items and a folder name a notice may not show', () => {
    const a = fakeFile('a.txt', 'text/plain')
    const { files, folders } = droppedFiles({ items: [folderItem('photos'), fileItem(a), stringItem, folderItem('bad‮name')] })
    expect(files).toEqual([a])
    expect(folders).toEqual(['photos'])
  })
})

describe('attachTerminalEntry: the container (design §4.1)', () => {
  function attached() {
    const el = container()
    const select = vi.fn()
    const started: Array<[string, readonly UploadFile[], unknown]> = []
    offs.push(onTerminalUpload((tabId, files, opts) => void started.push([tabId, files, opts])))
    const off = attachTerminalEntry(el, { tabId: 'tab-1', select }, () => NOW)
    offs.push(off)
    return { el, select, started, off }
  }

  it('a Files drag highlights the pane until it leaves it (not for a move onto a child) or drops', () => {
    const { el } = attached()
    const over = event('dragover', { dataTransfer: filesDrag() })
    el.dispatchEvent(over)
    expect(over.defaultPrevented).toBe(true)
    expect((over as unknown as { dataTransfer: { dropEffect: string } }).dataTransfer.dropEffect).toBe('copy')
    expect(el.classes.has(DROP_TARGET_CLASS)).toBe(true)
    const child = {}
    el.inside.add(child)
    el.dispatchEvent(event('dragleave', { relatedTarget: child }))
    expect(el.classes.has(DROP_TARGET_CLASS)).toBe(true)
    el.dispatchEvent(event('dragleave', { relatedTarget: null }))
    expect(el.classes.has(DROP_TARGET_CLASS)).toBe(false)
  })

  it('a drag of text (no Files) is left to xterm and the page', () => {
    const { el } = attached()
    const over = event('dragover', { dataTransfer: { types: ['text/plain'], items: [] } })
    el.dispatchEvent(over)
    expect(over.defaultPrevented).toBe(false)
    expect(el.classes.size).toBe(0)
  })

  it('a drop selects the pane (as a click) and starts an upload for the tab, its folders named', () => {
    const { el, select, started } = attached()
    el.dispatchEvent(event('dragover', { dataTransfer: filesDrag() }))
    const a = fakeFile('a.png')
    const drop = event('drop', { dataTransfer: filesDrag([fileItem(a), folderItem('photos')]) })
    el.dispatchEvent(drop)
    expect(drop.defaultPrevented).toBe(true)
    expect(drop.stopped).toBe(true)
    expect(select).toHaveBeenCalledTimes(1)
    expect(started).toEqual([['tab-1', [a], { folders: ['photos'] }]])
    expect(el.classes.size).toBe(0)
  })

  it('a drop with no controller registered is still cancelled (the browser never opens the file), and selects nothing', () => {
    const { el, select, started } = attached()
    for (const off of offs.splice(0, 1)) off() // the upload sink
    const drop = event('drop', { dataTransfer: filesDrag([fileItem(fakeFile('a.png'))]) })
    el.dispatchEvent(drop)
    expect(drop.defaultPrevented).toBe(true)
    expect(select).not.toHaveBeenCalled()
    expect(started).toEqual([])
  })

  it('a file-only paste becomes an upload and never reaches xterm; a paste with text is left alone', () => {
    const { el, started } = attached()
    const image = event('paste', { clipboardData: clipboard(['Files'], [fakeFile('image.png')]) })
    el.dispatchEvent(image)
    expect(image.defaultPrevented).toBe(true)
    expect(image.stopped).toBe(true)
    expect(started).toHaveLength(1)
    expect(started[0]?.[0]).toBe('tab-1')
    expect(started[0]?.[1].map((f) => f.name)).toEqual([pastedName('image/png', NOW)])
    expect(started[0]?.[2]).toEqual({})
    const mixed = event('paste', { clipboardData: clipboard(['text/plain', 'Files'], [fakeFile('image.png')]) })
    el.dispatchEvent(mixed)
    expect(mixed.defaultPrevented).toBe(false)
    expect(mixed.stopped).toBe(false)
    expect(started).toHaveLength(1)
  })

  it("the own-act listener registered before it still hears a file paste; a later one on the element too (stopPropagation, not stopImmediatePropagation)", () => {
    const el = container()
    const order: string[] = []
    el.addEventListener('paste', () => order.push('own act'), true)
    offs.push(onTerminalUpload(() => void order.push('upload')))
    offs.push(attachTerminalEntry(el, { tabId: 't', select: () => undefined }, () => NOW))
    el.dispatchEvent(event('paste', { clipboardData: clipboard(['Files'], [fakeFile('image.png')]) }))
    expect(order).toEqual(['own act', 'upload'])
  })

  it('its removal takes every listener off (a remount attaches again)', () => {
    const { el, off, started, select } = attached()
    off()
    el.dispatchEvent(event('drop', { dataTransfer: filesDrag([fileItem(fakeFile('a.png'))]) }))
    el.dispatchEvent(event('paste', { clipboardData: clipboard(['Files'], [fakeFile('image.png')]) }))
    el.dispatchEvent(event('dragover', { dataTransfer: filesDrag() }))
    expect(started).toEqual([])
    expect(select).not.toHaveBeenCalled()
    expect(el.classes.size).toBe(0)
  })
})

describe('cancelUnhandledFileDrops: a Files drop nobody took does nothing (design §3.6)', () => {
  it('cancels a Files dragover and drop no handler took, and leaves a handled one and other drags alone', () => {
    const win = new EventTarget()
    offs.push(cancelUnhandledFileDrops(win))
    for (const type of ['dragover', 'drop']) {
      const e = event(type, { dataTransfer: filesDrag() })
      win.dispatchEvent(e)
      expect(e.defaultPrevented, type).toBe(true)
      expect((e as unknown as { dataTransfer: { dropEffect: string } }).dataTransfer.dropEffect).toBe('none')
    }
    const text = event('dragover', { dataTransfer: { types: ['text/plain'] } })
    win.dispatchEvent(text)
    expect(text.defaultPrevented).toBe(false)
    // A text field of the shell is no exception (unlike the SDK's rule in a panel page): a file dropped
    // on it would open in the tab too.
    // (The SDK's rule would see `closest('input, textarea, ...')` match here and leave it.)
    const input = Object.assign(new EventTarget(), { closest: () => ({}) })
    offs.push(cancelUnhandledFileDrops(input))
    const field = event('drop', { dataTransfer: filesDrag() })
    input.dispatchEvent(field)
    expect(field.defaultPrevented).toBe(true)
    // A target that took it first (a terminal's drop, a Files row) keeps its dropEffect.
    const handled = new EventTarget()
    handled.addEventListener('dragover', (e) => {
      e.preventDefault()
      ;(e as unknown as { dataTransfer: { dropEffect: string } }).dataTransfer.dropEffect = 'copy'
    })
    offs.push(cancelUnhandledFileDrops(handled))
    const taken = event('dragover', { dataTransfer: filesDrag() })
    handled.dispatchEvent(taken)
    expect((taken as unknown as { dataTransfer: { dropEffect: string } }).dataTransfer.dropEffect).toBe('copy')
  })
})

describe('the paste seams: keys-off and the terminal (design §4.3)', () => {
  it('no pane mounted counts as keys-off and gives no terminal to paste into', () => {
    expect(terminalKeysOff()).toBe(true)
    expect(terminalPasteMode('t')).toBeUndefined()
  })

  it("reads the mounted pane's keys-off at each call, and again right before the paste", () => {
    let off = false
    const asked: string[] = []
    const unregister = registerTerminalPane(terminalPaneOf(() => ({ activeId: 't', keysOff: off }), (tabId) => (asked.push(tabId), { bracketed: true })))
    offs.push(unregister)
    expect(terminalKeysOff()).toBe(false)
    expect(terminalPasteMode('t')).toEqual({ bracketed: true })
    off = true
    expect(terminalKeysOff()).toBe(true)
    expect(terminalPasteMode('t')).toBeUndefined()
    expect(asked).toEqual(['t'])
    // A stale unregister (an unmount after a remount registered anew) leaves the newer pane.
    const newer = registerTerminalPane({ keysOff: () => false, pasteMode: () => ({ bracketed: false }) })
    offs.push(newer)
    unregister()
    expect(terminalKeysOff()).toBe(false)
  })

  it("TabsPane's pane (terminalPaneOf): only the view's selected tab, never while keys are off, state read at each call", () => {
    const state = { activeId: 't1' as string | null, keysOff: false }
    const asked: string[] = []
    const p = terminalPaneOf(() => state, (tabId) => (asked.push(tabId), { bracketed: false }))
    expect(p.pasteMode('t1')).toEqual({ bracketed: false })
    // The person picked another tab or pane during the upload: nothing goes into a terminal not shown.
    state.activeId = 't2'
    expect(p.pasteMode('t1')).toBeUndefined()
    state.activeId = null
    expect(p.pasteMode('t1')).toBeUndefined()
    state.activeId = 't1'
    state.keysOff = true
    expect(p.keysOff()).toBe(true)
    expect(p.pasteMode('t1')).toBeUndefined()
    state.keysOff = false
    expect(p.keysOff()).toBe(false)
    // The sessions' own answer (no terminal for the tab here) passes through.
    expect(terminalPaneOf(() => state, () => undefined).pasteMode('t1')).toBeUndefined()
    expect(asked).toEqual(['t1'])
  })

  it('wired into the controller: keys-off holds the paste before uploads.paste is asked; keys on asks main with the mode', async () => {
    let off = true
    offs.push(registerTerminalPane(terminalPaneOf(() => ({ activeId: 't', keysOff: off }), () => ({ bracketed: true }))))
    const calls: string[] = []
    const payloads: unknown[] = []
    const invoke = (async (channel: string, payload?: unknown) => {
      calls.push(channel)
      if (channel === 'uploads.begin') return { uploadId: 'u1', refused: [], clashes: [], tokens: [{ index: 0, token: 'k', name: 'a.png' }] }
      if (channel === 'uploads.paste') {
        payloads.push(payload)
        return { text: '/p/a.png ' }
      }
      return undefined
    }) as UploadControllerDeps['invoke']
    const run: NonNullable<UploadControllerDeps['run']> = async (_files, tokens) => tokens.map((t) => ({ index: t.index, name: t.name, outcome: 'done' as const }))
    const upload = async (): Promise<UploadUi> => {
      const ui = new UploadUi()
      const c = new UploadController({ invoke, ui, projectId: 'p', run, keysOff: terminalKeysOff, pasteMode: terminalPasteMode })
      const done = c.startForTab('t', [{ name: 'a.png', size: 1, slice: () => new Blob([]) }])
      await new Promise((r) => setTimeout(r, 0))
      ui.get().choosers[0]!.onAnswer('')
      await done
      return ui
    }
    const held = await upload()
    expect(calls).not.toContain('uploads.paste')
    expect(held.get().notices.at(-1)).toMatchObject({ held: { reason: KEYS_OFF_HELD } })
    off = false
    calls.length = 0
    await upload()
    expect(calls).toEqual(['uploads.begin', 'uploads.paste'])
    expect(payloads).toEqual([{ uploadId: 'u1', bracketed: true }])
  })
})

// ---------------------------------------------------------------------------------------------------
// The desktop page: a drop pastes the paths (nothing is uploaded or copied).

describe('which terminals take a drop, and how (TerminalView: terminalDropMode)', () => {
  const mode = (o: Partial<Parameters<typeof terminalDropMode>[0]> = {}) =>
    terminalDropMode({ kind: 'claude', panel: false, webShell: false, access: 'owner', hiddenPage: false, hasPathForFile: true, ...o })

  it("the desktop page's Claude and shell tabs paste paths; the web shell's upload, as before", () => {
    for (const kind of ['claude', 'shell'] as const) {
      expect(pastesDroppedPaths(kind, false, false)).toBe(true)
      expect(mode({ kind })).toBe('paths')
      expect(mode({ kind, webShell: true })).toBe('upload')
      expect(mode({ kind, webShell: true, access: 'write' })).toBe('upload')
      // The web shell never pastes local paths, even if a bridge grew a pathForFile.
      expect(pastesDroppedPaths(kind, true, false)).toBe(false)
      expect(mode({ kind, webShell: true, access: 'read' })).toBeUndefined()
    }
  })

  it('command tabs, page tabs, Terminal panel terminals and the hidden page take nothing; no pathForFile, nothing', () => {
    expect(mode({ kind: 'command' })).toBeUndefined()
    expect(mode({ kind: 'page' })).toBeUndefined()
    expect(mode({ kind: 'shell', panel: true })).toBeUndefined()
    expect(mode({ kind: 'shell', panel: true, webShell: true })).toBeUndefined()
    expect(mode({ hiddenPage: true })).toBeUndefined()
    expect(pastesDroppedPaths('claude', false, true)).toBe(false)
    expect(mode({ hasPathForFile: false })).toBeUndefined()
  })
})

describe("dropPasteHold: uploads' Paste path rule (design-upload.md §4.3), the person's own act", () => {
  it('a Claude tab takes it in any status but needs-permission and ended (and none yet); a shell tab always; an exited tab never', () => {
    for (const status of ['waiting', 'idle', 'working', 'starting'] as const) expect(dropPasteHold({ kind: 'claude', exited: false, status }), status).toBeUndefined()
    expect(dropPasteHold({ kind: 'claude', exited: false, status: 'needs-permission' })).toBe(`${UPLOAD_PASTE_PERMISSION_TEXT}${DROP_AGAIN_TEXT}`)
    expect(dropPasteHold({ kind: 'claude', exited: false, status: 'ended' })).toBe(UPLOAD_PASTE_ENDED_TEXT)
    // No session entry yet: no status is not "at the prompt" (uploads hold it for Paste path too).
    expect(dropPasteHold({ kind: 'claude', exited: false })).toBe(UPLOAD_PASTE_NOT_WAITING_TEXT)
    expect(dropPasteHold({ kind: 'shell', exited: false })).toBeUndefined()
    expect(dropPasteHold({ kind: 'shell', exited: true })).toBe(UPLOAD_PASTE_ENDED_TEXT)
    expect(dropPasteHold({ kind: 'claude', exited: true, status: 'waiting' })).toBe(UPLOAD_PASTE_ENDED_TEXT)
  })
})

describe('droppedPaths: every file item, folders too; a File with no path left out', () => {
  it('keeps the drop order, takes a folder by its own File, skips string items and empty paths', () => {
    const a = fakeFile('a.png')
    const photos = fakeFile('photos', '')
    const scripted = fakeFile('made.txt', 'text/plain')
    const where = new Map<unknown, string>([
      [a, '/Users/me/Desktop/a.png'],
      [photos, '/Users/me/photos']
    ])
    const pathOf = vi.fn((f: unknown) => where.get(f) ?? '')
    const folder = { kind: 'file', getAsFile: () => photos, webkitGetAsEntry: () => ({ isDirectory: true, name: 'photos' }) }
    expect(droppedPaths({ items: [fileItem(a), stringItem, folder, fileItem(scripted)] }, pathOf)).toEqual(['/Users/me/Desktop/a.png', '/Users/me/photos'])
    expect(pathOf).toHaveBeenCalledTimes(3)
  })
})

describe('attachTerminalEntry with paths: the desktop drop', () => {
  // Node's events are never trusted (`isTrusted` is unforgeable), and the desktop takes only trusted drops:
  // these tests stand in for the browser's input, except the one that checks the rule itself.
  beforeEach(() => setDropTrustForTest(() => true))
  afterEach(() => setDropTrustForTest(undefined))

  it("takes only the browser's own drop (isTrusted): a page script's synthetic drop of a retained File pastes nothing", () => {
    setDropTrustForTest(undefined)
    const { el, order, pasted } = desktop({ 'a.png': '/tmp/a.png' })
    const drop = event('drop', { dataTransfer: filesDrag([fileItem(fakeFile('a.png'))]) })
    expect(drop.isTrusted).toBe(false)
    el.dispatchEvent(drop)
    expect(drop.defaultPrevented).toBe(true)
    expect(order).toEqual([])
    expect(pasted).toEqual([])
  })

  function desktop(where: Record<string, string>, hold: () => string | undefined = () => undefined) {
    const el = container()
    const order: string[] = []
    const pasted: string[] = []
    const refused: string[] = []
    const uploads: string[] = []
    // What is under the drop point (document.elementFromPoint): one of xterm's rows in this pane by default.
    const row = {}
    el.inside.add(row)
    const under: { at: unknown } = { at: row }
    const hits: Array<[number, number]> = []
    // The upload sink is registered to prove a desktop drop never reaches it (the desktop page never registers one).
    offs.push(onTerminalUpload((tabId) => void uploads.push(tabId)))
    const off = attachTerminalEntry(el, {
      tabId: 'tab-1',
      select: () => void order.push('select'),
      paths: {
        hit: (x, y) => {
          hits.push([x, y])
          return under.at
        },
        pathOf: (f) => where[(f as { name: string }).name] ?? '',
        pasteHold: hold,
        paste: (text) => {
          order.push('paste')
          pasted.push(text)
        },
        refused: (reason) => void refused.push(reason)
      }
    })
    offs.push(off)
    return { el, order, pasted, refused, uploads, under, hits }
  }

  it("a Claude tab asking for a permission takes no drop (a keystroke could answer it): nothing pasted, the notice says why, read at the drop", () => {
    let status: string | undefined = 'waiting'
    let asked = 0
    const { el, order, pasted, refused } = desktop({ 'a.png': '/tmp/a.png' }, () => {
      asked++
      return status === 'needs-permission' ? dropPasteHold({ kind: 'claude', exited: false, status: 'needs-permission' }) : undefined
    })
    // The dragover is not the moment: Claude may ask while the button is still held.
    el.dispatchEvent(event('dragover', { dataTransfer: filesDrag() }))
    expect(asked).toBe(0)
    status = 'needs-permission'
    el.dispatchEvent(event('drop', { dataTransfer: filesDrag([fileItem(fakeFile('a.png'))]) }))
    expect(asked).toBe(1)
    expect(pasted).toEqual([])
    expect(refused).toEqual([`${UPLOAD_PASTE_PERMISSION_TEXT}${DROP_AGAIN_TEXT}`])
    // Still a click on the pane.
    expect(order).toEqual(['select'])
    // Answered: the next drop pastes.
    status = 'working'
    el.dispatchEvent(event('drop', { dataTransfer: filesDrag([fileItem(fakeFile('a.png'))]) }))
    expect(pasted).toEqual(['/tmp/a.png '])
  })

  it("checks what is under the drop point at the drop: a pane replaced or covered since the drag entered it takes nothing", () => {
    // Chromium delivers `drop` to the drag's last target, which may since have been hidden (another tab
    // selected in its place) or covered (an overlay opened over it) while the pointer was held.
    const { el, order, pasted, under, hits } = desktop({ 'a.png': '/tmp/a.png' })
    el.dispatchEvent(event('dragover', { dataTransfer: filesDrag() }))
    for (const at of [{}, null]) {
      under.at = at
      const drop = event('drop', { clientX: 40, clientY: 70, dataTransfer: filesDrag([fileItem(fakeFile('a.png'))]) })
      el.dispatchEvent(drop)
      // Still cancelled (nothing opens the file), but no click on the pane and nothing typed.
      expect(drop.defaultPrevented).toBe(true)
    }
    expect(hits).toEqual([
      [40, 70],
      [40, 70]
    ])
    expect(order).toEqual([])
    expect(pasted).toEqual([])
    // The pane itself under the point counts (its padding), as any element inside it.
    under.at = el
    el.dispatchEvent(event('drop', { clientX: 1, clientY: 2, dataTransfer: filesDrag([fileItem(fakeFile('a.png'))]) }))
    expect(pasted).toEqual(['/tmp/a.png '])
  })

  it('pastes the escaped paths, separated by a space with one trailing space, after selecting the pane; nothing uploads', () => {
    const { el, order, pasted, refused, uploads } = desktop({ 'Screenshot at 10.png': '/Users/me/Desktop/Screenshot at 10.png', 'b.pdf': "/tmp/it's (1)/b.pdf" })
    el.dispatchEvent(event('dragover', { dataTransfer: filesDrag() }))
    expect(el.classes.has(DROP_TARGET_CLASS)).toBe(true)
    const drop = event('drop', { dataTransfer: filesDrag([fileItem(fakeFile('Screenshot at 10.png')), fileItem(fakeFile('b.pdf'))]) })
    el.dispatchEvent(drop)
    expect(drop.defaultPrevented).toBe(true)
    expect(drop.stopped).toBe(true)
    expect(order).toEqual(['select', 'paste'])
    expect(pasted).toEqual(["/Users/me/Desktop/Screenshot\\ at\\ 10.png /tmp/it\\'s\\ \\(1\\)/b.pdf "])
    expect(refused).toEqual([])
    expect(uploads).toEqual([])
    expect(el.classes.size).toBe(0)
  })

  it('a folder pastes its path (uploads skip folders)', () => {
    const { el, pasted } = desktop({ photos: '/Users/me/My photos' })
    const folder = { kind: 'file', getAsFile: () => fakeFile('photos', ''), webkitGetAsEntry: () => ({ isDirectory: true, name: 'photos' }) }
    el.dispatchEvent(event('drop', { dataTransfer: filesDrag([folder]) }))
    expect(pasted).toEqual(['/Users/me/My\\ photos '])
  })

  it('non-ASCII is kept as it is (a Cyrillic name, the U+202F of a macOS screenshot name)', () => {
    const { el, pasted } = desktop({ 'a.png': '/Users/me/Снимок экрана 10.00.00 AM.png' })
    el.dispatchEvent(event('drop', { dataTransfer: filesDrag([fileItem(fakeFile('a.png'))]) }))
    expect(pasted).toEqual(['/Users/me/Снимок\\ экрана\\ 10.00.00 AM.png '])
  })

  it('a File with no path (made by a script) is ignored: still cancelled, nothing selected or pasted', () => {
    const { el, order, refused, uploads } = desktop({})
    const drop = event('drop', { dataTransfer: filesDrag([fileItem(fakeFile('made.png'))]) })
    el.dispatchEvent(drop)
    expect(drop.defaultPrevented).toBe(true)
    expect(order).toEqual([])
    expect(refused).toEqual([])
    expect(uploads).toEqual([])
  })

  it('a path with a control, bidi or invisible character or a lone surrogate pastes nothing, not even the safe ones, and says why', () => {
    for (const bad of ['/tmp/x\x1b[201~\r/a.png', '/tmp/‮gnp.exe', '/tmp/a​b.png', '/tmp/\ud800.png', '/tmp/tab\there.png']) {
      const { el, order, pasted, refused } = desktop({ 'ok.png': '/tmp/ok.png', 'bad.png': bad })
      el.dispatchEvent(event('drop', { dataTransfer: filesDrag([fileItem(fakeFile('ok.png')), fileItem(fakeFile('bad.png'))]) }))
      expect(pasted, JSON.stringify(bad)).toEqual([])
      expect(refused).toEqual([UPLOAD_PASTE_UNSAFE_TEXT])
      // Still a click on the pane: the person dropped there.
      expect(order).toEqual(['select'])
      for (const off of offs.splice(0)) off()
    }
  })

  it("the refusal's notice: one at a time, kept until dismissed, no Paste path and no Copy", () => {
    const n = dropRefusedNotice(UPLOAD_PASTE_UNSAFE_TEXT)
    expect(n).toEqual({ kind: 'result', id: DROP_REFUSED_NOTICE_ID, text: `Not pasted: ${UPLOAD_PASTE_UNSAFE_TEXT}`, sticky: true })
    expect('held' in n || 'onPaste' in n).toBe(false)
    const ui = new UploadUi()
    ui.putNotice(n)
    ui.putNotice(dropRefusedNotice(UPLOAD_PASTE_UNSAFE_TEXT))
    expect(ui.get().notices).toHaveLength(1)
  })

  it("a file paste is left to xterm on the desktop (no uploads there)", () => {
    const { el, uploads } = desktop({})
    const paste = event('paste', { clipboardData: clipboard(['Files'], [fakeFile('image.png')]) })
    el.dispatchEvent(paste)
    expect(paste.defaultPrevented).toBe(false)
    expect(paste.stopped).toBe(false)
    expect(uploads).toEqual([])
  })

  it('a drag of text is left alone; the removal takes the drop off', () => {
    const { el, pasted } = desktop({ 'a.png': '/a.png' })
    const text = event('drop', { dataTransfer: { types: ['text/plain'], items: [] } })
    el.dispatchEvent(text)
    expect(text.defaultPrevented).toBe(false)
    for (const off of offs.splice(0)) off()
    el.dispatchEvent(event('drop', { dataTransfer: filesDrag([fileItem(fakeFile('a.png'))]) }))
    expect(pasted).toEqual([])
  })

  it("through xterm's own paste: wrapped in bracketed-paste markers when the program asked for them, plain otherwise, never an Enter", async () => {
    // The real xterm, unopened (no DOM): its `paste` normalises newlines, wraps when the mode is on and
    // hands the text to onData (the terminal's way to `tabs.input`); then it clears its helper textarea,
    // which an unopened terminal lacks, so a stand-in is set.
    const run = async (bracketed: boolean): Promise<string[]> => {
      const term = new Terminal({ allowProposedApi: true })
      ;(term as unknown as { _core: { textarea: { value: string } } })._core.textarea = { value: '' }
      const data: string[] = []
      term.onData((d) => void data.push(d))
      if (bracketed) await new Promise<void>((r) => term.write('\x1b[?2004h', r))
      const el = container()
      offs.push(
        attachTerminalEntry(el, {
          tabId: 't',
          select: () => undefined,
          paths: { hit: () => el, pathOf: () => '/Users/me/a b.png', pasteHold: () => undefined, paste: (text) => term.paste(text), refused: () => undefined }
        })
      )
      el.dispatchEvent(event('drop', { dataTransfer: filesDrag([fileItem(fakeFile('a.png'))]) }))
      term.dispose()
      return data
    }
    expect(await run(true)).toEqual(['\x1b[200~/Users/me/a\\ b.png \x1b[201~'])
    expect(await run(false)).toEqual(['/Users/me/a\\ b.png '])
  })
})
