import { describe, expect, it } from 'vitest'
import type { CommandsView, GroupsReply, TabInfo } from '../../src/shared/ipc'
import { paneView } from '../../src/renderer/state/groups-state'
import { initialTabsState, tabsReducer, type TabsAction, type TabsState } from '../../src/renderer/state/tabs-store'
import { activeTabHandlers, HeldChordKeys, inGroupEdge, inGroupHandlers, paneCommandHandlers, refusalText, splitCapRefusal, TOO_SMALL_TO_SPLIT } from '../../src/renderer/tabs/pane-commands'
import { chordTarget } from '../../src/renderer/tabs/frame-focus'
import { paneSizeIn, splitFits } from '../../src/renderer/tabs/pane-layout'
import { TOGGLE_FLAG_COMMAND } from '../../src/shared/tab-flag'
import { GROUP_CAPS, isPaneKind, type PaneNode, type PaneSplit, type PlaceIntent, type TabGroup } from '../../src/shared/tab-groups'

const tab = (id: string): TabInfo => ({ id, kind: 'shell', cwd: '/w', gen: 1 })
const leaf = (t: string): PaneNode => ({ tab: t })
const row = (id: string, ...children: PaneNode[]): PaneSplit => ({ id, dir: 'row', children, sizes: children.map(() => 1 / children.length) })
const col = (id: string, ...children: PaneNode[]): PaneSplit => ({ id, dir: 'column', children, sizes: children.map(() => 1 / children.length) })

// row[ b | column[ c / d ] ], plus a plain tab a.
const G: TabGroup = { id: 'g', root: row('s1', leaf('b'), col('s2', leaf('c'), leaf('d'))) }

/** A context over a real reducer, recording what would go to main. */
function harness(selected: string, extra: TabsAction[] = [], auto = false) {
  let state: TabsState = [
    { type: 'loaded', tabs: ['a', 'b', 'c', 'd'].map(tab) } as TabsAction,
    { type: 'groups', snapshot: { seq: 1, order: ['a', 'b', 'c', 'd'], groups: [G] } } as TabsAction,
    { type: 'selected', tabId: selected } as TabsAction,
    ...extra
  ].reduce(tabsReducer, initialTabsState)
  const sent: Array<[string, unknown]> = []
  const intents: Array<[string, string]> = []
  const reports: string[] = []
  const focusAsks: string[] = []
  const ok = (): Promise<GroupsReply> => Promise.resolve({ ok: true, seq: 2 })
  const handlers = paneCommandHandlers({
    state: () => state,
    view: () => paneView(state.groups, state.activeId, state.zoomed, () => auto),
    dispatch: (a) => {
      state = tabsReducer(state, a)
    },
    place: (i: PlaceIntent) => (sent.push(['place', i]), ok()),
    remove: (tabId) => (sent.push(['remove', tabId]), ok()),
    dissolve: (groupId) => (sent.push(['dissolve', groupId]), ok()),
    resize: (groupId, splitId, sizes) => (sent.push(['resize', { groupId, splitId, sizes }]), ok()),
    intend: (tabId, intent) => intents.push([tabId, intent]),
    keptShown: (tabId) => () => sent.push(['kept', tabId]),
    openSplit: (tabId, edge) => sent.push(['split', { tabId, edge }]),
    openBeside: (tabId, edge) => sent.push(['beside', { tabId, edge }]),
    minShare: () => 0.1,
    report: (m) => reports.push(m),
    focusPane: (tabId) => focusAsks.push(tabId)
  })
  return { handlers, sent, intents, reports, focusAsks, state: () => state }
}

describe('pane commands', () => {
  it('moves the focus to the spatial neighbour, no wrap', () => {
    const h = harness('b')
    h.handlers['pane.focusRight']!()
    expect(h.state().activeId).toBe('c')
    h.handlers['pane.focusDown']!()
    expect(h.state().activeId).toBe('d')
    h.handlers['pane.focusLeft']!()
    expect(h.state().activeId).toBe('b')
    // At the group's edge: nothing.
    h.handlers['pane.focusLeft']!()
    expect(h.state().activeId).toBe('b')
    expect(h.sent).toEqual([])
  })

  it('a focus chord turns the keys back on after D3 took them off', () => {
    const h = harness('c', [{ type: 'removed', tabId: 'c', gen: 1 }])
    expect(h.state().keysOff).toBe(true)
    const focused = h.state().activeId
    // At an edge with no neighbour: the same pane gets the keys back.
    h.handlers['pane.focusRight']!()
    expect(h.state().keysOff).toBe(false)
    expect(h.state().activeId).toBe(focused)
  })

  it('zoom toggles per view; a focus chord unzooms first; not while auto-zoomed', async () => {
    const h = harness('c')
    h.handlers['pane.zoom']!()
    expect(h.state().zoomed).toEqual({ g: 'c' })
    h.handlers['pane.zoom']!()
    expect(h.state().zoomed).toEqual({})
    h.handlers['pane.zoom']!()
    h.handlers['pane.focusLeft']!()
    expect(h.state().zoomed).toEqual({})
    expect(h.state().activeId).toBe('b')
    const narrow = harness('c', [], true)
    narrow.handlers['pane.zoom']!()
    expect(narrow.state().zoomed).toEqual({})
    expect(narrow.reports).toHaveLength(1)
  })

  it('move out (Ungroup) keeps the tab the view looks at and asks main; nothing for a plain tab', () => {
    const h = harness('d')
    h.handlers['pane.moveOut']!()
    expect(h.intents).toEqual([['d', 'stay']])
    expect(h.sent).toEqual([['remove', 'd']])
    const p = harness('a')
    p.handlers['pane.moveOut']!()
    expect(p.sent).toEqual([])
  })

  it('resize sends one resize of the nearest split; none while zoomed', () => {
    const h = harness('b')
    h.handlers['pane.resizeRight']!()
    expect(h.sent).toEqual([['resize', { groupId: 'g', splitId: 's1', sizes: [expect.closeTo(0.55, 9), expect.closeTo(0.45, 9)] }]])
    const z = harness('b', [{ type: 'zoom', groupId: 'g', tabId: 'b' }])
    z.handlers['pane.resizeRight']!()
    expect(z.sent).toEqual([])
  })

  it('move pane places it past its neighbour, marked stay', () => {
    const h = harness('b')
    h.handlers['pane.moveRight']!()
    expect(h.intents).toEqual([['b', 'stay']])
    expect(h.sent).toEqual([['place', { tabId: 'b', at: 'c', edge: 'right' }]])
  })

  it('equalize sends one resize per uneven split (D16); ungroup dissolves', () => {
    const uneven: TabGroup = { id: 'g', root: { ...G.root, sizes: [0.7, 0.3] } }
    const h = harness('b', [{ type: 'groups', snapshot: { seq: 2, order: ['a', 'b', 'c', 'd'], groups: [uneven] } }])
    h.handlers['pane.equalize']!()
    expect(h.sent).toEqual([['resize', { groupId: 'g', splitId: 's1', sizes: [0.5, 0.5] }]])
    h.handlers['pane.ungroup']!()
    expect(h.sent.at(-1)).toEqual(['dissolve', 'g'])
  })

  describe('D23 R1: keys off, commands on the focused pane do nothing', () => {
    // c closed in another view: the view shows d (the pane that took c's space) with the keys off.
    const off = () => {
      const h = harness('c', [{ type: 'removed', tabId: 'c', gen: 1 }])
      expect(h.state().keysOff).toBe(true)
      return h
    }
    it.each([
      ['split', ['pane.splitRight', 'pane.splitDown']],
      ['show beside', ['pane.showBesideRight', 'pane.showBesideDown']],
      ['move out', ['pane.moveOut']],
      ['zoom', ['pane.zoom']],
      ['resize', ['pane.resizeLeft', 'pane.resizeRight', 'pane.resizeUp', 'pane.resizeDown']],
      ['move', ['pane.moveLeft', 'pane.moveRight', 'pane.moveUp', 'pane.moveDown']]
    ])('%s', (_family, names) => {
      const h = off()
      const before = h.state()
      for (const n of names) h.handlers[n]!()
      expect(h.sent).toEqual([])
      expect(h.intents).toEqual([])
      expect(h.state()).toBe(before)
    })
    it('the same commands act once the keys are back on', () => {
      const h = off()
      h.handlers['pane.focusUp']!()
      expect(h.state().keysOff).toBe(false)
      h.handlers['pane.zoom']!()
      expect(Object.keys(h.state().zoomed)).toEqual(['g'])
    })
  })

  // design-split-pages.md §4 "Chords from a frame name their tab": a chord typed in a page frame runs
  // for that frame's tab. The shell picked it just before, but the state still names the pane the
  // person left (TabsPane's state ref is written in an effect, the chord runs at once).
  describe('a chord from a frame acts on the tab it names, not activeId', () => {
    it('focus moves from the target, not from the stale active pane', () => {
      const h = harness('d')
      h.handlers['pane.focusRight']!({ tabId: 'b' })
      expect(h.state().activeId).toBe('c')
      const u = harness('b')
      u.handlers['pane.focusUp']!({ tabId: 'd' })
      expect(u.state().activeId).toBe('c')
    })

    // The external review's CRITICAL, round 4: the chord typed in frame b (c's pane still active in
    // the state) after the check picked b's pane: the pick and the chord's move back to c leave the
    // selection where it began, so the selection's effects alone would never move the keys out of b's
    // frame. The destination is asked for the keys explicitly, every time a focus chord moves.
    it('asks the destination for the keys even when the selection ends where it began', () => {
      const h = harness('c')
      const before = h.state().activeId
      // The state still names c: the check's pick of b has not reached it (TabsPane's state ref).
      h.handlers['pane.focusRight']!({ tabId: 'b' })
      expect(h.state().activeId).toBe(before)
      expect(h.focusAsks).toEqual(['c'])
      const m = harness('b')
      m.handlers['pane.focusRight']!()
      m.handlers['pane.focusDown']!()
      expect(m.focusAsks).toEqual(['c', 'd'])
    })

    it('a focus chord at the edge asks nothing while the keys are on; with them off, the pane it stays on', () => {
      const h = harness('b')
      h.handlers['pane.focusLeft']!()
      h.handlers['pane.focusLeft']!({ tabId: 'b' })
      expect(h.focusAsks).toEqual([])
      const off = harness('c', [{ type: 'removed', tabId: 'c', gen: 1 }])
      const stays = off.state().activeId!
      off.handlers['pane.focusRight']!()
      expect(off.focusAsks).toEqual([stays])
      // A plain tab (no group) with the keys on: nothing to move to, nothing asked.
      const plain = harness('a')
      plain.handlers['pane.focusRight']!()
      expect(plain.focusAsks).toEqual([])
    })

    it('move out, zoom, resize and move act on the target', () => {
      const h = harness('b')
      h.handlers['pane.moveOut']!({ tabId: 'd' })
      expect(h.intents).toEqual([['d', 'stay']])
      expect(h.sent).toEqual([['remove', 'd']])
      const z = harness('b')
      z.handlers['pane.zoom']!({ tabId: 'c' })
      expect(z.state().zoomed).toEqual({ g: 'c' })
      const r = harness('b')
      r.handlers['pane.resizeDown']!({ tabId: 'c' })
      expect(r.sent).toEqual([['resize', { groupId: 'g', splitId: 's2', sizes: [expect.closeTo(0.55, 9), expect.closeTo(0.45, 9)] }]])
      const m = harness('b')
      m.handlers['pane.moveUp']!({ tabId: 'd' })
      expect(m.intents).toEqual([['d', 'stay']])
      expect(m.sent).toEqual([['place', { tabId: 'd', at: 'c', edge: 'up' }]])
    })

    it('split right / down and show beside open at the target', () => {
      const h = harness('b')
      h.handlers['pane.splitRight']!({ tabId: 'c' })
      h.handlers['pane.splitDown']!()
      h.handlers['pane.showBesideDown']!({ tabId: 'd' })
      expect(h.sent).toEqual([
        ['split', { tabId: 'c', edge: 'right' }],
        ['split', { tabId: 'b', edge: 'down' }],
        ['beside', { tabId: 'd', edge: 'down' }]
      ])
    })

    it('a page tab splits and shows beside like any other (no refusal text for it any more)', () => {
      const page: TabInfo = { id: 'p', kind: 'page', cwd: '/w', gen: 1 }
      const h = harness('p', [{ type: 'added', tab: page } as TabsAction])
      h.handlers['pane.splitRight']!({ tabId: 'p' })
      h.handlers['pane.showBesideRight']!({ tabId: 'p' })
      expect(h.sent).toEqual([
        ['split', { tabId: 'p', edge: 'right' }],
        ['beside', { tabId: 'p', edge: 'right' }]
      ])
      expect(h.reports).toEqual([])
    })

    it('Close Tab and the flag act on the target; with no target on activeId; with the keys off on nothing', () => {
      const run = (selected: string, extra: TabsAction[] = []) => {
        const state = [
          { type: 'loaded', tabs: ['a', 'b', 'c', 'd'].map(tab) } as TabsAction,
          { type: 'groups', snapshot: { seq: 1, order: ['a', 'b', 'c', 'd'], groups: [G] } } as TabsAction,
          { type: 'selected', tabId: selected } as TabsAction,
          ...extra
        ].reduce(tabsReducer, initialTabsState)
        const log: string[] = []
        const handlers = activeTabHandlers({ state: () => state, close: (id) => log.push(`close ${id}`), toggleFlag: (id) => log.push(`flag ${id}`) })
        return { handlers, log }
      }
      const h = run('b')
      h.handlers['tab.close']!({ tabId: 'c' })
      h.handlers[TOGGLE_FLAG_COMMAND]!({ tabId: 'd' })
      h.handlers['tab.close']!()
      expect(h.log).toEqual(['close c', 'flag d', 'close b'])
      const off = run('c', [{ type: 'removed', tabId: 'c', gen: 1 }])
      off.handlers['tab.close']!()
      off.handlers[TOGGLE_FLAG_COMMAND]!()
      expect(off.log).toEqual([])
    })

    // The final review's MAJOR: the person clicks into the file beside Claude, the shell cannot prove
    // it and blurs the frame (keys on nothing), and their Cmd+W, typed believing they are in the file,
    // is a shell keydown with no target. It acted on `activeId`, the Claude pane: with the close
    // question off, the session ended at once. The refusal now puts the view keys off.
    it('after a refused frame focus, Cmd+W, the flag and the pane commands act on nothing until the person picks a pane', () => {
      const h = harness('b', [{ type: 'focusRefused' }])
      expect([h.state().activeId, h.state().keysOff, h.state().focusRefused]).toEqual(['b', true, true])
      const log: string[] = []
      const active = activeTabHandlers({ state: h.state, close: (id) => log.push(`close ${id}`), toggleFlag: (id) => log.push(`flag ${id}`) })
      active['tab.close']!()
      active[TOGGLE_FLAG_COMMAND]!()
      const before = h.state()
      for (const n of ['pane.splitRight', 'pane.showBesideDown', 'pane.moveOut', 'pane.zoom', 'pane.resizeRight', 'pane.moveRight']) h.handlers[n]!()
      expect([log, h.sent, h.intents, h.state()]).toEqual([[], [], [], before])
      // A pane chord typed in the shell is the person's pick: the keys come back (here to c, right of b).
      h.handlers['pane.focusRight']!()
      expect([h.state().activeId, h.state().keysOff, h.state().focusRefused, h.focusAsks]).toEqual(['c', false, false, ['c']])
      active['tab.close']!()
      expect(log).toEqual(['close c'])
    })

    it("main's chord runs for the frame main saw it typed in while that frame keeps the keys, for activeId with no frame only from a webview panel, and not at all for a blurred one", () => {
      const fromPage = (tab: string | undefined) => ({ from: 'page-tab' as const, tab })
      const webview = { from: 'webview' as const }
      expect(chordTarget({ tab: 'page-1' }, fromPage('page-1'))).toEqual({ tabId: 'page-1' })
      expect(chordTarget({ tab: 'page-1' }, webview)).toEqual({ tabId: 'page-1' })
      expect(chordTarget('none', webview)).toEqual({})
      expect(chordTarget('blurred', fromPage('page-1'))).toBeNull()
      expect(chordTarget('blurred', webview)).toBeNull()
      // The external review's CRITICAL: Cmd+W typed in a file frame the window blur's check refused
      // before the chord arrived finds no frame with the keys; it is dropped, never run for the
      // active tab (the Claude pane the outline shows).
      expect(chordTarget('none', fromPage('page-1'))).toBeNull()
      // Round 2: Cmd+W typed in page A, page B took the keyboard before the chord got here: the
      // check finds B's frame, which is not where the person typed it. Dropped, B stays open.
      expect(chordTarget({ tab: 'page-2' }, fromPage('page-1'))).toBeNull()
      // A page tab's chord that names no tab names none of them.
      expect(chordTarget({ tab: 'page-1' }, fromPage(undefined))).toBeNull()
    })

    describe('HeldChordKeys: a forwarded pane chord\'s key held on never reaches the terminal it moved to', () => {
      const ev = (key: string, code: string, repeat: boolean, mods: Partial<{ ctrlKey: boolean; altKey: boolean; metaKey: boolean; shiftKey: boolean }> = {}) => ({
        key,
        code,
        repeat,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        metaKey: false,
        ...mods
      })

      it("swallows the held key's auto-repeats, modifiers up or still down, until its keyup", () => {
        const h = new HeldChordKeys()
        h.hold('ctrl+alt+left')
        // Ctrl and Alt let go first, the arrow still down: its repeats are the chord's, not typing.
        expect(h.swallows(ev('ArrowLeft', 'ArrowLeft', true))).toBe(true)
        expect(h.swallows(ev('ArrowLeft', 'ArrowLeft', true, { ctrlKey: true, altKey: true }))).toBe(true)
        // Another key is the person's.
        expect(h.swallows(ev('ArrowRight', 'ArrowRight', true))).toBe(false)
        expect(h.swallows(ev('a', 'KeyA', false))).toBe(false)
        h.released(ev('ArrowLeft', 'ArrowLeft', false))
        expect(h.swallows(ev('ArrowLeft', 'ArrowLeft', true))).toBe(false)
      })

      it('holds the physical key: on Dvorak the repeat of the key held after Ctrl+Alt+H is a d', () => {
        const h = new HeldChordKeys()
        // Dvorak: the key at KeyH types d; with Alt the chord names it by its code, h.
        h.hold('ctrl+alt+h', 'KeyH')
        expect(h.swallows(ev('d', 'KeyH', true, { ctrlKey: true, altKey: true }))).toBe(true)
        // Ctrl and Alt let go: the same key repeats as d. Without the code it went to the terminal.
        expect(h.swallows(ev('d', 'KeyH', true))).toBe(true)
        // Another key is the person's.
        expect(h.swallows(ev('h', 'KeyJ', false))).toBe(false)
        h.released(ev('d', 'KeyH', false))
        expect(h.swallows(ev('d', 'KeyH', true))).toBe(false)
        // A fresh press of the held key ends the hold, by code too.
        h.hold('ctrl+alt+h', 'KeyH')
        expect(h.swallows(ev('d', 'KeyH', false))).toBe(false)
        expect(h.swallows(ev('d', 'KeyH', true))).toBe(false)
        // A code that does not look like one is not held; the chord's key still is.
        h.hold('ctrl+alt+left', 'Arrow Left!')
        expect(h.swallows(ev('ArrowLeft', 'ArrowLeft', true))).toBe(true)
        h.clear()
        expect(h.swallows(ev('ArrowLeft', 'ArrowLeft', true))).toBe(false)
      })

      it('a fresh press (its keyup went to the frame) or a window blur ends the hold', () => {
        const h = new HeldChordKeys()
        h.hold('meta+alt+h')
        // macOS: Alt+H types a symbol, the chord names the key by its code.
        expect(h.swallows(ev('˙', 'KeyH', true, { altKey: true }))).toBe(true)
        expect(h.swallows(ev('h', 'KeyH', false))).toBe(false)
        expect(h.swallows(ev('h', 'KeyH', true))).toBe(false)
        h.hold('ctrl+alt+down')
        h.clear()
        expect(h.swallows(ev('ArrowDown', 'ArrowDown', true))).toBe(false)
        // Nothing to hold in a chord that cannot be taken apart; a lone modifier is no key.
        h.hold('')
        expect(h.swallows(ev('Control', 'ControlLeft', true, { ctrlKey: true }))).toBe(false)
      })

      it('the chord pressed twice in a frame: one fresh press ends every hold of its key (round 3)', () => {
        const h = new HeldChordKeys()
        // Twice in the frame, both keyups there: nothing released here.
        h.hold('ctrl+alt+left', 'ArrowLeft')
        h.hold('ctrl+alt+left', 'ArrowLeft')
        // The same key held by name only (the web shell's page sent no code), also matched by the press.
        h.hold('ctrl+alt+left')
        expect(h.swallows(ev('ArrowLeft', 'ArrowLeft', true))).toBe(true)
        // The person clicked a terminal and presses the arrow there: a fresh press, then its repeats,
        // all theirs. A record left behind swallowed every repeat after the first press.
        expect(h.swallows(ev('ArrowLeft', 'ArrowLeft', false))).toBe(false)
        expect(h.swallows(ev('ArrowLeft', 'ArrowLeft', true))).toBe(false)
        expect(h.swallows(ev('ArrowLeft', 'ArrowLeft', true))).toBe(false)
        // A hold of another key is untouched by that press.
        h.hold('ctrl+alt+right', 'ArrowRight')
        h.hold('ctrl+alt+left', 'ArrowLeft')
        expect(h.swallows(ev('ArrowLeft', 'ArrowLeft', false))).toBe(false)
        expect(h.swallows(ev('ArrowRight', 'ArrowRight', true))).toBe(true)
      })
    })
  })

  it('tells the person what a refusal means', () => {
    expect(refusalText('full')).toBe('A split holds at most 8 panes.')
    expect(refusalText('stack-full')).toBe('A group holds at most 16 tabs.')
    expect(refusalText('too-many-groups')).toMatch(/32 groups and splits/)
    expect(refusalText('not-a-pane')).toMatch(/cannot be grouped or split/)
    expect(refusalText('grouped')).toMatch(/already in a group or a split/)
    expect(refusalText('not-a-stack')).toMatch(/join a group, not a split/)
    expect(refusalText('in-stack')).toMatch(/is in a group/)
    expect(refusalText('same-tab')).toMatch(/itself/)
    expect(refusalText('docked')).toMatch(/Terminal panel/)
    expect(refusalText('unknown-group')).toMatch(/gone/)
  })

  it('every tab kind may be a pane, a page tab included', () => {
    expect(['claude', 'shell', 'command', 'page'].map(isPaneKind)).toEqual([true, true, true, true])
    expect(isPaneKind('overlay')).toBe(false)
    expect(isPaneKind(undefined)).toBe(false)
  })
})

describe('New tab in Group (inGroupHandlers, design-split-pages.md §4)', () => {
  const table: CommandsView = {
    commands: [
      { id: 'tab.newClaude', title: 'New Claude Tab', source: 'core' },
      { id: 'tab.inGroup.tab.newClaude', title: 'New Claude Tab in Group', source: 'core' },
      { id: 'tab.inGroup.tab.newShell', title: 'New Shell Tab in Group', source: 'core' },
      { id: 'tab.inGroup.tab.newCommand.app.lg', title: 'New tab: lazygit in Group', source: 'tabCommand' },
      { id: 'tab.inGroup.bogus', title: 'junk', source: 'core' }
    ],
    conflicts: []
  }

  /** Panes sized by tab; `fits` says which edges fit for which tab. */
  function rig(
    selected: string,
    sizes: Record<string, { w: number; h: number }>,
    fits: (tabId: string, edge: string) => boolean = () => true,
    extra: TabsAction[] = []
  ) {
    const h = harness(selected, extra)
    const created: Array<[unknown, unknown]> = []
    const reports: string[] = []
    const handlers = inGroupHandlers(table, {
      state: h.state,
      paneSize: (id) => sizes[id] ?? { w: 0, h: 0 },
      fits,
      create: (what, beside) => created.push([what, beside]),
      report: (m) => reports.push(m)
    })
    return { handlers, created, reports }
  }

  it('has one handler per derived command whose base opens a tab, none for anything else', () => {
    const r = rig('a', {})
    expect(Object.keys(r.handlers)).toEqual(['tab.inGroup.tab.newClaude', 'tab.inGroup.tab.newShell', 'tab.inGroup.tab.newCommand.app.lg'])
  })

  it('opens beside the focused pane (the frame tab a chord names, else the active one): right when wider than tall, else down', () => {
    const r = rig('b', { b: { w: 800, h: 400 }, c: { w: 400, h: 300 }, d: { w: 300, h: 400 } })
    r.handlers['tab.inGroup.tab.newClaude']!()
    r.handlers['tab.inGroup.tab.newShell']!({ tabId: 'd' })
    r.handlers['tab.inGroup.tab.newCommand.app.lg']!({ tabId: 'c' })
    expect(r.created).toEqual([
      [{ kind: 'claude' }, { tabId: 'b', edge: 'right' }],
      [{ kind: 'shell' }, { tabId: 'd', edge: 'down' }],
      [{ kind: 'command', level: 'app', entryId: 'lg' }, { tabId: 'c', edge: 'right' }]
    ])
    expect(r.reports).toEqual([])
  })

  it('a square pane goes down: right only when strictly wider than tall', () => {
    expect(inGroupEdge({ w: 500, h: 500 }, () => true)).toBe('down')
    expect(inGroupEdge({ w: 501, h: 500 }, () => true)).toBe('right')
  })

  it('a plain tab forms a group beside it', () => {
    const r = rig('a', { a: { w: 1200, h: 800 } })
    r.handlers['tab.inGroup.tab.newClaude']!()
    expect(r.created).toEqual([[{ kind: 'claude' }, { tabId: 'a', edge: 'right' }]])
  })

  it('tries the other edge when the first does not fit, and refuses when neither does', () => {
    const r = rig('b', { b: { w: 800, h: 400 } }, (_id, edge) => edge === 'down')
    r.handlers['tab.inGroup.tab.newClaude']!()
    expect(r.created).toEqual([[{ kind: 'claude' }, { tabId: 'b', edge: 'down' }]])
    const none = rig('b', { b: { w: 800, h: 400 } }, () => false)
    none.handlers['tab.inGroup.tab.newClaude']!()
    expect(none.created).toEqual([])
    expect(none.reports).toEqual([TOO_SMALL_TO_SPLIT])
  })

  it('refuses when the group is full, opening nothing (main would open the tab plain)', () => {
    const ids = Array.from({ length: GROUP_CAPS.maxPanes }, (_, i) => `p${i}`)
    const full: TabGroup = { id: 'f', root: row('sf', ...ids.map(leaf)) }
    const r = rig('b', { p0: { w: 800, h: 400 } }, () => true, [
      { type: 'loaded', tabs: [...['a', 'b', 'c', 'd'], ...ids].map(tab) } as TabsAction,
      { type: 'groups', snapshot: { seq: 2, order: ['a', 'b', 'c', 'd', ...ids], groups: [G, full] } } as TabsAction
    ])
    r.handlers['tab.inGroup.tab.newClaude']!({ tabId: 'p0' })
    expect(r.created).toEqual([])
    expect(r.reports).toEqual([refusalText('full')])
  })

  it('a tab group member is a plain tab here, however many members its group has (main makes a split of it)', () => {
    const ids = Array.from({ length: GROUP_CAPS.maxPanes + 1 }, (_, i) => `p${i}`)
    const big: TabGroup = { id: 'k', kind: 'stack', root: row('sk', ...ids.map(leaf)) }
    const r = rig('b', { p0: { w: 800, h: 400 } }, () => true, [
      { type: 'loaded', tabs: [...['a', 'b', 'c', 'd'], ...ids].map(tab) } as TabsAction,
      { type: 'groups', snapshot: { seq: 2, order: ['a', 'b', 'c', 'd', ...ids], groups: [G, big] } } as TabsAction
    ])
    r.handlers['tab.inGroup.tab.newClaude']!({ tabId: 'p0' })
    expect(r.created).toEqual([[{ kind: 'claude' }, { tabId: 'p0', edge: 'right' }]])
    expect(r.reports).toEqual([])
  })

  it('does nothing with the keys off', () => {
    const r = rig('c', { c: { w: 800, h: 400 } }, () => true, [{ type: 'removed', tabId: 'c', gen: 1 } as TabsAction])
    r.handlers['tab.inGroup.tab.newClaude']!()
    r.handlers['tab.inGroup.tab.newClaude']!({ tabId: 'b' })
    expect(r.created).toEqual([])
  })
})

describe('New tab in Split inside a tab group: the caps count the group’s tabs and the member’s panes', () => {
  const table: CommandsView = { commands: [{ id: 'tab.inGroup.tab.newShell', title: 'New Shell Tab in Split', source: 'core' }], conflicts: [] }
  const rigWith = (selected: string, groups: TabGroup[], order: string[]) => {
    const h = harness(selected, [{ type: 'groups', snapshot: { seq: 2, order, groups } } as TabsAction])
    const created: unknown[] = []
    const reports: string[] = []
    const handlers = inGroupHandlers(table, {
      state: h.state,
      paneSize: () => ({ w: 800, h: 400 }),
      fits: () => true,
      create: (what, beside) => created.push(beside),
      report: (m) => reports.push(m)
    })
    return { handlers, created, reports }
  }
  const fill = (p: string, n: number): PaneNode[] => Array.from({ length: n }, (_, i) => leaf(`${p}${i}`))

  it('beside a tab member or a split member’s pane while there is room', () => {
    const groups: TabGroup[] = [{ id: 'k', kind: 'stack', root: row('r', leaf('b'), row('m', leaf('c'), leaf('d'))) }]
    for (const t of ['b', 'c']) {
      const r = rigWith(t, groups, ['a', 'b', 'c', 'd'])
      r.handlers['tab.inGroup.tab.newShell']!()
      expect(r.created).toEqual([{ tabId: t, edge: 'right' }])
      expect(r.reports).toEqual([])
    }
  })

  it('one check for every new tab beside a pane (Split ▸ New tab, its chords, New tab in Split)', () => {
    const group = (...children: PaneNode[]): TabGroup[] => [{ id: 'k', kind: 'stack', root: row('r', ...children) }]
    expect(splitCapRefusal(group(leaf('b'), ...fill('x', 15)), 'b')).toBe('stack-full')
    expect(splitCapRefusal(group(leaf('b'), row('m', leaf('c'), ...fill('x', 14))), 'c')).toBe('stack-full')
    expect(splitCapRefusal(group(leaf('b'), row('m', leaf('c'), ...fill('y', 7))), 'c')).toBe('full')
    expect(splitCapRefusal(group(leaf('b'), row('m', leaf('c'), ...fill('y', 7))), 'b')).toBeUndefined()
    expect(splitCapRefusal([{ id: 'g', root: row('s', ...fill('z', 8)) }], 'z0')).toBe('full')
    expect(splitCapRefusal([], 'a')).toBeUndefined()
  })

  it('refused at 16 tabs in the group, and at 8 panes in the member', () => {
    const full: TabGroup[] = [{ id: 'k', kind: 'stack', root: row('r', leaf('b'), ...fill('x', 15)) }]
    const r = rigWith('b', full, ['a', 'b', 'c', 'd'])
    r.handlers['tab.inGroup.tab.newShell']!()
    expect(r.created).toEqual([])
    expect(r.reports).toEqual([refusalText('stack-full')])
    const wide: TabGroup[] = [{ id: 'k', kind: 'stack', root: row('r', leaf('b'), row('m', leaf('c'), ...fill('y', 7))) }]
    const w = rigWith('c', wide, ['a', 'b', 'c', 'd'])
    w.handlers['tab.inGroup.tab.newShell']!()
    expect(w.reports).toEqual([refusalText('full')])
    // The group's other member has room of its own: it may still split.
    const b = rigWith('b', wide, ['a', 'b', 'c', 'd'])
    b.handlers['tab.inGroup.tab.newShell']!()
    expect(b.created).toEqual([{ tabId: 'b', edge: 'right' }])
  })
})

describe('pane commands on a tab group’s split member: a split of its own inside the group', () => {
  // a, then tab group k = [b, member m = row[ c | d ]].
  const KM: TabGroup = { id: 'k', kind: 'stack', root: row('r', leaf('b'), { id: 'm', dir: 'row', children: [leaf('c'), leaf('d')], sizes: [0.7, 0.3] }) }
  const onMember = (selected: string) => harness(selected, [{ type: 'groups', snapshot: { seq: 2, order: ['a', 'b', 'c', 'd'], groups: [KM] } } as TabsAction])

  it('zoom keys by the member; focus chords move inside it; equalize resizes it in its group', () => {
    const h = onMember('c')
    h.handlers['pane.zoom']!()
    expect(h.state().zoomed).toEqual({ m: 'c' })
    h.handlers['pane.zoom']!()
    expect(h.state().zoomed).toEqual({})
    h.handlers['pane.focusRight']!()
    expect(h.state().activeId).toBe('d')
    h.handlers['pane.focusRight']!()
    expect(h.state().activeId).toBe('d')
    h.handlers['pane.equalize']!()
    expect(h.sent).toEqual([['resize', { groupId: 'k', splitId: 'm', sizes: [0.5, 0.5] }]])
  })

  it('a focus chord unzooms the member first', () => {
    const h = onMember('c')
    h.handlers['pane.zoom']!()
    h.handlers['pane.focusRight']!()
    expect(h.state().zoomed).toEqual({})
    expect(h.state().activeId).toBe('d')
  })

  it('Ungroup takes the pane out of the whole group and keeps it; Ungroup All dissolves the group', async () => {
    const h = onMember('d')
    h.handlers['pane.moveOut']!()
    expect(h.intents).toEqual([['d', 'stay']])
    await Promise.resolve()
    await Promise.resolve()
    expect(h.sent).toEqual([
      ['remove', 'd'],
      ['kept', 'd']
    ])
    h.handlers['pane.ungroup']!()
    expect(h.sent.at(-1)).toEqual(['dissolve', 'k'])
  })
})

describe('pane commands on a tab group member: a plain tab, except Ungroup', () => {
  // A plain a, then the tab group (stack) k = [b, c, d].
  const K: TabGroup = { id: 'k', kind: 'stack', root: row('r', leaf('b'), leaf('c'), leaf('d')) }
  const onStack = (selected: string) => harness(selected, [{ type: 'groups', snapshot: { seq: 2, order: ['a', 'b', 'c', 'd'], groups: [K] } } as TabsAction])

  it('zoom, equalize, resize and move do nothing; focus chords find no neighbour', () => {
    const h = onStack('c')
    for (const n of ['pane.zoom', 'pane.equalize', 'pane.resizeRight', 'pane.moveRight', 'pane.moveLeft']) h.handlers[n]!()
    expect(h.sent).toEqual([])
    expect(h.state().zoomed).toEqual({})
    h.handlers['pane.focusRight']!()
    h.handlers['pane.focusLeft']!()
    expect(h.state().activeId).toBe('c')
    expect(h.focusAsks).toEqual([])
    expect(h.reports).toEqual([])
  })

  it('size checks read a member as the whole area, as a plain tab', () => {
    const area = { width: 1000, height: 600 }
    expect(paneSizeIn([K], 'c', area)).toEqual({ w: 1000, h: 600 })
    expect(paneSizeIn([G], 'b', area)).toEqual({ w: 500, h: 600 })
    expect(paneSizeIn([G], 'a', area)).toEqual({ w: 1000, h: 600 })
    // Three members side by side would leave a third each; drawn alone, the member splits as a plain tab does.
    const cell = { width: 10, height: 20 }
    const narrow = { width: 900, height: 600 }
    expect(splitFits(paneSizeIn([K], 'c', narrow), 'right', cell)).toBe(splitFits({ w: 900, h: 600 }, 'right', cell))
  })

  it('split right / down open beside the member (main makes it a split member in place)', () => {
    const h = onStack('c')
    h.handlers['pane.splitRight']!()
    h.handlers['pane.showBesideDown']!()
    expect(h.sent).toEqual([
      ['split', { tabId: 'c', edge: 'right' }],
      ['beside', { tabId: 'c', edge: 'down' }]
    ])
  })

  it('Ungroup takes the member out and keeps it; Ungroup All dissolves the group', async () => {
    const h = onStack('c')
    h.handlers['pane.moveOut']!()
    expect(h.intents).toEqual([['c', 'stay']])
    expect(h.sent).toEqual([['remove', 'c']])
    // Once main took it out, main hears again that this view shows it (as the menu's Ungroup does).
    await Promise.resolve()
    await Promise.resolve()
    expect(h.sent).toEqual([
      ['remove', 'c'],
      ['kept', 'c']
    ])
    h.handlers['pane.ungroup']!()
    expect(h.sent.at(-1)).toEqual(['dissolve', 'k'])
  })

  it('a focus chord after the shown member closed elsewhere turns the keys back on, on the member shown', () => {
    const h = onStack('c')
    h.handlers['pane.focusRight']!()
    const off = harness('c', [
      { type: 'groups', snapshot: { seq: 2, order: ['a', 'b', 'c', 'd'], groups: [K] } } as TabsAction,
      { type: 'removed', tabId: 'c', gen: 1 } as TabsAction
    ])
    expect(off.state().activeId).toBe('d')
    expect(off.state().keysOff).toBe(true)
    off.handlers['pane.focusRight']!()
    expect(off.state().keysOff).toBe(false)
    expect(off.state().activeId).toBe('d')
    expect(off.focusAsks).toEqual(['d'])
  })
})
