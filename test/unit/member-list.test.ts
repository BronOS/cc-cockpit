import { describe, expect, it } from 'vitest'
import type { SessionDetail, TabInfo } from '../../src/shared/ipc'
import type { TabGroup } from '../../src/shared/tab-groups'
import { currentWord, memberListHeader, memberRows, memberStatusWords, memberRowName } from '../../src/renderer/tabs/member-list'

const row = (id: string, members: string[]): TabGroup['root'] => ({
  id: `${id}-root`,
  dir: 'row',
  children: members.map((t) => ({ tab: t })),
  sizes: members.map(() => 1 / members.length)
})
const stack = (members: string[], name?: string): TabGroup =>
  ({ id: 'g', root: row('g', members), kind: 'stack', ...(name !== undefined ? { name } : {}) })
const split = (members: string[], name?: string): TabGroup => ({ id: 's', root: row('s', members), ...(name !== undefined ? { name } : {}) })
const detail = (status: SessionDetail['status'], extra: Partial<SessionDetail> = {}): SessionDetail => ({ status, queue: [], ...extra }) as unknown as SessionDetail

describe('memberListHeader', () => {
  it('names a tab group by its label, quoted', () => {
    expect(memberListHeader(stack(['a', 'b'], 'Lead'), 'Lead')).toEqual({ text: '❐ Group "Lead"', name: 'Group Lead' })
  })
  it("names a split only when the person did (its default label is the members' names)", () => {
    expect(memberListHeader(split(['a', 'b']), 'a + b')).toEqual({ text: '◫ Split', name: 'Split a + b' })
    expect(memberListHeader(split(['a', 'b'], 'work'), 'work').text).toBe('◫ Split "work"')
  })
  it('says shown for a tab group and focused for a split', () => {
    expect(currentWord(stack(['a', 'b']))).toBe('shown')
    expect(currentWord(split(['a', 'b']))).toBe('focused')
  })
})

describe('memberStatusWords', () => {
  it("says every kind's state in words", () => {
    expect(memberStatusWords({ id: 'a', kind: 'claude', cwd: '/', gen: 1 }, detail('needs-permission'))).toBe('needs permission')
    expect(memberStatusWords({ id: 'a', kind: 'claude', cwd: '/', gen: 1 }, undefined)).toBe('starting')
    expect(memberStatusWords({ id: 'a', kind: 'shell', cwd: '/', gen: 1 }, undefined)).toBe('running')
    expect(memberStatusWords({ id: 'a', kind: 'shell', cwd: '/', gen: 1, exit: { code: 0, signal: null } }, undefined)).toBe('exited')
    expect(memberStatusWords({ id: 'a', kind: 'command', cwd: '/', gen: 0, notStarted: true, exit: { code: 0, signal: null } }, undefined)).toBe(
      'not started'
    )
    expect(memberStatusWords({ id: 'a', kind: 'page', cwd: '/', gen: 1, dirty: true }, undefined)).toBe('unsaved changes')
    expect(memberStatusWords({ id: 'a', kind: 'page', cwd: '/', gen: 1 }, undefined)).toBe('page')
  })
})

describe('memberRows', () => {
  const tabs: TabInfo[] = [
    { id: 'a', kind: 'claude', cwd: '/', gen: 1, flag: { color: 'red', note: 'review' } },
    { id: 'b', kind: 'claude', cwd: '/', gen: 1, room: { id: 'r', name: 'dev-1', mark: true, coordinator: false } as TabInfo['room'] },
    { id: 'c', kind: 'page', cwd: '/', gen: 1, dirty: true, unseen: true, page: { title: 'notes.md' } as TabInfo['page'] }
  ]
  const sessions = new Map<string, SessionDetail>([
    ['a', detail('waiting', { title: 'Lead' })],
    ['b', detail('needs-permission', { title: 'dev-1 title', held: 2 })]
  ])

  it('one row per member in member order, the current one marked, each with its own marks', () => {
    const rows = memberRows(stack(['b', 'a', 'c']), tabs, 'a', sessions, null)
    expect(rows.map((r) => r.tabId)).toEqual(['b', 'a', 'c'])
    expect(rows.map((r) => r.current)).toEqual([false, true, false])
    const [b, a, c] = rows
    expect(a).toMatchObject({ label: 'Lead', status: 'waiting', statusWords: 'waiting for input', flag: 'red', flagNote: 'review' })
    expect(b).toMatchObject({ status: 'needs-permission', statusWords: 'needs permission', room: 'dev-1', held: { text: '2', words: '2 room messages waiting' } })
    expect(c).toMatchObject({ kind: 'page', label: 'notes.md', statusWords: 'unsaved changes', dirty: true, unseen: true })
    expect(c!.status).toBeUndefined()
  })

  it('leaves out a member this view cannot see', () => {
    expect(memberRows(split(['a', 'x']), tabs, 'a', sessions, null).map((r) => r.tabId)).toEqual(['a'])
  })
})

describe('memberRowName', () => {
  const base = { tabId: 'p', kind: 'page' as const, label: 'notes.md', current: false, dirty: true, unseen: false }
  it("says a page's unsaved changes once", () => {
    const name = memberRowName({ ...base, statusWords: 'unsaved changes' }, 'shown')
    expect(name).toBe('notes.md, unsaved changes')
  })
  it('names the dirty mark when the status words do not (and the current word, flag, unseen)', () => {
    const name = memberRowName({ ...base, kind: 'claude', statusWords: 'working', current: true, flag: 'red', unseen: true }, 'shown')
    expect(name).toBe('notes.md, working, shown, flagged red, unsaved changes, not seen yet')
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

describe('a split member row', () => {
  const tabs: TabInfo[] = ['a', 'b', 'c', 'd'].map((id) => ({ id, kind: 'claude', cwd: '/', gen: 1 }))
  const named = (id: string, status: SessionDetail['status']) => [id, detail(status, { title: `T${id}` })] as const

  it('one row "B + C" for the split, standing for its first pane, with its most urgent pane\'s status named', () => {
    const sessions = new Map([named('a', 'waiting'), named('b', 'working'), named('c', 'needs-permission'), named('d', 'waiting')])
    const rows = memberRows(withSplit(), tabs, 'c', sessions, null)
    expect(rows.map((r) => r.tabId)).toEqual(['a', 'b', 'd'])
    expect(rows[1]).toMatchObject({
      label: 'Tb + Tc',
      status: 'needs-permission',
      statusWords: 'needs permission (Tc)',
      current: true,
      split: { node: 'sm', panes: ['b', 'c'], lead: 'c' }
    })
  })

  it('says the status plainly when every pane has it', () => {
    const sessions = new Map([named('b', 'waiting'), named('c', 'waiting')])
    expect(memberRows(withSplit(), tabs, 'a', sessions, null)[1]).toMatchObject({ statusWords: 'waiting for input', current: false })
  })

  it("shows a pane's marks once, and its name says the pane", () => {
    const marked = tabs.map((t) => (t.id === 'c' ? { ...t, unseen: true as const, flag: { color: 'red' as const } } : t))
    const r = memberRows(withSplit(), marked, 'a', new Map([named('b', 'waiting'), named('c', 'waiting')]), null)[1]!
    expect(r).toMatchObject({ unseen: true, flag: 'red', markPanes: { flag: 'Tc', unseen: 'Tc' } })
    expect(memberRowName(r, 'shown')).toBe('Tb + Tc, waiting for input, flagged red on Tc, not seen yet on Tc')
  })

  it("names the pane its held room messages are on", () => {
    const r = memberRows(withSplit(), tabs, 'a', new Map([named('b', 'waiting'), named('c', 'waiting')]), null)[1]!
    const held = { ...r, held: { text: '2', words: '2 room messages waiting' }, markPanes: { held: 'Tc' } }
    expect(memberRowName(held, 'shown')).toContain('2 room messages waiting on Tc')
  })

  it('a split keeps one row per pane', () => {
    const s: TabGroup = { id: 's', root: { id: 's-root', dir: 'row', children: [{ tab: 'a' }, { tab: 'b' }], sizes: [0.5, 0.5] } }
    expect(memberRows(s, tabs, 'a', new Map(), null).map((r) => [r.tabId, r.split])).toEqual([
      ['a', undefined],
      ['b', undefined]
    ])
  })
})
