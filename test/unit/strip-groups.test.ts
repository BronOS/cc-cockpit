import { describe, expect, it } from 'vitest'
import type { TabInfo, TabStatus } from '../../src/shared/ipc'
import type { TabGroup } from '../../src/shared/tab-groups'
import {
  entryFlag,
  groupLabel,
  orderIndexOf,
  stepTarget,
  stripKey,
  stripKeyOf,
  stripRuns,
  stripTabWords
} from '../../src/renderer/tabs/strip-groups'

const tab = (id: string): TabInfo => ({ id, kind: 'claude', cwd: '/p', gen: 1 })
const row = (id: string, members: string[]): TabGroup['root'] => ({
  id: `${id}-root`,
  dir: 'row',
  children: members.map((t) => ({ tab: t })),
  sizes: members.map(() => 1 / members.length)
})
// A tab group (a stack) is a TabGroup with kind 'stack'; a split has no kind.
const stack = (id: string, members: string[], name?: string): TabGroup =>
  ({ id, root: row(id, members), kind: 'stack', ...(name !== undefined ? { name } : {}) })
const split = (id: string, members: string[], name?: string): TabGroup => ({ id, root: row(id, members), ...(name !== undefined ? { name } : {}) })
const title = (id: string): string => `t-${id}`
const noStatus = (): TabStatus | undefined => undefined

describe('stripRuns', () => {
  it('gives one entry per plain tab and one per group, in strip order', () => {
    const runs = stripRuns(['a', 'b', 'c', 'd', 'e'].map(tab), [stack('g', ['b', 'c']), split('s', ['d', 'e'])])
    expect(runs.map((r) => [r.group?.id, r.tabs.map((t) => t.id)])).toEqual([
      [undefined, ['a']],
      ['g', ['b', 'c']],
      ['s', ['d', 'e']]
    ])
    expect(runs.map(stripKey)).toEqual(['a', 'group:g', 'group:s'])
  })

  it('keeps one entry for a group whose members are apart for a moment, at its first member', () => {
    const runs = stripRuns(['b', 'a', 'c'].map(tab), [split('g', ['b', 'c'])])
    expect(runs.map((r) => [r.group?.id, r.tabs.map((t) => t.id)])).toEqual([
      ['g', ['b', 'c']],
      [undefined, ['a']]
    ])
  })

  it('keys a member by its group', () => {
    expect(stripKeyOf([stack('g', ['b', 'c'])], 'c')).toBe('group:g')
    expect(stripKeyOf([stack('g', ['b', 'c'])], 'a')).toBe('a')
  })
})

describe('groupLabel', () => {
  it('is the name when the person gave one', () => {
    expect(groupLabel(stack('g', ['a', 'b'], 'Lead'), title)).toBe('Lead')
    expect(groupLabel(split('s', ['a', 'b'], 'work'), title)).toBe('work')
  })
  it("is an unnamed tab group's first member's title", () => {
    expect(groupLabel(stack('g', ['a', 'b']), title)).toBe('t-a')
  })
  it("is an unnamed split's members' titles joined with +", () => {
    expect(groupLabel(split('s', ['a', 'b', 'c']), title)).toBe('t-a + t-b + t-c')
  })
})

describe('stripTabWords', () => {
  it('a tab group: ❐, its label, and the shown member when it is not the first', () => {
    const g = stack('g', ['a', 'b', 'c'], 'Lead')
    const first = stripTabWords(g, { current: 'a', view: undefined, statusOf: noStatus, titleOf: title })
    expect(first).toMatchObject({ kind: 'stack', glyph: '❐', label: 'Lead', text: 'Lead', count: 3, alert: false })
    expect(first.name).toBe('Group Lead, 3 tabs')
    expect(first.caretLabel).toBe('Members of Lead')
    const other = stripTabWords(g, { current: 'b', view: undefined, statusOf: noStatus, titleOf: title })
    expect(other.text).toBe('Lead · t-b')
    expect(other.name).toBe('Group Lead · t-b, 3 tabs')
  })

  it('a split: ◫ and its members joined, never a shown suffix', () => {
    const w = stripTabWords(split('s', ['a', 'b']), { current: 'b', view: { groupId: 's' }, statusOf: noStatus, titleOf: title })
    expect(w).toMatchObject({ kind: 'split', glyph: '◫', text: 't-a + t-b', count: 2, alert: false })
    expect(w.zoomText).toBeUndefined()
  })

  it('raises the alert only for a hidden member needing permission, never for one waiting', () => {
    const g = stack('g', ['a', 'b', 'c'])
    const status = (id: string): TabStatus | undefined => ({ a: 'needs-permission', b: 'waiting', c: 'working' })[id] as TabStatus
    // The shown member asking is in sight: no alert.
    expect(stripTabWords(g, { current: 'a', view: undefined, statusOf: status, titleOf: title }).alert).toBe(false)
    const hidden = stripTabWords(g, { current: 'b', view: undefined, statusOf: status, titleOf: title })
    expect(hidden.alert).toBe(true)
    expect(hidden.asks).toBe('t-a needs permission')
    const waitingOnly = (id: string): TabStatus | undefined => (id === 'c' ? 'waiting' : undefined)
    expect(stripTabWords(g, { current: 'a', view: undefined, statusOf: waitingOnly, titleOf: title }).alert).toBe(false)
  })

  it("a split's alert: any member while the view draws something else, a zoomed split's hidden panes while it draws it", () => {
    const s = split('s', ['a', 'b', 'c'])
    const status = (id: string): TabStatus | undefined => (id === 'b' ? 'needs-permission' : undefined)
    expect(stripTabWords(s, { current: 'a', view: undefined, statusOf: status, titleOf: title }).alert).toBe(true)
    expect(stripTabWords(s, { current: 'a', view: { groupId: 's' }, statusOf: status, titleOf: title }).alert).toBe(false)
    const zoomed = stripTabWords(s, { current: 'a', view: { groupId: 's', zoomTab: 'a' }, statusOf: status, titleOf: title })
    expect(zoomed.alert).toBe(true)
    expect(zoomed.zoomText).toBe('zoomed, 2 hidden')
    expect(zoomed.name).toBe('Split t-a + t-b + t-c, 3 tabs, zoomed')
    // The view draws another group (and the zoom it names is that group's): every pane here is hidden.
    expect(stripTabWords(s, { current: 'a', view: { groupId: 'other', zoomTab: 'b' }, statusOf: status, titleOf: title }).alert).toBe(true)
    // Zoomed on the asking pane: it is in sight.
    expect(stripTabWords(s, { current: 'b', view: { groupId: 's', zoomTab: 'b' }, statusOf: status, titleOf: title }).alert).toBe(false)
  })
})

describe('orderIndexOf', () => {
  // [G(a,b,c), X, Y, Z]: the strip has 4 entries, the order 6 tabs.
  const groups = [stack('g', ['a', 'b', 'c'])]
  const all = stripRuns(['a', 'b', 'c', 'x', 'y', 'z'].map(tab), groups)
  const without = (key: string) => all.filter((r) => stripKey(r) !== key)
  // What main's reorder does with the index: splice the tab out, then in.
  const reorder = (order: string[], moving: string[], at: number): string[] => {
    const rest = order.filter((t) => !moving.includes(t))
    rest.splice(at, 0, ...moving)
    return rest
  }

  it('Z dropped between X and Y lands there, past the whole group', () => {
    const at = orderIndexOf(2, without('z'))
    expect(at).toBe(4)
    expect(reorder(['a', 'b', 'c', 'x', 'y', 'z'], ['z'], at)).toEqual(['a', 'b', 'c', 'x', 'z', 'y'])
  })

  it('a plain tab dropped before the group, and at the end', () => {
    expect(orderIndexOf(0, without('y'))).toBe(0)
    expect(orderIndexOf(3, without('x'))).toBe(5)
    expect(reorder(['a', 'b', 'c', 'x', 'y', 'z'], ['x'], orderIndexOf(3, without('x')))).toEqual(['a', 'b', 'c', 'y', 'z', 'x'])
  })

  it('the group dragged as a block between Y and Z', () => {
    const at = orderIndexOf(2, without('group:g'))
    expect(at).toBe(2)
    expect(reorder(['a', 'b', 'c', 'x', 'y', 'z'], ['a', 'b', 'c'], at)).toEqual(['x', 'y', 'a', 'b', 'c', 'z'])
  })

  it('counts a group between two plain tabs as its size', () => {
    const runs = stripRuns(['x', 'a', 'b', 'y'].map(tab), [split('s', ['a', 'b'])])
    const others = runs.filter((r) => stripKey(r) !== 'x')
    expect(orderIndexOf(1, others)).toBe(2)
    expect(orderIndexOf(9, others)).toBe(3)
  })
})

describe('stepTarget', () => {
  const runs = stripRuns(['x', 'a', 'b', 'c', 'y'].map(tab), [stack('g', ['a', 'b', 'c'])])
  it('a plain tab jumps a whole group', () => {
    // x right: past the group, before y (y is order index 3 without x).
    expect(stepTarget(runs, 'x', 1)).toBe(3)
    expect(stepTarget(runs, 'y', -1)).toBe(1)
  })
  it('a group moves as a block, one entry at a time', () => {
    expect(stepTarget(runs, 'group:g', -1)).toBe(0)
    expect(stepTarget(runs, 'group:g', 1)).toBe(2)
  })
  it('is undefined at the strip ends', () => {
    expect(stepTarget(runs, 'x', -1)).toBeUndefined()
    expect(stepTarget(runs, 'y', 1)).toBeUndefined()
    expect(stepTarget(runs, 'nope', 1)).toBeUndefined()
  })
})

describe('entryFlag', () => {
  it("is the current member's flag, else a flagged member's", () => {
    const tabs = [
      { id: 'a' },
      { id: 'b', flag: { color: 'red' as const } },
      { id: 'c', flag: { color: 'blue' as const } }
    ]
    expect(entryFlag(tabs, 'c')).toBe('blue')
    expect(entryFlag(tabs, 'a')).toBe('red')
    expect(entryFlag([{ id: 'a' }], 'a')).toBeUndefined()
  })
})

// A tab group whose second member is a split of two panes: g = [a, (b | c), d].
const withSplit = (name?: string): TabGroup => ({
  id: 'g',
  kind: 'stack',
  ...(name !== undefined ? { name } : {}),
  root: {
    id: 'g-root',
    dir: 'row',
    children: [{ tab: 'a' }, { id: 'sm', dir: 'row', children: [{ tab: 'b' }, { tab: 'c' }], sizes: [0.5, 0.5] }, { tab: 'd' }],
    sizes: [1 / 3, 1 / 3, 1 / 3]
  }
})

describe('split members on the strip tab', () => {
  const firstSplit = (): TabGroup => {
    const g = withSplit()
    const root = g.root as Extract<TabGroup['root'], { children: unknown }>
    return { ...g, root: { ...root, children: [root.children[1]!, root.children[0]!, root.children[2]!] } }
  }
  const asks = (ids: string[]) => (id: string): TabStatus | undefined => (ids.includes(id) ? 'needs-permission' : undefined)

  it('a group whose first member is a split reads "A + B"; a shown split member is said "A + B"', () => {
    expect(groupLabel(firstSplit(), title)).toBe('t-b + t-c')
    const w = stripTabWords(withSplit(), { current: 'c', view: { groupId: 'g' }, statusOf: noStatus, titleOf: title })
    expect(w.text).toBe('t-a · t-b + t-c')
    expect(w.name).toBe('Group t-a · t-b + t-c, 4 tabs')
  })

  it('▾ n counts members, a split member one', () => {
    expect(stripTabWords(withSplit(), { current: 'a', view: undefined, statusOf: noStatus, titleOf: title })).toMatchObject({ count: 3, tabs: 4 })
  })

  it("the ! counts hidden members' tabs, never a pane of the shown split member", () => {
    const shownSplit = { current: 'b', view: { groupId: 'g' }, titleOf: title }
    expect(stripTabWords(withSplit(), { ...shownSplit, statusOf: asks(['c']) }).alert).toBe(false)
    expect(stripTabWords(withSplit(), { ...shownSplit, statusOf: asks(['d']) })).toMatchObject({ alert: true, asks: 't-d needs permission' })
    // Not on screen, the shown split member counts as a split: c asking counts, and b too though the tab stands for it.
    expect(stripTabWords(withSplit(), { current: 'b', view: undefined, titleOf: title, statusOf: asks(['c']) }).alert).toBe(true)
    expect(stripTabWords(withSplit(), { current: 'b', view: { groupId: 'other' }, titleOf: title, statusOf: asks(['b']) }).alert).toBe(true)
    // A tab member the tab stands for does not raise it: its status is the tab's dot.
    expect(stripTabWords(withSplit(), { current: 'a', view: undefined, titleOf: title, statusOf: asks(['a']) }).alert).toBe(false)
    // Shown a, the split member's panes are hidden.
    expect(stripTabWords(withSplit(), { current: 'a', view: { groupId: 'g' }, titleOf: title, statusOf: asks(['c']) }).alert).toBe(true)
  })

  it("a zoomed shown split member: ⤢ with its hidden panes, and their asks count", () => {
    const w = stripTabWords(withSplit(), { current: 'b', view: { groupId: 'g', zoomTab: 'b' }, statusOf: asks(['c']), titleOf: title })
    expect(w).toMatchObject({ zoomText: 'zoomed, 1 hidden', alert: true, asks: 't-c needs permission' })
    // A zoom on a tab member is no zoom of the group.
    expect(stripTabWords(withSplit(), { current: 'a', view: { groupId: 'g', zoomTab: 'a' }, statusOf: noStatus, titleOf: title }).zoomText).toBeUndefined()
  })
})
