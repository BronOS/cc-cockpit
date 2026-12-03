import { describe, expect, it } from 'vitest'
import { projectGroups } from '../../src/shared/tab-groups'
import { successorInGroup } from '../../src/renderer/tabs/pane-layout'
import type { TabInfo } from '../../src/shared/ipc'
import {
  headerDropAllowed,
  applyOrder,
  currentMembers,
  ignoresMainSelect,
  keepContiguous,
  paneView,
  inStack,
  paneDropAllowed,
  inSplitMember,
  memberGoneNext,
  rememberedPane,
  selectionAfterSnapshot,
  stackNext,
  stripTargets
} from '../../src/renderer/state/groups-state'
import { stripRuns } from '../../src/renderer/tabs/strip-groups'
import { initialTabsState, tabsReducer, type TabsAction, type TabsState } from '../../src/renderer/state/tabs-store'
import type { GroupsSnapshot, PaneNode, PaneSplit, TabGroup } from '../../src/shared/tab-groups'

// The split view's part of the page's tab state: snapshots by seq, the order, zoom, the remembered
// focus and D3's keys-off rule. The drawing is covered end to end (task 05).

const tab = (id: string): TabInfo => ({ id, kind: 'shell', cwd: '/w', gen: 1 })
const leaf = (t: string): PaneNode => ({ tab: t })
const row = (id: string, ...children: PaneNode[]): PaneSplit => ({ id, dir: 'row', children, sizes: children.map(() => 1 / children.length) })
const col = (id: string, ...children: PaneNode[]): PaneSplit => ({ id, dir: 'column', children, sizes: children.map(() => 1 / children.length) })
const snap = (seq: number, order: string[], groups: TabGroup[]): GroupsSnapshot => ({ seq, order, groups })
const run = (actions: TabsAction[], from: TabsState = initialTabsState): TabsState => actions.reduce(tabsReducer, from)
const ids = (s: TabsState): string[] => s.tabs.map((t) => t.id)

/** Tabs a b c d loaded, `a` selected; group g = row[b | column[c / d]]. */
const base = (): TabsState =>
  run([
    { type: 'loaded', tabs: ['a', 'b', 'c', 'd'].map(tab) },
    { type: 'groups', snapshot: snap(1, ['a', 'b', 'c', 'd'], [{ id: 'g', root: row('s1', leaf('b'), col('s2', leaf('c'), leaf('d'))) }]) }
  ])

describe('tabs store: groups', () => {
  it('applies snapshots by seq and drops older ones', () => {
    const s = base()
    expect(s.groupsSeq).toBe(1)
    const older = run([{ type: 'groups', snapshot: snap(0, ['d', 'c', 'b', 'a'], []) }], s)
    expect(older).toBe(s)
    const same = run([{ type: 'groups', snapshot: snap(1, ['d', 'c', 'b', 'a'], []) }], s)
    expect(same).toBe(s)
    const newer = run([{ type: 'groups', snapshot: snap(2, ['d', 'c', 'b', 'a'], []) }], s)
    expect(newer.groups).toEqual([])
    expect(ids(newer)).toEqual(['d', 'c', 'b', 'a'])
  })

  it('keeps a tab main has not named in the order after its neighbour', () => {
    expect(applyOrder(['a', 'x', 'b'].map(tab), ['b', 'a']).map((t) => t.id)).toEqual(['b', 'a', 'x'])
    expect(applyOrder(['x', 'a', 'b'].map(tab), ['b', 'a']).map((t) => t.id)).toEqual(['x', 'b', 'a'])
  })

  it('puts a split tab that arrives after its snapshot into its block', () => {
    // main placed e right of a (a new group) and said so before the create reply came.
    const s = run(
      [
        { type: 'groups', snapshot: snap(2, ['a', 'e', 'b', 'c', 'd'], [{ id: 'h', root: row('s3', leaf('a'), leaf('e')) }]) },
        { type: 'added', tab: tab('e') }
      ],
      run([{ type: 'loaded', tabs: ['a', 'b', 'c', 'd'].map(tab) }])
    )
    expect(ids(s)).toEqual(['a', 'e', 'b', 'c', 'd'])
    expect(s.activeId).toBe('e')
    expect(keepContiguous(['a', 'b', 'e'].map(tab), s.groups).map((t) => t.id)).toEqual(['a', 'e', 'b'])
  })

  it('remembers the last focused pane of each group', () => {
    const s = run([{ type: 'selected', tabId: 'c' }, { type: 'selected', tabId: 'a' }], base())
    expect(s.lastFocus).toEqual({ g: 'c' })
  })

  it('zooms per view; selecting a hidden member unzooms first', () => {
    const z = run([{ type: 'selected', tabId: 'c' }, { type: 'zoom', groupId: 'g', tabId: 'c' }], base())
    expect(z.zoomed).toEqual({ g: 'c' })
    // A pane not in the group, or an unknown group: nothing.
    expect(run([{ type: 'zoom', groupId: 'g', tabId: 'a' }], z)).toBe(z)
    expect(run([{ type: 'zoom', groupId: 'nope', tabId: 'c' }], z)).toBe(z)
    // Selecting the zoomed pane keeps the zoom; a hidden one unzooms.
    expect(run([{ type: 'selected', tabId: 'c' }], z).zoomed).toEqual({ g: 'c' })
    expect(run([{ type: 'selected', tabId: 'b' }], z).zoomed).toEqual({})
    // Another tab entirely: the group's zoom waits for the person's return.
    expect(run([{ type: 'selected', tabId: 'a' }], z).zoomed).toEqual({ g: 'c' })
    expect(run([{ type: 'zoom', groupId: 'g', tabId: null }], z).zoomed).toEqual({})
  })

  it('drops a zoom whose pane left the group', () => {
    const z = run([{ type: 'zoom', groupId: 'g', tabId: 'c' }], base())
    const s = run([{ type: 'groups', snapshot: snap(2, ['a', 'b', 'd', 'c'], [{ id: 'g', root: row('s1', leaf('b'), leaf('d')) }]) }], z)
    expect(s.zoomed).toEqual({})
  })

  describe('D3: the focused pane leaves', () => {
    it('own close: the pane that took its space, keys on', () => {
      const s = run([{ type: 'selected', tabId: 'c' }, { type: 'closed', tabId: 'c', own: true }], base())
      expect(s.activeId).toBe('d')
      expect(s.keysOff).toBe(false)
      // The leaf left this view's copy at once (no "starting" pane for a closed tab).
      expect(s.groups[0]!.root).toEqual(expect.objectContaining({ children: [leaf('b'), leaf('d')] }))
    })

    it('a close from elsewhere: same pane, keys off until a click or a chord', () => {
      const s = run([{ type: 'selected', tabId: 'c' }, { type: 'removed', tabId: 'c', gen: 1 }], base())
      expect(s.activeId).toBe('d')
      expect(s.keysOff).toBe(true)
      expect(run([{ type: 'keysOn' }], s).keysOff).toBe(false)
      // A selection (a click on a pane, the strip) turns them on too.
      expect(run([{ type: 'selected', tabId: 'd' }], s).keysOff).toBe(false)
    })

    // The final review's MAJOR: a frame the focus check refused leaves the keys on nothing, and the
    // view goes keys off with the selection kept, marked as the refusal's kind (a frame clicked into
    // with evidence may pick, frame-focus.ts). D3's kind is never turned into it, and a D3 change
    // after a refusal makes the keys off D3's.
    it("a refused frame focus: keys off, selection kept, the refusal's kind until the keys come back", () => {
      const s = run([{ type: 'selected', tabId: 'c' }, { type: 'focusRefused' }], base())
      expect([s.activeId, s.keysOff, s.focusRefused]).toEqual(['c', true, true])
      expect(run([{ type: 'selected', tabId: 'b' }], s)).toMatchObject({ activeId: 'b', keysOff: false, focusRefused: false })
      expect(run([{ type: 'keysOn' }], s)).toMatchObject({ activeId: 'c', keysOff: false, focusRefused: false })
      expect(run([{ type: 'selected', tabId: 'c' }], s)).toMatchObject({ activeId: 'c', keysOff: false, focusRefused: false })
      // The focused pane closed elsewhere after the refusal: D3's keys off from then on.
      expect(run([{ type: 'removed', tabId: 'c', gen: 1 }], s)).toMatchObject({ activeId: 'd', keysOff: true, focusRefused: false })
      // Already keys off by D3: a refusal changes nothing.
      const d3 = run([{ type: 'selected', tabId: 'c' }, { type: 'removed', tabId: 'c', gen: 1 }], base())
      expect(run([{ type: 'focusRefused' }], d3)).toBe(d3)
      // No tab at all: nothing to take the keys from.
      expect(run([{ type: 'focusRefused' }], initialTabsState)).toBe(initialTabsState)
    })

    // The D3 exception: main's `tabs.exitFocus` (the person ended the pane with their own keys here).
    it('exitFocus after the pane went: the named pane of the shown group, keys on', () => {
      const s = run([{ type: 'selected', tabId: 'c' }, { type: 'removed', tabId: 'c', gen: 1 }], base())
      expect([s.activeId, s.keysOff]).toEqual(['d', true])
      expect(run([{ type: 'exitFocus', tabId: 'b', closed: 'c' }], s)).toMatchObject({ activeId: 'b', keysOff: false })
      // The pane that took its space is named: keys on there.
      expect(run([{ type: 'exitFocus', tabId: 'd', closed: 'c' }], s)).toMatchObject({ activeId: 'd', keysOff: false })
      // Not of the shown group, unknown, or the closed tab still held: nothing.
      expect(run([{ type: 'exitFocus', tabId: 'a', closed: 'c' }], s)).toBe(s)
      expect(run([{ type: 'exitFocus', tabId: 'zz', closed: 'c' }], s)).toBe(s)
      const held = run([{ type: 'selected', tabId: 'c' }], base())
      expect(run([{ type: 'exitFocus', tabId: 'b', closed: 'c' }], held)).toBe(held)
      // The person acted since (keys on): theirs stays.
      const acted = run([{ type: 'keysOn' }], s)
      expect(run([{ type: 'exitFocus', tabId: 'b', closed: 'c' }], acted)).toBe(acted)
    })

    it('exitFocus after a dissolve: the tab left plain', () => {
      const two = run([
        { type: 'loaded', tabs: ['a', 'b', 'c'].map(tab) },
        { type: 'groups', snapshot: snap(1, ['a', 'b', 'c'], [{ id: 'g', root: row('s1', leaf('b'), leaf('c')) }]) },
        { type: 'selected', tabId: 'c' },
        { type: 'groups', snapshot: snap(2, ['a', 'b'], []) },
        { type: 'removed', tabId: 'c', gen: 1 }
      ])
      expect([two.activeId, two.keysOff]).toEqual(['b', true])
      expect(run([{ type: 'exitFocus', tabId: 'b', closed: 'c' }], two)).toMatchObject({ activeId: 'b', keysOff: false })
      expect(run([{ type: 'exitFocus', tabId: 'a', closed: 'c' }], two)).toBe(two)
    })

    it('a plain tab closed elsewhere keeps the strip rule', () => {
      const s = run([{ type: 'removed', tabId: 'a', gen: 1 }], base())
      expect(s.activeId).toBe('b')
      expect(s.keysOff).toBe(false)
    })

    it('D24: moved out elsewhere: the same tab, now plain, keys off', () => {
      const s = run(
        [
          { type: 'selected', tabId: 'b' },
          { type: 'groups', snapshot: snap(2, ['a', 'c', 'd', 'b'], [{ id: 'g', root: col('s2', leaf('c'), leaf('d')) }]) }
        ],
        base()
      )
      expect(s.activeId).toBe('b')
      expect(s.keysOff).toBe(true)
    })

    it('D24: moved into another group elsewhere: what is left of the old group, keys off', () => {
      const s = run(
        [
          { type: 'selected', tabId: 'b' },
          {
            type: 'groups',
            snapshot: snap(2, ['a', 'b', 'c', 'd'], [
              { id: 'g', root: col('s2', leaf('c'), leaf('d')) },
              { id: 'h', root: row('s4', leaf('a'), leaf('b')) }
            ])
          }
        ],
        base()
      )
      expect(['c', 'd']).toContain(s.activeId)
      expect(s.keysOff).toBe(true)
    })

    it('own move out: the pane that took its space, keys on', () => {
      const s = run(
        [
          { type: 'selected', tabId: 'b' },
          {
            type: 'groups',
            snapshot: snap(2, ['a', 'c', 'd', 'b'], [{ id: 'g', root: col('s2', leaf('c'), leaf('d')) }]),
            intent: { b: 'leave' }
          }
        ],
        base()
      )
      expect(['c', 'd']).toContain(s.activeId)
      expect(s.keysOff).toBe(false)
    })

    it('own placement elsewhere in the group tree: stays on the tab', () => {
      const s = run(
        [
          { type: 'selected', tabId: 'b' },
          {
            type: 'groups',
            snapshot: snap(2, ['a', 'b', 'c', 'd'], [
              { id: 'g', root: col('s2', leaf('c'), leaf('d')) },
              { id: 'h', root: row('s4', leaf('a'), leaf('b')) }
            ]),
            intent: { b: 'stay' }
          }
        ],
        base()
      )
      expect(s.activeId).toBe('b')
      expect(s.keysOff).toBe(false)
    })

    it('a snapshot that beats the close event: the pane that took its space, keys off', () => {
      const s = run(
        [
          { type: 'selected', tabId: 'd' },
          { type: 'groups', snapshot: snap(2, ['a', 'b', 'c'], [{ id: 'g', root: row('s1', leaf('b'), leaf('c')) }]) },
          { type: 'removed', tabId: 'd', gen: 1 }
        ],
        base()
      )
      expect(s.activeId).toBe('c')
      expect(s.keysOff).toBe(true)
    })

    it('D22: a dissolve keeps the same terminal; keys off only when it came from elsewhere', () => {
      const two = run([
        { type: 'loaded', tabs: ['x', 'y'].map(tab) },
        { type: 'groups', snapshot: snap(1, ['x', 'y'], [{ id: 'g', root: row('s', leaf('x'), leaf('y')) }]) },
        { type: 'selected', tabId: 'x' }
      ])
      // Elsewhere (x or y moved out, or an Ungroup: a snapshot cannot tell them apart).
      const elsewhere = run([{ type: 'groups', snapshot: snap(2, ['y', 'x'], []) }], two)
      expect(elsewhere.activeId).toBe('x')
      expect(elsewhere.keysOff).toBe(true)
      // Own Ungroup here.
      const own = run([{ type: 'groups', snapshot: snap(2, ['x', 'y'], []), intent: { x: 'stay' } }], two)
      expect(own.activeId).toBe('x')
      expect(own.keysOff).toBe(false)
      // Own move of the other pane out here.
      const other = run([{ type: 'groups', snapshot: snap(2, ['x', 'y'], []), intent: { y: 'leave' } }], two)
      expect(other.activeId).toBe('x')
      expect(other.keysOff).toBe(false)
      // Own move of this pane out: the one left, keys on.
      const mine = run([{ type: 'groups', snapshot: snap(2, ['y', 'x'], []), intent: { x: 'leave' } }], two)
      expect(mine.activeId).toBe('y')
      expect(mine.keysOff).toBe(false)
    })

    it('D22: an Ungroup elsewhere of a bigger group: same terminal, keys off', () => {
      const s = run([{ type: 'selected', tabId: 'c' }, { type: 'groups', snapshot: snap(2, ['a', 'b', 'c', 'd'], []) }], base())
      expect(s.activeId).toBe('c')
      expect(s.keysOff).toBe(true)
    })

    it('D24: moved from a two-pane group into another group elsewhere: the tab left behind, keys off', () => {
      const s = run(
        [
          { type: 'loaded', tabs: ['x', 'y', 'z', 'w'].map(tab) },
          {
            type: 'groups',
            snapshot: snap(1, ['x', 'y', 'z', 'w'], [
              { id: 'g', root: row('s', leaf('x'), leaf('y')) },
              { id: 'h', root: row('t', leaf('z'), leaf('w')) }
            ])
          },
          { type: 'selected', tabId: 'x' },
          { type: 'groups', snapshot: snap(2, ['y', 'z', 'w', 'x'], [{ id: 'h', root: row('t', leaf('z'), leaf('w'), leaf('x')) }]) }
        ]
      )
      expect(s.activeId).toBe('y')
      expect(s.keysOff).toBe(true)
    })

    it('D23 R2: while keys are off, main selecting a pane the view shows is ignored', () => {
      expect(ignoresMainSelect(true, ['b', 'd'], 'd')).toBe(true)
      // A tab not on screen is selected as usual; with the keys on, always.
      expect(ignoresMainSelect(true, ['b', 'd'], 'a')).toBe(false)
      expect(ignoresMainSelect(false, ['b', 'd'], 'd')).toBe(false)
    })

    it('own Ungroup keeps the selection on the same terminal, keys on', () => {
      const s = run([{ type: 'selected', tabId: 'c' }, { type: 'groups', snapshot: snap(2, ['a', 'b', 'c', 'd'], []), intent: { c: 'stay' } }], base())
      expect(s.activeId).toBe('c')
      expect(s.keysOff).toBe(false)
    })
  })

  it('selectionAfterSnapshot leaves a plain or unchanged selection alone', () => {
    const g: TabGroup[] = [{ id: 'g', root: row('s', leaf('x'), leaf('y')) }]
    expect(selectionAfterSnapshot(g, g, ['x', 'y', 'z'], 'z', undefined)).toBeUndefined()
    expect(selectionAfterSnapshot(g, g, ['x', 'y'], 'x', undefined)).toBeUndefined()
    expect(selectionAfterSnapshot(g, [], ['x', 'y'], null, undefined)).toBeUndefined()
    // A two-pane group whose selected tab closed: the one left.
    expect(selectionAfterSnapshot(g, [], ['y'], 'x', undefined)).toEqual({ activeId: 'y', keysOff: true })
  })
})

/** Tabs a b c d e loaded, `a` selected; tab group (stack) k = [b, c, d]. */
const stackBase = (): TabsState =>
  run([
    { type: 'loaded', tabs: ['a', 'b', 'c', 'd', 'e'].map(tab) },
    { type: 'groups', snapshot: snap(1, ['a', 'b', 'c', 'd', 'e'], [{ id: 'k', kind: 'stack', root: row('r', leaf('b'), leaf('c'), leaf('d')) }]) }
  ])
const stackOf = (...members: string[]): TabGroup => ({ id: 'k', kind: 'stack', root: row('r', ...members.map(leaf)) })

describe('tabs store: tab groups (stacks)', () => {
  it('paneView shows the selected member alone, as a plain tab: never as a split group', () => {
    const s = run([{ type: 'selected', tabId: 'c' }], stackBase())
    const v = paneView(s.groups, s.activeId, s.zoomed, () => false)
    expect(v.group).toBeUndefined()
    expect(v.stack?.id).toBe('k')
    expect(v.visible).toEqual(['c'])
    expect(v.zoomTab).toBeUndefined()
    // A split keeps its tiling.
    const sp = run([{ type: 'selected', tabId: 'c' }], base())
    expect(paneView(sp.groups, 'c', {}, () => false)).toMatchObject({ visible: ['b', 'c', 'd'] })
    expect(paneView(sp.groups, 'c', {}, () => false).stack).toBeUndefined()
  })

  it('picking another member replaces the shown one, and the view remembers it', () => {
    const s = run([{ type: 'selected', tabId: 'c' }, { type: 'selected', tabId: 'd' }], stackBase())
    expect(paneView(s.groups, s.activeId, s.zoomed, () => false).visible).toEqual(['d'])
    expect(s.lastFocus).toEqual({ k: 'd' })
  })

  it('a stack is never zoomed', () => {
    const s = run([{ type: 'selected', tabId: 'c' }], stackBase())
    expect(run([{ type: 'zoom', groupId: 'k', tabId: 'c' }], s)).toBe(s)
  })

  it('currentMembers: the selected member, else the one last shown, else the first held', () => {
    const s = run([{ type: 'selected', tabId: 'c' }], stackBase())
    const held = (id: string): boolean => s.tabs.some((t) => t.id === id)
    expect(currentMembers(s.groups, 'c', s.lastFocus, held).get('k')).toBe('c')
    expect(currentMembers(s.groups, 'a', s.lastFocus, held).get('k')).toBe('c')
    expect(currentMembers(s.groups, 'a', {}, held).get('k')).toBe('b')
    expect(currentMembers(s.groups, 'a', {}, (id) => id === 'd').get('k')).toBe('d')
    expect(currentMembers(s.groups, 'a', {}, () => false).has('k')).toBe(false)
    // A split: its focused pane while active, else the last focused one.
    const sp = run([{ type: 'selected', tabId: 'd' }, { type: 'selected', tabId: 'a' }], base())
    expect(currentMembers(sp.groups, 'a', sp.lastFocus, () => true).get('g')).toBe('d')
    expect(currentMembers(sp.groups, 'c', sp.lastFocus, () => true).get('g')).toBe('c')
  })

  it('the view’s own close of the shown member shows the next member, keys on', () => {
    const s = run([{ type: 'selected', tabId: 'c' }, { type: 'closed', tabId: 'c', own: true }], stackBase())
    expect(s.activeId).toBe('d')
    expect(s.keysOff).toBe(false)
    // The last member: the previous one.
    const last = run([{ type: 'selected', tabId: 'd' }, { type: 'closed', tabId: 'd', own: true }], stackBase())
    expect(last.activeId).toBe('c')
    expect(last.keysOff).toBe(false)
  })

  it('a close from elsewhere shows the next member with the keys off', () => {
    const s = run([{ type: 'selected', tabId: 'c' }, { type: 'closed', tabId: 'c' }], stackBase())
    expect(s.activeId).toBe('d')
    expect(s.keysOff).toBe(true)
    // Main's clean-exit close is from elsewhere too.
    const r = run([{ type: 'selected', tabId: 'c' }, { type: 'removed', tabId: 'c', gen: 1 }], stackBase())
    expect(r.activeId).toBe('d')
    expect(r.keysOff).toBe(true)
  })

  it('an exit the person typed here hands the successor the keys (main names it)', () => {
    const s = run([{ type: 'selected', tabId: 'c' }, { type: 'removed', tabId: 'c', gen: 1 }, { type: 'exitFocus', tabId: 'd', closed: 'c' }], stackBase())
    expect(s.activeId).toBe('d')
    expect(s.keysOff).toBe(false)
  })

  it('a snapshot without the shown member (closed elsewhere first): the next member, keys off', () => {
    const s = run(
      [{ type: 'selected', tabId: 'c' }, { type: 'groups', snapshot: snap(2, ['a', 'b', 'd', 'e'], [stackOf('b', 'd')]) }],
      stackBase()
    )
    expect(s.activeId).toBe('d')
    expect(s.keysOff).toBe(true)
  })

  it('another view’s Ungroup of the shown member: the view stays with the group on its next member, keys off', () => {
    const s = run(
      [{ type: 'selected', tabId: 'c' }, { type: 'groups', snapshot: snap(2, ['a', 'b', 'd', 'c', 'e'], [stackOf('b', 'd')]) }],
      stackBase()
    )
    expect(s.activeId).toBe('d')
    expect(s.keysOff).toBe(true)
  })

  it('the shown member moved into a split elsewhere: the next member, keys off (the view never follows)', () => {
    const s = run(
      [
        { type: 'selected', tabId: 'c' },
        { type: 'groups', snapshot: snap(2, ['a', 'b', 'd', 'c', 'e'], [stackOf('b', 'd'), { id: 'g2', root: row('s9', leaf('c'), leaf('e')) }]) }
      ],
      stackBase()
    )
    expect(s.activeId).toBe('d')
    expect(s.keysOff).toBe(true)
  })

  it('a two-member stack whose shown member goes into a split elsewhere: that tab stays, keys off (as main keeps it)', () => {
    const two = run([
      { type: 'loaded', tabs: ['a', 'b', 'c'].map(tab) },
      { type: 'groups', snapshot: snap(1, ['a', 'b', 'c'], [stackOf('a', 'b')]) },
      { type: 'selected', tabId: 'a' }
    ])
    const s = run([{ type: 'groups', snapshot: snap(2, ['b', 'a', 'c'], [{ id: 'g2', root: row('s9', leaf('a'), leaf('c')) }]) }], two)
    expect(s.activeId).toBe('a')
    expect(s.keysOff).toBe(true)
  })

  it('the stack dissolved elsewhere (Ungroup all): the shown tab stays, keys off', () => {
    const s = run([{ type: 'selected', tabId: 'c' }, { type: 'groups', snapshot: snap(2, ['a', 'b', 'c', 'd', 'e'], []) }], stackBase())
    expect(s.activeId).toBe('c')
    expect(s.keysOff).toBe(true)
  })

  it('a two-member stack whose other member closes elsewhere: the shown tab stays, now plain', () => {
    const two = run([
      { type: 'loaded', tabs: ['a', 'b', 'c'].map(tab) },
      { type: 'groups', snapshot: snap(1, ['a', 'b', 'c'], [stackOf('b', 'c')]) },
      { type: 'selected', tabId: 'b' }
    ])
    const s = run([{ type: 'closed', tabId: 'c' }, { type: 'groups', snapshot: snap(2, ['a', 'b'], []) }], two)
    expect(s.activeId).toBe('b')
    expect(s.keysOff).toBe(false)
    // The shown one closing elsewhere: the leftover tab, keys off.
    const t = run([{ type: 'groups', snapshot: snap(2, ['a', 'c'], []) }, { type: 'closed', tabId: 'b' }], two)
    expect(t.activeId).toBe('c')
    expect(t.keysOff).toBe(true)
  })

  it('the person’s own Ungroup (intent stay) keeps the ungrouped tab selected with its keys', () => {
    const s = run(
      [
        { type: 'selected', tabId: 'c' },
        { type: 'groups', snapshot: snap(2, ['a', 'b', 'd', 'c', 'e'], [stackOf('b', 'd')]), intent: { c: 'stay' } }
      ],
      stackBase()
    )
    expect(s.activeId).toBe('c')
    expect(s.keysOff).toBe(false)
  })

  it('the view’s own move out (intent leave): the next member with the keys', () => {
    const s = run(
      [
        { type: 'selected', tabId: 'c' },
        { type: 'groups', snapshot: snap(2, ['a', 'b', 'd', 'c', 'e'], [stackOf('b', 'd')]), intent: { c: 'leave' } }
      ],
      stackBase()
    )
    expect(s.activeId).toBe('d')
    expect(s.keysOff).toBe(false)
  })

  it('the view’s own move of the shown member to the Terminal panel: the next member with the keys', () => {
    const s = run([{ type: 'selected', tabId: 'd' }, { type: 'docked', tabId: 'd', dock: 'panel', own: true }], stackBase())
    // d was the last member: the previous one, never the plain tab after the stack.
    expect(s.activeId).toBe('c')
    expect(s.keysOff).toBe(false)
    const elsewhere = run([{ type: 'selected', tabId: 'd' }, { type: 'docked', tabId: 'd', dock: 'panel' }], stackBase())
    expect(elsewhere.activeId).toBe('c')
    expect(elsewhere.keysOff).toBe(true)
  })

  it('a two-member stack whose shown member is docked from another view: the other member, keys off, in either event order', () => {
    // b is the group's last member: its next one is a, its strip neighbour c (what a plain tab's dock picks).
    const two = run([
      { type: 'loaded', tabs: ['a', 'b', 'c'].map(tab) },
      { type: 'groups', snapshot: snap(1, ['a', 'b', 'c'], [stackOf('a', 'b')]) },
      { type: 'selected', tabId: 'b' }
    ])
    // Main's order: the snapshot (the group dissolved; a docked tab stays in the order), then tabs.docked.
    const s = run([{ type: 'groups', snapshot: snap(2, ['a', 'b', 'c'], []) }, { type: 'docked', tabId: 'b', dock: 'panel' }], two)
    expect(s.activeId).toBe('a')
    expect(s.keysOff).toBe(true)
    expect(s.stackLeft).toBeUndefined()
    const t = run([{ type: 'docked', tabId: 'b', dock: 'panel' }, { type: 'groups', snapshot: snap(2, ['a', 'b', 'c'], []) }], two)
    expect(t.activeId).toBe('a')
    expect(t.keysOff).toBe(true)
    // Any other event after the snapshot ends it: a later dock is a plain tab's (its strip neighbour).
    const v = run([{ type: 'groups', snapshot: snap(2, ['a', 'b', 'c'], []) }, { type: 'zoom', groupId: 'x', tabId: null }], two)
    expect(v.stackLeft).toBeUndefined()
    expect(run([{ type: 'docked', tabId: 'b', dock: 'panel' }], v).activeId).toBe('c')
    // A selection in between: the same.
    const u = run([{ type: 'groups', snapshot: snap(2, ['a', 'b', 'c'], []) }, { type: 'selected', tabId: 'b' }, { type: 'docked', tabId: 'b', dock: 'panel' }], two)
    expect(u.activeId).toBe('c')
  })

  it('the snapshot walk counts a Terminal panel tab as gone', () => {
    const before = [stackOf('a', 'b', 'c')]
    const docked = (id: string): boolean => id === 'b'
    expect(selectionAfterSnapshot(before, [stackOf('b', 'c')], ['a', 'b', 'c'], 'a', undefined, false, docked)).toEqual({ activeId: 'c', keysOff: true })
    expect(selectionAfterSnapshot(before, [stackOf('b', 'c')], ['a', 'b', 'c'], 'a', undefined)).toEqual({ activeId: 'b', keysOff: true })
  })

  it('a stack the view does not show moves its current member to the successor when that one goes', () => {
    const s = run([{ type: 'selected', tabId: 'c' }, { type: 'selected', tabId: 'a' }, { type: 'closed', tabId: 'c' }], stackBase())
    expect(s.activeId).toBe('a')
    expect(s.keysOff).toBe(false)
    expect(s.lastFocus).toEqual({ k: 'd' })
    expect(currentMembers(s.groups, s.activeId, s.lastFocus, () => true).get('k')).toBe('d')
    // Left elsewhere by a snapshot: the same.
    const t = run(
      [{ type: 'selected', tabId: 'c' }, { type: 'selected', tabId: 'a' }, { type: 'groups', snapshot: snap(2, ['a', 'b', 'd', 'c', 'e'], [stackOf('b', 'd')]) }],
      stackBase()
    )
    expect(t.lastFocus).toEqual({ k: 'd' })
  })

  it('a split’s close keeps today’s rule (the pane that took its space)', () => {
    const s = run([{ type: 'selected', tabId: 'c' }, { type: 'closed', tabId: 'c', own: true }], base())
    expect(s.activeId).toBe('d')
    expect(s.keysOff).toBe(false)
    const b = run([{ type: 'selected', tabId: 'b' }, { type: 'closed', tabId: 'b' }], base())
    expect(b.keysOff).toBe(true)
  })

  it('stackNext skips a successor that went in the same snapshot', () => {
    const groups = [stackOf('b', 'c', 'd', 'e')]
    expect(stackNext(groups, 'c', () => true)).toBe('d')
    expect(stackNext(groups, 'c', (id) => id !== 'd')).toBe('e')
    expect(stackNext(groups, 'c', (id) => id === 'b')).toBe('b')
    expect(stackNext(groups, 'c', () => false)).toBeUndefined()
    expect(stackNext(groups, 'a', () => true)).toBeUndefined()
  })
})

describe('Cmd/Ctrl+1…9 over strip tabs', () => {
  it('counts a group or split as one strip tab, selecting the member it stands for', () => {
    // a, stack k = [b, c, d], e, and a split g2 = [f | h].
    const groups: TabGroup[] = [stackOf('b', 'c', 'd'), { id: 'g2', root: row('s9', leaf('f'), leaf('h')) }]
    const tabs = ['a', 'b', 'c', 'd', 'e', 'f', 'h'].map(tab)
    const runs = stripRuns(tabs, groups)
    expect(stripTargets(runs, new Map())).toEqual(['a', 'b', 'e', 'f'])
    expect(stripTargets(runs, new Map([['k', 'd'], ['g2', 'h']]))).toEqual(['a', 'd', 'e', 'h'])
    // From the page's state: the stack stands for the member last shown here.
    const s = run([{ type: 'selected', tabId: 'c' }, { type: 'selected', tabId: 'e' }], stackBase())
    const cur = currentMembers(s.groups, s.activeId, s.lastFocus, () => true)
    expect(stripTargets(stripRuns(s.tabs, s.groups), cur)).toEqual(['a', 'c', 'e'])
  })

  it('inStack tells a tab group member from a split pane and a plain tab', () => {
    const groups: TabGroup[] = [stackOf('b', 'c'), { id: 'g2', root: row('s9', leaf('f'), leaf('h')) }]
    expect(['b', 'f', 'a'].map((id) => inStack(groups, id))).toEqual([true, false, false])
  })
})

describe('pane-mode drops', () => {
  it('offers no drop zone over a tab group’s body, nor for a dragged group tab', () => {
    const groups: TabGroup[] = [stackOf('b', 'c'), { id: 'g2', root: row('s9', leaf('f'), leaf('h')) }]
    expect(paneDropAllowed(groups, 'a', 'f')).toBe(true)
    expect(paneDropAllowed(groups, 'a', 'b')).toBe(false)
    expect(paneDropAllowed(groups, 'b', 'f')).toBe(false)
    expect(paneDropAllowed(groups, 'f', 'a')).toBe(false)
    expect(paneDropAllowed(groups, 'a', 'a')).toBe(false)
    expect(paneDropAllowed([], 'a', 'e')).toBe(true)
  })
})

/** Tabs a…f loaded; tab group k = [b, split member m = row[c | d | e], f]. */
const memberGroup = (m: PaneSplit = row('m', leaf('c'), leaf('d'), leaf('e'))): TabGroup => ({ id: 'k', kind: 'stack', root: row('r', leaf('b'), m, leaf('f')) })
const memberBase = (): TabsState =>
  run([
    { type: 'loaded', tabs: ['a', 'b', 'c', 'd', 'e', 'f'].map(tab) },
    { type: 'groups', snapshot: snap(1, ['a', 'b', 'c', 'd', 'e', 'f'], [memberGroup()]) }
  ])
const ORDER = ['a', 'b', 'c', 'd', 'e', 'f']

describe('tab groups with a split member', () => {
  // A memory kept while the keys were off can be stale; the same member's own successor never reads it.
  const stale = (): { s: TabsState; took: string; other: string } => {
    const s = run([{ type: 'selected', tabId: 'd' }], memberBase())
    const took = successorInGroup(s.groups, ORDER, 'd')!
    const other = took === 'c' ? 'e' : 'c'
    return { s: { ...s, lastFocus: { ...s.lastFocus, m: other } }, took, other }
  }

  // A tab group [x | y, z]: its split member m = x | y (keys last on y), z shown; z's close dissolves it.
  const lastOther = (): TabsState =>
    run([
      { type: 'loaded', tabs: ['x', 'y', 'z'].map(tab) },
      { type: 'groups', snapshot: snap(1, ['x', 'y', 'z'], [{ id: 'k', kind: 'stack', root: row('r', row('m', leaf('x'), leaf('y')), leaf('z')) }]) },
      { type: 'selected', tabId: 'y' },
      { type: 'selected', tabId: 'z' }
    ])
  const alone = snap(2, ['x', 'y'], [{ id: 'n', root: row('m', leaf('x'), leaf('y')) }])

  it('the own close of the only other member: the split stands alone, keys on the pane last used in it', () => {
    expect(run([{ type: 'closed', tabId: 'z', own: true }], lastOther())).toMatchObject({ activeId: 'y', keysOff: false })
    // Main's snapshot first, the page's own leave in it.
    expect(run([{ type: 'groups', snapshot: alone, intent: { z: 'leave' } }], lastOther())).toMatchObject({ activeId: 'y', keysOff: false })
  })

  it('a remembered pane no longer beside main’s pick in the snapshot (the split gone meanwhile): main’s pick', () => {
    const plain = snap(2, ['x', 'y'], [])
    expect(run([{ type: 'groups', snapshot: plain, intent: { z: 'leave' } }], lastOther())).toMatchObject({ activeId: 'x', keysOff: false })
    const snapFirst = run([{ type: 'groups', snapshot: plain }, { type: 'closed', tabId: 'z' }], lastOther())
    expect(run([{ type: 'exitFocus', tabId: 'x', closed: 'z' }], snapFirst)).toMatchObject({ activeId: 'x', keysOff: false })
  })

  it('the own exit of the only other member: main names the first pane, this view the one last used', () => {
    const closeFirst = run([{ type: 'closed', tabId: 'z' }], lastOther())
    expect(closeFirst).toMatchObject({ activeId: 'x', keysOff: true })
    expect(run([{ type: 'groups', snapshot: alone }, { type: 'exitFocus', tabId: 'x', closed: 'z' }], closeFirst)).toMatchObject({ activeId: 'y', keysOff: false })
    const snapFirst = run([{ type: 'groups', snapshot: alone }, { type: 'closed', tabId: 'z' }], lastOther())
    expect(snapFirst).toMatchObject({ activeId: 'x', keysOff: true })
    expect(run([{ type: 'exitFocus', tabId: 'x', closed: 'z' }], snapFirst)).toMatchObject({ activeId: 'y', keysOff: false })
  })

  // A guest's view: main sends each guest its own projection of the snapshot, where a lone split's id is minted anew.
  const asGuest = (hidden: string[], before: GroupsSnapshot, after: GroupsSnapshot): [GroupsSnapshot, GroupsSnapshot] => [
    projectGroups(before, (t) => !hidden.includes(t)),
    projectGroups(after, (t) => !hidden.includes(t))
  ]

  it('a guest’s split under a new id (Ungroup split of the hidden other member): the guest keeps its pane and keys', () => {
    const before = snap(1, ['a', 'b', 'c', 'd'], [{ id: 'k', kind: 'stack', root: row('r', row('m1', leaf('a'), leaf('b')), row('m2', leaf('c'), leaf('d'))) }])
    const after = snap(2, ['a', 'b', 'c', 'd'], [
      { id: 'x', root: row('m1', leaf('a'), leaf('b')) },
      { id: 'y', root: row('m2', leaf('c'), leaf('d')) }
    ])
    const [seen, now] = asGuest(['c', 'd'], before, after)
    expect(seen.groups.map((g) => g.id)).not.toEqual(now.groups.map((g) => g.id))
    const s = run([{ type: 'loaded', tabs: ['a', 'b'].map(tab) }, { type: 'groups', snapshot: seen }, { type: 'selected', tabId: 'b' }])
    expect(run([{ type: 'groups', snapshot: now }], s)).toMatchObject({ activeId: 'b', keysOff: false })
  })

  it('a guest’s split under a new id (Group ▸ with a hidden tab): the guest keeps its pane and keys', () => {
    const before = snap(1, ['a', 'b', 'h'], [{ id: 's', root: row('m', leaf('a'), leaf('b')) }])
    const after = snap(2, ['a', 'b', 'h'], [{ id: 'k', kind: 'stack', root: row('r', row('m', leaf('a'), leaf('b')), leaf('h')) }])
    const [seen, now] = asGuest(['h'], before, after)
    expect(seen.groups.map((g) => g.id)).not.toEqual(now.groups.map((g) => g.id))
    const s = run([{ type: 'loaded', tabs: ['a', 'b'].map(tab) }, { type: 'groups', snapshot: seen }, { type: 'selected', tabId: 'a' }])
    expect(run([{ type: 'groups', snapshot: now }], s)).toMatchObject({ activeId: 'a', keysOff: false })
  })

  it('an own close inside a member that survives: the pane that took its space, never the memory', () => {
    const { s, took } = stale()
    expect(run([{ type: 'closed', tabId: 'd', own: true }], s)).toMatchObject({ activeId: took, keysOff: false })
  })

  it('an own exit inside a member that survives: main’s pick, the pane that took its space, is kept', () => {
    const { s, took } = stale()
    const gone = run([{ type: 'closed', tabId: 'd' }], s)
    expect(gone).toMatchObject({ activeId: took, keysOff: true })
    expect(run([{ type: 'exitFocus', tabId: took, closed: 'd' }], gone)).toMatchObject({ activeId: took, keysOff: false })
  })

  it('an own dock inside a member that survives: the pane that took its space', () => {
    const { s, took } = stale()
    expect(run([{ type: 'docked', tabId: 'd', dock: 'panel', own: true }], s)).toMatchObject({ activeId: took, keysOff: false })
  })

  it('a pane dragged by its header drops within its own split or member, or onto any other pane drawn here', () => {
    const g = base().groups
    expect(paneDropAllowed(g, 'b', 'c')).toBe(false)
    expect(headerDropAllowed(g, 'b', 'c')).toBe(true)
    expect(headerDropAllowed(g, 'b', 'b')).toBe(false)
    const k = memberBase().groups
    expect(headerDropAllowed(k, 'd', 'c')).toBe(true)
    expect(headerDropAllowed(k, 'd', 'a')).toBe(true)
    // A tab member drawn alone is reached through its group, never split by a drop.
    expect(headerDropAllowed(k, 'd', 'b')).toBe(false)
  })

  it('a two-pane split that joins a tab group elsewhere, whole: the view keeps its pane and its keys', () => {
    const s = run([
      { type: 'loaded', tabs: ['a', 'b', 'c', 'd'].map(tab) },
      { type: 'groups', snapshot: snap(1, ['a', 'b', 'c', 'd'], [{ id: 'g', root: row('s', leaf('c'), leaf('d')) }]) },
      { type: 'selected', tabId: 'c' }
    ])
    const joined = snap(2, ['a', 'b', 'c', 'd'], [{ id: 'k', kind: 'stack', root: row('r', leaf('a'), row('s', leaf('c'), leaf('d'))) }])
    const after = run([{ type: 'groups', snapshot: joined }], s)
    expect(after).toMatchObject({ activeId: 'c', keysOff: false })
    expect(paneView(after.groups, 'c', after.zoomed, () => false).visible).toEqual(['c', 'd'])
  })

  it('an own Ungroup split while another member is shown: that member stays, with its keys', () => {
    const k: TabGroup = { id: 'k', kind: 'stack', root: row('r', leaf('b'), row('m', leaf('c'), leaf('d'))) }
    const s = run([{ type: 'loaded', tabs: ['a', 'b', 'c', 'd'].map(tab) }, { type: 'groups', snapshot: snap(1, ['a', 'b', 'c', 'd'], [k]) }, { type: 'selected', tabId: 'b' }])
    const out = snap(2, ['a', 'b', 'c', 'd'], [{ id: 'n', root: row('m', leaf('c'), leaf('d')) }])
    expect(run([{ type: 'groups', snapshot: out, intent: { b: 'stay' } }], s)).toMatchObject({ activeId: 'b', keysOff: false })
  })

  it('a pane of a split member shows that member as a split (edits name the group); a tab member stays alone', () => {
    const s = run([{ type: 'selected', tabId: 'd' }], memberBase())
    const v = paneView(s.groups, 'd', s.zoomed, () => false)
    expect(v.group).toEqual({ id: 'k', root: row('m', leaf('c'), leaf('d'), leaf('e')) })
    expect(v.stack?.id).toBe('k')
    expect(v.zoomKey).toBe('m')
    expect(v.visible).toEqual(['c', 'd', 'e'])
    expect(paneView(s.groups, 'b', {}, () => false)).toMatchObject({ visible: ['b'], auto: false })
    expect(paneView(s.groups, 'b', {}, () => false).group).toBeUndefined()
    // A split keeps its own id as the zoom key.
    expect(paneView(base().groups, 'c', {}, () => false).zoomKey).toBe('g')
  })

  it('zooms inside a split member by its node id; never the group row or a tab member; a pick unzooms', () => {
    const s = run([{ type: 'selected', tabId: 'd' }, { type: 'zoom', groupId: 'm', tabId: 'd' }], memberBase())
    expect(s.zoomed).toEqual({ m: 'd' })
    expect(paneView(s.groups, 'd', s.zoomed, () => false)).toMatchObject({ zoomTab: 'd', visible: ['d'] })
    expect(run([{ type: 'zoom', groupId: 'k', tabId: 'b' }], s).zoomed).toEqual({ m: 'd' })
    expect(run([{ type: 'zoom', groupId: 'm', tabId: 'b' }], s).zoomed).toEqual({ m: 'd' })
    expect(run([{ type: 'selected', tabId: 'c' }], s).zoomed).toEqual({})
    expect(run([{ type: 'zoom', groupId: 'm', tabId: null }], s).zoomed).toEqual({})
    // The member gone (collapsed to one pane): its zoom goes with it.
    const gone = run([{ type: 'groups', snapshot: snap(2, ORDER, [{ id: 'k', kind: 'stack', root: row('r', leaf('b'), leaf('d'), leaf('f')) }]) }], s)
    expect(gone.zoomed).toEqual({})
  })

  it('remembers the last pane per split member as well as per group', () => {
    const s = run([{ type: 'selected', tabId: 'e' }, { type: 'selected', tabId: 'b' }], memberBase())
    expect(s.lastFocus).toEqual({ k: 'b', m: 'e' })
    expect(currentMembers(s.groups, null, s.lastFocus, () => true).get('k')).toBe('b')
  })

  it('a pane closed in a member that keeps two: the pane that took its space; own with keys, elsewhere off', () => {
    const own = run([{ type: 'selected', tabId: 'd' }, { type: 'closed', tabId: 'd', own: true }], memberBase())
    expect(['c', 'e']).toContain(own.activeId)
    expect(own.keysOff).toBe(false)
    const elsewhere = run(
      [{ type: 'selected', tabId: 'd' }, { type: 'groups', snapshot: snap(2, ['a', 'b', 'c', 'e', 'f'], [memberGroup(row('m', leaf('c'), leaf('e')))]) }],
      memberBase()
    )
    expect(['c', 'e']).toContain(elsewhere.activeId)
    expect(elsewhere.keysOff).toBe(true)
  })

  it('a member collapsed to one pane: that pane stays shown', () => {
    const two = run([
      { type: 'loaded', tabs: ['a', 'b', 'c', 'd', 'f'].map(tab) },
      { type: 'groups', snapshot: snap(1, ['a', 'b', 'c', 'd', 'f'], [memberGroup(row('m', leaf('c'), leaf('d')))]) },
      { type: 'selected', tabId: 'c' }
    ])
    const s = run([{ type: 'groups', snapshot: snap(2, ['a', 'b', 'd', 'f'], [{ id: 'k', kind: 'stack', root: row('r', leaf('b'), leaf('d'), leaf('f')) }]) }], two)
    expect(s.activeId).toBe('d')
    expect(s.keysOff).toBe(true)
  })

  it('a pane Ungrouped elsewhere, still open: it stays shown, keys off; the member keeps the rest', () => {
    const s = run(
      [{ type: 'selected', tabId: 'd' }, { type: 'groups', snapshot: snap(2, ['a', 'b', 'c', 'e', 'f', 'd'], [memberGroup(row('m', leaf('c'), leaf('e')))]) }],
      memberBase()
    )
    expect(s.activeId).toBe('d')
    expect(s.keysOff).toBe(true)
  })

  it('the whole split member taken out elsewhere (Ungroup split): the next member, keys off', () => {
    const s = run(
      [
        { type: 'selected', tabId: 'd' },
        { type: 'groups', snapshot: snap(2, ['a', 'b', 'f', 'c', 'd', 'e'], [{ id: 'k', kind: 'stack', root: row('r', leaf('b'), leaf('f')) }, { id: 'x', root: row('m', leaf('c'), leaf('d'), leaf('e')) }]) }
      ],
      memberBase()
    )
    expect(s.activeId).toBe('f')
    expect(s.keysOff).toBe(true)
  })

  it('the group dissolved elsewhere: the split member stays shown as its own split, keys off', () => {
    const s = run(
      [{ type: 'selected', tabId: 'd' }, { type: 'groups', snapshot: snap(2, ORDER, [{ id: 'x', root: row('m', leaf('c'), leaf('d'), leaf('e')) }]) }],
      memberBase()
    )
    expect(s.activeId).toBe('d')
    expect(s.keysOff).toBe(true)
  })

  it('an own close landing on a split member takes its last used pane here; elsewhere its first pane, keys off', () => {
    const own = run([{ type: 'selected', tabId: 'e' }, { type: 'selected', tabId: 'b' }, { type: 'closed', tabId: 'b', own: true }], memberBase())
    expect(own.activeId).toBe('e')
    expect(own.keysOff).toBe(false)
    const elsewhere = run([{ type: 'selected', tabId: 'e' }, { type: 'selected', tabId: 'b' }, { type: 'closed', tabId: 'b' }], memberBase())
    expect(elsewhere.activeId).toBe('c')
    expect(elsewhere.keysOff).toBe(true)
    // The snapshot of the person's own close here: the same remembered pane.
    const snapOwn = run(
      [
        { type: 'selected', tabId: 'e' },
        { type: 'selected', tabId: 'b' },
        { type: 'groups', snapshot: snap(2, ['a', 'c', 'd', 'e', 'f'], [{ id: 'k', kind: 'stack', root: row('r', row('m', leaf('c'), leaf('d'), leaf('e')), leaf('f')) }]), intent: { b: 'leave' } }
      ],
      memberBase()
    )
    expect(snapOwn.activeId).toBe('e')
    expect(snapOwn.keysOff).toBe(false)
  })

  it('main\'s exit handover naming a split member\'s first pane: the pane this view last used there', () => {
    const s = run([{ type: 'selected', tabId: 'e' }, { type: 'selected', tabId: 'b' }, { type: 'closed', tabId: 'b' }], memberBase())
    expect(s).toMatchObject({ activeId: 'c', keysOff: true })
    expect(run([{ type: 'exitFocus', tabId: 'c', closed: 'b' }], s)).toMatchObject({ activeId: 'e', keysOff: false })
  })

  it('a pane of a split member docked from another view: the pane that took its space, in either event order', () => {
    const shown = run([{ type: 'selected', tabId: 'd' }], memberBase())
    const after = snap(2, ['a', 'b', 'c', 'e', 'f', 'd'], [memberGroup(row('m', leaf('c'), leaf('e')))])
    const s = run([{ type: 'groups', snapshot: after }, { type: 'docked', tabId: 'd', dock: 'panel' }], shown)
    expect(['c', 'e']).toContain(s.activeId)
    expect(s.keysOff).toBe(true)
    const t = run([{ type: 'docked', tabId: 'd', dock: 'panel' }, { type: 'groups', snapshot: after }], shown)
    expect(['c', 'e']).toContain(t.activeId)
    expect(t.keysOff).toBe(true)
  })

  it('stackNext walks members: a split member at its first open pane', () => {
    const groups = [memberGroup()]
    const all = (): boolean => true
    expect(stackNext(groups, 'b', all)).toBe('c')
    expect(stackNext(groups, 'b', (id) => id !== 'c')).toBe('d')
    expect(stackNext(groups, 'f', all)).toBe('c')
    expect(stackNext(groups, 'd', all)).toBe('f')
    expect(memberGoneNext(groups, ORDER, 'd', all)).toMatch(/^[ce]$/)
    expect(memberGoneNext(groups, ORDER, 'b', all)).toBe('c')
    expect(rememberedPane(groups, { m: 'e' }, 'c', all)).toBe('e')
    expect(rememberedPane(groups, { m: 'e' }, 'c', (id) => id !== 'e')).toBe('c')
    expect(rememberedPane(groups, { m: 'e' }, 'b', all)).toBe('b')
  })

  it('drop zones over a split member’s panes, never over a tab member', () => {
    const groups = [memberGroup()]
    expect(inSplitMember(groups, 'd')).toBe(true)
    expect(inSplitMember(groups, 'b')).toBe(false)
    expect(paneDropAllowed(groups, 'a', 'd')).toBe(true)
    expect(paneDropAllowed(groups, 'a', 'b')).toBe(false)
    expect(paneDropAllowed(groups, 'c', 'a')).toBe(false)
  })
})
