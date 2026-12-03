import { describe, expect, it } from 'vitest'
import type { SessionDetail, TabInfo } from '../../src/shared/ipc'
import type { TabGroup } from '../../src/shared/tab-groups'
import { currentWord, isHeading, memberListHeader, memberRows, memberStatusWords, memberRowName, splitHeadingName, type MemberRow } from '../../src/renderer/tabs/member-list'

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

/** The member rows of a list, its split headings left out. */
const plain = (rows: ReturnType<typeof memberRows>): MemberRow[] => rows.filter((r): r is MemberRow => !isHeading(r))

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
    const rows = plain(memberRows(stack(['b', 'a', 'c']), tabs, 'a', sessions, null))
    expect(rows.map((r) => r.tabId)).toEqual(['b', 'a', 'c'])
    expect(rows.map((r) => r.current)).toEqual([false, true, false])
    const [b, a, c] = rows
    expect(a).toMatchObject({ label: 'Lead', status: 'waiting', statusWords: 'waiting for input', flag: 'red', flagNote: 'review' })
    expect(b).toMatchObject({ status: 'needs-permission', statusWords: 'needs permission', room: 'dev-1', held: { text: '2', words: '2 room messages waiting' } })
    expect(c).toMatchObject({ kind: 'page', label: 'notes.md', statusWords: 'unsaved changes', dirty: true, unseen: true })
    expect(c!.status).toBeUndefined()
  })

  it('leaves out a member this view cannot see', () => {
    expect(plain(memberRows(split(['a', 'x']), tabs, 'a', sessions, null)).map((r) => r.tabId)).toEqual(['a'])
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

describe('a split member in the list', () => {
  const tabs: TabInfo[] = ['a', 'b', 'c', 'd'].map((id) => ({ id, kind: 'claude', cwd: '/', gen: 1 }))
  const named = (id: string, status: SessionDetail['status']) => [id, detail(status, { title: `T${id}` })] as const

  it('is a "Split" heading for the member, then one row per pane, each with its own status and marks', () => {
    const marked = tabs.map((t) => (t.id === 'c' ? { ...t, unseen: true as const } : t))
    const sessions = new Map([named('a', 'waiting'), named('b', 'working'), named('c', 'needs-permission'), named('d', 'waiting')])
    const rows = memberRows(withSplit(), marked, 'c', sessions, null)
    expect(rows.map((r) => (isHeading(r) ? `split:${r.heading.node}` : r.tabId))).toEqual(['a', 'split:sm', 'b', 'c', 'd'])
    const heading = rows[1]!
    expect(isHeading(heading) && heading).toMatchObject({ heading: { node: 'sm', panes: ['b', 'c'] }, label: 'Tb + Tc', current: true })
    expect(isHeading(heading) && splitHeadingName(heading, 'shown')).toBe('Split Tb + Tc, shown')
    expect(rows[2]).toMatchObject({ tabId: 'b', inSplit: 'sm', statusWords: 'working', current: false })
    expect(rows[3]).toMatchObject({ tabId: 'c', inSplit: 'sm', statusWords: 'needs permission', current: true, unseen: true })
    expect(rows[0]).not.toHaveProperty('inSplit')
  })

  it('names a heading without the current word when another member is shown', () => {
    const rows = memberRows(withSplit(), tabs, 'a', new Map([named('b', 'waiting'), named('c', 'waiting')]), null)
    const heading = rows.find(isHeading)!
    expect(splitHeadingName(heading, 'shown')).toBe('Split Tb + Tc')
  })

  it('a split keeps one plain row per pane, no heading', () => {
    const s: TabGroup = { id: 's', root: { id: 's-root', dir: 'row', children: [{ tab: 'a' }, { tab: 'b' }], sizes: [0.5, 0.5] } }
    const rows = memberRows(s, tabs, 'a', new Map(), null)
    expect(rows.some(isHeading)).toBe(false)
    expect(rows.map((r) => !isHeading(r) && r.inSplit)).toEqual([undefined, undefined])
  })
})
