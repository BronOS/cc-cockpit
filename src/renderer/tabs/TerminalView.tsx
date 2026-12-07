import { useEffect, useRef, useState } from 'react'
import type { TabInfo, TabStatus } from '../../shared/ipc'
import type { TerminalButtonCatalog, TerminalButtonIcon } from '../../shared/terminal-buttons'
import { uploadUi } from '../notices/upload-model'
import { isHiddenPage, isOwnView, isWebShell, viewAccessHint } from '../shell-kind'
import { ExitedBanner } from './ExitedBanner'
import { dropPasteHold, dropRefusedNotice, terminalDropMode, type PaneEntry } from './terminal-drop'
import type { SessionRegistry } from './terminal-session'
import { buttonsAt, buttonsBottom, terminalButtonsFor, TERMINAL_BUTTONS_TOP, TERMINAL_BUTTONS_TOP_BELOW_TYPED, type TerminalButtonView } from './terminal-buttons'

/**
 * One tab's terminal. Every tab stays mounted and an inactive one is only hidden (display:none),
 * so its xterm and scrollback survive switching tabs; unmounting would throw the buffer away.
 *
 * `shown`: laid out now (the selected tab, or a visible pane of its split group). `focused`: it has
 * this view's keys (the selected tab, unless D3 took the keys off); only one terminal ever does.
 */
export function TerminalView(props: {
  tab: TabInfo
  shown: boolean
  focused: boolean
  sessions: SessionRegistry
  onRestart: () => void
  onClose: () => void
  /** Restart and Close on the exited banner (default): not for a read-only guest. */
  canWrite?: boolean
  /**
   * Selects this pane, as a press on it does (SplitArea's onPanePress): a file drop on the terminal
   * counts as a click there (design-upload.md §4.1).
   */
  onSelect?: () => void
  /** The tab's Claude status (SessionDetail), read at a desktop drop (terminal-drop.ts `dropPasteHold`). */
  status?: TabStatus
  /**
   * Takes drops when its kind does (default): uploads from this device in the web shell, the dropped paths
   * pasted on the desktop page; false for a Terminal panel terminal (neither).
   */
  uploads?: boolean
  /**
   * The window's plugin terminal buttons (terminal-buttons.ts), drawn over a Claude tab's terminal: the owner's desktop
   * page only (TabsPane passes null elsewhere), never on a Terminal panel terminal (not passed).
   */
  buttons?: TerminalButtonCatalog | null
  /** A terminal button's click: TabsPane sends `terminalButtons.click`, which main checks again. */
  onButton?: (tabId: string, key: string) => void
}): React.JSX.Element {
  const { tab, shown, focused, sessions } = props
  const uploads = props.uploads !== false
  const host = useRef<HTMLDivElement>(null)
  // Read at the drop, so the attach below does not run again on every render's new callback.
  const select = useRef(props.onSelect)
  useEffect(() => {
    select.current = props.onSelect
  }, [props.onSelect])
  // The tab as of the last render, read at a drop (its status may change while the drag is held).
  const live = useRef({ exited: props.tab.exit !== undefined, status: props.status })
  useEffect(() => {
    live.current = { exited: props.tab.exit !== undefined, status: props.status }
  }, [props.tab.exit, props.status])
  const kind = tab.kind

  useEffect(() => {
    const el = host.current
    if (!el) return
    const session = sessions.get(tab.id)
    // Uploads from this device (design-upload.md §4.1): a Claude or shell tab of the web shell, not a
    // read guest's view (a UI hint: main refuses by the view's role); command and page tabs take nothing.
    // Never on a Terminal panel terminal in v1 (`uploads` false, design-terminal-panel.md §13.17).
    // On the desktop page the same tabs paste a drop's paths instead (terminal-drop.ts `pastesDroppedPaths`),
    // only where the preload has `pathForFile` (the web shell's bridge never does); not on a Terminal panel
    // terminal either, as uploads.
    const pathForFile = window.cockpit.pathForFile
    const mode = terminalDropMode({
      kind,
      panel: !uploads,
      webShell: isWebShell(),
      access: viewAccessHint(),
      hiddenPage: isHiddenPage(),
      hasPathForFile: pathForFile !== undefined
    })
    const onSelect = (): void => select.current?.()
    let entry: PaneEntry | undefined
    if (mode === 'upload') entry = { tabId: tab.id, select: onSelect }
    else if (mode === 'paths' && pathForFile) {
      entry = {
        tabId: tab.id,
        select: onSelect,
        paths: {
          pathOf: (file) => pathForFile(file),
          pasteHold: () => dropPasteHold({ kind, ...live.current }),
          refused: (reason) => uploadUi.putNotice(dropRefusedNotice(reason))
        }
      }
    }
    session.attach(el, entry)
    // Its own pane only: by the time this runs the terminal may be attached elsewhere already (a tab
    // moved between the main area and the Terminal panel), and that attach must stay.
    return () => session.detach(el)
  }, [sessions, tab.id, kind, uploads])

  useEffect(() => {
    if (focused) sessions.get(tab.id).focus()
  }, [focused, sessions, tab.id])

  // The plugin terminal buttons: shown while the pointer is over this pane's terminal and no press (one that started
  // anywhere but on a button) is held (a selection drag must not have them pop up under it), hidden again when it leaves.
  const buttons = terminalButtonsFor(kind, props.buttons ?? null)
  const hasButtons = buttons.length > 0
  const [hover, setHover] = useState(false)
  const [held, setHeld] = useState(false)
  useEffect(() => {
    if (!hasButtons) return
    // On the window, capture: a selection drag begun in a neighbouring split pane (or anywhere) that then crosses this
    // one must not have the buttons pop up under it, and xterm takes the press on its own elements first. A press on a
    // button itself never counts (it would hide the button under the pointer, and the click would never land).
    const press = (e: PointerEvent): void => {
      if (!(e.target instanceof Element && e.target.closest('.terminal-buttons'))) setHeld(true)
    }
    window.addEventListener('pointerdown', press, true)
    return () => window.removeEventListener('pointerdown', press, true)
  }, [hasButtons])
  useEffect(() => {
    if (!held) return
    // On the window: the press may be released anywhere (a drag that left the pane), or never seen (the window lost
    // focus mid-drag).
    const release = (): void => setHeld(false)
    window.addEventListener('pointerup', release, true)
    window.addEventListener('pointercancel', release, true)
    window.addEventListener('blur', release)
    return () => {
      window.removeEventListener('pointerup', release, true)
      window.removeEventListener('pointercancel', release, true)
      window.removeEventListener('blur', release)
    }
  }, [held])

  // Which device typed last, when it was another view (design-web.md §5.2 "Input from any view"):
  // keys from two places interleave, and this says where the last ones came from. Never shown for
  // this view's own typing, so with web access off (one view) it never shows. `device` is a
  // browser's own text: plain text in React, never markup.
  const typedBy = tab.typedBy && !isOwnView(tab.typedBy.viewId) ? tab.typedBy.device : undefined

  const shownButtons = hover && !held

  return (
    <div
      className="terminal-view"
      hidden={!shown}
      role="tabpanel"
      onPointerEnter={hasButtons ? () => setHover(true) : undefined}
      // Also on a move: the buttons may arrive (a plugin started) while the pointer already rests over the pane.
      onPointerMove={hasButtons ? () => setHover(true) : undefined}
      onPointerLeave={hasButtons ? () => setHover(false) : undefined}
    >
      <div className="terminal-host" ref={host} />
      {(['bottom-right', 'top-right'] as const).map((corner) => {
        const here = buttonsAt(buttons, corner)
        if (here.length === 0) return null
        const place =
          corner === 'bottom-right'
            ? { bottom: buttonsBottom() }
            : { top: `${typedBy !== undefined ? TERMINAL_BUTTONS_TOP_BELOW_TYPED : TERMINAL_BUTTONS_TOP}px` }
        return (
          <div key={corner} className="terminal-buttons" data-corner={corner} data-shown={shownButtons ? '' : undefined} style={place}>
            {here.map((b: TerminalButtonView) => (
              <button
                key={b.key}
                type="button"
                className="terminal-button"
                title={b.tooltip}
                aria-label={b.name}
                data-key={b.key}
                // The terminal keeps the keyboard: no focus moves to the button, and xterm never sees the press (the
                // button is outside its element; stopped anyway, so nothing above reads it as a press on the terminal).
                onMouseDown={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                }}
                onClick={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  props.onButton?.(tab.id, b.key)
                }}
              >
                <TerminalButtonGlyph icon={b.icon} />
              </button>
            ))}
          </div>
        )
      })}
      {typedBy !== undefined && (
        <div className="terminal-typed" role="status">
          Typed last on {typedBy}
        </div>
      )}
      {tab.exit && (
        <ExitedBanner
          exit={tab.exit}
          notStarted={tab.notStarted === true}
          onRestart={props.onRestart}
          onClose={props.onClose}
          actions={props.canWrite !== false}
        />
      )}
    </div>
  )
}

/**
 * A terminal button's icon: one of the shell's own drawings, picked by a NAME main checked (TERMINAL_BUTTON_ICONS), never
 * anything a plugin drew.
 */
function TerminalButtonGlyph({ icon }: { icon: TerminalButtonIcon }): React.JSX.Element {
  const common = {
    width: 15,
    height: 15,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
    focusable: false
  }
  if (icon === 'annotate') {
    return (
      <svg {...common}>
        <path d="M3 12.5V10l7.2-7.2a1.4 1.4 0 0 1 2 2L5 12H3z" />
        <path d="M9 4l2 2" />
        <path d="M8.5 13.5h5" />
      </svg>
    )
  }
  if (icon === 'chat') {
    return (
      <svg {...common}>
        <path d="M3 4.5A1.5 1.5 0 0 1 4.5 3h7A1.5 1.5 0 0 1 13 4.5v5a1.5 1.5 0 0 1-1.5 1.5H7.5L5 13.2V11h-.5A1.5 1.5 0 0 1 3 9.5z" />
      </svg>
    )
  }
  return (
    <svg {...common}>
      <circle cx="8" cy="8" r="3" fill="currentColor" />
    </svg>
  )
}
