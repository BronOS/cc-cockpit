// One xterm.js instance per tab, kept outside React. Output can arrive before the tab's view has
// mounted (`tabs.create` resolves after the PTY started), and a hidden tab must keep receiving
// output so its scrollback survives; a registry that outlives the views covers both.
import { FitAddon } from '@xterm/addon-fit'
import { SerializeAddon } from '@xterm/addon-serialize'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import type { TerminalFont } from '../../shared/terminal-font'
import { screenOf, type ScreenAnswer } from '../../shared/terminal-screen'
import { commandForEvent } from '../commands/keybindings'
import { currentPrefs, onPrefs } from '../prefs/prefs-store'
import { isWebShell, viewAccessHint } from '../shell-kind'
import { xtermLookOptions } from '../theme/see-through'
import { currentXtermTheme, onXtermTheme } from '../theme/theme-store'
import { drawAt, type TermSize, usableSize } from './terminal-draw'
import { loadTerminalFont, sameFont, xtermFontOptions } from './terminal-font'
import { gateTerminalIo, implicitTakesAllowed, type TerminalIo } from './terminal-access'
import { attachTerminalEntry, type DropContainer, type PaneEntry } from './terminal-drop'

function openLink(uri: string): void {
  window.cockpit.invoke('app.openExternal', { url: uri }).catch((err: unknown) => {
    console.warn('open link failed', err)
  })
}

/** Where a terminal's keystrokes, acks and size go (terminal-access.ts, which gates a guest's). */
export type { TerminalIo } from './terminal-access'

/**
 * The tab channels, as this view's access may use them (terminal-access.ts: a guest's are gated, read
 * when the terminal is made). Failures are dropped: main ignores a tab that is gone.
 */
export function tabIo(tabId: string): TerminalIo {
  return gateTerminalIo(rawTabIo(tabId), viewAccessHint())
}

function rawTabIo(tabId: string): TerminalIo {
  return {
    input: (data) => {
      window.cockpit.invoke('tabs.input', { tabId, data }).catch(() => {})
    },
    ack: (count) => {
      window.cockpit.invoke('tabs.ack', { tabId, count }).catch(() => {})
    },
    resize: (cols, rows) => {
      window.cockpit.invoke('tabs.resize', { tabId, cols, rows }).catch(() => {})
    },
    fit: () => {
      window.cockpit.invoke('tabs.fit', { tabId }).catch(() => {})
    },
    screen: (answer) => {
      window.cockpit.invoke('tabs.screen', { tabId, ...answer }).catch(() => {})
    }
  }
}

/** How long the pty's size must differ from this view's before "Fit to this screen" shows. */
const FIT_BUTTON_DELAY_MS = 400

/** The smallest font a scaled-down terminal is drawn with (xterm cannot measure a cell smaller). */
const MIN_SCALED_FONT_PX = 4

/**
 * How many times this window was left (blurred with the document losing the keyboard) since the page
 * loaded, and whether it is left now. Each session compares the count with the last one it saw
 * (`seenLeaves`), so a window `focus` arms a take only once per real leave: a `focus` at start or
 * restore is the window being shown, not the person coming back (two side-by-side windows would
 * otherwise ping-pong at every launch), and after a return a `focus` coming back from a file pane's
 * frame is no return either (a boolean set at the first leave and never cleared armed every one).
 * Leaving the app while a frame holds the keyboard fires no shell `blur`, so it is not counted: the
 * return then arms nothing, and a press in the pane still takes (onPointerDown).
 */
let windowLeaves = 0
let windowAway = false
let watchingBlur = false

/** `document.hasFocus()`; false where it is missing (a test's fake document). */
function documentHasFocus(): boolean {
  return typeof document.hasFocus === 'function' && document.hasFocus()
}

/**
 * Tests only: the count and the away state as the page had them at load, never left. The page's
 * own `blur` / `focus` listeners stay: they are added once per page (on its first terminal), on the
 * `window` of that moment, so a test file keeps one window for all its sessions.
 */
export function resetWindowLeftForTest(): void {
  windowLeaves = 0
  windowAway = false
}

/**
 * Whether the page has the person's transient activation now (a press or key in it within the last
 * few seconds; false where the API is missing). A focus event alone is no gesture: the window
 * manager gives a window focus back when another one closes (a test run's or a dev app's window on
 * the same workspace), and the terminal's textarea is focused again with it, with nobody there.
 */
function userActivated(): boolean {
  return typeof navigator !== 'undefined' && navigator.userActivation?.isActive === true
}

/** ESC c: full reset (screen, scrollback, modes), parsed in order with the writes before it. */
const RIS = '\x1bc'

/** How a terminal is drawn, beyond the theme and the font. */
export interface TerminalLook {
  /**
   * A tab terminal of a see-through window (renderer/theme/see-through.ts): xterm's background is
   * made transparent so the terminal host's glass shows behind the text. Terminal overlays never
   * set it: they stay opaque in every window.
   */
  seeThrough?: boolean
}

export class TerminalSession {
  readonly term: Terminal
  private readonly fit = new FitAddon()
  private observer: ResizeObserver | undefined
  private container: HTMLElement | undefined
  private lastSize = ''
  /**
   * The pty's size from main's stream (`tabs.data` size items and snapshots) while this view follows
   * it: another view sizes the pty (terminal-sizes.ts), and the terminal is drawn at that size
   * whatever the pane. Undefined while this view sizes the pty itself (`local` items, and before the
   * first item): the terminal fits its pane at once, as before web access, and the pty catches up.
   * The desktop with web access off is always so; a remote view (no `local` from its bridge) follows.
   */
  private ptySize: TermSize | undefined
  /** What this view's pane fits, as last measured (and reported to main). */
  private ownSize: TermSize | undefined
  /** "Fit to this screen", shown over the terminal while the pty has another view's size. */
  private fitButton: HTMLButtonElement | undefined
  private fitTimer: ReturnType<typeof setTimeout> | undefined
  private renderWatch: { dispose(): void } | undefined
  /** Keeps the cursor in view while the grid is cropped (layout). */
  private cursorWatch: { dispose(): void } | undefined
  private disposed = false
  /** Set while this.focus() runs: a programmatic focus (tab activation, start, restore) never takes. */
  private focusing = false
  /**
   * takeOnLoad() or takeOnSelect() is waiting: for the pane to be laid out (a tab just selected or
   * created has no terminal attached yet) and for the pty's first size item (resolvePendingTake).
   */
  private pendingTake = false
  /**
   * The window came back to the front (focused after it was left, or the page shown again) and the
   * person has not pressed or typed in it since: that first press or key, anywhere in the page,
   * takes (listenForTakes). Coming back alone takes nothing.
   */
  private backArmed = false
  /** The window leaves this session has seen a return from (`windowLeaves`). */
  private seenLeaves = 0
  /** The window and page listeners of the take on return, removed on dispose. */
  private readonly offTakeListeners: () => void
  private readonly offTheme: () => void
  private readonly offPrefs: () => void
  /** The font last asked for (applied once it has loaded), and which ask is the latest. */
  private font: TerminalFont
  private fontAsk = 0
  /** The font size the person chose; the drawn size is smaller while a larger pty is scaled to the pane (layout). */
  private baseFontSize: number
  /** Loaded on main's first `tabs.screenAsk` for this terminal (answerScreen); most never get one. */
  private serializer: SerializeAddon | undefined
  /** The uploads entry's listeners on the container (terminal-drop.ts), removed with the others. */
  private offEntry: (() => void) | undefined

  constructor(
    tabId: string,
    private readonly io: TerminalIo = tabIo(tabId),
    look: TerminalLook = {}
  ) {
    const seeThrough = look.seeThrough === true
    this.term = new Terminal({
      // `term.unicode` (wide-character tables) is a proposed API.
      allowProposedApi: true,
      scrollback: 10_000,
      cursorBlink: true,
      // Option+drag selects text while a program owns the mouse (Claude Code's own selection and
      // copy-on-select). Off by default in xterm, so on a Mac nothing could force a selection (Shift
      // does it only elsewhere) and Cmd+C had nothing to copy; in a remote window Claude Code's own
      // copy goes to the server's clipboard, so this is the only way to the Mac's.
      macOptionClickForcesSelection: true,
      // Settings › Appearance › Terminal; loaded before the first window rendered
      // (startPrefs), so the first cell measurement uses it.
      ...xtermFontOptions(currentPrefs().terminalFont),
      // The palette (transparent behind a see-through tab terminal) and allowTransparency with it.
      ...xtermLookOptions(seeThrough, currentXtermTheme()),
      // OSC 8 hyperlinks (`ls --hyperlink`, `gh`, ...) otherwise take xterm's default handler:
      // a confirm() dialog and window.open, which the window denies. Same route as plain URLs.
      linkHandler: { activate: (_event, uri) => openLink(uri) }
    })
    this.offTheme = onXtermTheme((theme) => {
      // A new object each time: xterm repaints on assignment, not on mutation.
      this.term.options.theme = xtermLookOptions(seeThrough, theme).theme
    })
    this.font = currentPrefs().terminalFont
    this.baseFontSize = this.font.size
    // Every prefs push lands here, a tab close side change included: only a new font is applied.
    this.offPrefs = onPrefs((prefs) => this.setFont(prefs.terminalFont))
    this.term.loadAddon(this.fit)
    this.term.loadAddon(new Unicode11Addon())
    this.term.unicode.activeVersion = '11'
    // The addon's default handler calls window.open, which the window denies (and which would
    // not reach the system browser anyway). Links go through main, which allows http(s) only.
    this.term.loadAddon(
      new WebLinksAddon((_event, uri) => openLink(uri))
    )
    // A chord bound to a command this window can run belongs to the app, not the terminal: xterm
    // must neither type it nor swallow it, so the window's key handler gets it. Everything else
    // (including Escape with no overlay open) is the terminal's.
    this.term.attachCustomKeyEventHandler((event) => commandForEvent(event) === undefined)
    this.offTakeListeners = this.listenForTakes()
    this.term.onData((data) => {
      // The user typing or pasting; main ignores it for an exited tab.
      this.io.input(data)
    })
  }

  /**
   * Write PTY output and acknowledge it once xterm has parsed it. The ack unit is the string
   * length (UTF-16 units) of what was written, which is what main counts (pty-service.ts, or the
   * view's own count while web access is on, desktop-flow.ts).
   *
   * `reset`: `data` is a whole screen from main (a resync after this view fell behind, or a page
   * re-attaching, design-web.md §5.2). The terminal starts over with it: a full reset (RIS) goes in
   * the same write, so output queued before it is still parsed first, then wiped, never drawn over
   * the snapshot. Not acked: main never counts a snapshot.
   *
   * `size`: the pty's size at this point of the stream (a size item, `data` '', or a snapshot's size;
   * design-web.md §5.2 "Size"). From then on the terminal is drawn at the pty's size, not its pane's,
   * unless `local`: this view sizes the pty, so it fits its pane (a window drag must not wait a round
   * trip to main for every step, and an item from earlier in the drag must not pull it back).
   */
  write(data: string, reset = false, size?: TermSize, local = false): void {
    if (this.disposed) return
    // The size applies at its point of the stream: after the writes queued before it are parsed
    // (they wrap at the old size, as on every other copy), before the ones after it. xterm runs a
    // write's callback before it parses the next write.
    if (usableSize(size)) {
      const at = { cols: size.cols, rows: size.rows }
      this.term.write('', () => (local ? this.fitLocally() : this.setPtySize(at)))
    }
    if (reset) this.term.write(`${RIS}${data}`)
    else if (data.length > 0) this.term.write(data, () => this.io.ack(data.length))
  }

  /**
   * Main asks for this terminal's screen (`tabs.screenAsk`): web access started while the tab runs,
   * or its headless copy was lost with a worker restart, and the copy starts from this page's state
   * (alternate screen, mouse modes, scrollback) rather than blank (main/terminals/mirror.ts
   * "Seeding"). Taken in the callback of a write queued now, so it holds exactly the output this
   * page was sent before the ask, which is the point of the stream main asked at. 'busy' when the
   * parser is inside a sequence there (main asks again); no screen once disposed.
   */
  answerScreen(id: number, scrollback: number): void {
    const answer = (a: Omit<ScreenAnswer, 'id'>): void => this.io.screen?.({ id, ...a })
    if (this.disposed) return answer({})
    this.term.write('', () => {
      if (this.disposed) return answer({})
      if (!this.serializer) {
        this.serializer = new SerializeAddon()
        this.term.loadAddon(this.serializer)
      }
      const serializer = this.serializer
      const screen = screenOf(this.term, (lines) => serializer.serialize({ scrollback: lines }), scrollback)
      answer(screen === 'busy' ? { busy: true } : { screen })
    })
  }

  /**
   * The person moved to this view's terminal: it takes the pty's size, as "Fit to this screen" does
   * (design-web.md §5.2 "Size"). Only while another view sizes the pty (`ptySize`): with web access
   * off, or while this view sizes it, nothing is sent and the terminal keeps fitting at once.
   */
  private takeSize(): void {
    this.pendingTake = false
    // Every implicit take ends here (load, select, a press, a refocus gesture): never a guest's (D-14).
    // The Fit button's own click calls io.fit directly, an explicit act.
    if (!implicitTakesAllowed(viewAccessHint())) return
    if (this.disposed || !this.ptySize || !this.io.fit || !this.shown()) return
    this.io.fit()
  }

  /**
   * The browser page just loaded and this is the active tab: take as a click would. When the pty's
   * size item has not reached this view yet it waits for the first one (a size from another view
   * takes; a `local` one means this view sizes the pty already and drops the wait), so the take
   * never lands later for another reason.
   */
  takeOnLoad(): void {
    if (this.disposed) return
    this.pendingTake = true
    this.resolvePendingTake()
  }

  /**
   * The person selected this tab in this view (a tab bar click, the switcher, a tab shortcut, a tab
   * made with +): take as a click in the pane would. A tab whose terminal is not attached and laid
   * out yet takes once it is (refit), as the load take waits for its size item. Programmatic
   * selections never call this (TabsPane), and a wait is dropped once another tab is active
   * (cancelPendingTake).
   */
  takeOnSelect(): void {
    if (this.disposed) return
    this.pendingTake = true
    this.resolvePendingTake()
  }

  /** Another tab became active: a take still waiting here would land on a tab nobody picked. */
  cancelPendingTake(): void {
    this.pendingTake = false
  }

  /**
   * A waiting take lands once the pane is laid out and the pty's size is known: another view's
   * size takes. With none, the desktop page sizes the pty itself (it is told `local` items, and
   * none at all when the pty already had its size), so the wait ends there: web access off sends
   * nothing. A browser page is only told sizes of other views' kind, so no size there means its
   * first item has not come yet (setPtySize resolves it; a `local` one drops it, fitLocally).
   */
  private resolvePendingTake(): void {
    if (!this.pendingTake || this.disposed || !this.shown()) return
    if (this.ptySize) this.takeSize()
    else if (!isWebShell()) this.pendingTake = false
  }

  /** Attached to a pane that is laid out (the active tab: an inactive one is display:none). */
  private shown(): boolean {
    const el = this.container
    return el !== undefined && el.isConnected && el.clientWidth > 0 && el.clientHeight > 0
  }

  /**
   * Takes on the person's gestures in this view only: a pointer press in the pane, a focus of the
   * terminal that this class did not start and that comes with a gesture (Tab key), and the first
   * press or key anywhere in the page after the window was focused again (after it was left) or the
   * page shown again. Coming back alone never takes: an idle desktop window regains focus whenever
   * another window on its workspace closes, and taking then pulled the size from the device the
   * person was using (each re-tile of the idle window resized the pty, and their next click took
   * it back: a flip-flop with nobody at this screen). Programmatic focus (this.focus(), tab
   * activation at start or restore) never takes.
   */
  private listenForTakes(): () => void {
    if (!watchingBlur) {
      // Once for the page, on the first terminal (no listener for a page with none).
      watchingBlur = true
      // Only a blur that leaves the document without the keyboard: the keyboard going into a page
      // tab's frame blurs the shell's window too, but `document.hasFocus()` stays true then, and
      // coming back from a file pane is no return to the window (design-split-pages.md §4). Looked
      // at once more a task later, in case the blur's own moment still says the document has it.
      const left = (): void => {
        if (windowAway) return
        windowAway = true
        windowLeaves++
      }
      window.addEventListener('blur', () => {
        if (!documentHasFocus()) left()
        else
          setTimeout(() => {
            if (!documentHasFocus()) left()
          }, 0)
      })
      window.addEventListener('focus', () => {
        windowAway = false
      })
    }
    // Made while the window is left (a tab a plugin opened meanwhile): the coming return is one.
    this.seenLeaves = windowAway ? windowLeaves - 1 : windowLeaves
    const onWindowFocus = (): void => {
      if (windowLeaves !== this.seenLeaves) this.backArmed = true
      this.seenLeaves = windowLeaves
    }
    const onVisibility = (): void => {
      if (document.visibilityState === 'visible') this.backArmed = true
    }
    // Capture, on the window: a key typed into xterm or a press on any part of the shell counts,
    // before a handler there can stop it. A press in the pane is left to onPointerDown (one take).
    const onGesture = (event: Event): void => {
      if (!this.backArmed) return
      if (event.type === 'pointerdown' && this.inPane(event.target)) return
      this.backArmed = false
      this.takeSize()
    }
    window.addEventListener('focus', onWindowFocus)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pointerdown', onGesture, true)
    window.addEventListener('keydown', onGesture, true)
    return () => {
      window.removeEventListener('focus', onWindowFocus)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pointerdown', onGesture, true)
      window.removeEventListener('keydown', onGesture, true)
    }
  }

  private inPane(target: EventTarget | null): boolean {
    const el = this.container
    return el !== undefined && target !== null && (target === el || (typeof el.contains === 'function' && el.contains(target as Node)))
  }

  /**
   * A key or paste in this terminal, seen on its container in the capture phase (before xterm's own
   * listeners on the textarea turn it into input): the person's own act here (TerminalIo.act).
   */
  private readonly onOwnAct = (): void => {
    this.io.act?.()
  }

  private readonly onPointerDown = (): void => {
    this.backArmed = false
    this.takeSize()
  }

  /**
   * A focus of the terminal's textarea takes only with a gesture behind it (a Tab key; a click is
   * onPointerDown's already): the window getting focus back focuses the textarea again too.
   */
  private readonly onTermFocus = (): void => {
    if (!this.focusing && userActivated()) this.takeSize()
  }

  /**
   * Show the terminal in `container`; safe to call again with a new container (a remount). `entry`: this
   * terminal takes drops (TerminalView decides): uploads (a Claude or shell tab of the web shell, not a read
   * view, terminal-drop.ts `takesUploads`), or with `paths` the desktop's dropped paths pasted here
   * (`pastesDroppedPaths`); a drop then counts as a click on the pane, its select and its take.
   */
  attach(container: HTMLElement, entry?: PaneEntry): void {
    if (this.disposed) return
    this.observer?.disconnect()
    this.removeContainerListeners()
    this.container = container
    if (this.term.element) container.appendChild(this.term.element)
    else this.term.open(container)
    // Capture: xterm handles the press on its own elements first otherwise.
    container.addEventListener('pointerdown', this.onPointerDown, true)
    if (this.io.act) {
      container.addEventListener('keydown', this.onOwnAct, true)
      container.addEventListener('paste', this.onOwnAct, true)
    }
    // After the own-act listener (design-upload.md §4.1): a file paste stops on its way to xterm's
    // textarea, but this element's earlier listener has run, so it still counts as the person's act.
    if (entry) {
      const paths = entry.paths
      this.offEntry = attachTerminalEntry(container as unknown as DropContainer, {
        tabId: entry.tabId,
        select: () => {
          entry.select()
          this.onPointerDown()
          // A desktop path drop takes the keyboard here, as a click on the pane would (xterm focuses its textarea
          // on a press, a drop gives no press): with the keys left in the Terminal panel, the next Enter would
          // submit the panel's line, not the one the paths went into (external review). Programmatic, so no
          // second size take. Not for an upload drop: its folder chooser comes next and takes the keys itself.
          if (paths) this.focus()
        },
        ...(paths
          ? {
              paths: {
                pathOf: paths.pathOf,
                pasteHold: paths.pasteHold,
                refused: paths.refused,
                paste: (text: string) => this.pasteDropped(text),
                // The document's own answer for the drop point (terminal-drop.ts checks it is this pane).
                hit: (x: number, y: number): unknown =>
                  typeof document !== 'undefined' && typeof document.elementFromPoint === 'function' ? document.elementFromPoint(x, y) : null
              }
            }
          : {})
      })
    }
    this.term.textarea?.removeEventListener('focus', this.onTermFocus)
    this.term.textarea?.addEventListener('focus', this.onTermFocus)
    // Fires once on observe and again whenever the pane is resized or un-hidden (a hidden tab is
    // display:none, 0x0, and cannot be measured).
    this.observer = new ResizeObserver(() => this.refit())
    this.observer.observe(container)
    this.refit()
  }

  /**
   * The desktop's dropped paths (terminal-drop.ts): xterm's own `paste`, exactly as the person's Cmd+V, so it
   * is their input on this terminal's way (`onData`, `tabs.input`: the tab becomes typed), wrapped in
   * bracketed-paste markers by xterm when the program asked for them, scrolled to the prompt, never an Enter.
   * Not main's write as an upload's paths are: nothing here comes back later. The status was checked at the
   * drop, just before (terminal-drop.ts `dropPasteHold`: never during a permission question); what remains
   * is the session status's own lag behind Claude's screen, as for the person's keys.
   */
  private pasteDropped(text: string): void {
    if (this.disposed) return
    this.io.act?.()
    this.term.paste(text)
  }

  private removeContainerListeners(): void {
    this.container?.removeEventListener('pointerdown', this.onPointerDown, true)
    this.container?.removeEventListener('keydown', this.onOwnAct, true)
    this.container?.removeEventListener('paste', this.onOwnAct, true)
    this.offEntry?.()
    this.offEntry = undefined
  }

  /**
   * Before the upload's paths go in (design-upload.md §4.3): whether the program asked for bracketed paste,
   * which main wraps the text in as xterm's own `paste` would. Main writes the text itself, as this view's
   * own input (`viewInput`: the tab becomes typed; never an Enter), in the same step as its status check:
   * typed from here, it would arrive a round trip after main's check, with no status guard on
   * `tabs.input` (external review). It is the person's act here, as their key would be (their drop or
   * file paste, then the notice or the upload's end): a write guest's held size goes first
   * (terminal-access.ts), so main's take on typing has it, and the view scrolls to the prompt as xterm's
   * paste would. Undefined once disposed.
   */
  pasteMode(): { bracketed: boolean } | undefined {
    if (this.disposed) return undefined
    this.io.act?.()
    this.term.scrollToBottom()
    return { bracketed: this.term.modes.bracketedPasteMode }
  }

  /**
   * Leave the pane. `container`: only when it is still the one attached (a TerminalView's own
   * cleanup): a tab moving between the main tab area and the Terminal panel is attached to its new
   * pane, possibly in an earlier commit than the old pane's cleanup runs (design-terminal-panel.md
   * §13.10), and that late cleanup must not take the terminal off the pane that now shows it.
   */
  detach(container?: HTMLElement): void {
    if (container !== undefined && container !== this.container) return
    this.removeContainerListeners()
    this.container?.classList.remove('terminal-crop', 'terminal-crop-cols', 'terminal-crop-rows')
    this.observer?.disconnect()
    this.observer = undefined
    this.container = undefined
  }

  /** Send our size again (a restarted PTY): main applies it when this view sizes the tab. */
  resetSize(): void {
    this.lastSize = ''
    this.refit()
  }

  focus(): void {
    if (this.disposed) return
    this.focusing = true
    try {
      this.term.focus()
    } finally {
      this.focusing = false
    }
  }

  /**
   * Draw with another font: once it has loaded (xterm measures the cell as the options change),
   * set the options, then fit again: a new cell size is a new cols x rows, which goes to the PTY
   * through the same path as a window resize. A hidden tab cannot be fitted now; its
   * ResizeObserver fits it when it is shown. Rapid changes (typing a size) apply only the last.
   */
  private setFont(font: TerminalFont): void {
    if (this.disposed || sameFont(font, this.font)) return
    this.font = font
    const ask = ++this.fontAsk
    void loadTerminalFont(font).then(() => {
      if (this.disposed || ask !== this.fontAsk) return
      // term.options is xterm's proxy: each assignment goes through its option setter.
      Object.assign(this.term.options, xtermFontOptions(font))
      this.baseFontSize = font.size
      this.refit()
    })
  }

  /**
   * The terminal's real cell in CSS pixels at its own font size, as the fit addon counts it (xterm's
   * render dimensions: the same private API the addon reads). Undefined before xterm measured it and
   * while the terminal is drawn at a scaled font (another view's pty size), which is not the size a
   * pane of this view would get. The split view's limits use it over the font estimate.
   *
   * Pinned to xterm internals as of @xterm/xterm 6.0.0 and @xterm/addon-fit 0.11.0
   * (`RenderService.dimensions.css.cell`, read the same way by FitAddon.proposeDimensions): check it
   * on an xterm upgrade. A missing path only falls back to the estimate.
   */
  cellSize(): { width: number; height: number } | undefined {
    if (this.disposed || this.term.options.fontSize !== this.baseFontSize) return undefined
    const core = (this.term as unknown as { _core?: { _renderService?: { dimensions?: { css?: { cell?: { width: number; height: number } } } } } })._core
    const cell = core?._renderService?.dimensions?.css?.cell
    return cell && cell.width > 0 && cell.height > 0 ? { width: cell.width, height: cell.height } : undefined
  }

  /**
   * One terminal row as drawn now, scaled font included (cellSize says nothing then): the grid's height over its rows,
   * as keepCursorInView measures it. Undefined before the first render. The plugin terminal buttons sit 4 rows up from
   * the pane's bottom (TerminalView), above Claude Code's prompt box and footer.
   */
  rowHeight(): number | undefined {
    const el = this.term.element
    if (this.disposed || !el || this.term.rows <= 0) return undefined
    const h = el.scrollHeight / this.term.rows
    return h > 0 ? h : undefined
  }

  /** The row height as `--cc-term-row` on the pane's view (the terminal buttons' and the Fit button's CSS read it). */
  private publishRowHeight(): void {
    const view = this.container?.parentElement
    const h = this.rowHeight()
    if (view && h !== undefined) view.style.setProperty('--cc-term-row', `${h.toFixed(2)}px`)
  }

  /** Fit to the container and tell main the new size when it changed. */
  private refit(): void {
    const el = this.container
    if (this.disposed || !el || el.clientWidth === 0 || el.clientHeight === 0) return
    // A terminal opened while its tab was hidden has a 0x0 cell until xterm re-measures after
    // the pane is shown; the ResizeObserver can run before that. Fitting then would do nothing
    // and the stale 80x24 would be sent to main (shrinking a live PTY after a reload), so wait
    // for the next render, by which time the cell size is known, and retry.
    if (!this.fit.proposeDimensions()) {
      this.renderWatch ??= this.term.onRender(() => {
        this.renderWatch?.dispose()
        this.renderWatch = undefined
        this.refit()
      })
      return
    }
    // The pane's size is measured at the chosen font: a scaled-down font (layout) would count more
    // cells and feed back into the size this view reports. layout() scales again in the same tick.
    if (this.term.options.fontSize !== this.baseFontSize) {
      this.term.options.fontSize = this.baseFontSize
      if (!this.fit.proposeDimensions()) return
    }
    const own = this.fit.proposeDimensions()
    if (!own || !(own.cols > 0) || !(own.rows > 0)) return
    this.ownSize = { cols: own.cols, rows: own.rows }
    // While this view sizes the pty, fit the pane at once (the pty follows this view's report).
    if (!this.ptySize) this.fit.fit()
    this.layout()
    const size = `${own.cols}x${own.rows}`
    if (size !== this.lastSize) {
      this.lastSize = size
      this.io.resize(own.cols, own.rows)
    }
    // A take waiting for this pane to be laid out (takeOnSelect of a tab just shown or created):
    // after the resize, so main knows the size this view takes.
    this.resolvePendingTake()
  }

  /** This view sizes the pty again: fit the pane, no more drawing at another view's size. */
  private fitLocally(): void {
    if (this.disposed) return
    this.pendingTake = false
    if (!this.ptySize) return
    this.ptySize = undefined
    this.refit()
  }

  /** The pty took `size` (a size item reached its point of the stream): draw at it. */
  private setPtySize(size: TermSize): void {
    if (this.disposed) return
    this.ptySize = size
    if (this.term.cols !== size.cols || this.term.rows !== size.rows) this.term.resize(size.cols, size.rows)
    this.layout()
    this.resolvePendingTake()
  }

  /** Scale or letterbox the pty-sized terminal in the pane, and show "Fit to this screen" when they differ. */
  private layout(): void {
    const el = this.term.element
    if (!el) return
    const { scale, fit, cropCols, cropRows } = drawAt(this.ownSize, this.ptySize)
    // Scaled by the font size, not a CSS transform: xterm maps a click with the element's scaled
    // bounding box but unscaled cell metrics, so every mouse coordinate would be off by the scale.
    // term.resize keeps cols x rows, so the pty-sized grid just gets smaller cells.
    const fontSize = scale < 1 ? Math.max(MIN_SCALED_FONT_PX, this.baseFontSize * scale) : this.baseFontSize
    if (this.term.options.fontSize !== fontSize) this.term.options.fontSize = fontSize
    const container = this.container
    // Below MIN_DRAW_SCALE the grid overflows the pane: it scrolls (terminal-crop), kept at the
    // bottom and the cursor, where Claude Code's prompt is. Only along the cropped axis: the other
    // one fits at the scale, give or take the pixel or two a scaled font's cell rounding adds, and
    // must not scroll (nor show a bar) for that.
    const crop = cropCols || cropRows
    container?.classList.toggle('terminal-crop', crop)
    container?.classList.toggle('terminal-crop-cols', cropCols)
    container?.classList.toggle('terminal-crop-rows', cropRows)
    if (crop && !this.cursorWatch) {
      this.cursorWatch = this.term.onCursorMove(() => this.keepCursorInView())
    } else if (!crop && this.cursorWatch) {
      this.cursorWatch.dispose()
      this.cursorWatch = undefined
      // Back to fitting: overflow is hidden again, and a scroll offset left from the crop would
      // keep the grid shifted off its top left corner.
      if (container) {
        container.scrollTop = 0
        container.scrollLeft = 0
      }
    }
    if (crop) requestAnimationFrame(() => this.keepCursorInView(true))
    // After xterm drew at the new size or font (the cell is measured at render): the terminal buttons' height follows.
    requestAnimationFrame(() => this.publishRowHeight())
    if (!fit || !this.io.fit || !container) {
      clearTimeout(this.fitTimer)
      this.fitTimer = undefined
      if (this.fitButton) this.fitButton.hidden = true
      return
    }
    // Not at once: while this view sizes the pty, its own resize differs from the pty's size for
    // one round trip to main (a window being dragged), which must not flash the button.
    if (this.fitButton && !this.fitButton.hidden) return
    this.fitTimer ??= setTimeout(() => {
      this.fitTimer = undefined
      if (!this.disposed && drawAt(this.ownSize, this.ptySize).fit) this.showFit()
    }, FIT_BUTTON_DELAY_MS)
  }

  /** While cropped: scroll the pane so the cursor's cell (and, `bottom`, the last row) is in view. */
  private keepCursorInView(bottom = false): void {
    const pane = this.container
    const el = this.term.element
    if (this.disposed || !pane || !el || !pane.classList.contains('terminal-crop')) return
    const cellW = el.scrollWidth / this.term.cols
    const cellH = el.scrollHeight / this.term.rows
    if (!(cellW > 0) || !(cellH > 0)) return
    const buf = this.term.buffer.active
    const x = buf.cursorX * cellW
    const y = buf.cursorY * cellH
    // An axis that is not cropped stays at 0 (overflow hidden there, layout's per-axis classes).
    if (!pane.classList.contains('terminal-crop-rows')) pane.scrollTop = 0
    else if (bottom) pane.scrollTop = pane.scrollHeight
    else if (y + cellH > pane.scrollTop + pane.clientHeight) pane.scrollTop = y + cellH - pane.clientHeight
    else if (y < pane.scrollTop) pane.scrollTop = y
    if (!pane.classList.contains('terminal-crop-cols')) pane.scrollLeft = 0
    else if (x + cellW > pane.scrollLeft + pane.clientWidth) pane.scrollLeft = x + cellW * 4 - pane.clientWidth
    else if (x < pane.scrollLeft) pane.scrollLeft = Math.max(0, x - cellW * 4)
  }

  private showFit(): void {
    const container = this.container
    if (!container) return
    if (!this.fitButton) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'terminal-fit'
      button.textContent = 'Fit to this screen'
      button.title = 'Resize the terminal to this window (it has another screen’s size now)'
      button.addEventListener('click', () => {
        this.io.fit?.()
        this.focus()
      })
      this.fitButton = button
    }
    // In the pane's parent (the tab's view) when it has one: the pane scrolls while cropped, and
    // the button must stay in its corner.
    const parent = container.parentElement ?? container
    if (this.fitButton.parentElement !== parent) parent.appendChild(this.fitButton)
    this.fitButton.hidden = false
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.offTheme()
    this.offPrefs()
    this.detach()
    clearTimeout(this.fitTimer)
    this.renderWatch?.dispose()
    this.cursorWatch?.dispose()
    this.offTakeListeners()
    this.fitButton?.remove()
    this.term.dispose()
  }
}

/** All sessions of the window, created on first use (output or view, whichever comes first). */
export class SessionRegistry {
  private readonly sessions = new Map<string, TerminalSession>()

  /**
   * `ioFor` routes a session's input, acks and size (tabs by default); `look` is how each of its
   * terminals is drawn (TerminalLook).
   */
  constructor(
    private readonly ioFor: (id: string) => TerminalIo = tabIo,
    private readonly look: TerminalLook = {}
  ) {}

  /** Closed tabs: late output for them must not resurrect a session that nobody disposes. */
  private readonly closed = new Set<string>()

  /** One terminal cell as xterm measured it (TerminalSession.cellSize), from any open terminal. */
  cellSize(): { width: number; height: number } | undefined {
    for (const s of this.sessions.values()) {
      const cell = s.cellSize()
      if (cell) return cell
    }
    return undefined
  }

  /**
   * Output for a tab (`reset`: a whole screen; `size`: the pty's size at this point; `local`: this view
   * sizes it, TerminalSession.write);
   * dropped when the tab is closed.
   */
  write(tabId: string, data: string, reset = false, size?: TermSize, local = false): void {
    if (this.closed.has(tabId)) return
    this.get(tabId).write(data, reset, size, local)
  }

  get(tabId: string): TerminalSession {
    let session = this.sessions.get(tabId)
    if (!session) {
      session = new TerminalSession(tabId, this.ioFor(tabId), this.look)
      this.sessions.set(tabId, session)
      if (this.selectTakes.delete(tabId)) session.takeOnSelect()
    }
    return session
  }

  /**
   * The person selected these tabs in this view (TerminalSession.takeOnSelect) but their sessions
   * are not made yet (a tab just created with +, a split's new pane): get() hands each its take.
   */
  private readonly selectTakes = new Set<string>()

  /**
   * `tabId`'s terminal's paste mode (TerminalSession.pasteMode) only when it has one here: never makes a
   * session (a paste into a terminal nobody sees would go nowhere the person looks). Undefined otherwise.
   */
  pasteMode(tabId: string): { bracketed: boolean } | undefined {
    if (this.closed.has(tabId)) return undefined
    return this.sessions.get(tabId)?.pasteMode()
  }

  /**
   * Main asks for a tab's screen (TerminalSession.answerScreen). A tab with no session here has
   * nothing on screen to give: answered with none at once (main starts the copy blank).
   */
  answerScreen(tabId: string, id: number, scrollback: number): void {
    const session = this.closed.has(tabId) ? undefined : this.sessions.get(tabId)
    if (session) session.answerScreen(id, scrollback)
    else this.ioFor(tabId).screen?.({ id })
  }

  /** The page loaded with `tabId` active: its terminal takes the size; none yet, nothing (never created for it). */
  takeOnLoad(tabId: string): void {
    this.sessions.get(tabId)?.takeOnLoad()
  }

  /**
   * The person selected `tabId` here: its terminal takes the size, now or once it is attached.
   * `shown` is every pane the selection shows (a split group's visible panes, D2: the screen the
   * person chose to look at sizes all of it); a plain tab is only itself. A pane hidden by this
   * view's zoom is not in it and never takes.
   */
  takeOnSelect(tabId: string, shown: readonly string[] = [tabId]): void {
    const ids = shown.includes(tabId) ? shown : [tabId, ...shown]
    this.activeChanged(ids)
    for (const id of ids) {
      if (this.closed.has(id)) continue
      const session = this.sessions.get(id)
      if (session) session.takeOnSelect()
      else this.selectTakes.add(id)
    }
  }

  /**
   * These tabs are what this view shows now (the active tab, or every visible pane of its group),
   * whoever changed it: a take waiting on any other tab is dropped, so a programmatic selection
   * (restore, a plugin's focus, a close) never inherits one.
   */
  activeChanged(shown: string | readonly string[]): void {
    const keep = new Set(typeof shown === 'string' ? [shown] : shown)
    for (const id of [...this.selectTakes]) if (!keep.has(id)) this.selectTakes.delete(id)
    for (const [id, session] of this.sessions) if (!keep.has(id)) session.cancelPendingTake()
  }

  dispose(tabId: string): void {
    this.closed.add(tabId)
    this.selectTakes.delete(tabId)
    this.sessions.get(tabId)?.dispose()
    this.sessions.delete(tabId)
  }

  disposeAll(): void {
    for (const session of this.sessions.values()) session.dispose()
    this.sessions.clear()
    this.closed.clear()
    this.selectTakes.clear()
  }
}
