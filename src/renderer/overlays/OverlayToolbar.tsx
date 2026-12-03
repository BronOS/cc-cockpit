// The overlay's toolbar (design-next §3.2, design.md §4 "Overlay toolbar"): one row of title · the `start` buttons ·
// a spacer · Discuss with Claude · the buttons with no slot · a divider · the `icon` buttons, icon only · a divider · ✕
// (that divider only when the ✕ is on the right), the ✕ before or after the title by the tabs' close-side setting. In
// each group the opener's buttons come before other plugins' type buttons (plugin-title order), except the icons,
// where they end the row next to ✕. More than six buttons fold into a "…" menu (overlay-toolbar.ts decides which). A
// button with `pressed` is a toggle (`aria-pressed`, drawn in the accent while pressed), and adjoining `start` toggles are
// one segmented control (startRuns). Everything is React text from
// main's clean copy (overlay-manager.ts), every control a real button, so Tab reaches each one;
// there are no chords for them, and Esc keeps its meaning (it pops the overlay; with the "…" menu
// open it closes the menu only). A url overlay's native view is hidden while the menu is open
// (OverlayStack UrlBody): it paints above the renderer and would cover the menu.
//
// Also the loader of the overlay's body (§3.4): drawn over the body while main says the overlay is
// loading, with "Still loading…" after 10 s. It takes no pointer events, so a click or a key still
// reaches what is under it (a terminal that has printed nothing yet), and the ✕ above always works.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { OverlayButtonInfo, OverlayInfo } from '../../shared/ipc'
import { registerHandlers } from '../commands/keybindings'
import { CloseGlyph, MoreGlyph } from '../window-icons'
import { MaskIcon } from '../zones/IconStrip'
import { GLYPHS } from '../zones/PanelHeaderBar'
import { inert, startRuns, stillLoadingTimer, toolbarDividers, toolbarLayout, type ToolbarEntry } from './overlay-toolbar'

function OverlayClose(props: { onClose: () => void }): React.JSX.Element {
  return (
    <button type="button" className="overlay-close" aria-label="Close overlay" title="Close" onClick={props.onClose}>
      <CloseGlyph size={14} />
    </button>
  )
}

/** A core icon by name, or a plugin's `.svg` as a mask; one that fails to load shows nothing (the label is there). */
function ButtonIcon(props: { button: OverlayButtonInfo; failed?: string | undefined; onFail: (src: string) => void }): React.JSX.Element | null {
  const { button } = props
  if (button.icon) {
    const Glyph = GLYPHS[button.icon]
    if (Glyph) return <Glyph size={14} />
  }
  if (button.iconSrc && props.failed !== button.iconSrc) {
    return <MaskIcon src={button.iconSrc} onFail={props.onFail} className="overlay-button-img" />
  }
  return null
}

/** Whether ButtonIcon draws something for this button (a core glyph, or a plugin `.svg` not known to have failed). */
function drawsIcon(button: OverlayButtonInfo, failed: string | undefined): boolean {
  if (button.icon && GLYPHS[button.icon]) return true
  return button.iconSrc !== undefined && failed !== button.iconSrc
}

function entryKey(entry: ToolbarEntry): string {
  return entry.source === 'opener' ? `opener/${entry.button.id}` : `type/${entry.pluginId}/${entry.button.id}`
}

function ToolbarButton(props: { entry: ToolbarEntry; iconOnly?: boolean; onClick: (entry: ToolbarEntry) => void }): React.JSX.Element {
  const { entry } = props
  const { button } = entry
  const [failed, setFailed] = useState<string | undefined>(undefined)
  // Icon only while there is an icon to draw: one whose .svg failed to load (or that main dropped, a CLI opener's)
  // shows its label instead of an empty square.
  const iconOnly = props.iconOnly === true && drawsIcon(button, failed)
  return (
    <button
      type="button"
      className={`cc-btn overlay-button${iconOnly ? ' cc-icon overlay-button-icon' : ''}${button.primary ? ' cc-primary' : ''}`}
      title={button.label}
      aria-label={iconOnly ? button.label : undefined}
      data-source={entry.source}
      data-button-id={button.id}
      data-slot={button.slot}
      // A toggle says its state either way; a plain button (no `pressed`) has no aria-pressed at all.
      aria-pressed={button.pressed}
      // A busy button looks enabled (it shows a spinner) but takes no click, like a panel header
      // action: `disabled` would drop it from the tab order mid-run.
      aria-busy={button.busy ? true : undefined}
      aria-disabled={button.busy ? true : undefined}
      disabled={button.disabled}
      onClick={() => {
        if (!inert(button)) props.onClick(entry)
      }}
    >
      {button.busy ? (
        <span className="cc-spinner overlay-button-spinner" aria-hidden="true" />
      ) : (
        <ButtonIcon button={button} failed={failed} onFail={setFailed} />
      )}
      {!iconOnly && <span className="overlay-button-label">{button.label}</span>}
    </button>
  )
}

/** A menu item's icon, with its own failed state (a plugin .svg that fails shows nothing; the label is there). */
function MenuItemIcon(props: { button: OverlayButtonInfo }): React.JSX.Element | null {
  const [failed, setFailed] = useState<string | undefined>(undefined)
  return <ButtonIcon button={props.button} failed={failed} onFail={setFailed} />
}

/** "…" and the buttons that did not fit in the row. */
function MoreMenu(props: {
  entries: ToolbarEntry[]
  onClick: (entry: ToolbarEntry) => void
  onOpenChange?: (open: boolean) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const wasOpen = useRef(false)
  const onOpenChange = useRef(props.onOpenChange)
  useEffect(() => {
    onOpenChange.current = props.onOpenChange
  })

  useEffect(() => {
    if (!open) return
    // Capture phase: a click another control stops still closes the menu. Clicks inside are its own.
    const dismiss = (e: MouseEvent): void => {
      if (e.target instanceof Node && root.current?.contains(e.target)) return
      setOpen(false)
    }
    window.addEventListener('click', dismiss, true)
    return () => window.removeEventListener('click', dismiss, true)
  }, [open])

  // Esc closes the menu only: the latest handler of `overlay.pop` wins (keybindings.ts), and
  // removing it gives Esc back to the overlay. A layout effect, so it is in place before the next key.
  // The owner hears open and close here (a url overlay hides its native view meanwhile, which
  // would cover the menu), the cleanup included: a menu that goes while open (its buttons
  // changed, the overlay closed) must not leave the view hidden.
  useLayoutEffect(() => {
    if (!open) {
      // Closed by Esc, a chosen item or a click on nothing focusable: the focused item went with
      // the menu and the focus fell to the body, so the next Tab would start from the top of the
      // window. Give it back to "…". A click on another control keeps the focus it took.
      if (wasOpen.current && (document.activeElement === null || document.activeElement === document.body)) {
        toggle.current?.focus()
      }
      wasOpen.current = false
      return
    }
    wasOpen.current = true
    onOpenChange.current?.(true)
    list.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
    const off = registerHandlers({ 'overlay.pop': () => setOpen(false) })
    return () => {
      off()
      onOpenChange.current?.(false)
    }
  }, [open])

  return (
    <div className="overlay-more" ref={root}>
      <button
        type="button"
        className="cc-btn cc-icon overlay-more-button"
        aria-label="More buttons"
        title="More"
        aria-haspopup="menu"
        aria-expanded={open}
        ref={toggle}
        onClick={() => setOpen((v) => !v)}
      >
        <MoreGlyph size={14} />
      </button>
      {open && (
        <div className="menu overlay-more-menu" role="menu" ref={list}>
          {props.entries.map((entry) => (
            <button
              key={entryKey(entry)}
              type="button"
              // A toggle folded here keeps its state, as a checked item.
              role={entry.button.pressed === undefined ? 'menuitem' : 'menuitemcheckbox'}
              aria-checked={entry.button.pressed}
              data-source={entry.source}
              data-button-id={entry.button.id}
              aria-busy={entry.button.busy ? true : undefined}
              aria-disabled={entry.button.busy ? true : undefined}
              disabled={entry.button.disabled}
              onClick={() => {
                if (inert(entry.button)) return
                setOpen(false)
                props.onClick(entry)
              }}
            >
              {entry.button.busy ? <span className="cc-spinner overlay-button-spinner" aria-hidden="true" /> : <MenuItemIcon button={entry.button} />}
              {entry.button.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function OverlayToolbar(props: {
  overlay: OverlayInfo
  closeSide: 'left' | 'right'
  onClose: () => void
  /** A click on a button that takes clicks (not busy, not disabled). */
  onButton: (entry: ToolbarEntry) => void
  /** Discuss with Claude, drawn after the spacer, before the labelled buttons, when present. */
  discuss?: React.ReactNode
  /** The "…" menu opened or closed (closed also when it goes while open). */
  onMenuOpenChange?: (open: boolean) => void
}): React.JSX.Element {
  const { overlay, closeSide } = props
  const layout = toolbarLayout(overlay.buttons, overlay.typeButtons)
  const button = (entry: ToolbarEntry, iconOnly?: boolean): React.JSX.Element => (
    <ToolbarButton key={entryKey(entry)} entry={entry} iconOnly={iconOnly} onClick={props.onButton} />
  )
  const dividers = toolbarDividers(layout, Boolean(props.discuss))
  return (
    // Moved in the DOM (not CSS order) so the focus order matches what the eye sees. Left to right (design.md §4
    // "Overlay toolbar"): title, start buttons, spacer, Discuss, labelled buttons, "…", divider, icon buttons, ✕.
    <header className="overlay-header" data-close-side={closeSide}>
      {closeSide === 'left' && <OverlayClose onClose={props.onClose} />}
      <span className="overlay-title" title={overlay.title} data-title-style={overlay.titleStyle}>
        {overlay.title}
      </span>
      {layout.start.length > 0 && (
        <div className="overlay-buttons" data-group="start">
          {startRuns(layout.start).map((run) =>
            run.length === 1 ? (
              button(run[0]!)
            ) : (
              // Named by its halves ("◆ Issue KEY or ✉ The mail"): a group with no name is read as a bare "group".
              <div
                key={`segment/${entryKey(run[0]!)}`}
                className="overlay-segment"
                role="group"
                aria-label={run.map((e) => e.button.label).join(' or ')}
              >
                {run.map((entry) => button(entry))}
              </div>
            )
          )}
        </div>
      )}
      <span className="overlay-spacer" aria-hidden="true" />
      {props.discuss}
      {layout.labelled.length > 0 && (
        <div className="overlay-buttons" data-group="labelled">
          {layout.labelled.map((entry) => button(entry))}
        </div>
      )}
      {layout.menu.length > 0 && (
        <MoreMenu entries={layout.menu} onClick={props.onButton} onOpenChange={props.onMenuOpenChange} />
      )}
      {dividers.beforeIcons && (
        <span className="overlay-divider" data-before="icons" role="separator" aria-orientation="vertical" />
      )}
      {layout.icons.length > 0 && (
        <div className="overlay-buttons" data-group="icons">
          {layout.icons.map((entry) => button(entry, true))}
        </div>
      )}
      {/* The actions are one group, the ✕ apart from them: a divider between, when there are any. */}
      {closeSide === 'right' && dividers.beforeClose && (
        <span className="overlay-divider" data-before="close" role="separator" aria-orientation="vertical" />
      )}
      {closeSide === 'right' && <OverlayClose onClose={props.onClose} />}
    </header>
  )
}

/** The body's loader while main says the overlay is loading; "Still loading…" after 10 s. */
export function OverlayLoader(props: { loading: boolean }): React.JSX.Element | null {
  const { loading } = props
  const [still, setStill] = useState(false)
  // Reset during render (React's documented way to derive state from props), so a loader that comes
  // back (the renderer reloaded the page) starts its clock again from "loading".
  if (!loading && still) setStill(false)
  useEffect(() => (loading ? stillLoadingTimer(() => setStill(true)) : undefined), [loading])
  if (!loading) return null
  return (
    <div className="overlay-loader" role="status" aria-live="polite">
      <span className="cc-spinner" aria-hidden="true" />
      {still ? <span className="overlay-loader-text">Still loading…</span> : <span className="visually-hidden">Loading…</span>}
    </div>
  )
}
