import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_TOOLBAR_BUTTONS,
  STILL_LOADING_MS,
  inert,
  orderTypeButtons,
  startRuns,
  stillLoadingTimer,
  toolbarDividers,
  toolbarLayout,
  urlViewBounds
} from '../../src/renderer/overlays/overlay-toolbar'
import type { OverlayButtonInfo, OverlayTypeButtonInfo } from '../../src/shared/ipc'

const opener = (...ids: string[]): OverlayButtonInfo[] => ids.map((id) => ({ id, label: id }))
const typed = (pluginId: string, pluginTitle: string, ...ids: string[]): OverlayTypeButtonInfo[] =>
  ids.map((id) => ({ id, label: id, pluginId, pluginTitle }))

describe('orderTypeButtons', () => {
  it('groups by plugin in plugin-title order (case-insensitive), keeping each plugin its own order', () => {
    const list = [...typed('z.mail', 'mail', 'm1', 'm2'), ...typed('a.editor', 'Editor', 'e1'), ...typed('b.chat', 'Chat', 'c1', 'c2')]
    expect(orderTypeButtons(list).map((b) => b.id)).toEqual(['c1', 'c2', 'e1', 'm1', 'm2'])
  })

  it('orders two plugins of the same title by id, and keeps a plugin together even when its buttons were apart', () => {
    const list = [...typed('b.two', 'Same', 'b1'), ...typed('a.one', 'Same', 'a1'), ...typed('b.two', 'Same', 'b2')]
    expect(orderTypeButtons(list).map((b) => b.id)).toEqual(['a1', 'b1', 'b2'])
  })
})

describe('toolbarDividers', () => {
  const start = (...ids: string[]): OverlayButtonInfo[] => ids.map((id) => ({ id, label: id, slot: 'start' as const }))
  const icon = (...ids: string[]): OverlayButtonInfo[] => ids.map((id) => ({ id, label: id, icon: 'check' as const, slot: 'icon' as const }))

  it('start buttons alone: a divider before ✕, none before icons (there are none)', () => {
    expect(toolbarDividers(toolbarLayout(start('s1'), undefined), false)).toEqual({ beforeIcons: false, beforeClose: true })
  })

  it('start and icon buttons and nothing else: a divider before the icons and before ✕', () => {
    expect(toolbarDividers(toolbarLayout([...start('s1'), ...icon('i1')], undefined), false)).toEqual({ beforeIcons: true, beforeClose: true })
  })

  it('icons alone: no divider before them, one before ✕', () => {
    expect(toolbarDividers(toolbarLayout(icon('i1'), undefined), false)).toEqual({ beforeIcons: false, beforeClose: true })
  })

  it('Discuss, labelled or "…" before icons: a divider before them', () => {
    expect(toolbarDividers(toolbarLayout(icon('i1'), undefined), true).beforeIcons).toBe(true)
    expect(toolbarDividers(toolbarLayout([...opener('ask'), ...icon('i1')], undefined), false).beforeIcons).toBe(true)
  })

  it('nothing but the title: no divider; Discuss alone: one before ✕', () => {
    expect(toolbarDividers(toolbarLayout(undefined, undefined), false)).toEqual({ beforeIcons: false, beforeClose: false })
    expect(toolbarDividers(toolbarLayout(undefined, undefined), true)).toEqual({ beforeIcons: false, beforeClose: true })
  })
})

describe('startRuns', () => {
  const ids = (runs: { button: { id: string } }[][]): string[][] => runs.map((run) => run.map((e) => e.button.id))
  const start = (id: string, pressed?: boolean): OverlayButtonInfo => ({ id, label: id, slot: 'start', ...(pressed === undefined ? {} : { pressed }) })
  const typeStart = (id: string, pressed?: boolean): OverlayTypeButtonInfo => ({ ...start(id, pressed), pluginId: 'p.mail', pluginTitle: 'Gmail' })

  it("pairs the opener's pressed toggle with a type button's toggle after it (the issue / mail switch)", () => {
    const layout = toolbarLayout([start('issue', true)], [typeStart('mail', false)])
    expect(ids(startRuns(layout.start))).toEqual([['issue', 'mail']])
  })

  it("pairs two of the opener's own toggles, and keeps plain start buttons apart from them", () => {
    const layout = toolbarLayout([start('plain'), start('issue', false), start('mail', true), start('after')], undefined)
    expect(ids(startRuns(layout.start))).toEqual([['plain'], ['issue', 'mail'], ['after']])
  })

  it('a toggle alone (its other half gone or folded) is a run of its own; plain buttons never join', () => {
    expect(ids(startRuns(toolbarLayout([start('issue', true)], undefined).start))).toEqual([['issue']])
    expect(ids(startRuns(toolbarLayout([start('a'), start('b')], [typeStart('c')]).start))).toEqual([['a'], ['b'], ['c']])
    expect(startRuns([])).toEqual([])
  })
})

describe('toolbarLayout', () => {
  const ids = (list: { button: { id: string } }[]): string[] => list.map((e) => e.button.id)
  const slotted = (slot: 'start' | 'icon', ...list: OverlayButtonInfo[]): OverlayButtonInfo[] =>
    list.map((b) => ({ ...b, slot, ...(slot === 'icon' ? { icon: 'check' as const } : {}) }))

  it('shows up to six with no slot in the labelled group: the opener first, then the type buttons; no menu', () => {
    const layout = toolbarLayout(opener('o1', 'o2'), [...typed('b.x', 'B', 'b1'), ...typed('a.x', 'A', 'a1', 'a2', 'a3')])
    expect(ids(layout.labelled)).toEqual(['o1', 'o2', 'a1', 'a2', 'a3', 'b1'])
    expect(layout.labelled.map((e) => e.source)).toEqual(['opener', 'opener', 'type', 'type', 'type', 'type'])
    expect(layout.start).toEqual([])
    expect(layout.icons).toEqual([])
    expect(layout.menu).toEqual([])
  })

  it('groups by slot: start opener then type, labelled opener then type, icons type then opener', () => {
    const layout = toolbarLayout(
      [...slotted('start', ...opener('issue')), ...opener('ask'), ...slotted('icon', ...opener('open'))],
      [
        ...slotted('icon', ...typed('g.mail', 'Gmail', 'read')).map((b) => ({ ...b, pluginId: 'g.mail', pluginTitle: 'Gmail' })),
        ...typed('i.box', 'Inbox', 'done'),
        ...slotted('start', ...typed('g.mail', 'Gmail', 'mail')).map((b) => ({ ...b, pluginId: 'g.mail', pluginTitle: 'Gmail' }))
      ]
    )
    expect(ids(layout.start)).toEqual(['issue', 'mail'])
    expect(ids(layout.labelled)).toEqual(['ask', 'done'])
    expect(ids(layout.icons)).toEqual(['read', 'open'])
    expect(layout.menu).toEqual([])
  })

  it('fold step 1: with more than six, the labelled type buttons fold first, last first; the menu keeps header order', () => {
    const layout = toolbarLayout(opener('o1', 'o2', 'o3'), typed('a.x', 'A', 'a1', 'a2', 'a3', 'a4'))
    expect(ids(layout.labelled)).toEqual(['o1', 'o2', 'o3', 'a1', 'a2'])
    expect(ids(layout.menu)).toEqual(['a3', 'a4'])
    expect(layout.menu[0]).toMatchObject({ source: 'type', pluginId: 'a.x' })
    expect(layout.labelled.length + layout.start.length + layout.icons.length).toBe(MAX_TOOLBAR_BUTTONS - 1)
  })

  it('fold step 1 keeps the opener\'s labelled button (a mail window\'s Ask) while another plugin\'s can go', () => {
    // A Jira mail's window: Issue KEY (start), Ask, Done (Inbox), ✓, ↗, ⋯, plus one more plugin's button.
    const layout = toolbarLayout(
      [...slotted('start', ...opener('issue')), ...opener('ask'), ...slotted('icon', ...opener('open', 'more'))],
      [...slotted('icon', ...typed('g.mail', 'Gmail', 'read')).map((b) => ({ ...b, pluginId: 'g.mail', pluginTitle: 'Gmail' })), ...typed('i.box', 'Inbox', 'done'), ...typed('z.x', 'Zed', 'zed')]
    )
    expect(ids(layout.labelled)).toEqual(['ask'])
    expect(ids(layout.menu)).toEqual(['done', 'zed'])
    expect(ids(layout.start)).toEqual(['issue'])
    expect(ids(layout.icons)).toEqual(['read', 'open', 'more'])
  })

  it('fold step 2: with no labelled type buttons left, the start type buttons fold, last first', () => {
    const layout = toolbarLayout(opener('o1', 'o2', 'o3', 'o4'), slotted('start', ...typed('a.x', 'A', 's1', 's2', 's3')) as OverlayTypeButtonInfo[])
    expect(ids(layout.start)).toEqual(['s1'])
    expect(ids(layout.labelled)).toEqual(['o1', 'o2', 'o3', 'o4'])
    expect(ids(layout.menu)).toEqual(['s2', 's3'])
  })

  it('fold step 3: then the icon type buttons, last first', () => {
    const layout = toolbarLayout(
      slotted('start', ...opener('o1', 'o2', 'o3', 'o4')),
      [...typed('a.x', 'A', 'l1'), ...(slotted('icon', ...typed('a.x', 'A', 'i1', 'i2')) as OverlayTypeButtonInfo[])]
    )
    // 7 buttons: 2 fold. l1 (step 1) first, then i2 (step 3); the opener's start buttons never fold.
    expect(ids(layout.start)).toEqual(['o1', 'o2', 'o3', 'o4'])
    expect(ids(layout.icons)).toEqual(['i1'])
    expect(ids(layout.labelled)).toEqual([])
    expect(ids(layout.menu)).toEqual(['l1', 'i2'])
  })

  it('fold step 4: then the opener\'s labelled buttons, last first; its start and icon buttons never fold', () => {
    // Main caps the opener at 4, so steps 1-3 always free enough places in the app; the layout does not rely on that
    // cap, and a longer list reaches this step.
    const layout = toolbarLayout(
      [...slotted('start', ...opener('s1')), ...opener('l1', 'l2', 'l3', 'l4', 'l5'), ...slotted('icon', ...opener('i1'))],
      typed('a.x', 'A', 't1')
    )
    // 8 buttons, 3 fold: t1 (step 1), then l5 and l4 (step 4).
    expect(ids(layout.menu)).toEqual(['l4', 'l5', 't1'])
    expect(ids(layout.start)).toEqual(['s1'])
    expect(ids(layout.labelled)).toEqual(['l1', 'l2', 'l3'])
    expect(ids(layout.icons)).toEqual(['i1'])
  })

  it('with every place taken by the opener\'s and type buttons, only type buttons fold (the opener has at most 4)', () => {
    const layout = toolbarLayout(
      [...slotted('start', ...opener('s1')), ...opener('l1', 'l2'), ...slotted('icon', ...opener('i1'))],
      [...typed('a.x', 'A', 't1', 't2', 't3', 't4'), ...typed('b.x', 'B', 'u1', 'u2')]
    )
    // 10 buttons, 5 fold: u2, u1, t4, t3, t2 (step 1); the menu lists them in header order.
    expect(ids(layout.menu)).toEqual(['t2', 't3', 't4', 'u1', 'u2'])
    expect(ids(layout.labelled)).toEqual(['l1', 'l2', 't1'])
  })

  it('is empty without buttons', () => {
    expect(toolbarLayout(undefined, undefined)).toEqual({ start: [], labelled: [], icons: [], menu: [] })
    expect(toolbarLayout([], [])).toEqual({ start: [], labelled: [], icons: [], menu: [] })
  })

  it('treats a busy or disabled button as taking no click', () => {
    expect(inert({ id: 'a', label: 'A' })).toBe(false)
    expect(inert({ id: 'a', label: 'A', busy: true })).toBe(true)
    expect(inert({ id: 'a', label: 'A', disabled: true })).toBe(true)
  })
})

describe('stillLoadingTimer', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('says "still loading" after 10 s, once', () => {
    const still = vi.fn()
    stillLoadingTimer(still)
    vi.advanceTimersByTime(STILL_LOADING_MS - 1)
    expect(still).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(still).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(STILL_LOADING_MS * 3)
    expect(still).toHaveBeenCalledTimes(1)
    expect(STILL_LOADING_MS).toBe(10_000)
  })

  it('says nothing once cancelled (the loader went first)', () => {
    const still = vi.fn()
    const cancel = stillLoadingTimer(still)
    vi.advanceTimersByTime(9_000)
    cancel()
    vi.advanceTimersByTime(STILL_LOADING_MS)
    expect(still).not.toHaveBeenCalled()
  })
})

describe('urlViewBounds', () => {
  it('follows the body while the "…" menu is closed', () => {
    expect(urlViewBounds({ left: 10, top: 46, width: 800, height: 500 }, false)).toEqual({
      x: 10,
      y: 46,
      width: 800,
      height: 500
    })
  })

  it('is zero while the menu is open, so the native view does not cover it', () => {
    expect(urlViewBounds({ left: 10, top: 46, width: 800, height: 500 }, true)).toEqual({ x: 0, y: 0, width: 0, height: 0 })
  })
})
