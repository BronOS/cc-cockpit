'use strict'
// The host against a fake ctx: the button and the command, the overlay's spec and state, focus on a second
// click, and the notices when there is nothing to show. Transcripts are fixtures in temp dirs.
const test = require('node:test')
const assert = require('node:assert/strict')
const host = require('../dist/host')
const f = require('./fixtures')

const { createAnnotate, ownerOnlyHandle, SAY, DISCUSS_TEXT, OVERLAY_FILE } = host._test
const SID = '1b2c3d4e-0000-4000-8000-000000000002'
const OWNER = { access: 'owner', view: 'desktop', copy: 'c1' }

/** An overlay handle: records its spec, posts per copy, focus and close; `result` settles on close. */
function fakeHandle(spec) {
  const on = { connect: new Set(), disconnect: new Set(), message: new Set() }
  const sub = (set) => (fn) => {
    set.add(fn)
    return () => set.delete(fn)
  }
  let settle
  const h = {
    spec,
    posts: [],
    focused: 0,
    closed: false,
    discuss: null,
    ask: null,
    hidden: [],
    buttons: new Map(),
    setButtonsCalls: [],
    result: new Promise((r) => (settle = r)),
    onConnect: sub(on.connect),
    onDisconnect: sub(on.disconnect),
    onMessage: sub(on.message),
    hide(opts) {
      h.hidden.push(opts.copy)
    },
    post(message, opts) {
      h.posts.push({ copy: opts && opts.copy, message })
    },
    onButton(id, fn) {
      h.buttons.set(id, fn)
      return () => h.buttons.delete(id)
    },
    setButtons(list) {
      h.setButtonsCalls.push(list)
    },
    onDiscuss(fn) {
      h.discuss = fn
    },
    onAsk(fn) {
      h.ask = fn
    },
    focus() {
      h.focused++
    },
    close() {
      h.closed = true
      settle({ kind: 'dismissed' })
    },
    connect: (from) => on.connect.forEach((fn) => fn(from)),
    disconnect: (from) => on.disconnect.forEach((fn) => fn(from)),
    message: (m, from) => on.message.forEach((fn) => fn(m, from)),
  }
  return h
}

function fakeCtx({ sessions = [], start } = {}) {
  const stored = {}
  const ctx = {
    notices: [],
    handles: [],
    log: { warn: () => {}, info: () => {} },
    notify: async (text, opts) => {
      ctx.notices.push({ text, opts })
      return { clicked: false }
    },
    sessions: { list: async () => sessions },
    overlay: {
      start:
        start ||
        ((spec) => {
          const h = fakeHandle(spec)
          ctx.handles.push(h)
          return h
        }),
    },
    storage: { get: async (k) => stored[k], set: async (k, v) => (stored[k] = v) },
    appStorage: { get: async () => undefined, set: async () => {} },
    openExternal: async () => {},
    commands: {
      ids: new Map(),
      register(id, fn) {
        ctx.commands.ids.set(id, fn)
      },
    },
  }
  return ctx
}

const tick = () => new Promise((r) => setImmediate(r))

function setup(entries, sessions) {
  const config = f.tempConfig()
  if (entries) f.writeTranscript(config, SID, entries)
  const ctx = fakeCtx({ sessions })
  const a = createAnnotate(ctx, { env: { CLAUDE_CONFIG_DIR: config } })
  return { ctx, a, config }
}

const REPLY = [f.prompt('do it'), f.text('Done with **a**.'), f.toolUse(), f.toolResult(), f.text('Question: b or c?')]
const TAB = { tabId: 't1', status: 'waiting', sessionId: SID, title: 'Refactor x' }

test('a click opens the reply: spec, state to a copy, Discuss and Ask answers', async () => {
  const { ctx, a } = setup(REPLY, [TAB])
  await a.annotate('t1')
  assert.equal(ctx.notices.length, 0)
  assert.equal(ctx.handles.length, 1)
  const h = ctx.handles[0]
  assert.deepEqual(h.spec, {
    kind: 'html',
    file: OVERLAY_FILE,
    title: "Claude's last reply · Refactor x",
    about: 'Claude\'s last reply in the Claude tab "Refactor x"',
    size: 'large',
    notes: { key: `annotate:${SID}:${REPLY[0].uuid}` },
    discuss: { tabId: 't1', main: 'tab' },
    buttons: [
      { id: 'notes', label: 'Notes', pressed: false },
      { id: 'ask', label: 'Ask', pressed: false },
    ],
  })
  h.connect(OWNER)
  await tick()
  await tick()
  const state = h.posts.find((p) => p.copy === 'c1' && p.message.type === 'cc-kit.state')
  assert.deepEqual(state.message.state, {
    blocks: [
      { text: 'Done with **a**.', afterTool: false },
      { text: 'Question: b or c?', afterTool: true },
    ],
    cut: false,
  })
  assert.deepEqual(h.discuss(OWNER), { text: DISCUSS_TEXT })
  assert.deepEqual(h.ask(OWNER), { text: 'Done with **a**.\n\nQuestion: b or c?' })
})

test('the tab name wins over the title; the title and about are cut', async () => {
  const { ctx, a } = setup(REPLY, [{ ...TAB, name: 'n'.repeat(300) }])
  await a.annotate('t1')
  assert.equal(ctx.handles[0].spec.title.length, 120)
  assert.ok(ctx.handles[0].spec.title.startsWith("Claude's last reply · nnn"))
  assert.equal(ctx.handles[0].spec.about.length, 200)
})

test('a tab with no name and no topic yet: the title has no suffix (never "· Claude")', async () => {
  const { ctx, a } = setup(REPLY, [{ tabId: 't1', status: 'waiting', sessionId: SID }])
  await a.annotate('t1')
  assert.equal(ctx.handles[0].spec.title, "Claude's last reply")
  assert.equal(ctx.handles[0].spec.about, "Claude's last reply")
  const { titleOf } = host._test
  assert.equal(titleOf({ name: '  ', title: 'Topic' }).title, "Claude's last reply · Topic")
  assert.equal(titleOf({ title: '' }).title, "Claude's last reply")
})

test("the header's Notes and Ask open the clicking view's drawer on their tab; a guest's click does nothing", async () => {
  const { ctx, a } = setup(REPLY, [TAB])
  await a.annotate('t1')
  const h = ctx.handles[0]
  h.connect(OWNER)
  await tick()
  h.posts.length = 0
  h.buttons.get('ask')({ access: 'owner', view: 'desktop' })
  h.buttons.get('notes')({ access: 'owner', view: 'desktop' })
  assert.deepEqual(
    h.posts.map((p) => [p.copy, p.message]),
    [
      ['c1', { type: 'cc-kit.drawer', tab: 'ask', toggle: true }],
      ['c1', { type: 'cc-kit.drawer', tab: 'notes', toggle: true }],
    ]
  )
  h.posts.length = 0
  h.buttons.get('ask')({ access: 'write', view: 'web:9', person: 'Ann' })
  assert.deepEqual(h.posts, [])
})

test("the header buttons follow the owner's page: the notes' count, pressed while a drawer is open on their tab", async () => {
  const { ctx, a } = setup(REPLY, [TAB])
  await a.annotate('t1')
  const h = ctx.handles[0]
  const PHONE = { access: 'owner', view: 'web:2', copy: 'c2' }
  h.connect(OWNER)
  h.connect(PHONE)
  await tick()
  const last = () => h.setButtonsCalls.at(-1)
  h.message({ type: 'annotate.notes', count: 2 }, OWNER)
  assert.deepEqual(last(), [
    { id: 'notes', label: 'Notes 2', pressed: false },
    { id: 'ask', label: 'Ask', pressed: false },
  ])
  h.message({ type: 'annotate.drawer', open: true, tab: 'notes' }, OWNER)
  assert.deepEqual(last().map((b) => b.pressed), [true, false])
  // The newest open drawer wins; the same state again sets nothing.
  h.message({ type: 'annotate.drawer', open: true, tab: 'ask' }, PHONE)
  assert.deepEqual(last().map((b) => b.pressed), [false, true])
  const calls = h.setButtonsCalls.length
  h.message({ type: 'annotate.drawer', open: true, tab: 'ask' }, PHONE)
  assert.equal(h.setButtonsCalls.length, calls)
  // The phone going away leaves the desktop's drawer.
  h.disconnect(PHONE)
  assert.deepEqual(last().map((b) => b.pressed), [true, false])
  h.message({ type: 'annotate.drawer', open: false, tab: 'notes' }, OWNER)
  assert.deepEqual(last().map((b) => b.pressed), [false, false])
  // Junk and a guest's posts change nothing.
  const before = h.setButtonsCalls.length
  for (const m of [null, 'x', { type: 'annotate.notes', count: -1 }, { type: 'annotate.notes', count: 1.5 }, { type: 'annotate.drawer', open: true, tab: 'reply' }]) h.message(m, OWNER)
  h.message({ type: 'annotate.notes', count: 9 }, { access: 'write', view: 'web:9', copy: 'g1', person: 'Ann' })
  assert.equal(h.setButtonsCalls.length, before)
})

test('a second click for the same turn focuses the open overlay; after it closed, a new one opens', async () => {
  const { ctx, a } = setup(REPLY, [TAB])
  await a.annotate('t1')
  await a.annotate('t1')
  assert.equal(ctx.handles.length, 1)
  assert.equal(ctx.handles[0].focused, 1)
  ctx.handles[0].close()
  await tick()
  await a.annotate('t1')
  assert.equal(ctx.handles.length, 2)
})

test('the same turn after Claude wrote more: the open overlay is refreshed in every copy and focused, never closed', async () => {
  const { ctx, a, config } = setup(REPLY, [TAB])
  await a.annotate('t1')
  const h = ctx.handles[0]
  const PHONE = { access: 'owner', view: 'web:2', copy: 'c2' }
  h.connect(OWNER)
  h.connect(PHONE)
  await tick()
  await tick()
  h.posts.length = 0
  f.writeTranscript(config, SID, [...REPLY, f.toolUse(), f.toolResult(), f.text('Also fixed c.')])
  await a.annotate('t1')
  assert.equal(ctx.handles.length, 1)
  assert.equal(h.closed, false)
  assert.equal(h.focused, 1)
  const blocks = [
    { text: 'Done with **a**.', afterTool: false },
    { text: 'Question: b or c?', afterTool: true },
    { text: 'Also fixed c.', afterTool: true },
  ]
  for (const copy of ['c1', 'c2']) {
    const st = h.posts.filter((p) => p.copy === copy && p.message.type === 'cc-kit.state')
    assert.equal(st.length, 1, copy)
    assert.deepEqual(st[0].message.state, { blocks, cut: false })
  }
  assert.deepEqual(h.ask(OWNER), { text: 'Done with **a**.\n\nQuestion: b or c?\n\nAlso fixed c.' })
})

test('a double click opens one overlay', async () => {
  const { ctx, a } = setup(REPLY, [TAB])
  await Promise.all([a.annotate('t1'), a.annotate('t1')])
  assert.equal(ctx.handles.length, 1)
})

test('a newer reply of the tab closes the older overlay and opens its own', async () => {
  const { ctx, a, config } = setup(REPLY, [TAB])
  await a.annotate('t1')
  f.writeTranscript(config, SID, [...REPLY, f.prompt('b'), f.text('Doing b.')])
  await a.annotate('t1')
  assert.equal(ctx.handles.length, 2)
  assert.equal(ctx.handles[0].closed, true)
  assert.notEqual(ctx.handles[1].spec.notes.key, ctx.handles[0].spec.notes.key)
})

test('nothing to show: a notice and no overlay', async () => {
  const cases = [
    { sessions: [], entries: REPLY, say: SAY.noTab },
    { sessions: [{ tabId: 't1', status: 'starting' }], entries: REPLY, say: SAY.noSession },
    { sessions: [TAB], entries: null, say: SAY.noTranscript },
    { sessions: [TAB], entries: [f.prompt('go'), f.toolUse()], say: SAY.noText },
    { sessions: [{ ...TAB, sessionId: '../../etc/passwd' }], entries: REPLY, say: SAY.noTranscript },
  ]
  for (const c of cases) {
    const { ctx, a } = setup(c.entries, c.sessions)
    await a.annotate('t1')
    assert.equal(ctx.handles.length, 0, c.say)
    assert.deepEqual(
      ctx.notices.map((n) => n.text),
      [c.say]
    )
    assert.equal(ctx.notices[0].opts.title, 'Annotate')
  }
})

test('an overlay the app refuses is a notice, not a throw', async () => {
  const config = f.tempConfig()
  f.writeTranscript(config, SID, REPLY)
  const ctx = fakeCtx({
    sessions: [TAB],
    start: () => {
      throw new Error('At most 3 overlays are open')
    },
  })
  await createAnnotate(ctx, { env: { CLAUDE_CONFIG_DIR: config } }).annotate('t1')
  assert.deepEqual(
    ctx.notices.map((n) => n.text),
    ['Could not open the reply: At most 3 overlays are open']
  )
})

test('the command acts on the active Claude tab, or says to select one', async () => {
  const other = { tabId: 't0', status: 'waiting', sessionId: 'ffffffff-0000-4000-8000-000000000000' }
  const { ctx, a } = setup(REPLY, [other, { ...TAB, active: true }])
  await a.annotateActive()
  assert.equal(ctx.handles.length, 1)
  assert.equal(ctx.handles[0].spec.discuss.tabId, 't1')

  const none = setup(REPLY, [other, TAB])
  await none.a.annotateActive()
  assert.equal(none.ctx.handles.length, 0)
  assert.deepEqual(
    none.ctx.notices.map((n) => n.text),
    [SAY.noActive]
  )
})

test('activate: the command always, the terminal button only where the app has ctx.terminalButtons', async () => {
  const config = f.tempConfig()
  f.writeTranscript(config, SID, REPLY)
  const prev = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = config
  try {
    const old = fakeCtx({ sessions: [{ ...TAB, active: true }] })
    host.activate(old)
    assert.deepEqual([...old.commands.ids.keys()], ['annotate-last-reply'])
    await old.commands.ids.get('annotate-last-reply')()
    assert.equal(old.handles.length, 1)

    const ctx = fakeCtx({ sessions: [TAB] })
    let listener = null
    ctx.terminalButtons = {
      onClick(fn) {
        listener = fn
        return () => {}
      },
    }
    host.activate(ctx)
    assert.equal(typeof listener, 'function')
    await listener({ tabId: 't1', buttonId: 'other' })
    assert.equal(ctx.handles.length, 0)
    await listener({ tabId: 't1', buttonId: 'annotate' })
    assert.equal(ctx.handles.length, 1)
    assert.equal(ctx.handles[0].spec.discuss.tabId, 't1')
  } finally {
    if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = prev
  }
})

test('every opened key is listed in ctx.storage for pruning', async () => {
  const { ctx, a } = setup(REPLY, [TAB])
  await a.annotate('t1')
  await tick()
  await tick()
  const listed = await ctx.storage.get('noteKeys')
  assert.deepEqual(listed, [ctx.handles[0].spec.notes.key])
})

test("owner only: a guest's copy is hidden at connect and never sent the reply; its Discuss, Ask and messages are refused", async () => {
  const { ctx, a } = setup(REPLY, [TAB])
  await a.annotate('t1')
  const h = ctx.handles[0]
  const WRITER = { access: 'write', view: 'web:2', copy: 'c2', person: 'Ann' }
  const READER = { access: 'read', view: 'web:3', copy: 'c3', person: 'Bo' }
  h.connect(OWNER)
  h.connect(WRITER)
  h.connect(READER)
  await tick()
  await tick()
  assert.deepEqual(h.hidden, ['c2', 'c3'])
  assert.ok(h.posts.some((p) => p.copy === 'c1' && p.message.type === 'cc-kit.state'))
  assert.deepEqual(
    h.posts.filter((p) => p.copy !== 'c1'),
    []
  )
  assert.throws(() => h.discuss(WRITER), /not available to guests/)
  assert.equal(h.ask(WRITER), null)
  assert.deepEqual(h.ask(OWNER), { text: 'Done with **a**.\n\nQuestion: b or c?' })
})

test('ownerOnlyHandle: the kit hears the owner only; an older app (no onConnect) gets the handle as it is', () => {
  const h = fakeHandle({})
  const view = ownerOnlyHandle(h, () => {})
  const heard = []
  view.onConnect((from) => heard.push(['connect', from.copy]))
  view.onMessage((m, from) => heard.push(['message', m, from.copy]))
  h.connect({ access: 'write', view: 'web:2', copy: 'g' })
  h.message('hi', { access: 'write', view: 'web:2', copy: 'g' })
  h.connect(OWNER)
  h.message('hello', OWNER)
  assert.deepEqual(heard, [
    ['connect', 'c1'],
    ['message', 'hello', 'c1'],
  ])
  assert.deepEqual(h.hidden, ['g'])
  // Everything else is the real handle's.
  view.focus()
  assert.equal(h.focused, 1)
  const old = { post() {} }
  assert.equal(ownerOnlyHandle(old, () => {}), old)
})

test("the command refuses a guest's run (main's `from`); the owner's and an older app's (no from) run", async () => {
  const config = f.tempConfig()
  f.writeTranscript(config, SID, REPLY)
  const prev = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = config
  try {
    const ctx = fakeCtx({ sessions: [{ ...TAB, active: true }] })
    host.activate(ctx)
    const run = ctx.commands.ids.get('annotate-last-reply')
    await run({ view: 'web:2', access: 'write' })
    assert.equal(ctx.handles.length, 0)
    assert.deepEqual(
      ctx.notices.map((n) => n.text),
      [SAY.ownerOnly]
    )
    await run({ view: 'desktop', access: 'owner' })
    assert.equal(ctx.handles.length, 1)
    ctx.handles[0].close()
    await tick()
    await run()
    assert.equal(ctx.handles.length, 2)
  } finally {
    if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = prev
  }
})
