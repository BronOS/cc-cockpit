import { describe, expect, it } from 'vitest'
import type { TabInfo } from '../../src/shared/ipc'
import type { TabGroup } from '../../src/shared/tab-groups'
import { tabControls } from '../../src/renderer/guests/tab-access-model'
import { besideBlocked, groupItems, groupTargets, splitGroupTargets, splitMemberItems, splitMemberOf, splitTargets, STACK_FULL_TEXT, tabMenuItems } from '../../src/renderer/tabs/tab-menu'

const row = (id: string, members: string[]): TabGroup['root'] => ({
  id: `${id}-root`,
  dir: 'row',
  children: members.map((t) => ({ tab: t })),
  sizes: members.map(() => 1 / members.length)
})
const stack = (id: string, members: string[]): TabGroup => ({ id, root: row(id, members), kind: 'stack' })
const split = (id: string, members: string[]): TabGroup => ({ id, root: row(id, members) })
const tab = (id: string, kind: TabInfo['kind'] = 'claude'): TabInfo => ({ id, kind, cwd: '/', gen: 1 })

const owner = tabControls('owner')
const opts = { canDock: true, step: { left: true, right: false } }
const ids = (items: ReturnType<typeof tabMenuItems>) => items.map((i) => i.id)

describe('tabMenuItems', () => {
  const groups = [stack('g', ['m1', 'm2']), split('s', ['s1', 's2'])]

  it("a plain tab: today's items, Split ▸ then Group ▸", () => {
    expect(ids(tabMenuItems(tab('p'), groups, owner, opts))).toEqual([
      'move-left',
      'move-right',
      'rename',
      'split',
      'group',
      'room',
      'toggles',
      'share',
      'flag',
      'close'
    ])
    const items = tabMenuItems(tab('p'), groups, owner, opts)
    expect(items.find((i) => i.id === 'move-left')?.disabled).toBe(false)
    expect(items.find((i) => i.id === 'move-right')?.disabled).toBe(true)
  })

  it('a tab group member and a split member get Ungroup in place of Group ▸', () => {
    for (const id of ['m1', 's2']) {
      const got = ids(tabMenuItems(tab(id), groups, owner, opts))
      expect(got).toContain('ungroup')
      expect(got).not.toContain('group')
      expect(got.indexOf('ungroup')).toBe(got.indexOf('split') + 1)
    }
  })

  it('a shell offers Move to Terminal panel; Rename is for Claude tabs', () => {
    const got = ids(tabMenuItems(tab('sh', 'shell'), [], owner, opts))
    expect(got).toContain('dock')
    expect(got).not.toContain('rename')
    expect(ids(tabMenuItems(tab('sh', 'shell'), [], owner, { ...opts, canDock: false }))).not.toContain('dock')
  })

  it("a write guest gets Close alone, a member's menu included", () => {
    const write = tabControls('write')
    expect(ids(tabMenuItems(tab('p'), groups, write, opts))).toEqual(['close'])
    expect(ids(tabMenuItems(tab('m1'), groups, write, opts))).toEqual(['close'])
  })

  it('a read guest gets nothing', () => {
    expect(tabMenuItems(tab('m1'), groups, tabControls('read'), opts)).toEqual([])
  })
})

describe('groupItems', () => {
  it('a tab group: Rename group…, Ungroup all, Close all', () => {
    expect(groupItems(stack('g', ['a', 'b', 'c']), 3, owner).map((i) => i.label)).toEqual(['Rename group…', 'Ungroup all', 'Close all (3 tabs)…'])
  })
  it('a split: Rename split… and Equalize too', () => {
    expect(groupItems(split('s', ['a', 'b']), 2, owner).map((i) => i.label)).toEqual(['Rename split…', 'Equalize', 'Ungroup all', 'Close all (2 tabs)…'])
  })
  it("are the owner's only", () => {
    expect(groupItems(stack('g', ['a', 'b']), 2, tabControls('write'))).toEqual([])
    expect(groupItems(stack('g', ['a', 'b']), 2, tabControls('read'))).toEqual([])
  })
})

describe('splitTargets', () => {
  it('lists every other pane tab but tab group members', () => {
    const tabs = ['p', 'q', 'm1', 'm2', 's1', 's2'].map((id) => tab(id))
    const groups = [stack('g', ['m1', 'm2']), split('s', ['s1', 's2'])]
    expect(splitTargets('p', tabs, groups).map((t) => t.id)).toEqual(['q', 's1', 's2'])
    // From a tab group member: its sibling tab members too (Split ▸ on a member keeps it in the group).
    expect(splitTargets('m1', tabs, groups).map((t) => t.id)).toEqual(['p', 'q', 'm2', 's1', 's2'])
  })
})

describe('groupTargets', () => {
  it('tab groups to join (not splits), and plain tabs to group with', () => {
    const tabs = ['p', 'q', 'm1', 'm2', 's1', 's2', 'r'].map((id) => tab(id))
    const groups = [split('s', ['s1', 's2']), stack('g', ['m1', 'm2'])]
    const t = groupTargets('p', tabs, groups)
    expect(t.join.map((j) => [j.group.id, j.count, j.full])).toEqual([['g', 2, false]])
    expect(t.with.map((x) => x.id)).toEqual(['q', 'r'])
  })
  it('lists a full tab group greyed', () => {
    const members = Array.from({ length: 16 }, (_, i) => `m${i}`)
    const tabs = [tab('p'), ...members.map((id) => tab(id))]
    expect(groupTargets('p', tabs, [stack('g', members)]).join[0]).toMatchObject({ count: 16, full: true })
  })
  it('is empty with no other plain tab and no tab group', () => {
    expect(groupTargets('p', [tab('p')], [])).toEqual({ join: [], with: [], splits: [] })
  })
})

// A tab group whose second member is a split of two panes: g = [a, (b | c), d].
const nested = (): TabGroup => ({
  id: 'g',
  kind: 'stack',
  root: {
    id: 'g-root',
    dir: 'row',
    children: [{ tab: 'a' }, { id: 'sm', dir: 'row', children: [{ tab: 'b' }, { tab: 'c' }], sizes: [0.5, 0.5] }, { tab: 'd' }],
    sizes: [1 / 3, 1 / 3, 1 / 3]
  }
})

describe('split members in the menus', () => {
  it("a plain split's pane gets Ungroup and Group split ▸; a tab group's member, Ungroup alone", () => {
    const groups = [split('s', ['s1', 's2']), nested()]
    expect(ids(tabMenuItems(tab('s1'), groups, owner, opts))).toEqual(expect.arrayContaining(['ungroup', 'group-split']))
    expect(ids(tabMenuItems(tab('b'), groups, owner, opts))).toContain('ungroup')
    expect(ids(tabMenuItems(tab('b'), groups, owner, opts))).not.toContain('group-split')
    expect(ids(tabMenuItems(tab('b'), groups, owner, opts))).not.toContain('group')
  })

  it("a split member row's menu: Split ▸, Equalize, Ungroup split, Close split; a write guest none of the group items", () => {
    expect(ids(splitMemberItems(owner))).toEqual(['split', 'equalize-member', 'ungroup-split', 'close-split'])
    const write = ids(splitMemberItems(tabControls('write')))
    expect(write).not.toContain('equalize-member')
    expect(write).not.toContain('ungroup-split')
    expect(write).not.toContain('close-split')
  })

  it('Split ▸ on a member: its siblings (a sibling split member\'s panes too), plain tabs, plain split panes and other groups; never its own split member', () => {
    const tabs = ['a', 'b', 'c', 'd', 'p', 's1', 'x'].map((id) => tab(id))
    const groups = [nested(), split('s', ['s1']), stack('h', ['x'])]
    // From a pane of the split member: a and d (sibling tab members), never c (the same member).
    expect(splitTargets('b', tabs, groups).map((t) => t.id)).toEqual(['a', 'd', 'p', 's1', 'x'])
    // From a tab member: the other members' tabs, a sibling split member's panes included.
    expect(splitTargets('a', tabs, groups).map((t) => t.id)).toEqual(['b', 'c', 'd', 'p', 's1', 'x'])
  })

  it('Group ▸ on a plain tab lists whole splits to make a new group with, full by tab count', () => {
    const tabs = ['p', 's1', 's2', 'a', 'b', 'c', 'd'].map((id) => tab(id))
    const t = groupTargets('p', tabs, [split('s', ['s1', 's2']), nested()])
    expect(t.splits.map((s) => [s.group.id, s.count])).toEqual([['s', 2]])
    expect(t.join.map((j) => [j.group.id, j.count])).toEqual([['g', 4]])
  })

  it('Group split ▸ lists tab groups (full when its panes would pass 16 tabs) and plain tabs', () => {
    const many = Array.from({ length: 15 }, (_, i) => `m${i}`)
    const tabs = ['s1', 's2', 'p', ...many].map((id) => tab(id))
    const s = split('s', ['s1', 's2'])
    const t = splitGroupTargets(s, tabs, [s, stack('big', many)])
    expect(t.join[0]).toMatchObject({ count: 15, full: true })
    expect(t.with.map((x) => x.id)).toEqual(['p'])
  })

  it('Split ▸ in a full tab group: a new tab and a tab from outside are blocked, a sibling is not', () => {
    const many = Array.from({ length: 16 }, (_, i) => `m${i}`)
    const full = [stack('g', many)]
    expect(besideBlocked('m0', undefined, full)).toBe(STACK_FULL_TEXT)
    expect(besideBlocked('m0', 'p', full)).toBe(STACK_FULL_TEXT)
    expect(besideBlocked('m0', 'm5', full)).toBeUndefined()
    expect(besideBlocked('m0', undefined, [stack('g', many.slice(1))])).toBeUndefined()
    expect(besideBlocked('p', undefined, full)).toBeUndefined()
  })

  it('splitMemberOf names the split member holding a pane, nothing for a tab member', () => {
    expect(splitMemberOf([nested()], 'c')?.member.id).toBe('sm')
    expect(splitMemberOf([nested()], 'a')).toBeUndefined()
    expect(splitMemberOf([split('s', ['s1', 's2'])], 's1')).toBeUndefined()
  })
})
