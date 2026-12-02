// Type buttons that went missing on an overlay and stayed missing: the host registry and main's overlay manager wired
// together as in the app (HostApi.overlayButtons.list -> OverlayButtonRegistry.list), and main's asks with a fake host.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  OverlayManager,
  TYPE_ASK_RETRY_MS,
  TYPE_PARTIAL_RETRY_MS,
  type OverlayTypeButtons
} from '../../src/main/overlays/overlay-manager'
import { OverlayButtonRegistry, PROVIDER_TIMEOUT_MS } from '../../src/host/overlay-buttons'
import type { CleanTypeButton, TypeButtonsAnswer } from '../../src/shared/overlay-buttons'
import { FakePtyBackend } from '../fakes/fake-pty-backend'

const W1 = 1
const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

function wired(source: OverlayTypeButtons): OverlayManager {
  return new OverlayManager({
    ownerView: () => true,
    backend: new FakePtyBackend(),
    views: {
      create: () => {
        throw new Error('no url views here')
      },
      focusWindow: () => {}
    },
    isWindowOpen: () => true,
    env: () => ({}),
    emit: () => {},
    commandForChord: () => undefined,
    typeButtons: () => source,
    log: () => {}
  })
}

/** main's source over the real host registry, counting the asks. */
function throughRegistry(registry: OverlayButtonRegistry): { source: OverlayTypeButtons; asks: () => number } {
  let asks = 0
  return {
    source: {
      list: (key, query) => {
        asks++
        return registry.list({ key, info: query })
      },
      click: () => Promise.resolve({ close: false }),
      ended: (key) => registry.ended({ key })
    },
    asks: () => asks
  }
}

/** A host whose every answer the test settles by hand. */
function handHost(): { source: OverlayTypeButtons; pending: { resolve: (a: TypeButtonsAnswer) => void; reject: (e: Error) => void }[] } {
  const pending: { resolve: (a: TypeButtonsAnswer) => void; reject: (e: Error) => void }[] = []
  return {
    source: {
      list: () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
      click: () => Promise.resolve({ close: false }),
      ended: () => {}
    },
    pending
  }
}

const issue = { kind: 'html', html: '<p>x</p>', title: 'KEY-1', type: { name: 'inbox-item', data: { source: 'jira', id: 'KEY-1' } } }
const done: CleanTypeButton = { pluginId: 'p.inbox', id: 'done', label: 'Done (Inbox)' }
const ids = (m: OverlayManager): string[] => (m.infos(W1)[0]?.typeButtons ?? []).map((b) => b.id)
const open = (m: OverlayManager): string => {
  void m.open(W1, { ...issue, buttons: [{ id: 'ask', label: 'Ask' }] }, 'plugin p.jira', undefined, undefined, 'p.jira')
  return m.infos(W1)[0]!.id
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('type buttons a slow provider or a failed ask left off the toolbar', () => {
  it('a provider over its 500 ms (a busy host during a swap) is skipped, and the partial answer is asked once more', async () => {
    const registry = new OverlayButtonRegistry(() => {})
    let slow = true
    registry.register('p.inbox', 'inbox-item', () =>
      new Promise((resolve) => setTimeout(() => resolve([{ id: 'done', label: 'Done (Inbox)', run: () => undefined }]), slow ? PROVIDER_TIMEOUT_MS + 1 : 0))
    )
    registry.register('p.gmail', 'inbox-item', () => [{ id: 'mail', label: 'The mail', slot: 'start' as const, run: () => undefined }])
    const host = throughRegistry(registry)
    const m = wired(host.source)
    open(m)
    await vi.advanceTimersByTimeAsync(PROVIDER_TIMEOUT_MS + 5)
    expect(ids(m)).toEqual(['mail'])
    slow = false
    await vi.advanceTimersByTimeAsync(TYPE_PARTIAL_RETRY_MS)
    expect(host.asks()).toBe(2)
    expect(ids(m)).toEqual(['done', 'mail'])
    // A whole answer: nothing more is asked.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(host.asks()).toBe(2)
  })

  it('asks once more only: a provider still slow on that ask stays off until the next ask', async () => {
    const registry = new OverlayButtonRegistry(() => {})
    registry.register('p.inbox', 'inbox-item', () => new Promise(() => {}))
    registry.register('p.gmail', 'inbox-item', () => [{ id: 'mail', label: 'The mail', run: () => undefined }])
    const host = throughRegistry(registry)
    const m = wired(host.source)
    open(m)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(host.asks()).toBe(2)
    expect(ids(m)).toEqual(['mail'])
  })

  it('a newer ask that fails leaves the older good answer showing, and is asked once more', async () => {
    const host = handHost()
    const m = wired(host.source)
    const id = open(m)
    // The opener sets its buttons right after the open (an issue that loaded): a second ask.
    m.setButtons(W1, id, [{ id: 'ask', label: 'Ask' }, { id: 'reply', label: 'Reply' }])
    expect(host.pending).toHaveLength(2)
    host.pending[0]!.resolve({ buttons: [done], partial: false })
    await flush()
    expect(ids(m)).toEqual(['done'])
    host.pending[1]!.reject(new Error('overlay.buttons: timed out'))
    await flush()
    expect(ids(m)).toEqual(['done'])
    await vi.advanceTimersByTimeAsync(TYPE_ASK_RETRY_MS - 1)
    expect(host.pending).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(host.pending).toHaveLength(3)
    host.pending[2]!.resolve({ buttons: [done, { pluginId: 'p.gmail', id: 'read', label: 'Mark read' }], partial: false })
    await flush()
    expect(ids(m)).toEqual(['done', 'read'])
  })

  it('an older answer that comes after a newer one applied changes nothing; a failed retry asks no more', async () => {
    const host = handHost()
    const m = wired(host.source)
    const id = open(m)
    m.setButtons(W1, id, [{ id: 'ask', label: 'Ask' }])
    host.pending[1]!.resolve({ buttons: [done], partial: false })
    await flush()
    host.pending[0]!.resolve({ buttons: [], partial: false })
    await flush()
    expect(ids(m)).toEqual(['done'])
    // A click-less refresh that fails, then its retry fails too: what shows stays, and nothing loops.
    m.refreshTypeButtons(W1)
    host.pending[2]!.reject(new Error('busy'))
    await vi.advanceTimersByTimeAsync(TYPE_ASK_RETRY_MS)
    expect(host.pending).toHaveLength(4)
    host.pending[3]!.reject(new Error('busy'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(host.pending).toHaveLength(4)
    expect(ids(m)).toEqual(['done'])
  })

  it('a waiting retry is dropped when the overlay closes, and stands aside for a newer ask', async () => {
    const host = handHost()
    const m = wired(host.source)
    const id = open(m)
    host.pending[0]!.resolve({ buttons: [], partial: true })
    await flush()
    // A newer ask (the opener's setButtons) before the retry is due: it answers for itself.
    m.setButtons(W1, id, [{ id: 'ask', label: 'Ask' }])
    expect(host.pending).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(TYPE_PARTIAL_RETRY_MS * 2)
    expect(host.pending).toHaveLength(2)
    host.pending[1]!.resolve({ buttons: [], partial: true })
    await flush()
    m.close(W1, id)
    await vi.advanceTimersByTimeAsync(TYPE_PARTIAL_RETRY_MS * 2)
    expect(host.pending).toHaveLength(2)
  })
})
