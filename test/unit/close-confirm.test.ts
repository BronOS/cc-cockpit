// "Ask before closing a tab that is still running": when a user's close asks, what it asks, and
// what the answer does. The dialog, the inert window behind it and every close path are covered
// end to end in test/e2e/close-confirm.spec.ts.
import { createElement, type FunctionComponent } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { TabInfo, TabStatus } from '../../src/shared/ipc'
import {
  closeAnswer,
  closeButtonText,
  closeGroupQuestion,
  closeQuestionTitle,
  groupCloseTargets,
  closeQuestion,
  closeQuestionText,
  tabIsRunning
} from '../../src/renderer/tabs/close-confirm'
import { tabLabel } from '../../src/renderer/tabs/tab-label'

const tab = (extra: Partial<TabInfo> = {}): TabInfo => ({
  id: 't1',
  kind: 'shell',
  cwd: '/work/app',
  gen: 1,
  ...extra
})

describe('closeQuestion', () => {
  it('asks about a running tab while the setting is on', () => {
    expect(closeQuestion(tab(), undefined, true)).toEqual({ tabId: 't1', title: 'Shell · app' })
    expect(closeQuestion(tab({ kind: 'command', label: 'Dev server', command: 'npm run dev' }), undefined, true)).toEqual({
      tabId: 't1',
      title: 'Dev server'
    })
  })

  it('names a Claude tab’s status in words', () => {
    expect(closeQuestion(tab({ kind: 'claude' }), 'working', true)).toEqual({
      tabId: 't1',
      title: 'Claude · app',
      status: 'working'
    })
    expect(closeQuestion(tab({ kind: 'claude' }), 'waiting', true)?.status).toBe('waiting for input')
    expect(closeQuestion(tab({ kind: 'claude' }), 'needs-permission', true)?.status).toBe('needs permission')
    // No session entry yet (the registry has not reported it): asked all the same, without a status.
    expect(closeQuestion(tab({ kind: 'claude' }), undefined, true)).toEqual({ tabId: 't1', title: 'Claude · app' })
  })

  it('never asks with the setting off', () => {
    expect(closeQuestion(tab(), undefined, false)).toBeNull()
    expect(closeQuestion(tab({ kind: 'claude' }), 'working', false)).toBeNull()
  })

  it('never asks about a tab whose process already ended, whatever the exit', () => {
    for (const exit of [{ code: 0, signal: null }, { code: 1, signal: null }, { code: 0, signal: 9 }]) {
      expect(tabIsRunning(tab({ exit }))).toBe(false)
      expect(closeQuestion(tab({ exit }), undefined, true)).toBeNull()
      expect(closeQuestion(tab({ kind: 'claude', exit }), 'ended', true)).toBeNull()
    }
  })

  it('never asks about a restored command tab that was not started', () => {
    const restored = tab({ kind: 'command', label: 'Deploy', command: 'make deploy', gen: 0, notStarted: true, exit: { code: 0, signal: null } })
    expect(tabIsRunning(restored)).toBe(false)
    expect(closeQuestion(restored, undefined, true)).toBeNull()
  })

  it('does not ask about a tab that is gone (the close goes through and main answers it)', () => {
    expect(closeQuestion(undefined, undefined, true)).toBeNull()
  })
})

describe('closeQuestionText', () => {
  it('says what a close would end', () => {
    expect(closeQuestionText({ tabId: 't', title: 'Claude · app', status: 'working' })).toBe(
      'Claude is working in this tab. Closing it ends the session.'
    )
    expect(closeQuestionText({ tabId: 't', title: 'Shell · app' })).toBe('Its process is still running. Closing the tab ends it.')
  })
})

describe('closeAnswer', () => {
  it('Close closes; with "Don\'t ask again" it also turns the setting off', () => {
    expect(closeAnswer('close', false)).toEqual({ close: true, stopAsking: false })
    expect(closeAnswer('close', true)).toEqual({ close: true, stopAsking: true })
  })

  it('Cancel keeps the tab and the setting, the checkbox notwithstanding', () => {
    expect(closeAnswer('cancel', false)).toEqual({ close: false, stopAsking: false })
    expect(closeAnswer('cancel', true)).toEqual({ close: false, stopAsking: false })
  })
})

describe('closeGroupQuestion (closing a whole group or split)', () => {
  const shell = tab({ id: 's' })
  const exited = tab({ id: 'x', exit: { code: 0 } as TabInfo['exit'] })
  const claude = (id: string): TabInfo => tab({ id, kind: 'claude', label: id })
  const page = (extra: Partial<TabInfo> = {}): TabInfo => ({ id: 'p', kind: 'page', cwd: '/work/app', gen: 1, page: { title: 'notes.txt' } as TabInfo['page'], ...extra })
  const status = (): undefined => undefined
  // The strip's label of a member: a Claude session's own name here (the test tabs carry it as `label`).
  const name = (t: TabInfo): string => (t.kind === 'claude' ? t.label! : tabLabel(t))
  const stack = { id: 'g', kind: 'stack' as const, label: 'Lead' }
  const split = { id: 'g', kind: 'split' as const, label: '' }

  it('always asks, even when nothing runs and nothing is unsaved (one click ends every member)', () => {
    const q = closeGroupQuestion(stack, [exited, page()], status)
    expect(q?.group).toMatchObject({ groupId: 'g', kind: 'stack', tabIds: ['x', 'p'], busy: [], unsaved: [] })
    expect(closeQuestionText(q!)).toBe('')
    expect(closeGroupQuestion(stack, [], status)).toBeNull()
  })

  it('lists every member in order with its state in words', () => {
    const statuses: Record<string, TabStatus> = { lead: 'waiting', dev1: 'working' }
    const q = closeGroupQuestion(stack, [claude('lead'), claude('dev1'), shell, exited, page({ dirty: true }), page({ id: 'p2' })], (id) => statuses[id], undefined, name)!
    expect(q.group!.members.map((m) => [m.tabId, m.state])).toEqual([
      ['lead', 'waiting for input'],
      ['dev1', 'working'],
      ['s', 'running'],
      ['x', 'exited'],
      ['p', 'unsaved changes'],
      ['p2', 'page']
    ])
    // The Claude members carry their status for the dot; nothing else does.
    expect(q.group!.members.map((m) => m.status)).toEqual(['waiting', 'working', undefined, undefined, undefined, undefined])
    // Every member has a mark of its kind, as the ▾ list draws it.
    expect(q.group!.members.map((m) => m.mark)).toEqual(['claude', 'claude', 'shell', 'shell', 'page', 'page'])
    const file = closeGroupQuestion(stack, [page({ page: { title: 'a.ts', icon: 'file' } as TabInfo['page'] }), tab({ id: 'k', kind: 'command' })], status)!
    expect(file.group!.members.map((m) => m.mark)).toEqual(['file', 'command'])
  })

  it('warns by name about Claude members that are working or need permission, never a waiting one or a shell', () => {
    const statuses: Record<string, TabStatus> = { lead: 'waiting', dev1: 'working', dev2: 'needs-permission' }
    const q = closeGroupQuestion(stack, [claude('lead'), claude('dev1'), claude('dev2'), shell], (id) => statuses[id], undefined, name)!
    expect(q.group!.busy).toEqual(['dev1', 'dev2'])
    expect(closeQuestionText(q)).toBe('▲ dev1, dev2 are still busy; closing stops them.')
    const one = closeGroupQuestion(stack, [claude('dev1'), shell], (id) => statuses[id], undefined, name)!
    expect(closeQuestionText(one)).toBe('▲ dev1 is still busy; closing stops it.')
  })

  it('names unsaved page members, alone or after the busy ones', () => {
    const q = closeGroupQuestion(stack, [shell, page({ dirty: true })], status)!
    expect(q.group).toMatchObject({ unsaved: ['p'], unsavedTitles: ['notes.txt'] })
    expect(closeQuestionText(q)).toBe('notes.txt has unsaved changes; closing discards them.')
    const both = closeGroupQuestion(stack, [claude('dev1'), page({ dirty: true })], () => 'working', undefined, name)!
    expect(closeQuestionText(both)).toBe('▲ dev1 is still busy; closing stops it. notes.txt has unsaved changes; closing discards them.')
  })

  it('counts this view’s own dirty report before main’s round trip shows it', () => {
    const q = closeGroupQuestion(stack, [page()], status, (id) => id === 'p')
    expect(q?.group?.unsaved).toEqual(['p'])
  })

  it('titles name the kind, the label and the member count', () => {
    expect(closeQuestionTitle(closeGroupQuestion(stack, [shell, exited, page()], status)!)).toBe('Close the group "Lead" and its 3 tabs?')
    expect(closeQuestionTitle(closeGroupQuestion(split, [shell, exited], status)!)).toBe('Close the split and its 2 tabs?')
    expect(closeQuestionTitle(closeGroupQuestion({ ...split, label: 'dev' }, [shell, exited], status)!)).toBe('Close the split "dev" and its 2 tabs?')
    expect(closeQuestionTitle({ tabId: 't', title: 'Shell · app' })).toBe('Close “Shell · app”?')
  })

  it('the button says how many tabs go, and that unsaved text is discarded', () => {
    expect(closeButtonText(closeGroupQuestion(stack, [shell, exited, page()], status)!)).toBe('Close 3 tabs')
    expect(closeButtonText(closeGroupQuestion(stack, [shell, page({ dirty: true })], status)!)).toBe('Discard and close 2 tabs')
    expect(closeButtonText({ tabId: 't', title: 'T' })).toBe('Close')
    expect(closeButtonText({ tabId: 't', title: 'T', unsaved: true })).toBe('Discard and Close')
  })

  it('Close closes exactly the listed members, discards exactly the listed unsaved ones, skips ones already gone', () => {
    const q = closeGroupQuestion(stack, [shell, page({ dirty: true }), exited], status)!
    expect(groupCloseTargets(q, () => true)).toEqual([
      { id: 's', discard: false },
      { id: 'p', discard: true },
      { id: 'x', discard: false }
    ])
    expect(groupCloseTargets(q, (id) => id !== 'p').map((t) => t.id)).toEqual(['s', 'x'])
    expect(groupCloseTargets({ tabId: 't', title: 'T' }, () => true)).toEqual([])
  })
})

// The portal needs a document; the static render draws the box itself (as approval-dialog.test.ts does).
vi.mock('../../src/renderer/notices/ApprovalDialog', async (importActual) => {
  const actual = await importActual<Record<string, unknown>>()
  return { ...actual, ApprovalDialog: actual.ApprovalBox }
})

describe('server view: a group question with unsaved members is an approval', () => {
  it('says "Discard and close n tabs", lists every member and has no "Don\'t ask again"', async () => {
    // A .tsx module loaded by a path the node typecheck does not follow (as approval-dialog.test.ts does).
    const file = '../../src/renderer/tabs/CloseTabDialog.tsx'
    const { CloseTabApproval } = (await import(file)) as { CloseTabApproval: FunctionComponent<{ question: unknown; onAnswer(c: string): void }> }
    const q = closeGroupQuestion(
      { id: 'g', kind: 'stack', label: 'Lead' },
      [tab({ id: 'p', kind: 'page', dirty: true, page: { title: 'notes.txt' } as TabInfo['page'] }), tab({ id: 's' })],
      () => undefined
    )
    const html = renderToStaticMarkup(createElement(CloseTabApproval, { question: q, onAnswer: () => {} }))
    expect(html).toContain('Discard and close 2 tabs')
    expect(html).toContain('Close the group &quot;Lead&quot; and its 2 tabs?')
    expect(html).toContain('notes.txt has unsaved changes')
    expect(html).toContain('data-tab-id="s"')
    expect(html).not.toContain('ask again')
    expect(html).toContain('role="alertdialog"')
  })
})

describe('desktop view: the group dialog', () => {
  // A .tsx module loaded by a path the node typecheck does not follow (as approval-dialog.test.ts does).
  const file = '../../src/renderer/tabs/CloseTabDialog.tsx'
  type Dialog = FunctionComponent<{ question: unknown; onAnswer(c: string, d: boolean): void }>
  const render = async (q: unknown): Promise<string> => {
    const { CloseTabDialog } = (await import(file)) as { CloseTabDialog: Dialog }
    return renderToStaticMarkup(createElement(CloseTabDialog, { question: q, onAnswer: () => {} }))
  }

  it('says "Discard and close n tabs" with no "Don\'t ask again" when a member has unsaved changes', async () => {
    const q = closeGroupQuestion({ id: 'g', kind: 'stack', label: 'G' }, [tab({ id: 'p', kind: 'page', dirty: true, page: { title: 'notes.txt' } as TabInfo['page'] })], () => undefined)
    const html = await render(q)
    expect(html).toContain('>Discard and close 1 tab</button>')
    expect(html).toContain('notes.txt has unsaved changes')
    expect(html).not.toContain('ask again')
  })

  it('lists every member with its state, warns about the busy one, and never offers "Don\'t ask again"', async () => {
    const q = closeGroupQuestion(
      { id: 'g', kind: 'split', label: '' },
      [tab({ id: 'c', kind: 'claude', label: 'lead' }), tab({ id: 's' })],
      (id) => (id === 'c' ? 'working' : undefined),
      undefined,
      (t) => (t.kind === 'claude' ? 'lead' : 'shell')
    )
    const html = await render(q)
    expect(html).toContain('Close the split and its 2 tabs?')
    expect(html).toContain('>Close 2 tabs</button>')
    expect(html).toContain('▲ lead is still busy; closing stops it.')
    expect(html).toContain('data-tab-id="c"')
    expect(html).toContain('running')
    expect(html).not.toContain('ask again')
  })

  it('every member row starts with a mark in the same 14px box (a dot, a kind glyph, or nothing), so the names line up', async () => {
    const q = closeGroupQuestion(
      { id: 'g', kind: 'stack', label: 'Lead' },
      [tab({ id: 'c', kind: 'claude', label: 'lead' }), tab({ id: 'n', kind: 'claude', label: 'new' }), tab({ id: 's' }), tab({ id: 'k', kind: 'command' })],
      (id) => (id === 'c' ? 'waiting' : undefined),
      undefined,
      (t) => t.id
    )
    const html = await render(q)
    const rows = [...html.matchAll(/<li data-tab-id="(\w+)">(.*?)<\/li>/g)].map((m) => [m[1]!, m[2]!])
    expect(rows.map((r) => r[0])).toEqual(['c', 'n', 's', 'k'])
    for (const [, row] of rows) expect(row).toMatch(/^<span class="confirm-mark" aria-hidden="true" style="display:inline-flex;width:14px;/)
    expect(rows[0]![1]).toContain('status-dot status-waiting')
    expect(rows[1]![1]).not.toMatch(/status-dot|tab-kind/)
    expect(rows[2]![1]).toContain('tab-kind')
    // Nothing between the list and the buttons (every member idle): the list keeps the gap itself.
    expect(html).toMatch(/data-testid="close-group-members" style="margin-bottom:16px"/)
  })

  it('a tab group’s split member is one ◫ row with its panes indented under it; the title counts every tab', async () => {
    const m = { id: 'm', label: 'c + d' }
    const q = closeGroupQuestion(
      { id: 'k', kind: 'stack', label: 'Lead' },
      [tab({ id: 'b' }), tab({ id: 'c' }), tab({ id: 'd' }), tab({ id: 'f' })],
      () => undefined,
      undefined,
      (t) => t.id,
      (id) => (id === 'c' || id === 'd' ? m : undefined)
    )!
    expect(q.group!.members.map((x) => x.split?.id)).toEqual([undefined, 'm', 'm', undefined])
    const html = await render(q)
    expect(html).toContain('Close the group &quot;Lead&quot; and its 4 tabs?')
    expect(html).toContain('>Close 4 tabs</button>')
    const split = html.match(/<li data-member-split="m">(.*?)<\/ul><\/li>/)?.[1] ?? ''
    expect(split).toContain('◫')
    expect(split).toContain('c + d')
    expect([...split.matchAll(/data-tab-id="(\w)"/g)].map((x) => x[1])).toEqual(['c', 'd'])
    // The plain members stay rows of the outer list, in order around it.
    expect(html.indexOf('data-tab-id="b"')).toBeLessThan(html.indexOf('data-member-split="m"'))
    expect(html.indexOf('data-tab-id="f"')).toBeGreaterThan(html.indexOf('data-tab-id="d"'))
  })

  it('a busy member\'s warning follows the list: the list adds no gap of its own', async () => {
    const q = closeGroupQuestion({ id: 'g', kind: 'stack', label: 'Lead' }, [tab({ id: 'c', kind: 'claude', label: 'lead' })], () => 'working')
    const html = await render(q)
    expect(html).toContain('confirm-warn')
    expect(html).not.toContain('margin-bottom')
  })

  it('a single tab still offers "Don\'t ask again"', async () => {
    const html = await render(closeQuestion(tab(), undefined, true))
    expect(html).toContain('ask again')
    expect(html).toContain('>Close</button>')
  })
})
