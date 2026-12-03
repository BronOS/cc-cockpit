import { describe, expect, it } from 'vitest'
import type { GroupsSnapshot, TabGroup } from '../../src/shared/tab-groups'
import { leavesOf, membersOf, type PaneSplit } from '../../src/shared/tab-groups'
import { refusalOf, TabGroups, type GroupsChange } from '../../src/main/tabs/tab-groups'
import { dockTab, type DockDeps } from '../../src/main/tabs/dock'
import type { ViewId } from '../../src/shared/views'

/** A TabGroups over plain arrays: `orders` stands in for TabManager's order per project. */
function setup(initial: Record<string, string[]> = { p: ['a', 'b', 'c', 'd'] }) {
  const orders = new Map(Object.entries(initial).map(([k, v]) => [k, [...v]]))
  const published: Array<{ projectId: string; snapshot: GroupsSnapshot }> = []
  const saves: string[] = []
  const told: string[] = []
  const groups = new TabGroups({
    order: (p) => [...(orders.get(p) ?? [])],
    setOrder: (p, ids) => {
      orders.set(p, [...ids])
    },
    publish: (projectId, snapshot) => published.push({ projectId, snapshot: structuredClone(snapshot) }),
    changed: (p) => saves.push(p),
    groupsChanged: (p) => told.push(p),
    log: () => {}
  })
  const last = (): GroupsSnapshot => published[published.length - 1]!.snapshot
  return { groups, orders, published, saves, told, last }
}

const members = (g: TabGroup | undefined): string[] => (g ? leavesOf(g.root) : [])

describe('TabGroups edits', () => {
  it('places a tab beside another: one snapshot with a new seq, the order contiguous, one save', () => {
    const t = setup()
    const reply = t.groups.place('p', { tabId: 'd', at: 'a', edge: 'right' })
    expect(reply.ok).toBe(true)
    expect(t.published).toHaveLength(1)
    const snap = t.last()
    expect(reply).toEqual({ ok: true, seq: snap.seq })
    expect(snap.order).toEqual(['a', 'd', 'b', 'c'])
    expect(t.orders.get('p')).toEqual(['a', 'd', 'b', 'c'])
    expect(snap.groups).toHaveLength(1)
    expect(members(snap.groups[0])).toEqual(['a', 'd'])
    expect(t.saves).toEqual(['p'])
    expect(t.told).toEqual(['p'])
  })

  it('refuses an unknown or foreign tab id the same way, with no event and no save', () => {
    const t = setup({ p: ['a', 'b'], q: ['x', 'y'] })
    const foreign = t.groups.place('p', { tabId: 'x', at: 'a', edge: 'right' })
    const unknown = t.groups.place('p', { tabId: 'zz', at: 'a', edge: 'right' })
    const foreignAnchor = t.groups.place('p', { tabId: 'a', at: 'y', edge: 'down' })
    expect(foreign).toEqual({ ok: false, reason: 'unknown-tab' })
    expect(unknown).toEqual(foreign)
    expect(foreignAnchor).toEqual(foreign)
    expect(t.groups.remove('p', 'x')).toEqual(t.groups.remove('p', 'zz'))
    expect(t.groups.dissolve('p', 'nope')).toEqual({ ok: false, reason: 'unknown-group' })
    expect(t.published).toEqual([])
    expect(t.saves).toEqual([])
  })

  it('cannot reach another project’s group by its id', () => {
    const t = setup({ p: ['a', 'b'], q: ['x', 'y'] })
    t.groups.place('q', { tabId: 'y', at: 'x', edge: 'right' })
    const gid = t.groups.groupsOf('q')[0]!.id
    const splitId = t.groups.groupsOf('q')[0]!.root.id
    t.published.length = 0
    expect(refusalOf(t.groups.dissolve('p', gid))).toBe('unknown-group')
    expect(refusalOf(t.groups.rename('p', gid, 'mine'))).toBe('unknown-group')
    expect(refusalOf(t.groups.resize('p', gid, splitId, [0.5, 0.5]))).toBe('unknown-group')
    expect(t.published).toEqual([])
    expect(t.groups.groupsOf('q')).toHaveLength(1)
  })

  it('resizes (clamped to the minimum share) and renames, each a snapshot', () => {
    const t = setup()
    t.groups.place('p', { tabId: 'b', at: 'a', edge: 'right' })
    const g = t.groups.groupsOf('p')[0]!
    expect(t.groups.resize('p', g.id, g.root.id, [0.99, 0.01]).ok).toBe(true)
    expect(t.groups.groupsOf('p')[0]!.root.sizes).toEqual([0.9, 0.1])
    expect(t.groups.rename('p', g.id, 'dev').ok).toBe(true)
    expect(t.last().groups[0]!.name).toBe('dev')
    expect(refusalOf(t.groups.rename('p', g.id, ''))).toBe('bad-name')
    expect(t.published).toHaveLength(3)
    const seqs = t.published.map((e) => e.snapshot.seq)
    expect(seqs).toEqual([...seqs].sort((x, y) => x - y))
  })

  it('an edit that changes nothing publishes nothing', () => {
    const t = setup()
    t.groups.place('p', { tabId: 'b', at: 'a', edge: 'right' })
    const g = t.groups.groupsOf('p')[0]!
    t.groups.resize('p', g.id, g.root.id, [0.5, 0.5])
    expect(t.published).toHaveLength(1)
  })

  it('remove: the tab goes right after the block, a two-pane group dissolves', () => {
    const t = setup({ p: ['a', 'b', 'c', 'd'] })
    t.groups.place('p', { tabId: 'c', at: 'a', edge: 'right' }) // a c b d
    t.groups.place('p', { tabId: 'd', at: 'c', edge: 'down' }) // a c d b
    expect(t.orders.get('p')).toEqual(['a', 'c', 'd', 'b'])
    expect(t.groups.remove('p', 'a').ok).toBe(true)
    expect(t.orders.get('p')).toEqual(['c', 'd', 'a', 'b'])
    expect(t.groups.remove('p', 'c').ok).toBe(true)
    expect(t.groups.groupsOf('p')).toEqual([])
    expect(t.last().groups).toEqual([])
  })

  it('dissolve keeps the members in place', () => {
    const t = setup()
    t.groups.place('p', { tabId: 'd', at: 'b', edge: 'left' })
    const before = t.orders.get('p')
    expect(t.groups.dissolve('p', t.groups.groupsOf('p')[0]!.id).ok).toBe(true)
    expect(t.orders.get('p')).toEqual(before)
    expect(t.groups.groupsOf('p')).toEqual([])
  })

  it('caps: a plugin places only below 4 panes, a person up to 8', () => {
    const tabs = ['t0', 't1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9']
    const t = setup({ p: tabs })
    for (let i = 1; i < 4; i++) expect(t.groups.place('p', { tabId: tabs[i]!, at: 't0', edge: i % 2 ? 'right' : 'down' }).ok).toBe(true)
    expect(refusalOf(t.groups.place('p', { tabId: 't4', at: 't0', edge: 'right' }, { plugin: true }))).toBe('full')
    for (let i = 4; i < 8; i++) expect(t.groups.place('p', { tabId: tabs[i]!, at: tabs[i - 1]!, edge: 'right' }).ok).toBe(true)
    expect(refusalOf(t.groups.place('p', { tabId: 't8', at: 't0', edge: 'right' }))).toBe('full')
  })
})

describe('TabGroups.createBeside', () => {
  it('creates and places in one snapshot: no view sees the new tab plain', () => {
    const t = setup({ p: ['a', 'b'] })
    const { tab, placed } = t.groups.createBeside('p', { tabId: 'a', edge: 'down' }, () => {
      t.orders.get('p')!.push('n')
      // TabManager's own change during the create (onTabsChanged → sync) must not publish.
      t.groups.sync('p')
      return { id: 'n' }
    })
    expect(tab).toEqual({ id: 'n' })
    expect(placed).toBe(true)
    expect(t.published).toHaveLength(1)
    expect(t.last().order).toEqual(['a', 'n', 'b'])
    expect(members(t.last().groups[0])).toEqual(['a', 'n'])
    expect(t.last().groups[0]!.root.dir).toBe('column')
    expect(t.saves).toEqual(['p'])
  })

  it('a refused anchor leaves the new tab plain (D15), still one snapshot', () => {
    const t = setup({ p: ['a'], q: ['x'] })
    const { placed } = t.groups.createBeside('p', { tabId: 'x', edge: 'right' }, () => {
      t.orders.get('p')!.push('n')
      return { id: 'n' }
    })
    expect(placed).toBe(false)
    expect(t.published).toHaveLength(1)
    expect(t.last()).toMatchObject({ order: ['a', 'n'], groups: [] })
  })

  it('an overlay entry (create returns null) is never a pane', () => {
    const t = setup({ p: ['a'] })
    const { tab, placed } = t.groups.createBeside('p', { tabId: 'a', edge: 'right' }, () => null)
    expect(tab).toBeNull()
    expect(placed).toBe(false)
    expect(t.groups.groupsOf('p')).toEqual([])
  })

  it('a throwing create publishes nothing half done and releases the hold', () => {
    const t = setup({ p: ['a'] })
    expect(() =>
      t.groups.createBeside('p', { tabId: 'a', edge: 'right' }, () => {
        throw new Error('spawn failed')
      })
    ).toThrow('spawn failed')
    t.orders.get('p')!.push('b')
    t.groups.sync('p')
    expect(t.last().order).toEqual(['a', 'b'])
  })
})

describe('TabGroups lifecycle', () => {
  it('a member closing removes its leaf and publishes, without a save of its own', () => {
    const t = setup({ p: ['a', 'b', 'c'] })
    t.groups.place('p', { tabId: 'b', at: 'a', edge: 'right' })
    t.groups.place('p', { tabId: 'c', at: 'b', edge: 'right' })
    t.saves.length = 0
    t.told.length = 0
    // TabManager tells `closed` while the tab is still in its order.
    t.groups.tabClosed('b')
    expect(members(t.groups.groupsOf('p')[0])).toEqual(['a', 'c'])
    expect(t.last().order).toEqual(['a', 'c'])
    expect(t.saves).toEqual([])
    expect(t.told).toEqual(['p'])
    // Then TabManager drops it and reports its change: the order is already published.
    t.orders.set('p', ['a', 'c'])
    const n = t.published.length
    t.groups.sync('p')
    expect(t.published).toHaveLength(n)
  })

  it('the last-but-one member closing dissolves the group, the survivor stays in place', () => {
    const t = setup({ p: ['x', 'a', 'b', 'y'] })
    t.groups.place('p', { tabId: 'b', at: 'a', edge: 'right' })
    t.groups.tabClosed('a')
    expect(t.groups.groupsOf('p')).toEqual([])
    expect(t.last().order).toEqual(['x', 'b', 'y'])
  })

  it('a plain tab closing publishes only through sync', () => {
    const t = setup({ p: ['a', 'b'] })
    t.groups.tabClosed('a')
    expect(t.published).toEqual([])
    t.orders.set('p', ['b'])
    t.groups.sync('p')
    expect(t.last()).toMatchObject({ order: ['b'], groups: [] })
  })

  it('closeProject forgets the groups: a later close of its tabs publishes nothing', () => {
    const t = setup({ p: ['a', 'b'] })
    t.groups.place('p', { tabId: 'b', at: 'a', edge: 'right' })
    const n = t.published.length
    t.groups.closeProject('p')
    t.groups.tabClosed('a')
    expect(t.published).toHaveLength(n)
    expect(t.groups.groupsOf('p')).toEqual([])
  })

  it('seq never goes back, across projects and a closed project', () => {
    const t = setup({ p: ['a', 'b'], q: ['x', 'y'] })
    t.groups.place('p', { tabId: 'b', at: 'a', edge: 'right' })
    t.groups.place('q', { tabId: 'y', at: 'x', edge: 'right' })
    t.groups.closeProject('p')
    t.groups.place('p', { tabId: 'a', at: 'b', edge: 'down' })
    const seqs = t.published.map((e) => e.snapshot.seq)
    expect(new Set(seqs).size).toBe(seqs.length)
    expect(seqs).toEqual([...seqs].sort((x, y) => x - y))
    expect(t.groups.get('p').seq).toBe(seqs[seqs.length - 1])
  })
})

describe('TabGroups.reorder (D9)', () => {
  const grouped = () => {
    const t = setup({ p: ['a', 'b', 'c', 'd', 'e'] })
    t.groups.place('p', { tabId: 'c', at: 'b', edge: 'right' })
    t.groups.place('p', { tabId: 'd', at: 'c', edge: 'down' })
    // order: a [b c d] e
    expect(t.orders.get('p')).toEqual(['a', 'b', 'c', 'd', 'e'])
    t.published.length = 0
    t.saves.length = 0
    return t
  }

  it('a plain tab moves as before, and every reorder publishes the order', () => {
    const t = setup({ p: ['a', 'b', 'c'] })
    t.groups.reorder('p', 'c', 0)
    expect(t.orders.get('p')).toEqual(['c', 'a', 'b'])
    expect(t.last().order).toEqual(['c', 'a', 'b'])
    expect(t.saves).toEqual(['p'])
    t.groups.reorder('p', 'c', 99)
    expect(t.orders.get('p')).toEqual(['a', 'b', 'c'])
  })

  it('throws for a tab that is not the project’s', () => {
    const t = setup({ p: ['a'], q: ['x'] })
    expect(() => t.groups.reorder('p', 'x', 0)).toThrow('unknown tab')
    expect(() => t.groups.reorder('p', 'a', 0.5)).toThrow()
  })

  it('the handle drag (block) moves the whole group', () => {
    const t = grouped()
    t.groups.reorder('p', 'c', 0, true)
    expect(t.orders.get('p')).toEqual(['b', 'c', 'd', 'a', 'e'])
    t.groups.reorder('p', 'b', 99, true)
    expect(t.orders.get('p')).toEqual(['a', 'e', 'b', 'c', 'd'])
    expect(members(t.groups.groupsOf('p')[0])).toEqual(['b', 'c', 'd'])
  })

  it('a member dropped inside its own segment changes nothing', () => {
    const t = grouped()
    t.groups.reorder('p', 'b', 2) // between c and d
    t.groups.reorder('p', 'd', 2) // between b and c
    expect(t.orders.get('p')).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(t.published).toEqual([])
    expect(members(t.groups.groupsOf('p')[0])).toEqual(['b', 'c', 'd'])
  })

  it('a member’s plain reorder is a no-op only at its own position or strictly between two mates (D26 N2)', () => {
    // a [b c d] e. In the order without the tab, b's mates c d sit at 1..2, so 2 (between them) and
    // 1 (its own position) are no-ops; c's mates b d at 1..2: only 2 (its own); d's: 2 and 3.
    const t = grouped()
    const noops: Array<[string, number]> = [['b', 1], ['b', 2], ['c', 2], ['d', 2], ['d', 3]]
    for (const [tab, at] of noops) t.groups.reorder('p', tab, at)
    expect(t.orders.get('p')).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(t.published).toEqual([])
    expect(t.saves).toEqual([])
    expect(members(t.groups.groupsOf('p')[0])).toEqual(['b', 'c', 'd'])
    // Just past the bracket detaches: b after its last mate, then c before its first.
    t.groups.reorder('p', 'b', 3)
    expect(t.orders.get('p')).toEqual(['a', 'c', 'd', 'b', 'e'])
    expect(members(t.groups.groupsOf('p')[0])).toEqual(['c', 'd'])
    t.groups.reorder('p', 'd', 1)
    expect(t.orders.get('p')).toEqual(['a', 'd', 'c', 'b', 'e'])
    expect(t.groups.groupsOf('p')).toEqual([])
  })

  it('a group at the end of the strip can be dragged out on that side (D26 N2)', () => {
    // [c,d,a,b], group {a,b}. b to 3 or 99 is its own position: nothing. a to 99 lands after its
    // last mate: it detaches (the group dissolves), as does b to 2, before its first mate.
    const make = () => {
      const q = setup({ p: ['c', 'd', 'a', 'b'] })
      q.groups.place('p', { tabId: 'b', at: 'a', edge: 'right' })
      q.published.length = 0
      q.saves.length = 0
      return q
    }
    const q = make()
    q.groups.reorder('p', 'b', 3)
    q.groups.reorder('p', 'b', 99)
    q.groups.reorder('p', 'a', 2)
    expect(q.published).toEqual([])
    expect(members(q.groups.groupsOf('p')[0])).toEqual(['a', 'b'])
    q.groups.reorder('p', 'a', 99)
    expect(q.orders.get('p')).toEqual(['c', 'd', 'b', 'a'])
    expect(q.groups.groupsOf('p')).toEqual([])
    expect(q.published).toHaveLength(1)
    const r = make()
    r.groups.reorder('p', 'b', 2)
    expect(r.orders.get('p')).toEqual(['c', 'd', 'b', 'a'])
    expect(r.groups.groupsOf('p')).toEqual([])
  })

  it('a member dropped outside its segment detaches as a plain tab there', () => {
    const t = grouped()
    t.groups.reorder('p', 'c', 0)
    expect(t.orders.get('p')).toEqual(['c', 'a', 'b', 'd', 'e'])
    expect(members(t.groups.groupsOf('p')[0])).toEqual(['b', 'd'])
    expect(t.published).toHaveLength(1)
    expect(t.told).toContain('p')
    t.groups.reorder('p', 'b', 99)
    expect(t.orders.get('p')).toEqual(['c', 'a', 'd', 'e', 'b'])
    expect(t.groups.groupsOf('p')).toEqual([])
  })

  it('a plain tab dropped inside a segment lands after the group', () => {
    const t = grouped()
    t.groups.reorder('p', 'e', 2)
    expect(t.orders.get('p')).toEqual(['a', 'b', 'c', 'd', 'e'])
    t.groups.reorder('p', 'a', 2)
    expect(t.orders.get('p')).toEqual(['b', 'c', 'd', 'a', 'e'])
  })
})

describe('TabGroups.restore', () => {
  it('maps saved ids to the restored tabs, prunes the ones that did not come back, re-mints ids', () => {
    const t = setup({ p: ['n1', 'n2', 'n3'] })
    const saved = [
      { id: 'old-g', root: { id: 'old-s', dir: 'row', children: [{ tab: 's1' }, { tab: 's2' }, { tab: 'gone' }], sizes: [0.2, 0.3, 0.5] } }
    ]
    t.groups.restore('p', saved, new Map([['s1', 'n1'], ['s2', 'n3']]))
    const g = t.groups.groupsOf('p')
    expect(g).toHaveLength(1)
    expect(members(g[0])).toEqual(['n1', 'n3'])
    expect(g[0]!.id).not.toBe('old-g')
    expect(g[0]!.root.id).not.toBe('old-s')
    expect(t.orders.get('p')).toEqual(['n1', 'n3', 'n2'])
    expect(t.last().order).toEqual(['n1', 'n3', 'n2'])
    expect(t.saves).toEqual(['p'])
  })

  it('a dropped command tab dissolves its two-pane group; a junk record restores no groups', () => {
    const t = setup({ p: ['n1'] })
    t.groups.restore('p', [{ id: 'g', root: { id: 's', dir: 'row', children: [{ tab: 's1' }, { tab: 'cmd' }], sizes: [0.5, 0.5] } }], new Map([['s1', 'n1']]))
    expect(t.groups.groupsOf('p')).toEqual([])
    t.groups.restore('p', { evil: true }, new Map())
    t.groups.restore('p', [null, 7, { root: { dir: 'diagonal' } }], new Map())
    expect(t.groups.groupsOf('p')).toEqual([])
    expect(t.last()).toMatchObject({ order: ['n1'], groups: [] })
  })

  it('keeps groups made before the restore first (a tab is in one group only)', () => {
    const t = setup({ p: ['a', 'b', 'n1'] })
    t.groups.place('p', { tabId: 'b', at: 'a', edge: 'right' })
    t.groups.restore('p', [{ root: { dir: 'row', children: [{ tab: 's1' }, { tab: 'sa' }] } }], new Map([['s1', 'n1'], ['sa', 'a']]))
    const g = t.groups.groupsOf('p')
    expect(g).toHaveLength(1)
    expect(members(g[0])).toEqual(['a', 'b'])
  })

  it('the restored order wins over nothing: joinOrder lists the selected tab first', () => {
    const t = setup({ p: ['a', 'b', 'c'] })
    t.groups.place('p', { tabId: 'b', at: 'a', edge: 'right' })
    t.groups.place('p', { tabId: 'c', at: 'b', edge: 'down' })
    expect(t.groups.joinOrder('p', 'b')).toEqual(['b', 'a', 'c'])
    expect(t.groups.joinOrder('p', 'zz')).toEqual(['zz'])
    expect(t.groups.joinOrder('q', 'a')).toEqual(['a'])
  })
})

describe('a plugin’s beside (D4 D5 D7)', () => {
  const withSizes = (sizes: Record<string, { cols: number; rows: number }>) => {
    const orders = new Map([['p', ['a', 'b', 'c', 'd', 'e']]])
    const groups = new TabGroups({
      order: (p) => [...(orders.get(p) ?? [])],
      setOrder: (p, ids) => void orders.set(p, [...ids]),
      publish: () => {},
      changed: () => {},
      sizeOf: (_p, t) => sizes[t],
      log: () => {}
    })
    return groups
  }

  it('places a plugin’s tab only while both halves of the anchor keep 20 x 5 cells; a person’s split is not checked here', () => {
    const g = withSizes({ a: { cols: 41, rows: 11 }, b: { cols: 40, rows: 10 } })
    expect(g.createBeside('p', { tabId: 'a', edge: 'right' }, () => ({ id: 'c' }), { plugin: true }).placed).toBe(true)
    expect(g.createBeside('p', { tabId: 'b', edge: 'right' }, () => ({ id: 'd' }), { plugin: true }).placed).toBe(false)
    expect(g.createBeside('p', { tabId: 'b', edge: 'down' }, () => ({ id: 'd' }), { plugin: true }).placed).toBe(false)
    expect(g.createBeside('p', { tabId: 'b', edge: 'down' }, () => ({ id: 'd' })).placed).toBe(true)
    // An unknown size (no pty, nobody measured it) is no reason to refuse.
    expect(g.createBeside('p', { tabId: 'e', edge: 'down' }, () => ({ id: 'd' }), { plugin: true }).placed).toBe(true)
  })

  it('focus: a placed pane never takes focus; the origin view selects the anchor unless it shows that group already', () => {
    const g = withSizes({})
    g.place('p', { tabId: 'b', at: 'a', edge: 'right' })
    g.place('p', { tabId: 'c', at: 'a', edge: 'down' })
    const shows = (tab: string | undefined) => () => tab
    // The view is somewhere else: it is shown the group, at the anchor.
    expect(g.pluginFocus('p', { tabId: 'c', placed: true, anchor: 'a' }, 'web:1', shows('d'))).toEqual({ to: 'view', view: 'web:1', tabId: 'a' })
    expect(g.pluginFocus('p', { tabId: 'c', placed: true, anchor: 'a' }, 'desktop:1', shows(undefined))).toEqual({ to: 'view', view: 'desktop:1', tabId: 'a' })
    // It already shows the group (the person is typing in b): nothing moves its keys.
    expect(g.pluginFocus('p', { tabId: 'c', placed: true, anchor: 'a' }, 'web:1', shows('b'))).toBeUndefined()
    // Not placed: the new plain tab is selected in the window, as before groups.
    expect(g.pluginFocus('p', { tabId: 'e', placed: false, anchor: 'a' }, 'web:1', shows('b'))).toEqual({ to: 'window', tabId: 'e' })
    expect(g.pluginFocus('p', { tabId: 'e', placed: false }, 'web:1', shows('b'))).toEqual({ to: 'window', tabId: 'e' })
  })
})

// The person's `panesPerGroup` limit (shared/plugin-limits.ts), read by main at each placement through
// TabGroupsDeps.pluginPanes with the plugin id HostApi put in the placement; and the size check on the equal share.
describe('a plugin’s panesPerGroup and even stacks', () => {
  const make = (opts: { panes?: (id: string) => number; sizes?: Record<string, { cols: number; rows: number }> } = {}) => {
    const orders = new Map([['p', ['co', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8']]])
    const asked: string[] = []
    const groups = new TabGroups({
      order: (p) => [...(orders.get(p) ?? [])],
      setOrder: (p, ids) => void orders.set(p, [...ids]),
      publish: () => {},
      changed: () => {},
      sizeOf: (_p, t) => opts.sizes?.[t],
      ...(opts.panes
        ? {
            pluginPanes: (id: string) => {
              asked.push(id)
              return opts.panes!(id)
            }
          }
        : {}),
      log: () => {}
    })
    return { groups, asked }
  }
  /** The Team plugin's stack: m1 right of the coordinator, each next member down beside the previous one. */
  const stack = (g: TabGroups, n: number, pluginId = 'a.one'): boolean[] =>
    Array.from({ length: n }, (_, i) =>
      g.place('p', { tabId: `m${i + 1}`, at: i === 0 ? 'co' : `m${i}`, edge: i === 0 ? 'right' : 'down' }, { plugin: true, pluginId }).ok
    )

  it('defaults to 4 panes; the plugin’s limit is read at every placement, so a change applies to the next one', () => {
    expect(stack(make().groups, 4)).toEqual([true, true, true, false])
    let limit = 3
    const { groups, asked } = make({ panes: () => limit })
    expect(stack(groups, 3)).toEqual([true, true, false])
    limit = 8
    expect(groups.place('p', { tabId: 'm3', at: 'm2', edge: 'down' }, { plugin: true, pluginId: 'a.one' }).ok).toBe(true)
    expect(asked.every((id) => id === 'a.one')).toBe(true)
    expect(asked).toHaveLength(4)
  })

  it('a column of 7 members fills a group of 8 with the limit at 8, every member the same height', () => {
    const { groups } = make({ panes: () => 8 })
    expect(stack(groups, 8)).toEqual([true, true, true, true, true, true, true, false])
    const root = groups.groupsOf('p')[0]!.root
    expect(leavesOf(root)).toHaveLength(8)
    const column = (root as { children: Array<{ sizes?: number[] }> }).children[1]!
    for (const v of column.sizes!) expect(v).toBeCloseTo(1 / 7, 5)
  })

  it('clamps what it reads to 2..8 and takes the default for junk, a throw or no plugin id', () => {
    expect(stack(make({ panes: () => 1 }).groups, 2)).toEqual([true, false])
    expect(stack(make({ panes: () => 99 }).groups, 8)).toEqual([true, true, true, true, true, true, true, false])
    expect(stack(make({ panes: () => Number.NaN }).groups, 4)).toEqual([true, true, true, false])
    const throws = make({
      panes: () => {
        throw new Error('disk')
      }
    })
    expect(stack(throws.groups, 4)).toEqual([true, true, true, false])
    const noId = make({ panes: () => 8 })
    const placed = Array.from({ length: 4 }, (_, i) =>
      noId.groups.place('p', { tabId: `m${i + 1}`, at: i === 0 ? 'co' : `m${i}`, edge: i === 0 ? 'right' : 'down' }, { plugin: true }).ok
    )
    expect(placed).toEqual([true, true, true, false])
    expect(noId.asked).toEqual([])
  })

  it('a person’s placement is not bound by the plugin limit and never asks for it', () => {
    const { groups, asked } = make({ panes: () => 2 })
    for (let i = 1; i <= 7; i++) expect(groups.place('p', { tabId: `m${i}`, at: i === 1 ? 'co' : `m${i - 1}`, edge: i === 1 ? 'right' : 'down' }).ok).toBe(true)
    expect(asked).toEqual([])
  })

  it('checks the size on the equal share of the column, not on half the anchor', () => {
    // Three members of 6 rows each, as m3 reports once the stack is drawn: 18 rows of panes in the column (+2 dividers).
    // Halving m3 would leave 2 rows each; the even stack gives 4 equal panes of (20 - 3) / 4 = 4 rows: under 5, not placed.
    const sizes: Record<string, { cols: number; rows: number }> = {}
    const g = make({ panes: () => 8, sizes })
    expect(stack(g.groups, 3)).toEqual([true, true, true])
    sizes.m3 = { cols: 80, rows: 6 }
    expect(g.groups.createBeside('p', { tabId: 'm3', edge: 'down' }, () => ({ id: 'm4' }), { plugin: true, pluginId: 'a.one' }).placed).toBe(false)
    // 11 rows each: (35 - 3) / 4 = 8 rows, placed, enough to be shown side by side (AUTO_ZOOM_CELLS 6 rows plus 2 of
    // chrome); halving m3 alone would have given 5 and refused it.
    const tallSizes: Record<string, { cols: number; rows: number }> = {}
    const tall = make({ panes: () => 8, sizes: tallSizes })
    expect(stack(tall.groups, 3)).toEqual([true, true, true])
    tallSizes.m3 = { cols: 80, rows: 11 }
    expect(tall.groups.createBeside('p', { tabId: 'm3', edge: 'down' }, () => ({ id: 'm4' }), { plugin: true, pluginId: 'a.one' }).placed).toBe(true)
  })
})

// The size check of a plugin's beside: every pane the placement shrinks keeps PANE_MIN_CELLS, not only the anchor and
// the new one; and the anchor's size is read against the layout it was measured under, never the one main has now
// (a view reports a pane's new size a round trip after the layout changed).
describe('a plugin’s beside: every pane it shrinks, from a size and the layout it was measured under', () => {
  const make = (order: string[]) => {
    const orders = new Map([['p', order]])
    const sizes = new Map<string, { cols: number; rows: number }>()
    const groups = new TabGroups({
      order: (p) => [...(orders.get(p) ?? [])],
      setOrder: (p, ids) => void orders.set(p, [...ids]),
      publish: () => {},
      changed: () => {},
      sizeOf: (_p, t) => sizes.get(t),
      pluginPanes: () => 8,
      log: () => {}
    })
    const beside = (at: string, id: string, edge: 'right' | 'down' = 'right'): boolean =>
      groups.createBeside('p', { tabId: at, edge }, () => ({ id }), { plugin: true, pluginId: 'a.one' }).placed
    const ids = (g: TabGroups) => {
      const group = g.groupsOf('p')[0]!
      return { group: group.id, split: group.root.id }
    }
    return { groups, sizes, beside, ids }
  }
  /** a at 20% of a row, then a column of b over a row of c and d, c taking `c` of that row; every pane reported under it. */
  const nested = (c: number) => {
    const t = make(['a', 'b', 'c', 'd', 'x'])
    const root = {
      id: 's',
      dir: 'row' as const,
      children: [
        { tab: 'a' },
        { id: 'c1', dir: 'column' as const, children: [{ tab: 'b' }, { id: 'r1', dir: 'row' as const, children: [{ tab: 'c' }, { tab: 'd' }], sizes: [c, 1 - c] }], sizes: [0.5, 0.5] }
      ],
      sizes: [0.2, 0.8]
    }
    t.groups.restore('p', [{ id: 'g', root }], new Map(['a', 'b', 'c', 'd'].map((k) => [k, k])))
    // A 300 x 50 group (wide enough that the evened group is shown side by side, so only the 20x5 rule decides): a is
    // (300 - 1) * 0.2 wide (59, read back as 296 columns), c (239 - 1) * c.
    t.sizes.set('a', { cols: 59, rows: 50 })
    t.sizes.set('b', { cols: 239, rows: 24 })
    t.sizes.set('c', { cols: Math.floor(238 * c), rows: 25 })
    t.sizes.set('d', { cols: Math.floor(238 * (1 - c)), rows: 25 })
    return t
  }

  it('refuses a placement whose equal shares squeeze a nested pane under 20 columns', () => {
    // Beside a: the row becomes three thirds of 98 columns, so c (20% of the 97 left in its row) falls from 47 to 19.
    const narrow = nested(0.2)
    expect(narrow.beside('a', 'x')).toBe(false)
    expect(leavesOf(narrow.groups.groupsOf('p')[0]!.root)).toEqual(['a', 'b', 'c', 'd'])
    // c at half its row keeps 48 of them: placed.
    expect(nested(0.5).beside('a', 'x')).toBe(true)
  })

  it('a pane that shrinks by less than a cell still counts as shrunk when it is under 20 columns', () => {
    // A 131 x 50 group: a at 66.5% of the row, then a column of b over a row of c (46%) and d. a reports 86 columns
    // (130 x 0.665 = 86.45), which reads as a 130.3-column row. Thirds beside a take c from 19.47 to 19.21 columns:
    // both floor to 19, but c gets narrower under the minimum, so the placement is refused.
    const t = make(['a', 'b', 'c', 'd', 'x'])
    const root = {
      id: 's',
      dir: 'row' as const,
      children: [
        { tab: 'a' },
        { id: 'c1', dir: 'column' as const, children: [{ tab: 'b' }, { id: 'r1', dir: 'row' as const, children: [{ tab: 'c' }, { tab: 'd' }], sizes: [0.46, 0.54] }], sizes: [0.5, 0.5] }
      ],
      sizes: [0.665, 0.335]
    }
    t.groups.restore('p', [{ id: 'g', root }], new Map(['a', 'b', 'c', 'd'].map((k) => [k, k])))
    t.sizes.set('a', { cols: 86, rows: 50 })
    expect(t.beside('a', 'x')).toBe(false)
    expect(leavesOf(t.groups.groupsOf('p')[0]!.root)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('reads a stale size against the layout it was measured under: a grown anchor places, a shrunk one does not', () => {
    // A 181-column row of halves: a reports 90. The person drags a to 75%; its new size is not reported yet.
    const grown = make(['a', 'b', 'x'])
    grown.groups.place('p', { tabId: 'b', at: 'a', edge: 'right' })
    grown.sizes.set('a', { cols: 90, rows: 24 })
    const g = grown.ids(grown.groups)
    expect(grown.groups.resize('p', g.group, g.split, [0.75, 0.25]).ok).toBe(true)
    // Thirds of the 181 columns are 59 each (90 read as 75% would make 39, too narrow to be shown side by side, and refuse).
    expect(grown.beside('a', 'x')).toBe(true)

    // A 121-column row with a at 75%: a reports 90. Dragged back to halves, before the new report: thirds are 39.
    const shrunk = make(['a', 'b', 'x'])
    shrunk.groups.place('p', { tabId: 'b', at: 'a', edge: 'right' })
    const s = shrunk.ids(shrunk.groups)
    shrunk.groups.resize('p', s.group, s.split, [0.75, 0.25])
    shrunk.sizes.set('a', { cols: 90, rows: 24 })
    shrunk.groups.resize('p', s.group, s.split, [0.5, 0.5])
    expect(shrunk.beside('a', 'x')).toBe(false)
    // The report for the halves comes (60 columns): the same 121 columns, still no room.
    shrunk.sizes.set('a', { cols: 60, rows: 24 })
    expect(shrunk.beside('a', 'x')).toBe(false)
    // A wider window (a reports 80 of 161 columns): thirds of 53, placed.
    shrunk.sizes.set('a', { cols: 80, rows: 24 })
    expect(shrunk.beside('a', 'x')).toBe(true)
  })
})

// A plugin opening panes back to back (the Team plugin's room members): each new tab is placed, and the next one asked
// beside it, before any view has sized it. TabManager.sizeOf knows no size for such a tab (its spawn size is no pane's),
// so the check reads the area from the anchor or a group mate, a size measured where it is now first.
describe('a plugin’s beside, back to back: panes no view has sized yet', () => {
  const make = (order: string[], panes = 8) => {
    const orders = new Map([['p', [...order]]])
    // Only tabs a view has sized: a new tab has no entry, as TabManager.sizeOf answers for it.
    const sizes = new Map<string, { cols: number; rows: number }>()
    const groups = new TabGroups({
      order: (p) => [...(orders.get(p) ?? [])],
      setOrder: (p, ids) => void orders.set(p, [...ids]),
      publish: () => {},
      changed: () => {},
      sizeOf: (_p, t) => sizes.get(t),
      pluginPanes: () => panes,
      log: () => {}
    })
    /** A new tab created and placed under one snapshot, as index.ts announcePluginTab does for `rooms.open`. */
    const open = (id: string, at: string, edge: 'right' | 'down'): boolean =>
      groups.createBeside(
        'p',
        { tabId: at, edge },
        () => {
          orders.get('p')!.push(id)
          return { id }
        },
        { plugin: true, pluginId: 'bronos.team' }
      ).placed
    const shape = () => groups.groupsOf('p').map((g) => leavesOf(g.root))
    return { groups, sizes, open, shape }
  }

  it('the live Team run: m3 is refused because the lead’s group already holds 6 panes (the person’s column of 3), not by size', () => {
    // As the saved record after the run: the lead L had the person's own column of x, y, z beside it (their splits:
    // 1/2, 1/4, 1/4) before Team opened anything, in a window of about 180 x 48 cells.
    const run = (panes: number) => {
      const t = make(['L', 'x', 'y', 'z'], panes)
      t.groups.place('p', { tabId: 'x', at: 'L', edge: 'right' })
      t.groups.place('p', { tabId: 'y', at: 'x', edge: 'down' })
      t.groups.place('p', { tabId: 'z', at: 'y', edge: 'down' })
      for (const [tab, size] of [
        ['L', { cols: 89, rows: 48 }],
        ['x', { cols: 90, rows: 23 }],
        ['y', { cols: 90, rows: 11 }],
        ['z', { cols: 90, rows: 11 }]
      ] as const) {
        t.sizes.set(tab, size)
      }
      // Five hires within a second: no view reports any member's size in between.
      const placed = [t.open('m1', 'L', 'right'), t.open('m2', 'm1', 'down'), t.open('m3', 'm2', 'down')]
      placed.push(t.open('m4', 'm3', 'down'), t.open('m5', 'm4', 'down'))
      return { t, placed }
    }
    const live = run(6)
    expect(live.placed).toEqual([true, true, false, true, true])
    // m1 joined the lead's row evenly (thirds), m2 halved m1: 6 panes, the person's panesPerGroup for Team.
    expect(live.t.shape()).toEqual([
      ['L', 'm1', 'm2', 'x', 'y', 'z'],
      ['m3', 'm4', 'm5']
    ])
    const lead = live.t.groups.groupsOf('p')[0]!.root
    expect(lead.dir === 'row' && lead.sizes.map((s) => s.toFixed(3))).toEqual(['0.333', '0.333', '0.333'])
    // The count is what refused: the size check leaves m3 a third of the middle column, and a limit of 7 places it.
    expect(refusalOf(live.t.groups.place('p', { tabId: 'm5', at: 'm2', edge: 'down' }, { plugin: true, pluginId: 'bronos.team' }))).toBe('full')
    expect(run(7).placed.slice(0, 3)).toEqual([true, true, true])
  })

  it('reads the area from a group mate measured in its place when the anchor’s own size may come from an older place', () => {
    // A 240-column window. A plugin opens m1 right of L, then m2 beside m1, back to back: m1 moves (a half, then a
    // third) before any view sized it. The view then reports the thirds: 79 columns each.
    const t = make(['L'])
    t.sizes.set('L', { cols: 240, rows: 40 })
    expect(t.open('m1', 'L', 'right')).toBe(true)
    expect(t.open('m2', 'm1', 'right')).toBe(true)
    for (const tab of ['L', 'm1', 'm2']) t.sizes.set(tab, { cols: 79, rows: 40 })
    // m1's 79 columns may have been measured at a half (159 columns) or a third (239): read alone, the smaller made
    // quarters of 39, too narrow to be shown side by side, and refused. m2 has had one place since it was sized, so its
    // 79 columns are a third of 239: quarters of 59, placed.
    expect(t.open('m3', 'm1', 'right')).toBe(true)
    expect(t.shape()).toEqual([['L', 'm1', 'm3', 'm2']])
  })

  it('the Column test 7 run: five members stack beside the lead in a 1080p window, a sixth would zoom the view and opens plain', () => {
    // About 200 x 52 cells of terminal: L left, the members in a column on the right. Five members get (52 - 4) / 5 = 9
    // rows, shown side by side (AUTO_ZOOM_CELLS' 6 rows plus 2 of chrome); while the view's minimum was 10 rows, it
    // zoomed this group to the lead's pane. A sixth would get 7 rows: the view would zoom, so it opens as a plain tab.
    const t = make(['L'])
    t.sizes.set('L', { cols: 200, rows: 52 })
    const placed = [t.open('m1', 'L', 'right')]
    for (let i = 2; i <= 6; i++) placed.push(t.open(`m${i}`, `m${i - 1}`, 'down'))
    expect(placed).toEqual([true, true, true, true, true, false])
    expect(t.shape()).toEqual([['L', 'm1', 'm2', 'm3', 'm4', 'm5']])
  })

  it('a group the view already zooms is left to the 20x5 rule: a pane that keeps it is still placed', () => {
    // A short window (14 rows) the person split themselves: halves of 6 rows, already zoomed in a view this size.
    const t = make(['L', 'B'])
    t.groups.place('p', { tabId: 'B', at: 'L', edge: 'down' })
    t.sizes.set('L', { cols: 100, rows: 6 })
    t.sizes.set('B', { cols: 100, rows: 6 })
    // C right of B: two panes of 49 x 6, over 20 x 5. The group was not shown side by side before either.
    expect(t.open('C', 'B', 'right')).toBe(true)
    // In a group still shown side by side, the same short panes would tip it over: refused.
    const tall = make(['L'])
    tall.sizes.set('L', { cols: 100, rows: 14 })
    expect(tall.open('B', 'L', 'down')).toBe(false)
  })

  it('an anchor with no size is checked against a group mate’s older size rather than not at all', () => {
    // A short window (20 rows), L sized. B opens below L and C below B before any view reports: B has no size, and
    // L's 20 rows are from before it moved (not where it is now), but they still tell the group: halves (9 rows) are
    // shown side by side, thirds (6 rows, under AUTO_ZOOM_CELLS' 6 plus 2 of chrome) would zoom the view.
    const t = make(['L'])
    t.sizes.set('L', { cols: 100, rows: 20 })
    expect(t.open('B', 'L', 'down')).toBe(true)
    expect(t.open('C', 'B', 'down')).toBe(false)
    expect(t.shape()).toEqual([['L', 'B']])
    // No tab of the group has a size (a window no view has measured): nothing to check against, placed.
    const blind = make(['a'])
    expect(blind.open('b', 'a', 'down')).toBe(true)
    expect(blind.open('c', 'b', 'down')).toBe(true)
  })

  it('never reads a tab outside the anchor’s group: a hidden tab keeps its size after the window changed', () => {
    // H is a plain tab the view does not show: it kept 100 x 8 from before the window grew, and its place never
    // changed, so nothing marks the size old. The plain anchor p has no size yet: no check, placed (H's 8 rows would
    // have refused halves that fit), and the same in the other direction (H's 40 rows would have passed a short window).
    const t = make(['H', 'p'])
    t.sizes.set('H', { cols: 100, rows: 8 })
    expect(t.open('q', 'p', 'down')).toBe(true)
    expect(t.shape()).toEqual([['p', 'q']])
  })
})

describe('page tabs are panes (design-split-pages.md)', () => {
  /** A TabGroups with TabManager's kinds: `pg` is a plugin's page tab, the rest terminal tabs. */
  function withPage(initial: Record<string, string[]> = { p: ['a', 'pg', 'b'] }) {
    const orders = new Map(Object.entries(initial).map(([k, v]) => [k, [...v]]))
    const published: GroupsSnapshot[] = []
    const groups = new TabGroups({
      order: (p) => [...(orders.get(p) ?? [])],
      kindOf: (p, id) => ((orders.get(p) ?? []).includes(id) ? (id === 'pg' ? 'page' : 'shell') : undefined),
      setOrder: (p, ids) => {
        orders.set(p, [...ids])
      },
      publish: (_p, snapshot) => published.push(structuredClone(snapshot)),
      changed: () => {},
      log: () => {}
    })
    return { groups, orders, published }
  }

  it('places a page tab as the tab placed and as the anchor', () => {
    const t = withPage()
    expect(t.groups.place('p', { tabId: 'pg', at: 'a', edge: 'right' }).ok).toBe(true)
    expect(members(t.groups.groupsOf('p')[0])).toEqual(['a', 'pg'])
    const u = withPage()
    expect(u.groups.place('p', { tabId: 'a', at: 'pg', edge: 'down' }).ok).toBe(true)
    expect(members(u.groups.groupsOf('p')[0]).sort()).toEqual(['a', 'pg'])
    // An unknown or foreign id is still the one `unknown-tab` refusal.
    expect(refusalOf(u.groups.place('p', { tabId: 'zz', at: 'a', edge: 'right' }))).toBe('unknown-tab')
  })

  it('a split beside a page tab (tabs.create, a plugin’s beside) places the new tab', () => {
    const t = withPage()
    const { placed } = t.groups.createBeside('p', { tabId: 'pg', edge: 'right' }, () => {
      t.orders.get('p')!.push('n')
      return { id: 'n' }
    })
    expect(placed).toBe(true)
    expect(members(t.groups.groupsOf('p')[0]).sort()).toEqual(['n', 'pg'])
  })

  it('a plugin beside naming a page tab places with the halves check skipped (no size)', () => {
    const t = withPage()
    const { placed } = t.groups.createBeside('p', { tabId: 'pg', edge: 'right' }, () => {
      t.orders.get('p')!.push('n')
      return { id: 'n' }
    }, { plugin: true })
    expect(placed).toBe(true)
  })

  it('a restored group maps page leaves through the id map', () => {
    const t = withPage({ p: ['n1', 'pg', 'n2'] })
    const saved = [{ root: { dir: 'row', children: [{ tab: 's1' }, { tab: 'sp' }, { tab: 's2' }] } }]
    t.groups.restore('p', saved, new Map([['s1', 'n1'], ['sp', 'pg'], ['s2', 'n2']]))
    expect(members(t.groups.groupsOf('p')[0])).toEqual(['n1', 'pg', 'n2'])
  })

  it('a dropped or later page tab prunes its leaf; a two-pane group dissolves', () => {
    const t = withPage({ p: ['n1', 'n2'] })
    const saved = [{ root: { dir: 'row', children: [{ tab: 's1' }, { tab: 'sp' }, { tab: 's2' }] } }]
    t.groups.restore('p', saved, new Map([['s1', 'n1'], ['s2', 'n2']]))
    expect(members(t.groups.groupsOf('p')[0])).toEqual(['n1', 'n2'])
    const u = withPage({ p: ['n1'] })
    u.groups.restore('p', [{ root: { dir: 'row', children: [{ tab: 's1' }, { tab: 'sp' }] } }], new Map([['s1', 'n1']]))
    expect(u.groups.groupsOf('p')).toEqual([])
  })

  it('joinOrder lists the selected tab and terminal members only', () => {
    const t = withPage({ p: ['a', 'pg', 'b'] })
    t.groups.place('p', { tabId: 'pg', at: 'a', edge: 'right' })
    t.groups.place('p', { tabId: 'b', at: 'a', edge: 'down' })
    expect(t.groups.joinOrder('p', 'a')).toEqual(['a', 'b'])
    // Selected a page tab: it comes first, its terminal siblings follow.
    expect(t.groups.joinOrder('p', 'pg')).toEqual(['pg', 'a', 'b'])
  })

})

describe('a plugin’s beside judged by each view’s own zoom rule (groups.area, shared/pane-zoom.ts)', () => {
  const make = (order: string[], server = false) => {
    const orders = new Map([['p', [...order]]])
    const sizes = new Map<string, { cols: number; rows: number }>()
    const groups = new TabGroups({
      order: (p) => [...(orders.get(p) ?? [])],
      setOrder: (p, ids) => void orders.set(p, [...ids]),
      publish: () => {},
      changed: () => {},
      sizeOf: (_p, t) => sizes.get(t),
      pluginPanes: () => 8,
      // Server mode: the hidden page (a desktop view id) never counts.
      ...(server ? { measured: (viewId: string) => viewId.startsWith('web:') } : {}),
      log: () => {}
    })
    const open = (id: string, at: string, edge: 'right' | 'down'): boolean =>
      groups.createBeside(
        'p',
        { tabId: at, edge },
        () => {
          orders.get('p')!.push(id)
          return { id }
        },
        { plugin: true, pluginId: 'bronos.team' }
      ).placed
    const area = (viewId: string, width: number, height: number, cw: number, ch: number): void =>
      groups.viewArea('p', viewId as never, { area: { width, height }, cell: { width: cw, height: ch } })
    const shape = () => groups.groupsOf('p').map((g) => leavesOf(g.root))
    return { groups, sizes, open, area, shape }
  }

  it('near the 40-column boundary: a third pane that zooms is refused, a plain tab’s first split that shows is placed', () => {
    // 720 x 400 px, 8 x 16 cells: halves hold 40 columns (shown), thirds 25 (zoomed). The anchor reports 41 columns.
    const t = make(['L', 'B'])
    t.groups.place('p', { tabId: 'B', at: 'L', edge: 'right' })
    t.sizes.set('L', { cols: 41, rows: 22 })
    t.sizes.set('B', { cols: 41, rows: 22 })
    t.area('web:1', 720, 400, 8, 16)
    expect(t.open('C', 'B', 'right')).toBe(false)
    // A plain tab in the same area (85 columns): halves of 40 show, placed. The cell model refused it (42 < 40 + 4).
    const plain = make(['L'])
    plain.sizes.set('L', { cols: 85, rows: 22 })
    plain.area('desktop:1', 720, 400, 8, 16)
    expect(plain.open('N', 'L', 'right')).toBe(true)
    // The view gone, no geometry left: the cell model's fallback decides again, and refuses it.
    const gone = make(['L'])
    gone.sizes.set('L', { cols: 85, rows: 22 })
    gone.area('desktop:1', 720, 400, 8, 16)
    gone.groups.viewGone('desktop:1' as never)
    expect(gone.open('N', 'L', 'right')).toBe(false)
  })

  it('tiny fonts: a split down that leaves 5 rows in the view is refused', () => {
    // 1000 x 160 px with 4 x 8 cells: the halves hold (80 - 39) / 8 = 5 rows, under 6.
    const t = make(['L'])
    t.sizes.set('L', { cols: 241, rows: 15 })
    t.area('desktop:1', 1000, 160, 4, 8)
    expect(t.open('N', 'L', 'down')).toBe(false)
    expect(t.shape()).toEqual([])
  })

  it('dragged shares: a pane under 20x5 at the shared sizes zooms the view, refused', () => {
    // 1840 x 800 px, 8 x 16 cells: L | [X over Y] at [0.8, 0.2]. X is 368 px wide (41 columns); split right, its halves
    // get 18 columns at these shares, and the view zooms on the 20x5 branch although evened it would show.
    const t = make(['L', 'X', 'Y'])
    t.groups.place('p', { tabId: 'X', at: 'L', edge: 'right' })
    t.groups.place('p', { tabId: 'Y', at: 'X', edge: 'down' })
    const g = t.groups.groupsOf('p')[0]!
    expect(refusalOf(t.groups.resize('p', g.id, (g.root as { id: string }).id, [0.8, 0.2]))).toBeUndefined()
    t.sizes.set('L', { cols: 179, rows: 46 })
    t.sizes.set('X', { cols: 41, rows: 22 })
    t.sizes.set('Y', { cols: 41, rows: 22 })
    t.area('web:1', 1840, 800, 8, 16)
    expect(t.open('N', 'X', 'right')).toBe(false)
  })

  it('a view already zoomed before is no reason; any other view that would start zooming is', () => {
    // A remote phone (300 px: 33 columns) is too small for any split: it does not count for a plain anchor. The
    // desktop shows the halves. Placed.
    const t = make(['L'])
    t.sizes.set('L', { cols: 195, rows: 52 })
    t.area('web:8', 300, 500, 8, 16)
    t.area('desktop:1', 1600, 900, 8, 16)
    expect(t.open('N', 'L', 'right')).toBe(true)
    // A third view that shows the halves but would zoom the thirds (720 px): refused.
    t.sizes.set('N', { cols: 97, rows: 52 })
    t.area('web:9', 720, 400, 8, 16)
    expect(t.open('M', 'N', 'right')).toBe(false)
    expect(t.shape()).toEqual([['L', 'N']])
  })

  it('ignores geometry of a view that does not count (the server’s hidden page) and drops a malformed report', () => {
    // 720 x 200 px would zoom halves; reported by the hidden page, it does not count and the cell model places them.
    const hidden = make(['L'], true)
    hidden.sizes.set('L', { cols: 85, rows: 40 })
    hidden.area('desktop:1', 720, 200, 8, 16)
    expect(hidden.open('N', 'L', 'down')).toBe(true)
    // A malformed report forgets what the view said before.
    const m = make(['L'])
    m.sizes.set('L', { cols: 85, rows: 40 })
    m.area('desktop:1', 720, 200, 8, 16)
    m.groups.viewArea('p', 'desktop:1' as never, undefined)
    expect(m.open('N', 'L', 'down')).toBe(true)
    // Kept, it refuses.
    const k = make(['L'])
    k.sizes.set('L', { cols: 85, rows: 40 })
    k.area('desktop:1', 720, 200, 8, 16)
    expect(k.open('N', 'L', 'down')).toBe(false)
  })

  it('a plain anchor: a local view is strict (the page never zooms a plain tab), a remote one counts only if it can show a split', () => {
    // The desktop at 300 px shows the plain tab whole (no zoom for a plain tab) and would zoom the halves: refused.
    const narrow = make(['L'])
    narrow.area('desktop:1', 300, 500, 8, 16)
    expect(narrow.open('N', 'L', 'right')).toBe(false)
    // A remote phone that would zoom any split, beside a wide desktop: the desktop decides, placed.
    const phone = make(['L'])
    phone.area('web:7', 300, 500, 8, 16)
    phone.area('desktop:1', 1600, 900, 8, 16)
    expect(phone.open('N', 'L', 'right')).toBe(true)
    // The same phone with a desktop that would zoom the halves (600 px: 33 columns each): refused by the desktop.
    const both = make(['L'])
    both.area('web:7', 300, 500, 8, 16)
    both.area('desktop:1', 600, 900, 8, 16)
    expect(both.open('N', 'L', 'right')).toBe(false)
    // A remote view alone that shows the plain tab and would zoom the halves is ignored for a plain anchor.
    const remote = make(['L'])
    remote.area('web:7', 600, 900, 8, 16)
    expect(remote.open('N', 'L', 'right')).toBe(true)
    // Only an ignored phone has reported (the desktop not yet): nothing judged by geometry, so the cell model still
    // checks the desktop's 70 columns, whose halves (34) it would zoom: refused, as with no report at all.
    const early = make(['L'])
    early.sizes.set('L', { cols: 70, rows: 30 })
    expect(early.open('N', 'L', 'right')).toBe(false)
    const early2 = make(['L'])
    early2.sizes.set('L', { cols: 70, rows: 30 })
    early2.area('web:7', 300, 500, 8, 16)
    expect(early2.open('N', 'L', 'right')).toBe(false)
  })
})

describe('tab groups (stacks) in main', () => {
  /** setup() with the deps the stack checks read, and the successors each groupsChanged carried. */
  function stackSetup(order: string[], extra: { docked?: Set<string>; pages?: Set<string>; sizes?: Map<string, { cols: number; rows: number }> } = {}) {
    const orders = new Map([['p', [...order]], ['q', ['x', 'y']]])
    const published: GroupsSnapshot[] = []
    const successors: Array<Record<string, readonly string[]>> = []
    const changes: GroupsChange[] = []
    const sizeReads: string[] = []
    const groups = new TabGroups({
      order: (p) => [...(orders.get(p) ?? [])],
      setOrder: (p, ids) => {
        orders.set(p, [...ids])
      },
      kindOf: (p, t) => (orders.get(p)?.includes(t) ? (extra.pages?.has(t) ? 'page' : 'claude') : undefined),
      dockedOf: (_p, t) => extra.docked?.has(t) === true,
      publish: (_p, snapshot) => published.push(structuredClone(snapshot)),
      changed: () => {},
      groupsChanged: (_p, s) => {
        changes.push(s)
        successors.push(Object.fromEntries(s()))
      },
      sizeOf: (_p, t) => {
        sizeReads.push(t)
        return extra.sizes?.get(t)
      },
      log: () => {}
    })
    const stacks = (): Array<[string | undefined, string[]]> => groups.groupsOf('p').map((g) => [g.kind, leavesOf(g.root)])
    return { groups, orders, published, successors, changes, sizeReads, stacks }
  }

  it('stack with: a new tab group where tabId stood, one snapshot; into appends at the end of the block', () => {
    const t = stackSetup(['a', 'b', 'c', 'd'])
    expect(t.groups.stack('p', { tabId: 'c', with: 'a' }).ok).toBe(true)
    expect(t.stacks()).toEqual([['stack', ['c', 'a']]])
    expect(t.orders.get('p')).toEqual(['b', 'c', 'a', 'd'])
    expect(t.published).toHaveLength(1)
    const gid = t.groups.groupsOf('p')[0]!.id
    expect(t.groups.stack('p', { tabId: 'b', into: gid }).ok).toBe(true)
    expect(t.stacks()).toEqual([['stack', ['c', 'a', 'b']]])
    expect(t.orders.get('p')).toEqual(['c', 'a', 'b', 'd'])
    expect(t.published).toHaveLength(2)
    expect(t.published[1]!.groups[0]!.kind).toBe('stack')
  })

  it('refuses unknown and foreign tabs alike, docked and non-pane tabs on either side, a grouped tab, a split, a full stack', () => {
    const tabs = Array.from({ length: 18 }, (_, i) => `t${i}`)
    const t = stackSetup([...tabs, 'dock', 'a', 'b'], { docked: new Set(['dock']) })
    t.groups.place('p', { tabId: 'b', at: 'a', edge: 'right' })
    const split = t.groups.groupsOf('p')[0]!.id
    const before = t.published.length
    expect(refusalOf(t.groups.stack('p', { tabId: 'x', with: 't0' }))).toBe('unknown-tab')
    expect(refusalOf(t.groups.stack('p', { tabId: 't0', with: 'zz' }))).toBe('unknown-tab')
    expect(refusalOf(t.groups.stack('p', { tabId: 'dock', with: 't0' }))).toBe('docked')
    expect(refusalOf(t.groups.stack('p', { tabId: 't0', with: 'dock' }))).toBe('docked')
    expect(refusalOf(t.groups.stack('p', { tabId: 't0', with: 'a' }))).toBe('grouped')
    expect(refusalOf(t.groups.stack('p', { tabId: 't0', into: split }))).toBe('not-a-stack')
    expect(refusalOf(t.groups.stack('p', { tabId: 't0', into: 'nope' }))).toBe('unknown-group')
    expect(t.published.length).toBe(before)
    t.groups.stack('p', { tabId: 't0', with: 't1' })
    const stack = t.groups.groupsOf('p').find((g) => g.kind === 'stack')!.id
    for (const tab of tabs.slice(2, 16)) expect(t.groups.stack('p', { tabId: tab, into: stack }).ok).toBe(true)
    expect(refusalOf(t.groups.stack('p', { tabId: 't16', into: stack }))).toBe('stack-full')
    // Another project's group id is unknown here.
    expect(refusalOf(t.groups.stack('q', { tabId: 'x', into: stack }))).toBe('unknown-group')
    const pages = stackSetup(['a', 'b'], { pages: new Set(['b']) })
    // Every kind is a pane today, a page tab included.
    expect(pages.groups.stack('p', { tabId: 'a', with: 'b' }).ok).toBe(true)
  })

  it('a 12- and a 16-member stack survive sync and restore', () => {
    for (const n of [12, 16]) {
      const tabs = Array.from({ length: n }, (_, i) => `t${i}`)
      const t = stackSetup(tabs)
      t.groups.stack('p', { tabId: 't0', with: 't1' })
      const gid = t.groups.groupsOf('p')[0]!.id
      for (const tab of tabs.slice(2)) t.groups.stack('p', { tabId: tab, into: gid })
      const before = JSON.stringify(t.groups.groupsOf('p'))
      t.groups.sync('p')
      expect(JSON.stringify(t.groups.groupsOf('p'))).toBe(before)
      expect(t.stacks()).toEqual([['stack', tabs]])
      // A restart: the saved record comes back under new tab ids, still a stack of all of them.
      const saved = JSON.parse(before) as unknown
      const r = stackSetup(tabs.map((x) => `new-${x}`))
      r.groups.restore('p', saved, new Map(tabs.map((x) => [x, `new-${x}`])))
      expect(r.stacks()).toEqual([['stack', tabs.map((x) => `new-${x}`)]])
    }
  })

  it('the person’s split of a stack member takes it out in the same step; a plugin’s beside on one stays plain', () => {
    const t = stackSetup(['a', 'b', 'c', 'x'])
    t.groups.stack('p', { tabId: 'a', with: 'b' })
    t.groups.stack('p', { tabId: 'c', into: t.groups.groupsOf('p')[0]!.id })
    t.published.length = 0
    // tabs.create with beside on b (New tab › right): created, b out of its stack, placed: one snapshot.
    t.orders.get('p')!.push('n1')
    const made = t.groups.createBeside('p', { tabId: 'b', edge: 'right' }, () => ({ id: 'n1' }))
    expect(made.placed).toBe(true)
    expect(t.published).toHaveLength(1)
    // b stays in its group: its member is now a split of b and the new tab.
    expect(t.stacks()).toEqual([['stack', ['a', 'b', 'n1', 'c']]])
    expect(membersOf(t.groups.groupsOf('p')[0]!).map(leavesOf)).toEqual([['a'], ['b', 'n1'], ['c']])
    expect(t.orders.get('p')).toEqual(['a', 'b', 'n1', 'c', 'x'])
    // A plugin's beside naming a stack member: the tab opens plain, the stack is untouched.
    t.orders.get('p')!.push('n2')
    const plugin = t.groups.createBeside('p', { tabId: 'a', edge: 'right' }, () => ({ id: 'n2' }), { plugin: true, pluginId: 'x.y' })
    expect(plugin.placed).toBe(false)
    expect(t.stacks()[0]).toEqual(['stack', ['a', 'b', 'n1', 'c']])
    expect(refusalOf(t.groups.place('p', { tabId: 'x', at: 'a', edge: 'down' }, { plugin: true }))).toBe('in-stack')
    // Nor beside a pane of a split member.
    t.orders.get('p')!.push('n3')
    expect(t.groups.createBeside('p', { tabId: 'n1', edge: 'down' }, () => ({ id: 'n3' }), { plugin: true, pluginId: 'x.y' }).placed).toBe(false)
    // The person's groups.place with a stack anchor: in place, the group stays.
    expect(t.groups.place('p', { tabId: 'x', at: 'c', edge: 'down' }).ok).toBe(true)
    expect(membersOf(t.groups.groupsOf('p')[0]!).map(leavesOf)).toEqual([['a'], ['b', 'n1'], ['c', 'x']])
  })

  it('resize of a stack is refused and publishes nothing; joinOrder of a stack member is the member alone', () => {
    const t = stackSetup(['a', 'b', 'c', 'd'])
    t.groups.stack('p', { tabId: 'a', with: 'b' })
    t.groups.place('p', { tabId: 'd', at: 'c', edge: 'right' })
    const [stack, split] = t.groups.groupsOf('p')
    const n = t.published.length
    expect(refusalOf(t.groups.resize('p', stack!.id, stack!.root.id, [0.3, 0.7]))).toBe('unknown-split')
    expect(t.published).toHaveLength(n)
    expect(t.groups.joinOrder('p', 'b')).toEqual(['b'])
    expect(t.groups.joinOrder('p', 'c')).toEqual(['c', 'd'])
    expect(split!.kind).toBeUndefined()
  })

  it('moves in, out of and within a stack read no sizes (a member’s pane is the whole area); a split’s do', () => {
    const t = stackSetup(['a', 'b', 'c', 'd'])
    t.groups.stack('p', { tabId: 'a', with: 'b' })
    t.groups.stack('p', { tabId: 'c', into: t.groups.groupsOf('p')[0]!.id })
    t.groups.remove('p', 'b')
    t.groups.tabClosed('c')
    expect(t.sizeReads).toEqual([])
    t.groups.place('p', { tabId: 'd', at: 'b', edge: 'right' })
    expect(t.sizeReads.length).toBeGreaterThan(0)
  })

  it('createInto: a plain anchor makes a stack, a member’s appends; in a split, docked, full, gone or not a plugin: plain', () => {
    const tabs = Array.from({ length: 17 }, (_, i) => `t${i}`)
    const t = stackSetup(['a', 'b', 'c', 'dock', ...tabs], { docked: new Set(['dock']) })
    const open = (anchor: string, id: string, plugin = true): boolean => {
      t.orders.get('p')!.push(id)
      return t.groups.createInto('p', anchor, () => ({ id }), plugin ? { plugin: true, pluginId: 'x.y' } : {}).placed
    }
    const n = t.published.length
    expect(open('a', 'n1')).toBe(true)
    expect(t.published).toHaveLength(n + 1)
    expect(open('n1', 'n2')).toBe(true)
    expect(t.stacks()).toEqual([['stack', ['a', 'n1', 'n2']]])
    expect(t.orders.get('p')!.slice(0, 3)).toEqual(['a', 'n1', 'n2'])
    t.groups.place('p', { tabId: 'c', at: 'b', edge: 'right' })
    expect(open('b', 'n3')).toBe(false)
    expect(open('dock', 'n4')).toBe(false)
    expect(open('gone', 'n5')).toBe(false)
    expect(open('t0', 'n6', false)).toBe(false)
    for (const tab of tabs.slice(0, 13)) t.groups.stack('p', { tabId: tab, into: t.groups.groupsOf('p')[0]!.id })
    expect(t.stacks()[0]![1]).toHaveLength(16)
    expect(open('a', 'n7')).toBe(false)
    expect(t.stacks()[0]![1]).toHaveLength(16)
    // A null create (an overlay entry) places nothing.
    expect(t.groups.createInto('p', 'a', () => null, { plugin: true }).placed).toBe(false)
  })

  it('createInto: groupName names the stack the open makes, in the same snapshot; never an existing stack; plain ignores it', () => {
    const t = stackSetup(['a', 'b', 'c', 'd', 'e'])
    const open = (anchor: string, id: string, groupName?: string): boolean => {
      t.orders.get('p')!.push(id)
      return t.groups.createInto('p', anchor, () => ({ id }), { plugin: true, pluginId: 'x.y', ...(groupName !== undefined ? { groupName } : {}) }).placed
    }
    const nameOf = (tab: string): string | undefined => t.groups.groupsOf('p').find((g) => leavesOf(g.root).includes(tab))?.name
    const n = t.published.length
    expect(open('a', 'n1', 'Checkout')).toBe(true)
    // One snapshot: the stack and its name together, never an unnamed group first.
    expect(t.published).toHaveLength(n + 1)
    expect(t.published.at(-1)!.groups.find((g) => leavesOf(g.root).includes('n1'))!.name).toBe('Checkout')
    // Appended to a stack that exists: its name stays.
    expect(open('n1', 'n2', 'Other')).toBe(true)
    expect(nameOf('n2')).toBe('Checkout')
    // The person's stack with no name stays unnamed; one the person named keeps that name.
    expect(t.groups.stack('p', { tabId: 'b', with: 'c' }).ok).toBe(true)
    expect(open('b', 'n3', 'Team')).toBe(true)
    expect(nameOf('n3')).toBeUndefined()
    const bc = t.groups.groupsOf('p').find((g) => leavesOf(g.root).includes('b'))!
    expect(t.groups.rename('p', bc.id, 'Mine').ok).toBe(true)
    expect(open('c', 'n4', 'Team')).toBe(true)
    expect(nameOf('n4')).toBe('Mine')
    // Not placed (the anchor is in a split): no group made, nothing named.
    expect(t.groups.place('p', { tabId: 'e', at: 'd', edge: 'right' }).ok).toBe(true)
    const before = structuredClone(t.groups.groupsOf('p'))
    expect(open('d', 'n5', 'Team')).toBe(false)
    expect(t.groups.groupsOf('p')).toEqual(before)
    // A name the rule refuses (HostApi refuses it first): the stack is made, unnamed.
    expect(open('n5', 'n6', '   ')).toBe(true)
    expect(nameOf('n6')).toBeUndefined()
    // No name asked: unnamed, as before.
    t.orders.get('p')!.push('n7')
    expect(open('n7', 'n8')).toBe(true)
    expect(nameOf('n8')).toBeUndefined()
  })

  it('a split member in main: join order, resize, a pane’s close, Ungroup split and a split joining whole', () => {
    const docked = new Set<string>()
    const t = stackSetup(['a', 'b', 'c', 'x', 'y', 'd', 'n'], { docked })
    t.groups.stack('p', { tabId: 'a', with: 'b' })
    const gid = t.groups.groupsOf('p')[0]!.id
    t.groups.stack('p', { tabId: 'c', into: gid })
    expect(t.groups.place('p', { tabId: 'x', at: 'b', edge: 'right' }).ok).toBe(true)
    // The first split member of the project's tab group.
    const member = (): PaneSplit => membersOf(t.groups.groupsOf('p')[0]!).find((m) => !('tab' in m)) as PaneSplit
    expect(leavesOf(member())).toEqual(['b', 'x'])
    // A browser view showing a pane of the split member streams every pane of it, a tab member only itself.
    expect(t.groups.joinOrder('p', 'x')).toEqual(['x', 'b'])
    expect(t.groups.joinOrder('p', 'a')).toEqual(['a'])
    // Dividers inside the member move; the group's own row has none.
    expect(t.groups.resize('p', gid, member().id, [0.7, 0.3]).ok).toBe(true)
    expect(refusalOf(t.groups.resize('p', gid, t.groups.groupsOf('p')[0]!.root.id, [0.2, 0.3, 0.5]))).toBe('unknown-split')
    // A pane's close: the pane that took its space inside the member; a tab member's is the stack rule (no pane).
    expect(t.groups.paneCloseOf('x')!()).toEqual({ pane: true, next: 'b' })
    expect(t.groups.paneCloseOf('a')).toBeUndefined()
    // A guest that cannot see b sees x as a tab member: no pane there.
    expect(t.groups.paneCloseOf('x')!((tab) => tab !== 'b')).toEqual({ pane: false })
    // Three panes: the one beside the closing pane takes its space.
    expect(t.groups.place('p', { tabId: 'y', at: 'x', edge: 'down' }).ok).toBe(true)
    expect(t.groups.paneCloseOf('y')!()).toEqual({ pane: true, next: 'x' })
    // A plugin's into anchored at a pane of the split member: appended as a tab member.
    t.orders.get('p')!.push('n2')
    expect(t.groups.createInto('p', 'y', () => ({ id: 'n2' }), { plugin: true, pluginId: 'x.y' }).placed).toBe(true)
    expect(membersOf(t.groups.groupsOf('p')[0]!).map(leavesOf)).toEqual([['a'], ['b', 'x', 'y'], ['c'], ['n2']])
    // Ungroup split: the member leaves as its own split right after the block; a view on one of its panes goes to
    // the next member (the first open pane of each, nearest first).
    const mid = member().id
    t.successors.length = 0
    expect(t.groups.removeMember('p', mid).ok).toBe(true)
    expect(t.stacks()).toEqual([
      ['stack', ['a', 'c', 'n2']],
      [undefined, ['b', 'x', 'y']]
    ])
    expect(t.orders.get('p')).toEqual(['a', 'c', 'n2', 'b', 'x', 'y', 'd', 'n'])
    expect(t.successors.at(-1)).toEqual({ b: ['c', 'n2', 'a'], x: ['c', 'n2', 'a'], y: ['c', 'n2', 'a'] })
    expect(refusalOf(t.groups.removeMember('p', mid))).toBe('unknown-split')
    expect(refusalOf(t.groups.removeMember('q', 'anything'))).toBe('unknown-split')
    // The split back in, whole: no view moves (they were not in a tab group).
    const sid = t.groups.groupsOf('p')[1]!.id
    t.successors.length = 0
    expect(t.groups.stack('p', { group: sid, into: gid }).ok).toBe(true)
    expect(membersOf(t.groups.groupsOf('p')[0]!).map(leavesOf)).toEqual([['a'], ['c'], ['n2'], ['b', 'x', 'y']])
    expect(t.groups.groupsOf('p')).toHaveLength(1)
    expect(t.successors.at(-1)).toEqual({})
    // A member leaving: the split member is named by its first pane, for a guest by the first pane it may see.
    t.groups.remove('p', 'n2')
    expect(t.successors.at(-1)).toEqual({ n2: ['b', 'c', 'a'] })
    expect(Object.fromEntries(t.changes.at(-1)!((tab) => tab !== 'b'))).toEqual({ n2: ['x', 'c', 'a'] })
    // A split with a docked tab or a page refused like a plain tab's Group ▸; another project's group id unknown.
    t.groups.removeMember('p', member().id)
    const sid2 = t.groups.groupsOf('p').find((g) => g.kind === undefined)!.id
    docked.add('d')
    expect(refusalOf(t.groups.stack('p', { group: sid2, with: 'd' }))).toBe('docked')
    expect(refusalOf(t.groups.stack('q', { group: sid2, with: 'x' }))).toBe('unknown-group')
    expect(t.groups.stack('p', { group: sid2, with: 'n' }).ok).toBe(true)
    expect(t.stacks()[1]).toEqual(['stack', ['b', 'x', 'y', 'n']])
    // Ungroup all: the split member stays a split.
    t.groups.dissolve('p', t.groups.groupsOf('p')[1]!.id)
    expect(t.stacks()[1]).toEqual([undefined, ['b', 'x', 'y']])
  })

  it('a pane leaving a split member that stays: docked or moved into another group elsewhere, the pane that took its space; Ungrouped, it stays', () => {
    const docked = new Set<string>()
    const t = stackSetup(['a', 'b', 'x', 'y', 'c', 'd'], { docked })
    t.groups.stack('p', { tabId: 'a', with: 'b' })
    expect(t.groups.place('p', { tabId: 'x', at: 'b', edge: 'right' }).ok).toBe(true)
    expect(t.groups.place('p', { tabId: 'y', at: 'x', edge: 'down' }).ok).toBe(true)
    expect(t.groups.place('p', { tabId: 'c', at: 'd', edge: 'right' }).ok).toBe(true)
    expect(membersOf(t.groups.groupsOf('p')[0]!).map(leavesOf)).toEqual([['a'], ['b', 'x', 'y']])
    // y moved into the split [d, c] from another view: x took its space in the member.
    expect(t.groups.place('p', { tabId: 'y', at: 'c', edge: 'down' }).ok).toBe(true)
    expect(t.successors.at(-1)).toEqual({ y: ['x'] })
    // A guest that cannot see x: on its page the member was [b, y] and b took y's space.
    expect(Object.fromEntries(t.changes.at(-1)!((tab) => tab !== 'x'))).toEqual({ y: ['b'] })
    // x moved to the Terminal panel (the dock path's remove): b took its space.
    expect(t.groups.remove('p', 'x', { docking: true }).ok).toBe(true)
    expect(t.successors.at(-1)).toEqual({ x: ['b'] })
    // Ungrouped elsewhere while the member stays: the tab stays shown, no entry.
    expect(t.groups.place('p', { tabId: 'x', at: 'b', edge: 'right' }).ok).toBe(true)
    expect(t.groups.remove('p', 'x').ok).toBe(true)
    expect(t.successors.at(-1)).toEqual({})
  })

  it('names the candidates by the snapshots’ shape: the stack still there or the tab gone; a gone stack keeps an open tab', () => {
    const docked = new Set<string>()
    const t = stackSetup(['a', 'b', 'c', 'd', 'e'], { docked })
    t.groups.stack('p', { tabId: 'a', with: 'b' })
    const gid = t.groups.groupsOf('p')[0]!.id
    for (const x of ['c', 'd', 'e']) t.groups.stack('p', { tabId: x, into: gid })
    t.successors.length = 0
    // Closed: the next member. An exit's focus is that member alone, not the view's most recently used.
    t.groups.tabClosed('b')
    // The page's walk: the members after it nearest first, then those before it.
    expect(t.successors.at(-1)).toEqual({ b: ['c', 'd', 'e', 'a'] })
    // An exit's focus takes these in order (the first the view sees), never the view's most recent member.
    expect(t.groups.departure('b')).toEqual({ panes: ['c', 'd', 'e', 'a'], ordered: true })
    t.orders.set('p', ['a', 'c', 'd', 'e'])
    // Ungrouped: the next member; the last member: the previous one.
    t.groups.remove('p', 'e')
    expect(t.successors.at(-1)).toEqual({ e: ['d', 'c', 'a'] })
    // Split by the person: e goes beside c inside the group (c's member a split of the two); nobody moves.
    t.groups.place('p', { tabId: 'e', at: 'c', edge: 'right' })
    expect(t.successors.at(-1)).toEqual({})
    // Moved to the Terminal panel elsewhere (pruned by a sync): it left the main area, so it counts as gone, as the page
    // sees it: the next member is the split member, named by its first pane, then a.
    docked.add('d')
    t.groups.sync('p')
    expect(t.successors.at(-1)).toEqual({ d: ['c', 'a'] })
    // A pane of a split member closing: the split rule inside the member, the pane that took its space (c, now a tab
    // member, as the page's selectionAfterSnapshot); its departed panes are the rest of that member, by the view's most
    // recently used, and the other members' panes for a view that sees none of them.
    t.groups.tabClosed('e')
    expect(t.successors.at(-1)).toEqual({ e: ['c'] })
    expect(t.groups.departure('e')).toEqual({ panes: ['c'], ordered: false, fallback: ['a'] })
    // Ungroup all: every member keeps showing itself.
    const u = stackSetup(['a', 'b', 'c'])
    u.groups.stack('p', { tabId: 'a', with: 'b' })
    u.groups.dissolve('p', u.groups.groupsOf('p')[0]!.id)
    expect(u.successors.at(-1)).toEqual({})
    // A two-member stack's Ungroup of a looks the same as Ungroup all: a stays shown.
    u.groups.stack('p', { tabId: 'a', with: 'b' })
    u.groups.remove('p', 'a')
    expect(u.successors.at(-1)).toEqual({})
    // Closing one of two: the stack is gone with it, the leftover tab is the successor.
    u.groups.stack('p', { tabId: 'a', with: 'b' })
    u.orders.set('p', ['b', 'c'])
    u.groups.tabClosed('a')
    expect(u.successors.at(-1)).toEqual({ a: ['b'] })
    expect(u.groups.departedPanes('a')).toEqual(['b'])
    // A two-member stack whose shown member is moved into a split elsewhere: the stack is gone and the tab still open in
    // the main area, so a view showing it keeps it (it does not jump to the other member).
    const m = stackSetup(['a', 'b', 'c'])
    m.groups.stack('p', { tabId: 'a', with: 'b' })
    expect(m.groups.place('p', { tabId: 'a', at: 'c', edge: 'right' }).ok).toBe(true)
    expect(m.groups.groupsOf('p').map((g) => [g.kind, leavesOf(g.root)])).toEqual([[undefined, ['c', 'a']]])
    expect(m.successors.at(-1)).toEqual({})
  })

  it('several members leaving in one snapshot: a candidate that left too is never named', () => {
    const docked = new Set<string>()
    const t = stackSetup(['a', 'b', 'c', 'd', 'e'], { docked })
    t.groups.stack('p', { tabId: 'a', with: 'b' })
    const gid = t.groups.groupsOf('p')[0]!.id
    for (const x of ['c', 'd', 'e']) t.groups.stack('p', { tabId: x, into: gid })
    // b and c both moved to the Terminal panel before one sync: b's walk skips c.
    docked.add('b')
    docked.add('c')
    t.groups.sync('p')
    expect(t.groups.groupsOf('p').map((g) => leavesOf(g.root))).toEqual([['a', 'd', 'e']])
    expect(t.successors.at(-1)).toEqual({ b: ['d', 'e', 'a'], c: ['d', 'e', 'a'] })
  })

  it('paneCloseOf: a split’s pane goes to the pane that took its space, per view; a member or a plain tab has none', () => {
    const t = stackSetup(['a', 'b', 'c', 'd', 'e', 'f'])
    t.groups.stack('p', { tabId: 'a', with: 'b' })
    expect(t.groups.place('p', { tabId: 'd', at: 'c', edge: 'right' }).ok).toBe(true)
    expect(t.groups.place('p', { tabId: 'e', at: 'd', edge: 'down' }).ok).toBe(true)
    expect(t.groups.paneCloseOf('a')).toBeUndefined()
    expect(t.groups.paneCloseOf('f')).toBeUndefined()
    // c | (d over e): closing d, e grows into its space; closing c, d and e share it and the first wins.
    expect(t.groups.paneCloseOf('d')!()).toEqual({ pane: true, next: 'e' })
    expect(t.groups.paneCloseOf('c')!()).toEqual({ pane: true, next: 'd' })
    // A guest shown d and e only: closing d, e. One shown c alone: c is a plain tab on its page, not a pane.
    expect(t.groups.paneCloseOf('d')!((x) => x !== 'c')).toEqual({ pane: true, next: 'e' })
    expect(t.groups.paneCloseOf('c')!((x) => x === 'c')).toEqual({ pane: false })
    // Read before the close: after it the tab is in no group.
    t.groups.tabClosed('d')
    expect(t.groups.paneCloseOf('d')).toBeUndefined()
  })

  it('paneCloseOf per view: the closed tab leaves main’s arrangement first, then the view’s projection (as its page gets it)', () => {
    const t = stackSetup(['a', 'b', 'c', 'd'])
    // C over D, beside B; A across the bottom.
    const leaf = (tab: string) => ({ tab })
    const saved = [
      {
        id: 'g',
        root: {
          id: 'r',
          dir: 'column',
          sizes: [0.5, 0.5],
          children: [
            { id: 'top', dir: 'row', sizes: [0.5, 0.5], children: [{ id: 'cd', dir: 'column', sizes: [0.5, 0.5], children: [leaf('c'), leaf('d')] }, leaf('b')] },
            leaf('a')
          ]
        }
      }
    ]
    t.groups.restore('p', saved, new Map(['a', 'b', 'c', 'd'].map((x) => [x, x])))
    expect(leavesOf(t.groups.groupsOf('p')[0]!.root)).toEqual(['c', 'd', 'b', 'a'])
    // A guest not shown B, showing D: D closes. Main drops D (C takes the top-left), and the guest's page then gets
    // that projected: C over A, C where D was. Projecting first and removing after would hand it A.
    expect(t.groups.paneCloseOf('d')!((x) => x !== 'b')).toEqual({ pane: true, next: 'c' })
    expect(t.groups.paneCloseOf('d')!()).toEqual({ pane: true, next: 'c' })
  })

  it('docking through dockTab’s real order (out of the group, then docked): the docked member counts as gone', () => {
    const docked = new Set<string>()
    const t = stackSetup(['a', 'b', 'c'], { docked })
    t.groups.stack('p', { tabId: 'a', with: 'b' })
    // index.ts's DockDeps: the same ungroup call, and setDock marks it docked only after.
    const deps: DockDeps = {
      kindOf: () => 'shell',
      dockOf: (_p, x) => (docked.has(x) ? 'panel' : undefined),
      ungroup: (p, x) => void t.groups.remove(p, x, { docking: true }),
      setDock: (_p, x, d) => {
        if (d === 'panel') docked.add(x)
        else docked.delete(x)
        return true
      },
      docked: () => {},
      undocked: () => {},
      announce: () => {},
      selectIn: () => {}
    }
    dockTab(deps, 'p', 'a', 'panel', 'desktop:1' as ViewId)
    expect(docked.has('a')).toBe(true)
    // The two-member stack dissolved and a left the main area: a view showing a shows b, as its page does.
    expect(t.successors.at(-1)).toEqual({ a: ['b'] })
    // The person's own Ungroup (no docking) of a two-member stack keeps the tab.
    t.groups.stack('p', { tabId: 'b', with: 'c' })
    t.groups.remove('p', 'b')
    expect(t.successors.at(-1)).toEqual({})
  })

  it('a guest’s successors are judged over the projection its page gets', () => {
    const t = stackSetup(['a', 'b', 'h', 'c'])
    t.groups.stack('p', { tabId: 'a', with: 'b' })
    const gid = t.groups.groupsOf('p')[0]!.id
    t.groups.stack('p', { tabId: 'h', into: gid })
    const sees = (x: string): boolean => x !== 'h'
    // a ungrouped: the owner's stack survives as [b, h], so the owner's view moves to b; the guest's page sees [b] alone,
    // a plain tab, so its stack is gone and a (still open) stays shown.
    t.groups.remove('p', 'a')
    expect(t.successors.at(-1)).toEqual({ a: ['b', 'h'] })
    expect(Object.fromEntries(t.changes.at(-1)!(sees))).toEqual({})
    // A member closed next to a hidden one: the guest's walk skips it; the exit focus takes the candidates in order.
    t.groups.stack('p', { tabId: 'a', into: gid })
    t.groups.stack('p', { tabId: 'c', into: gid })
    expect(t.groups.groupsOf('p').map((g) => leavesOf(g.root))).toEqual([['b', 'h', 'a', 'c']])
    t.groups.tabClosed('b')
    expect(t.successors.at(-1)).toEqual({ b: ['h', 'a', 'c'] })
    expect(Object.fromEntries(t.changes.at(-1)!(sees))).toEqual({ b: ['a', 'c'] })
    expect(t.groups.departure('b')).toEqual({ panes: ['h', 'a', 'c'], ordered: true })
  })

  it('a placed into selects nothing anywhere (focus or not); an unplaced one is selected as a plain tab', () => {
    const t = stackSetup(['a', 'b'])
    expect(t.groups.pluginFocus('p', { tabId: 'b', placed: true, anchor: 'a', into: true }, 'desktop', () => 'a')).toBeUndefined()
    expect(t.groups.pluginFocus('p', { tabId: 'b', placed: true, into: true }, 'web:1', () => undefined)).toBeUndefined()
    expect(t.groups.pluginFocus('p', { tabId: 'b', placed: false, into: true }, 'web:1', () => undefined)).toEqual({ to: 'window', tabId: 'b' })
  })
})
