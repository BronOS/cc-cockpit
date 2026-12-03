import { describe, expect, it } from 'vitest'
import type { TabInfo } from '../../src/shared/ipc'
import type { TabGroup } from '../../src/shared/tab-groups'
import { tabControls } from '../../src/renderer/guests/tab-access-model'
import { groupItems, groupTargets, splitTargets, tabMenuItems } from '../../src/renderer/tabs/tab-menu'

const row = (id: string, members: string[]): TabGroup['root'] => ({
  id: `${id}-root`,
  dir: 'row',
  children: members.map((t) => ({ tab: t })),
  sizes: members.map(() => 1 / members.length)
})
const stack = (id: string, members: string[]): TabGroup => ({ id, root: row(id, members), kind: 'stack' }) as TabGroup
const split = (id: string, members: string[]): TabGroup => ({ id, root: row(id, members) })
const tab = (id: string, kind: TabInfo['kind'] = 'claude'): TabInfo => ({ id, kind, cwd: '/', gen: 1 })

const owner = tabControls('owner')
const opts = { canStack: true, canDock: true, step: { left: true, right: false } }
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

  it('no Group ▸ without a way to make groups', () => {
    expect(ids(tabMenuItems(tab('p'), [], owner, { ...opts, canStack: false }))).not.toContain('group')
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
    // From a tab group member: its own group's mates are left out too.
    expect(splitTargets('m1', tabs, groups).map((t) => t.id)).toEqual(['p', 'q', 's1', 's2'])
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
    expect(groupTargets('p', [tab('p'), tab('s1'), tab('s2')], [split('s', ['s1', 's2'])])).toEqual({ join: [], with: [] })
  })
})
