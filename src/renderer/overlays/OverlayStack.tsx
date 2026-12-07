import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { OverlayInfo } from '../../shared/ipc'
import { registerHandlers } from '../commands/keybindings'
import { GuestOverlayNote, HeldElsewhere } from '../plugins/HeldElsewhere'
import { usePrefs } from '../prefs/prefs-store'
import { currentGuest, holdsPage, isHiddenPage, isWebShell, viewAccessHint } from '../shell-kind'
import { shellAllows } from '../tabs/guest-shell'
import { gateTerminalIo } from '../tabs/terminal-access'
import { SessionRegistry, type TerminalIo } from '../tabs/terminal-session'
import { DiscussButton } from './DiscussPopover'
import type { DiscussTab } from './discuss-tabs'
import { domOrder, followOverlays, listOnce } from './follow-overlays'
import { HtmlOverlay } from './HtmlOverlay'
import { OverlayParts } from './OverlayParts'
import { closeActionOf, htmlBodyOf, overlayIntroOf, type CopyLineState } from './overlay-copies'
import { PageDiscussGate, pageDiscussRefusal } from './page-discuss-model'
import { OverlayLoader, OverlayToolbar } from './OverlayToolbar'
import { BUTTON_ERROR_MS, BUTTON_NOTICE_MS, urlViewBounds, type ToolbarEntry } from './overlay-toolbar'
import { TerminalOverlay } from './TerminalOverlay'
import { shellPageUrl } from '../web/page-paths'

/**
 * A terminal overlay's keystrokes, acks and size, through the overlay channels; a guest's gated like a
 * tab's (terminal-access.ts: a read guest never answers nor sizes an overlay, design-guests §8).
 */
function overlayIo(overlayId: string): TerminalIo {
  return gateTerminalIo(rawOverlayIo(overlayId), viewAccessHint())
}

function rawOverlayIo(overlayId: string): TerminalIo {
  return {
    input: (data) => {
      window.cockpit.invoke('overlays.input', { overlayId, data }).catch(() => {})
    },
    ack: (count) => {
      window.cockpit.invoke('overlays.ack', { overlayId, count }).catch(() => {})
    },
    resize: (cols, rows) => {
      window.cockpit.invoke('overlays.resize', { overlayId, cols, rows }).catch(() => {})
    }
  }
}

/**
 * ✕ or a close key (closeActionOf, D-2): a read guest's on a perView overlay hides its own copies
 * (`overlays.release { hide: true }`; main then drops the overlay from this guest's list); anyone else's closes it
 * for everyone, a write guest's included.
 */
function closeOverlay(overlay: Pick<OverlayInfo, 'id' | 'perView'>): void {
  const overlayId = overlay.id
  if (closeActionOf(overlay, viewAccessHint()) === 'hide') {
    window.cockpit.invoke('overlays.release', { overlayId, hide: true }).catch((err: unknown) => console.warn('overlay hide failed', err))
    return
  }
  window.cockpit.invoke('overlays.close', { overlayId }).catch(() => {})
}

/** "Take over": the html overlay's page moves to this view (main reloads it here, the holder shows the note). */
function takeOverlay(overlayId: string): void {
  window.cockpit.invoke('overlays.take', { overlayId }).catch((err: unknown) => console.warn('overlay take over failed', err))
}

/**
 * A toolbar button click: main checks it is a button it shows on this overlay now (not busy or
 * disabled) and routes it to the opener's `onButton` or the type button's plugin; the button shows
 * busy (main's next update) until that settles. Never to the overlay's page.
 */
function buttonClicked(overlayId: string, entry: ToolbarEntry): void {
  const click =
    entry.source === 'opener'
      ? { overlayId, source: 'opener' as const, buttonId: entry.button.id }
      : { overlayId, source: 'type' as const, pluginId: entry.pluginId, buttonId: entry.button.id }
  window.cockpit.invoke('overlays.button', click).catch(() => {})
}

/** The page's `overlays.list` (follow-overlays.ts listOnce: once per page load, every mount in the web shell). */
const listOverlays = listOnce(() => window.cockpit.invoke('overlays.list'), isWebShell)

/**
 * The window's overlay stack (design §4), drawn from main's list: each overlay covers the whole
 * window, the newest on top. main owns the stack and the results; this reports ✕ and the overlay
 * keys and lays out what main shows natively (a url overlay's page).
 *
 * Keys: `overlay.closeTop` (Cmd+Shift+W) is claimed while any overlay is open, `overlay.pop`
 * (Esc) only while the top one is not a terminal, so Esc otherwise reaches the program (or, with
 * no overlay, the tab's terminal). Keys typed inside a url page or an html iframe never reach
 * this page; main resolves those itself (overlay-manager.ts handleChord).
 */
export function OverlayStack(props: {
  /** The stack's size changed (0 when the last overlay closed). */
  onChange: (count: number) => void
  /** This window's Claude tabs, for Discuss with Claude's target list. */
  discussTabs: readonly DiscussTab[]
  /** The window's selected tab: Discuss preselects it when it is a Claude tab. */
  activeTabId: string | null
}): React.JSX.Element {
  const [{ stack: listed, order }, setView] = useState<{ stack: OverlayInfo[]; order: string[] }>({ stack: [], order: [] })
  /**
   * Overlays main hid in this view only (`overlays.hide` of this view's perView copy): off this view's stack until
   * main drops them. A guest's hide main also records and filters out of its list; an owner view's it does not
   * (D-1: every owner view gets every overlay), so this is the one record of it, kept for this mount.
   */
  const [hiddenHere, setHiddenHere] = useState<ReadonlySet<string>>(() => new Set())
  /** This view's copy of each perView overlay: its loader, or a final refusal of its connect (CopyLine). */
  const [copyStates, setCopyStates] = useState<Readonly<Record<string, CopyLineState>>>({})
  // What this view shows: main's stack less what was hidden here. Everything below (the top, the keys, the count
  // that makes the content below inert) reads this one.
  // Parts (design-parts.md §2) are listed after their parent with `partOf`: never on the stack themselves, they mount in
  // their parent's body (OverlayParts), so the top, the keys and the count are the parents'.
  const stack = useMemo(() => listed.filter((o) => o.partOf === undefined && !hiddenHere.has(o.id)), [listed, hiddenHere])
  const partsByParent = useMemo(() => {
    const out = new Map<string, OverlayInfo[]>()
    for (const o of listed) {
      if (o.partOf === undefined || hiddenHere.has(o.id)) continue
      out.set(o.partOf, [...(out.get(o.partOf) ?? []), o])
    }
    return out
  }, [listed, hiddenHere])
  const { tabCloseSide } = usePrefs()
  /** The overlay whose toolbar "…" menu is open, if any: a url overlay hides its view meanwhile. */
  const [menuOpenFor, setMenuOpenFor] = useState<string | undefined>(undefined)
  /** The overlay whose Discuss popover is open, if any: the same reason. */
  const [discussOpenFor, setDiscussOpenFor] = useState<string | undefined>(undefined)
  /**
   * Page-started Discuss (spec-review S6): the overlay whose page asked last and a number that changes on each
   * request the gate let through (DiscussButton opens its popover in page mode on a new number).
   */
  const [pageDiscuss, setPageDiscuss] = useState<{ overlayId: string; n: number; preselect?: 'new' } | undefined>(undefined)
  /** Which page requests open the popover (the top overlay only, with Discuss, a cooldown and a rate). */
  const [discussGate] = useState(() => new PageDiscussGate())
  const [terms] = useState(() => new SessionRegistry(overlayIo))
  /** The overlays of the last list, to forget a gone one's Discuss counts. */
  const prevIds = useRef<ReadonlySet<string>>(new Set())
  /** Terminal overlays that have a session here, to dispose it once main drops the overlay. */
  const seen = useRef(new Set<string>())
  const onChange = useRef(props.onChange)
  useEffect(() => {
    onChange.current = props.onChange
  })

  /** What a type button this view clicked said (`overlays.notice`): one toast at a time, the newest replaces it. */
  const [notice, setNotice] = useState<{ text: string; error: boolean; n: number } | undefined>(undefined)
  useEffect(() => {
    let n = 0
    return window.cockpit.on('overlays.notice', ({ text, error }) => {
      n += 1
      setNotice({ text, error: error === true, n })
    })
  }, [])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(undefined), notice.error ? BUTTON_ERROR_MS : BUTTON_NOTICE_MS)
    return () => clearTimeout(timer)
  }, [notice])

  useEffect(() => {
    const known = seen.current
    const offData = window.cockpit.on('overlays.data', ({ overlayId, data }) => {
      known.add(overlayId)
      terms.write(overlayId, data)
    })
    // An update that lands before the list answer wins over it (follow-overlays.ts).
    const offUpdated = followOverlays(
      { list: listOverlays, onUpdated: (listener) => window.cockpit.on('overlays.updated', listener) },
      (next) => {
        setView((prev) => ({ stack: next, order: domOrder(prev.order, next) }))
        // A hide or a copy's state outlives nothing: dropped once main's stack no longer has the overlay.
        const live = new Set(next.map((o) => o.id))
        for (const o of prevIds.current) if (!live.has(o)) discussGate.forget(o)
        prevIds.current = live
        setHiddenHere((prev) => ([...prev].every((id) => live.has(id)) ? prev : new Set([...prev].filter((id) => live.has(id)))))
        setCopyStates((prev) =>
          Object.keys(prev).every((id) => live.has(id)) ? prev : Object.fromEntries(Object.entries(prev).filter(([id]) => live.has(id)))
        )
      },
      (err) => console.warn('overlays.list failed', err)
    )
    return () => {
      offData()
      offUpdated()
      terms.disposeAll()
      known.clear()
    }
  }, [terms, discussGate])

  useEffect(() => {
    const ids = new Set(stack.map((o) => o.id))
    // Includes overlays that came and went between two renders (a `true` that exited at once).
    for (const id of seen.current) {
      if (ids.has(id)) continue
      terms.dispose(id)
      seen.current.delete(id)
    }
    for (const o of stack) if (o.kind === 'terminal') seen.current.add(o.id)
  }, [stack, terms])

  // A layout effect, declared before the focus effect below: the owner makes what is under the
  // overlays inert from this count (TabsPane `covered`). A state update made in a layout effect
  // re-renders synchronously, before the browser paints or handles the next key. In a passive
  // effect the overlay took focus one render before the content below went inert, and a
  // Shift+Tab in that gap walked focus out to a button (or a terminal) under the overlay.
  useLayoutEffect(() => {
    onChange.current(stack.length)
  }, [stack])

  const top = stack.at(-1)
  const topId = top?.id
  /** Read when a page asks for Discuss (from its port, outside a render): this view's top and open popover now. */
  const discussNow = useRef({ topId: undefined as string | undefined, stack, discussOpenFor })
  useLayoutEffect(() => {
    discussNow.current = { topId, stack, discussOpenFor }
  })
  /**
   * A page's `discuss.open` (its copy's port, HtmlOverlay): opens core's popover in page mode when the gate lets it,
   * else the refusal the page is answered with. The asking copy's overlay is named by the shell's own record (the
   * frame that holds the port), and only the top overlay's counts.
   */
  const pageDiscussRequest = (overlayId: string, options: { preselect?: 'new' }): string | null => {
    const now = discussNow.current
    const overlay = now.stack.find((o) => o.id === overlayId)
    const verdict = discussGate.request(overlayId, {
      top: overlay !== undefined && now.topId === overlayId,
      discuss: overlay?.discuss !== undefined,
      write: shellAllows(viewAccessHint()).write,
      open: now.discussOpenFor === overlayId
    })
    if (verdict === 'already-open') return null
    if (verdict !== 'open') {
      console.warn(`page Discuss request ignored: ${verdict}`)
      return pageDiscussRefusal(verdict)
    }
    // A request while the popover is open came back as 'already-open' above: it changes nothing, its preselect neither.
    setPageDiscuss((prev) => ({ overlayId, n: (prev?.n ?? 0) + 1, ...(options.preselect ? { preselect: options.preselect } : {}) }))
    return null
  }
  const topKind = top?.kind
  const topPerView = top?.perView === true
  const topEl = useRef<HTMLDivElement>(null)
  // A layout effect: the handlers must change with the DOM, before the next key is handled. With
  // a passive effect a key pressed right after a new overlay appeared would still find the old
  // top's handler and close the overlay underneath.
  useLayoutEffect(() => {
    if (topId === undefined) return
    // An html overlay on top gets the keyboard on the overlay element, not in its frame: keys in
    // the frame never reach this page, so Esc there only works through main, and keys typed
    // behind the overlay must not reach the tab's terminal. The page gets keys once the user
    // clicks into it. (A terminal overlay focuses its xterm; main gives a url view native focus.)
    if (topKind === 'html') topEl.current?.focus()
    const close = (): void => closeOverlay({ id: topId, ...(topPerView ? { perView: true as const } : {}) })
    return registerHandlers(
      topKind === 'terminal'
        ? { 'overlay.closeTop': close }
        : { 'overlay.closeTop': close, 'overlay.pop': close }
    )
  }, [topId, topKind, topPerView])

  const guest = currentGuest()
  const bodyShell = {
    hiddenPage: isHiddenPage(),
    holds: holdsPage,
    hasPage: (src: string) => shellPageUrl(src) !== undefined,
    ...(guest ? { guest: { ownerName: guest.ownerName } } : {})
  }

  return (
    <>
      {order.map((id) => {
        // Drawn in a stable DOM order (domOrder); `i` is the overlay's place in main's stack.
        const i = stack.findIndex((o) => o.id === id)
        const overlay = stack[i]
        if (!overlay) return null
        const active = i === stack.length - 1
        // An html overlay (htmlBodyOf): a perView one loads its own copy here, with its own loader (copyStates);
        // any other's page lives in one view (design-web.md §5.4), the owner's others show where it is with Take
        // over and no loader (the loading is the holder's), a guest the note (§7).
        const copy = copyStates[overlay.id]
        const body = overlay.kind === 'html' ? htmlBodyOf(overlay, bodyShell, copy?.refused) : undefined
        const loading =
          body === undefined ? overlay.loading === true : body.kind === 'page' && (overlay.perView === true ? copy?.loading !== false : overlay.loading === true)
        return (
          <div
            key={overlay.id}
            ref={active ? topEl : undefined}
            tabIndex={-1}
            // Only the top overlay takes keys: Tab / Shift+Tab must not walk into one under it
            // (a terminal overlay's xterm textarea, a frame, a ✕) that the user cannot see.
            inert={!active}
            className="overlay"
            // Later overlays paint over earlier ones; all above the palette (z-index 100).
            style={{ zIndex: 200 + i }}
            role="dialog"
            aria-modal="true"
            aria-label={overlay.title}
            data-kind={overlay.kind}
            data-size={overlay.size}
          >
            <div className="overlay-frame">
            {/* The ✕ follows the tabs' close-side setting, so it sits where the user's hand already
                goes for a tab's ✕. */}
            <OverlayToolbar
              // A read guest's clicks would be refused (`overlays.button` is write-class): no buttons to press.
              overlay={shellAllows(viewAccessHint()).write ? overlay : { ...overlay, buttons: undefined, typeButtons: undefined }}
              closeSide={tabCloseSide}
              onClose={() => closeOverlay(overlay)}
              onButton={(entry) => buttonClicked(overlay.id, entry)}
              onMenuOpenChange={(open) =>
                setMenuOpenFor((cur) => (open ? overlay.id : cur === overlay.id ? undefined : cur))
              }
              // Discuss sends into a Claude tab: never from a read guest's view (D-22).
              discuss={
                overlay.discuss && shellAllows(viewAccessHint()).write && (
                  <DiscussButton
                    overlayId={overlay.id}
                    preferredTabId={overlay.discuss.tabId}
                    {...(overlay.discuss.main === 'tab' ? { main: 'tab' as const } : {})}
                    tabs={props.discussTabs}
                    activeTabId={props.activeTabId}
                    onOpenChange={(open) =>
                      setDiscussOpenFor((cur) => (open ? overlay.id : cur === overlay.id ? undefined : cur))
                    }
                    {...(pageDiscuss?.overlayId === overlay.id
                      ? { pageRequest: pageDiscuss.n, ...(pageDiscuss.preselect ? { pagePreselect: pageDiscuss.preselect } : {}) }
                      : {})}
                    onPageCancel={() => discussGate.cancelled(overlay.id)}
                  />
                )
              }
            />
            <div className="overlay-body" data-loading={loading ? 'true' : undefined}>
              {overlay.kind === 'terminal' && (
                <TerminalOverlay overlayId={overlay.id} active={active} sessions={terms} />
              )}
              {overlay.kind === 'html' && body?.kind === 'page' && (
                // Always inside OverlayParts, with or without parts: the opener's frame keeps its place when one attaches.
                <OverlayParts
                  parent={overlay}
                  parts={partsByParent.get(overlay.id) ?? []}
                  onClosePart={closeOverlay}
                  renderPart={(part) => {
                    if (part.kind !== 'html') return null
                    const partCopy = copyStates[part.id]
                    const partBody = htmlBodyOf(part, bodyShell, partCopy?.refused)
                    if (partBody.kind === 'note') return <GuestOverlayNote text={partBody.text} />
                    if (partBody.kind !== 'page') return null
                    return (
                      <>
                        {/* A part's intro has nothing on (overlayIntroOf): no notes, Ask or page-started Discuss. */}
                        <HtmlOverlay
                          overlayId={part.id}
                          title={part.title}
                          src={part.src}
                          perView
                          onCopyState={(state) => setCopyStates((prev) => ({ ...prev, [part.id]: state }))}
                          onHidden={() => setHiddenHere((prev) => new Set(prev).add(part.id))}
                          intro={overlayIntroOf(part, viewAccessHint())}
                        />
                        <OverlayLoader loading={partCopy?.loading !== false} />
                      </>
                    )
                  }}
                >
                  <HtmlOverlay
                    overlayId={overlay.id}
                    title={overlay.title}
                    src={overlay.src}
                    perView={overlay.perView === true}
                    onCopyState={(state) => setCopyStates((prev) => ({ ...prev, [overlay.id]: state }))}
                    onHidden={() => setHiddenHere((prev) => new Set(prev).add(overlay.id))}
                    {...(overlay.perView === true ? { intro: overlayIntroOf(overlay, viewAccessHint()) } : {})}
                    onDiscussRequest={(options) => pageDiscussRequest(overlay.id, options)}
                  />
                </OverlayParts>
              )}
              {body?.kind === 'held' && (
                <HeldElsewhere device={body.device} className="overlay-held-elsewhere" onTakeOver={() => takeOverlay(overlay.id)} />
              )}
              {body?.kind === 'note' && (
                // `overlays.take` is guest `no`: a guest is told where it is and why, with nothing to press.
                <GuestOverlayNote text={body.text} />
              )}
              {overlay.kind === 'url' && (
                <UrlBody
                  overlayId={overlay.id}
                  url={overlay.url}
                  menuOpen={menuOpenFor === overlay.id || discussOpenFor === overlay.id}
                />
              )}
              <OverlayLoader loading={loading} />
            </div>
            </div>
          </div>
        )
      })}
      {/* Outside every overlay: it outlives one the click closed (Mark read). Plain React text. */}
      {notice && (
        <div
          key={notice.n}
          className="overlay-notice"
          data-error={notice.error ? 'true' : undefined}
          role={notice.error ? 'alert' : 'status'}
        >
          {notice.text}
        </div>
      )}
    </>
  )
}

/**
 * The area a url overlay's page fills. The page is a native view main lays over the window, so
 * this only reports where it is, again whenever it moves or resizes. While the toolbar's "…" menu
 * is open it reports zero bounds instead (urlViewBounds): the view would cover the menu.
 */
function UrlBody(props: { overlayId: string; url: string; menuOpen: boolean }): React.JSX.Element {
  // A native view of the host's window: a browser view has none to lay over this area (design-web.md §6.1).
  if (isWebShell()) {
    return (
      <p className="desktop-only-note" role="status" data-url={props.url}>
        This page is available on the desktop.
      </p>
    )
  }
  return <NativeUrlBody {...props} />
}

function NativeUrlBody(props: { overlayId: string; url: string; menuOpen: boolean }): React.JSX.Element {
  const { overlayId, menuOpen } = props
  const el = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const node = el.current
    if (!node) return
    const report = (): void => {
      const bounds = urlViewBounds(node.getBoundingClientRect(), menuOpen)
      window.cockpit.invoke('overlays.bounds', { overlayId, ...bounds }).catch(() => {})
    }
    // Also at once: opening or closing the menu changes what is reported, not the body's size.
    report()
    const observer = new ResizeObserver(report)
    observer.observe(node)
    // The size can stay the same while the position changes (the window resized around it).
    window.addEventListener('resize', report)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', report)
    }
  }, [overlayId, menuOpen])

  return <div ref={el} className="overlay-url" data-url={props.url} />
}
