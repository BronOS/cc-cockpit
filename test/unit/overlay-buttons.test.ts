// The overlay spec's buttons and extras (shared/overlay-buttons.ts). A button's `slot` (design.md §4 "Overlay toolbar"):
// 'start' and 'icon' (with an icon) kept, anything else refused with a message naming the button.
// The `notes` extra of an overlay spec (shared/design.md §3, 00 contract): parseOverlayExtras accepts a key on a
// plugin page's html overlay of a perView opener and refuses everything else, the whole open with it (fail closed:
// never an overlay opened without the notes its page expects).
import { describe, expect, it } from 'vitest'
import { parseOverlayButtons, parseOverlayExtras } from '../../src/shared/overlay-buttons'
import { isNotesKey, MAX_NOTES_KEY } from '../../src/shared/notes-limits'

const file = (notes: unknown): Record<string, unknown> => ({ kind: 'html', file: 'doc.html', notes })

describe('overlay spec notes', () => {
  it('accepts a key on an html file overlay of a perView opener (and the host\'s early parse, no context)', () => {
    expect(parseOverlayExtras(file({ key: 'jira:PROJ-123' }), 'html', { perView: true }).notes).toEqual({ key: 'jira:PROJ-123' })
    expect(parseOverlayExtras(file({ key: 'a'.repeat(MAX_NOTES_KEY) }), 'html', { perView: true }).notes?.key).toHaveLength(MAX_NOTES_KEY)
    expect(parseOverlayExtras(file({ key: 'x._:@#+=~/-9' }), 'html').notes).toEqual({ key: 'x._:@#+=~/-9' })
    // Only the key is kept: nothing else of the opener's object rides along.
    expect(parseOverlayExtras(file({ key: 'k', extra: 1 }), 'html', { perView: true }).notes).toEqual({ key: 'k' })
    expect(parseOverlayExtras({ kind: 'html', file: 'doc.html' }, 'html', { perView: true })).not.toHaveProperty('notes')
  })

  it('notes refused: key over 200, outside ANNOTATE_KEY_CHARS, not a string, not an html file, opener not perView', () => {
    const refused = (s: Record<string, unknown>, kind = 'html', perView: boolean | undefined = true): void => {
      expect(() => parseOverlayExtras(s, kind, perView === undefined ? {} : { perView }), JSON.stringify(s)).toThrow(/notes/)
    }
    refused(file({ key: 'a'.repeat(MAX_NOTES_KEY + 1) }))
    for (const key of ['', 'a b', 'a\nb', 'ü', 'a?b', 'a&b', 'a\\b', '<x>', 'a;b']) refused(file({ key }))
    for (const key of [undefined, null, 7, ['k'], { k: 1 }]) refused(file({ key }))
    for (const notes of [null, 'k', 7, true, ['k']]) refused(file(notes))
    refused({ kind: 'terminal', argv: ['sh'], notes: { key: 'k' } }, 'terminal')
    refused({ kind: 'url', url: 'https://x.test', notes: { key: 'k' } }, 'url')
    refused({ kind: 'html', html: '<p>x</p>', notes: { key: 'k' } })
    refused(file({ key: 'k' }), 'html', false)
  })

  it('isNotesKey is the one rule', () => {
    expect(isNotesKey('ok-key/1')).toBe(true)
    expect(isNotesKey('a'.repeat(MAX_NOTES_KEY))).toBe(true)
    for (const v of ['', 'a'.repeat(MAX_NOTES_KEY + 1), 'a b', 3, null, undefined, {}]) expect(isNotesKey(v)).toBe(false)
  })
})

describe('overlay spec about', () => {
  it('keeps plain text, trimmed, on any kind; leaves it out when absent', () => {
    expect(parseOverlayExtras({ kind: 'html', html: '<p>x</p>', about: '  Re: Q1\tbudget ' }, 'html').about).toBe('Re: Q1 budget')
    expect(parseOverlayExtras({ kind: 'terminal', argv: ['ls'], about: 'x'.repeat(200) }, 'terminal').about).toHaveLength(200)
    expect(parseOverlayExtras({ kind: 'html', html: '<p>x</p>' }, 'html')).not.toHaveProperty('about')
  })

  it('refuses a non-string, an empty one and one over 200 characters', () => {
    expect(() => parseOverlayExtras({ kind: 'html', html: '<p>x</p>', about: null }, 'html')).toThrow('overlay: about must be a string')
    for (const about of ['', ' \n ', 'x'.repeat(201)]) {
      expect(() => parseOverlayExtras({ kind: 'html', html: '<p>x</p>', about }, 'html')).toThrow('overlay: about must be 1 to 200 characters of text')
    }
  })
})

describe('overlay spec titleStyle', () => {
  it("keeps 'source' on any kind, leaves it out when absent, and refuses anything else", () => {
    expect(parseOverlayExtras({ kind: 'html', html: '<p>x</p>', titleStyle: 'source' }, 'html').titleStyle).toBe('source')
    expect(parseOverlayExtras({ kind: 'url', url: 'https://x.test', titleStyle: 'source' }, 'url').titleStyle).toBe('source')
    expect(parseOverlayExtras({ kind: 'html', html: '<p>x</p>' }, 'html')).not.toHaveProperty('titleStyle')
    for (const titleStyle of ['Source', 'bold', '', 1, true, null, {}]) {
      expect(() => parseOverlayExtras({ kind: 'html', html: '<p>x</p>', titleStyle }, 'html')).toThrow('overlay: titleStyle must be "source"')
    }
  })
})

describe('overlay spec discuss.main', () => {
  // The one parser: the host runs it at ctx.overlay.start's call site (the plugin gets the throw), main again on open.
  const extras = (discuss: unknown): unknown => parseOverlayExtras({ kind: 'html', html: '<p>x</p>', discuss }, 'html').discuss
  it("keeps 'tab' with its tabId, drops 'new' (the default), and refuses anything else or 'tab' alone", () => {
    expect(extras({ tabId: 't1', main: 'tab' })).toEqual({ tabId: 't1', main: 'tab' })
    expect(extras({ tabId: 't1', main: 'new' })).toEqual({ tabId: 't1' })
    expect(extras({ main: 'new' })).toEqual({})
    for (const main of ['Tab', 'primary', '', 1, true, null, {}]) {
      expect(() => extras({ tabId: 't1', main }), String(main)).toThrow('overlay: discuss.main must be "tab" or "new"')
    }
    expect(() => extras({ main: 'tab' })).toThrow('overlay: discuss.main "tab" needs discuss.tabId')
  })
})

describe('overlay button pressed', () => {
  it('keeps pressed true and false (a toggle either way) and leaves it out when absent (a plain button)', () => {
    expect(parseOverlayButtons([{ id: 'ask', label: 'Ask', pressed: true }])[0]).toEqual({ id: 'ask', label: 'Ask', pressed: true })
    expect(parseOverlayButtons([{ id: 'ask', label: 'Ask', pressed: false }])[0]).toEqual({ id: 'ask', label: 'Ask', pressed: false })
    expect(parseOverlayButtons([{ id: 'ask', label: 'Ask' }])[0]).not.toHaveProperty('pressed')
    expect(parseOverlayButtons([{ id: 'issue', label: 'Issue WEB-1', slot: 'start', pressed: true }])[0]).toEqual({
      id: 'issue',
      label: 'Issue WEB-1',
      slot: 'start',
      pressed: true
    })
  })

  it('refuses a non-boolean, naming the button, for opener and type buttons alike', () => {
    for (const pressed of ['true', 1, 0, null, {}, []]) {
      expect(() => parseOverlayButtons([{ id: 'ask', label: 'Ask', pressed }])).toThrow('overlay: buttons: button "ask": pressed must be a boolean')
      expect(() => parseOverlayButtons([{ id: 'ask', label: 'Ask', pressed }], 'overlay.buttons(inbox-item)')).toThrow(
        'overlay: overlay.buttons(inbox-item): button "ask": pressed must be a boolean'
      )
    }
  })
})

describe('overlay button slot', () => {
  it('keeps slot "start" (with or without an icon) and slot "icon" with an icon, core name or .svg', () => {
    expect(parseOverlayButtons([{ id: 'issue', label: 'Issue WEB-1', slot: 'start' }])).toEqual([{ id: 'issue', label: 'Issue WEB-1', slot: 'start' }])
    expect(parseOverlayButtons([{ id: 's', label: 'S', icon: 'check', slot: 'start' }])[0]).toEqual({ id: 's', label: 'S', icon: 'check', slot: 'start' })
    expect(parseOverlayButtons([{ id: 'read', label: 'Mark read', icon: 'check', slot: 'icon' }])[0]).toEqual({
      id: 'read',
      label: 'Mark read',
      icon: 'check',
      slot: 'icon'
    })
    expect(parseOverlayButtons([{ id: 'more', label: 'More', icon: 'icons/more.svg', slot: 'icon' }])[0]?.slot).toBe('icon')
  })

  it('leaves slot out when absent (the labelled group)', () => {
    expect(parseOverlayButtons([{ id: 'ask', label: 'Ask' }])[0]).toEqual({ id: 'ask', label: 'Ask' })
  })

  it('refuses slot "icon" without an icon', () => {
    expect(() => parseOverlayButtons([{ id: 'read', label: 'Mark read', slot: 'icon' }])).toThrow(
      'overlay: buttons: button "read": slot "icon" needs an icon'
    )
  })

  it('refuses any other value and a non-string, naming the button', () => {
    for (const slot of ['end', 'Icon', '', 'label', 1, true, null, {}, ['icon']]) {
      expect(() => parseOverlayButtons([{ id: 'b', label: 'B', icon: 'check', slot }])).toThrow(
        'overlay: buttons: button "b": slot must be "start" or "icon"'
      )
    }
  })

  it('checks the spec\'s buttons through parseOverlayExtras too (the one validator for opener and type buttons)', () => {
    expect(parseOverlayExtras({ kind: 'url', url: 'https://x.test', buttons: [{ id: 'o', label: 'O', icon: 'open-external', slot: 'icon' }] }, 'url').buttons).toEqual([
      { id: 'o', label: 'O', icon: 'open-external', slot: 'icon' }
    ])
    expect(() => parseOverlayExtras({ kind: 'url', url: 'https://x.test', buttons: [{ id: 'o', label: 'O', slot: 'side' }] }, 'url')).toThrow(/slot must be/)
    expect(() => parseOverlayButtons([{ id: 't', label: 'T', slot: 'icon' }], 'overlay.buttons(inbox-item)')).toThrow(
      'overlay: overlay.buttons(inbox-item): button "t": slot "icon" needs an icon'
    )
  })
})
