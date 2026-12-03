// ctx.sessions' `into` on the host side (tab groups): the fast errors of the option parsing shared by the three opens
// and ctx.rooms.open (besideOf), and what each open sends to main. Main's checks (the anchor in this window, before the
// open budget; whether the tab joins) are in host-api.test.ts and tab-groups-service.test.ts.
import { describe, expect, it } from 'vitest'
import { besideOf, createSessionsApi, SessionsHub } from '../../src/host/ctx/sessions'

function harness(): { sessions: ReturnType<typeof createSessionsApi>; calls: { method: string; params: unknown }[] } {
  const calls: { method: string; params: unknown }[] = []
  const sessions = createSessionsApi({
    pluginId: 'example.team',
    call: async (method, params) => {
      calls.push({ method, params })
      return { tabId: 't9', placed: true }
    },
    alive: () => {},
    guardAsync: <T>(body: () => Promise<T>): Promise<T> => {
      try {
        return body()
      } catch (err) {
        return Promise.reject(err as Error)
      }
    },
    hub: new SessionsHub(() => {})
  })
  return { sessions, calls }
}

describe('besideOf with into', () => {
  it('passes into alone, and nothing when no option is given', () => {
    expect(besideOf('sessions.open', { into: 't1' })).toEqual({ into: 't1' })
    expect(besideOf('sessions.open', {})).toEqual({})
    expect(besideOf('sessions.open', undefined)).toEqual({})
    expect(besideOf('sessions.open', { beside: 't1', side: 'down' })).toEqual({ beside: 't1', side: 'down' })
  })

  it('passes groupName with into, trimmed; refuses it without into or against the group name rule', () => {
    expect(besideOf('rooms.open', { into: 't1', groupName: '  Build it ' })).toEqual({ into: 't1', groupName: 'Build it' })
    expect(() => besideOf('rooms.open', { groupName: 'Team' })).toThrow('rooms.open: groupName needs into')
    expect(() => besideOf('sessions.open', { beside: 't1', groupName: 'Team' })).toThrow('sessions.open: groupName needs into')
    expect(() => besideOf('rooms.open', { into: 't1', groupName: 3 })).toThrow('rooms.open: groupName must be a string')
    expect(() => besideOf('rooms.open', { into: 't1', groupName: ' ' })).toThrow('rooms.open: groupName: name must not be empty')
    expect(() => besideOf('rooms.open', { into: 't1', groupName: 'x'.repeat(61) })).toThrow('rooms.open: groupName: name is longer than 60 characters')
  })

  it('refuses into with beside or side, and a bad into, naming the method', () => {
    expect(() => besideOf('sessions.open', { into: 't1', beside: 't2' })).toThrow('sessions.open: into cannot go with beside or side')
    expect(() => besideOf('sessions.openShell', { into: 't1', side: 'down' })).toThrow('sessions.openShell: into cannot go with beside or side')
    expect(() => besideOf('rooms.open', { into: '' })).toThrow('rooms.open: into must be a tab id')
    expect(() => besideOf('rooms.open', { into: 5 })).toThrow('rooms.open: into must be a tab id')
    expect(() => besideOf('rooms.open', { into: null })).toThrow('rooms.open: into must be a tab id')
  })
})

describe('ctx.sessions opens with into', () => {
  it('each open sends into (and no beside or side) to main, and answers what main answered', async () => {
    const { sessions, calls } = harness()
    await expect(sessions.open({ into: 'lead', focus: true })).resolves.toEqual({ tabId: 't9', placed: true })
    await sessions.openShell({ into: 'lead' })
    await sessions.openCommand({ argv: ['glow'], into: 'lead' })
    expect(calls).toEqual([
      { method: 'sessions.open', params: { pluginId: 'example.team', cwd: undefined, prompt: undefined, focus: true, into: 'lead' } },
      { method: 'sessions.openShell', params: { pluginId: 'example.team', into: 'lead' } },
      { method: 'sessions.openCommand', params: { pluginId: 'example.team', argv: ['glow'], into: 'lead' } }
    ])
  })

  it('sends groupName with into on each open', async () => {
    const { sessions, calls } = harness()
    await sessions.openShell({ into: 'lead', groupName: 'Build it' })
    expect(calls).toEqual([{ method: 'sessions.openShell', params: { pluginId: 'example.team', into: 'lead', groupName: 'Build it' } }])
    await expect(sessions.open({ groupName: 'Build it' })).rejects.toThrow('sessions.open: groupName needs into')
    expect(calls).toHaveLength(1)
  })

  it('a bad into rejects before any round trip', async () => {
    const { sessions, calls } = harness()
    await expect(sessions.open({ into: 'lead', beside: 'lead' })).rejects.toThrow('sessions.open: into cannot go with beside or side')
    await expect(sessions.openShell({ into: '' })).rejects.toThrow('sessions.openShell: into must be a tab id')
    await expect(sessions.openCommand({ argv: ['x'], into: 7 as never })).rejects.toThrow('sessions.openCommand: into must be a tab id')
    expect(calls).toEqual([])
  })
})
