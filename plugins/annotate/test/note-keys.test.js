'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { noteKey, keyIndex, STORE_KEY, KEY_MAX } = require('../dist/lib/note-keys')

/** The app's notes key rule (`ccc guide api` › Notes). */
const APP_KEY = /^[A-Za-z0-9._:@#+=~/-]{1,200}$/

test('noteKey: session and turn, only the characters the app allows, at most 200', () => {
  assert.equal(noteKey('1b2c-3d', 'aa-bb'), 'annotate:1b2c-3d:aa-bb')
  const odd = noteKey('s id\u0000é', 'turn<>"x')
  assert.match(odd, APP_KEY)
  assert.equal(odd, 'annotate:s_id__:turn___x')
  const long = noteKey('s'.repeat(500), 't'.repeat(500))
  assert.match(long, APP_KEY)
  assert.ok(long.length <= KEY_MAX)
})

/** ctx.storage and ctx.notes in memory; `failOn` keys refuse to be listed. */
function fakeCtx(failOn = new Set()) {
  const stored = {}
  const notes = new Map()
  const logs = []
  return {
    stored,
    notes,
    logs,
    log: { warn: (t) => logs.push(t) },
    storage: {
      get: async (k) => stored[k],
      set: async (k, v) => {
        stored[k] = structuredClone(v)
      },
    },
    notesOf(key) {
      if (!notes.has(key)) notes.set(key, { global: '', notes: [] })
      return notes.get(key)
    },
  }
}
function withNotes(ctx) {
  ctx.notes = (key) => ({
    list: async () => {
      if (ctx.failOn && ctx.failOn.has(key)) throw new Error('refused')
      const s = ctx.notesOf(key)
      return { global: s.global, notes: s.notes.slice(), rev: 1 }
    },
    remove: async (id) => {
      const s = ctx.notesOf(key)
      s.notes = s.notes.filter((n) => n.id !== id)
    },
    setGlobal: async (t) => {
      ctx.notesOf(key).global = t
    },
  })
  return ctx
}

test('keyIndex: keeps the most recent, empties the oldest past the bound, never an open one', async () => {
  const ctx = withNotes(fakeCtx())
  const open = new Set(['k1'])
  const idx = keyIndex(ctx, { keep: 2, isOpen: (k) => open.has(k) })
  for (const k of ['k1', 'k2']) {
    ctx.notesOf(k).notes.push({ id: `${k}-n`, text: 'x' })
    ctx.notesOf(k).global = 'g'
  }
  await idx.touch('k1')
  await idx.touch('k2')
  assert.deepEqual(ctx.stored[STORE_KEY], ['k1', 'k2'])
  // k3 pushes past 2: k1 is open, so k2 goes instead.
  await idx.touch('k3')
  assert.deepEqual(ctx.stored[STORE_KEY], ['k1', 'k3'])
  assert.deepEqual(ctx.notesOf('k2'), { global: '', notes: [] })
  assert.equal(ctx.notesOf('k1').notes.length, 1)
  // Touching a listed key moves it to the end; once k1 is closed it is the oldest and goes.
  open.clear()
  await idx.touch('k3')
  await idx.touch('k4')
  assert.deepEqual(ctx.stored[STORE_KEY], ['k3', 'k4'])
  assert.deepEqual(ctx.notesOf('k1'), { global: '', notes: [] })
})

test('keyIndex: a key that could not be emptied stays listed; a junk store is ignored', async () => {
  const ctx = withNotes(fakeCtx())
  ctx.failOn = new Set(['bad'])
  ctx.stored[STORE_KEY] = ['bad', 7, null, 'ok']
  const idx = keyIndex(ctx, { keep: 1 })
  await idx.touch('new')
  assert.deepEqual(ctx.stored[STORE_KEY], ['bad', 'new'])
  assert.equal(ctx.logs.length, 1)
  assert.match(ctx.logs[0], /could not empty the notes of bad: refused/)
})

test('keyIndex: an app with no ctx.notes still bounds the list', async () => {
  const ctx = fakeCtx()
  const idx = keyIndex(ctx, { keep: 1 })
  await idx.touch('a')
  await idx.touch('b')
  assert.deepEqual(ctx.stored[STORE_KEY], ['b'])
})

test('keyIndex: a key reopened while it is being emptied keeps its notes and stays listed', async () => {
  const ctx = withNotes(fakeCtx())
  const open = new Set()
  const idx = keyIndex(ctx, { keep: 1, isOpen: (k) => open.has(k) })
  ctx.notesOf('k1').notes.push({ id: 'a', text: 'x' }, { id: 'b', text: 'y' })
  ctx.notesOf('k1').global = 'g'
  await idx.touch('k1')
  // The person reopens k1 while its notes are being listed for pruning (after the "is it open" check).
  const list = ctx.notes
  ctx.notes = (key) => {
    const n = list(key)
    return {
      ...n,
      list: async () => {
        const got = await n.list()
        if (key === 'k1') open.add('k1')
        return got
      },
    }
  }
  await idx.touch('k2')
  assert.equal(ctx.notesOf('k1').notes.length, 2)
  assert.equal(ctx.notesOf('k1').global, 'g')
  assert.deepEqual(ctx.stored[STORE_KEY], ['k1', 'k2'])
})
