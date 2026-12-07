// The kit's page side on a fake document (fake-dom.mjs): the rules every component keeps (README "Rules").
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FakeDocument, all, byTag, button, el, fakePanel, flush, labelOf, parsed } from './fake-dom.mjs'
import * as kit from '../src/index.mjs'

/** The first element under root whose class list has `name`. */
const byClass = (root, name) => [...all(root)].find((e) => e.getAttribute && (e.getAttribute('class') || '').split(' ').includes(name))

const KIT = join(dirname(fileURLToPath(import.meta.url)), '..')
const EVIL = '<img src=x onerror="alert(1)"><script>alert(2)</script>'

/** Every component mounted at once, fed hostile text everywhere text can come from. */
async function mountAll({ doc = new FakeDocument(), panel = fakePanel(), access = 'owner' } = {}) {
  const root = doc.createElement('div')
  doc.body.appendChild(root)
  const html = parsed(doc, el(doc, 'p', {}, `Hello ${EVIL} `, el(doc, 'a', { href: 'https://example.com/a?b=1&c=2' }, 'a link')), el(doc, 'script', {}, 'alert(3)'))
  const rendered = kit.renderDocument(root, { html: 'ignored' }, { doc, panel, parse: () => html })
  const plain = kit.renderDocument(root, { text: EVIL }, { doc, panel })
  const menu = kit.mountSelectionMenu(rendered, { doc, actions: [{ id: 'note', label: 'Note', run: () => {} }] })
  const canWrite = access !== 'read'
  const notes = kit.mountNotes(root, { doc, panel, canWrite, rendered })
  const global = kit.mountGlobalNote(root, { doc, panel, canWrite, saveMs: 0 })
  const ask = kit.mountAsk(root, { doc, panel, word: 'mail', canContinue: access === 'owner' })
  const details = doc.createElement('div')
  const askPane = doc.createElement('div')
  const tabs = kit.mountSideTabs(root, { doc, panel, tabs: [{ id: 'details', label: 'Details', panel: details }, { id: 'ask', label: 'Ask', panel: askPane }] })
  const original = kit.mountOriginal(root, { doc, html: 'ignored', parse: () => parsed(doc, el(doc, 'p', {}, EVIL)) })
  const discuss = kit.mountDiscussButton(root, { doc, panel })
  const error = kit.mountError(root, { doc, panel, message: EVIL, retry: true })
  await flush()
  return { doc, panel, root, rendered, plain, menu, notes, global, ask, tabs, original, discuss, error }
}

const FRAME_JS = 'cc-plugin://test.kitdemo/kit/dist/cc-kit-frame.js'
/** A window for the frame tests: its message listeners, and animation frames run by hand. */
const frameView = (doc) => {
  const listeners = new Set()
  const frames = []
  const timers = new Map()
  let nextTimer = 1
  Object.assign(doc.defaultView, {
    addEventListener: (type, fn) => type === 'message' && listeners.add(fn),
    removeEventListener: (type, fn) => type === 'message' && listeners.delete(fn),
    requestAnimationFrame: (fn) => frames.push(fn),
    setTimeout: (fn) => (timers.set(nextTimer, fn), nextTimer++),
    clearTimeout: (id) => timers.delete(id),
  })
  return {
    listeners,
    timers,
    /** A quiet second passes: the pending timers run. */
    quiet: () => [...timers.entries()].forEach(([id, fn]) => (timers.delete(id), fn())),
    post: (source, data) => [...listeners].forEach((fn) => fn({ source, data })),
    frame: () => frames.splice(0).forEach((fn) => fn()),
  }
}

test('Original measured: allow-scripts only with the kit script, whose exact URL is the one script-src; the mail\'s scripts are still dropped', () => {
  const doc = new FakeDocument()
  const root = doc.createElement('div')
  const mail = () => parsed(doc, el(doc, 'p', {}, EVIL), el(doc, 'img', { src: 'x', onerror: 'parent.postMessage(3, "*")' }), el(doc, 'script', {}, 'parent.postMessage(1, "*")'), el(doc, 'a', { href: 'javascript:alert(2)' }, 'x'))
  const o = kit.mountOriginal(root, { doc, html: 'x', parse: mail, frameScript: FRAME_JS })
  assert.equal(o.frame.getAttribute('sandbox'), 'allow-scripts allow-popups', 'never allow-same-origin')
  const html = o.frame.getAttribute('srcdoc')
  const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]*)"/)[1]
  assert.equal(csp, `default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'; script-src ${FRAME_JS}`)
  assert.doesNotMatch(csp, /unsafe-inline'[^;]*;[^;]*script|unsafe-eval|script-src[^;]*'self'/)
  // One script element, the kit's, last in the body; the mail's script, handler and javascript: link are gone.
  assert.deepEqual(html.match(/<script[^>]*>/g), [`<script src="${FRAME_JS}">`])
  assert.ok(html.endsWith(`<script src="${FRAME_JS}"></script></body></html>`))
  // The mail's markup as text stays text; as elements, no handler, no javascript: href, no script body.
  assert.ok(html.includes('&lt;img src=x onerror="alert(1)"&gt;'), 'text escaped, not dropped')
  assert.doesNotMatch(html, /<[^>]*\sonerror|href="javascript:|postMessage\(/)
  assert.match(html, /<p>[^<]*<\/p><img[^>]*><a>x<\/a><script/, 'the walk ran: the mail\'s own markup is there')
  // No URL, or one that is not one exact file of a host-based scheme: no script, no allow-scripts (the old frame).
  for (const bad of [undefined, '', 'https://a/kit/dist/', 'https://a/kit/dist%2F', 'https://a/kit/dist%2f', 'https://a/kit/dist%5C', 'https://a', 'https://a/', 'https://*.a/x.js', 'https://a:*/x.js', 'https://a/*', 'javascript://x/y', 'data://x/y', 'http://a/b c', "http://a/x;script-src 'unsafe-inline'", 'http://a/x?y', 'http://a/x#y', 'http://a/x"y', '/relative.js', 'http://a/' + 'x'.repeat(2100)]) {
    const p = kit.mountOriginal(root, { doc, html: 'x', parse: mail, frameScript: bad })
    assert.equal(p.frame.getAttribute('sandbox'), 'allow-popups', String(bad).slice(0, 40))
    assert.doesNotMatch(p.frame.getAttribute('srcdoc'), /<script|script-src/)
  }
})

test('Original measured: a height counts only from its own frame, of the exact type, finite, clamped, one per animation frame; destroy stops listening', () => {
  const doc = new FakeDocument()
  const view = frameView(doc)
  const root = doc.createElement('div')
  const o = kit.mountOriginal(root, { doc, html: 'x', parse: () => parsed(doc, el(doc, 'p', {}, 'hi')), frameScript: FRAME_JS })
  const own = {}
  o.frame.contentWindow = own
  const height = () => o.frame.style.height
  const start = height()
  assert.match(start, /^min\(70vh, \d+px\)$/, 'about its own height until measured')
  // Another frame, the page itself, a window it opened: ignored.
  view.post({}, { type: 'cc-kit.frame-height', height: 500 })
  view.post(doc.defaultView, { type: 'cc-kit.frame-height', height: 500 })
  view.post(null, { type: 'cc-kit.frame-height', height: 500 })
  view.frame()
  assert.equal(height(), start)
  // Its own frame, but not the type, not a number, not finite: ignored.
  for (const data of [null, 'cc-kit.frame-height', { type: 'cc-kit.frame-heights', height: 500 }, { type: 'cc-kit.frame-height', height: '500' }, { type: 'cc-kit.frame-height', height: NaN }, { type: 'cc-kit.frame-height', height: Infinity }, { type: 'cc-kit.frame-height' }]) view.post(own, data)
  view.frame()
  assert.equal(height(), start)
  // Two in one animation frame: the last one, rounded up.
  view.post(own, { type: 'cc-kit.frame-height', height: 300 })
  view.post(own, { type: 'cc-kit.frame-height', height: 812.2 })
  assert.equal(height(), start, 'not before the animation frame')
  view.frame()
  assert.equal(height(), '813px')
  view.post(own, { type: 'cc-kit.frame-height', height: 1e9 })
  view.frame()
  assert.equal(height(), '20000px', 'the cap: a taller mail scrolls inside')
  view.post(own, { type: 'cc-kit.frame-height', height: -40 })
  view.frame()
  assert.equal(height(), '24px', 'never collapses')
  // A backstop per frame document: past MAX_HEIGHTS_PER_LOAD nothing more is applied, until a new document loads.
  let loadFn = null
  const o2 = kit.mountOriginal(root, { doc, html: 'x', parse: () => parsed(doc, el(doc, 'p', {}, 'hi')), frameScript: FRAME_JS })
  o2.frame.contentWindow = {}
  for (let i = 0; i < 200; i++) {
    view.post(o2.frame.contentWindow, { type: 'cc-kit.frame-height', height: 100 + i })
    view.frame()
  }
  assert.equal(o2.frame.style.height, `${100 + kit.MAX_HEIGHTS_PER_LOAD - 1}px`)
  // Quiet: the last height held back is applied, and the count starts again (a fold opened later is followed).
  view.quiet()
  assert.equal(o2.frame.style.height, '299px')
  view.post(o2.frame.contentWindow, { type: 'cc-kit.frame-height', height: 777 })
  view.frame()
  assert.equal(o2.frame.style.height, '777px', 'a report after a quiet second is applied')
  // Never quiet (a report every frame): held at the cap however long it goes on.
  for (let i = 0; i < 300; i++) {
    view.post(o2.frame.contentWindow, { type: 'cc-kit.frame-height', height: 2000 + (i % 2) })
    view.frame()
  }
  assert.equal(o2.frame.style.height, `${2000 + ((kit.MAX_HEIGHTS_PER_LOAD - 1) % 2)}px`)
  assert.equal(view.timers.size, 1, 'one quiet timer, restarted by each report')
  loadFn = o2.frame.listeners.get('load')
  for (const fn of loadFn) fn({ type: 'load' })
  view.post(o2.frame.contentWindow, { type: 'cc-kit.frame-height', height: 999 })
  view.frame()
  assert.equal(o2.frame.style.height, '999px', 'a new document, a new count')
  o2.destroy()
  o.destroy()
  assert.equal(view.listeners.size, 0)
  assert.equal(view.timers.size, 0, 'destroy clears the quiet timer')
  // A frame with no script listens to nothing.
  const plain = kit.mountOriginal(root, { doc, html: 'x', parse: () => parsed(doc, el(doc, 'p', {}, 'hi')), frameScript: '' })
  assert.equal(view.listeners.size, 0)
  plain.destroy()
})

test('a bare mail keeps the paper\'s margin; a designed one (a <style>, a layout width, a background) fills the paper', () => {
  const doc = new FakeDocument()
  const of = (...kids) => kit.originalDocument(parsed(doc, ...kids))
  const bare = of(el(doc, 'p', {}, 'Hi Ann,'), el(doc, 'p', { style: 'color:#333;font-size:15px' }, 'Thanks.'), el(doc, 'img', { width: '600', height: '40' }))
  assert.equal(bare.designed, false)
  assert.match(bare.html, /<body class="cc-kit-bare">/)
  assert.match(bare.html, /body\.cc-kit-bare\{padding:16px 20px\}/)
  for (const [what, kids] of [
    ['a <style>', [el(doc, 'style', {}, '.x{color:red}'), el(doc, 'p', {}, 'x')]],
    ['a table width', [el(doc, 'table', { width: '600' }, el(doc, 'tr', {}, el(doc, 'td', {}, 'x')))]],
    ['a bgcolor', [el(doc, 'table', { bgcolor: '#f4f1ea' }, el(doc, 'tr', {}, el(doc, 'td', {}, 'x')))]],
    ['an inline max-width', [el(doc, 'div', { style: 'margin:0 auto; max-width: 600px' }, 'x')]],
    ['an inline background', [el(doc, 'div', { style: 'background-color:#fff' }, 'x')]],
  ]) {
    const d = of(...kids)
    assert.equal(d.designed, true, what)
    assert.match(d.html, /<body>/, what)
  }
})

test('the frame starts about its document\'s height: short text small, pictures and blocks taller, never over 70vh', () => {
  const doc = new FakeDocument()
  const root = doc.createElement('div')
  const short = kit.mountOriginal(root, { doc, html: 'x', parse: () => parsed(doc, el(doc, 'p', {}, 'Thanks!')) })
  assert.equal(short.frame.style.height, 'min(70vh, 160px)', 'a one-line mail: the floor, not 70vh')
  const rich = kit.mountOriginal(root, { doc, html: 'x', parse: () => parsed(doc, el(doc, 'div', {}, el(doc, 'img', { height: '300' }), ...Array.from({ length: 10 }, () => el(doc, 'p', {}, 'x'.repeat(160))))) })
  // 64 base + 20 lines * 24 + 11 blocks * 28 + 300 picture
  assert.equal(rich.frame.style.height, 'min(70vh, 1152px)')
  assert.equal(kit.originalDocument(parsed(doc, el(doc, 'p', {}, 'hi'))).estimate, 160)
})

/**
 * Runs the measuring script on stubs whose document height is `layout(frameHeight, frameWidth)`; the page applies each
 * report, and a report or a width change fires the resize observer as the browser would.
 */
function runFrameScript(layout, { start = 600, width = 800, rounds = 400, column = null } = {}) {
  const src = readFileSync(join(KIT, 'src', 'frame-height.js'), 'utf8')
  let frameHeight = start
  let frameWidth = width
  const posts = []
  const queued = []
  const docListeners = {}
  let observer = null
  const docStub = {
    documentElement: { get clientHeight() { return frameHeight }, getBoundingClientRect: () => ({ height: layout(frameHeight, frameWidth) }) },
    body: { scrollHeight: 0 },
    addEventListener: (type, fn) => (docListeners[type] = fn),
  }
  const win = {
    get innerHeight() { return frameHeight },
    get innerWidth() { return frameWidth },
    // `column(height)`: the width the page's column leaves the frame at that height (its scrollbar comes and goes).
    parent: { postMessage: (m) => { posts.push(m.height); frameHeight = m.height; if (column) frameWidth = column(frameHeight) } },
    requestAnimationFrame: (fn) => queued.push(fn),
    addEventListener: () => {},
  }
  class RO {
    constructor(fn) { observer = fn }
    observe() {}
  }
  new Function('document', 'window', 'ResizeObserver', src)(docStub, win, RO)
  // Each animation frame: run what is queued; a report resized the frame, so the observer fires.
  const run = (r) => {
    for (let i = 0; i < r && queued.length; i++) {
      const n = posts.length
      queued.splice(0).forEach((fn) => fn())
      if (posts.length !== n) observer()
    }
  }
  run(rounds)
  return {
    posts,
    queued,
    toggle: () => docListeners.toggle(),
    settleRounds: run,
    /** The page reflowed the frame to width `w`; the browser's observer fires, then animation frames run. */
    setWidth: (w, r = 50) => {
      frameWidth = w
      observer()
      run(r)
    },
    /** The frame's height and whether its document fits it (no scroll inside). */
    get height() { return frameHeight },
    fits: () => frameHeight >= layout(frameHeight, frameWidth),
  }
}

test('the measuring script settles: a mail sized by the frame\'s own height stops at the larger of two, a growing one at the cap of reports', () => {
  // calc(3000px - 100vh): each report flips the document between two heights.
  const flip = runFrameScript((h) => 3000 - h)
  // 600 -> document 2400 -> reported; 2400 -> document 600 -> reported; 600 -> 2400 again, a height already
  // reported: settled there (the larger), no more reports.
  assert.deepEqual(flip.posts, [2400, 600, 2400])
  assert.equal(flip.queued.length, 0, 'nothing left to run')
  // A min-height media pair: 2000 when the frame is under 1000 px, else 200.
  const media = runFrameScript((h) => (h < 1000 ? 2000 : 200))
  assert.ok(media.posts.length <= 3, String(media.posts))
  assert.equal(media.posts.at(-1), 2000, 'stopped at the larger')
  assert.equal(media.queued.length, 0, 'nothing left to run')
  // height: calc(100% + 10px): grows with the frame, stops after a bounded number of reports.
  const creep = runFrameScript((h) => h + 10)
  assert.ok(creep.posts.length <= 41, String(creep.posts.length), '40, then the tallest measured')
  assert.equal(creep.queued.length, 0)
  // A plain mail: one report.
  assert.deepEqual(runFrameScript(() => 1234).posts, [1234])
  // A three-height cycle (media queries by the frame's height): stops after one round at the tallest, where it fits.
  const cycle = runFrameScript((h) => (h < 1000 ? 2000 : h < 2500 ? 3000 : 600))
  assert.deepEqual(cycle.posts, [2000, 3000, 600, 3000])
  assert.ok(cycle.fits())
  assert.equal(cycle.queued.length, 0)
  // calc(3000px - 99.7vh): never repeats exactly; stops after the reports at the tallest, where it fits.
  const drift = runFrameScript((h) => Math.ceil(3000 - 0.997 * h))
  assert.ok(drift.fits(), String(drift.height))
  assert.ok(drift.posts.length <= 41, String(drift.posts.length))
  // A folded part opened after it settled: measured again.
  let open = false
  const folded = runFrameScript((h) => (open ? 1800 : 3000 - h))
  const before = folded.posts.length
  open = true
  folded.toggle()
  folded.settleRounds(10)
  assert.equal(folded.posts.at(-1), 1800)
  assert.ok(folded.posts.length > before)
})

test('the measuring script measures again when the frame\'s width changes: narrow and widen back, then narrower; a long drag', () => {
  // A plain mail whose height follows its width (text reflowing): 800,000 px² of it.
  const text = (h, w) => Math.ceil(800000 / w)
  const s = runFrameScript(text)
  assert.equal(s.height, 1000)
  s.setWidth(740)
  assert.equal(s.height, 1082)
  // Back to 800: the height returns to the one before the last, which is not a loop here: the width changed.
  s.setWidth(800)
  assert.equal(s.height, 1000, 'no white left from the narrow width')
  s.setWidth(600)
  assert.equal(s.height, 1334, 'the next narrowing is measured')
  assert.ok(s.fits())
  // A long drag from 800 to 400, a width each frame: far more than 40 reports in all, and the end is right.
  const d = runFrameScript(text)
  for (let w = 795; w >= 400; w -= 5) d.setWidth(w, 3)
  assert.equal(d.height, 2000)
  assert.ok(d.posts.length > 40, String(d.posts.length))
  // A mail sized by the frame's own height still settles at each width.
  const flip = runFrameScript((h) => 3000 - h)
  flip.setWidth(500)
  assert.equal(flip.queued.length, 0)
  assert.ok(flip.fits())
})

test('the measuring script settles when its own heights flip the frame\'s width (the column\'s scrollbar comes and goes)', () => {
  // The column has a 10 px scrollbar while the frame is taller than 1000 px.
  const column = (h) => (h > 1000 ? 650 : 660)
  for (const layout of [(h) => 3000 - h, (h) => (h < 1000 ? 2000 : 200), (h) => (h < 1000 ? 2000 : h < 2500 ? 3000 : 600)]) {
    const s = runFrameScript(layout, { width: 660, column })
    assert.equal(s.queued.length, 0, 'stopped')
    assert.ok(s.posts.length <= 20, String(s.posts))
    assert.ok(s.fits())
  }
  // A plain mail that grows past the column: one report, the scrollbar narrows it, one more.
  const plain = runFrameScript((h, w) => Math.ceil(1300000 / w), { width: 660, column })
  assert.equal(plain.queued.length, 0)
  assert.ok(plain.posts.length <= 3, String(plain.posts))
  assert.equal(plain.height, 2000)
})

test('the measuring script itself: reads the height only, posts the exact message to its parent, capped, only on a change', async () => {
  const src = readFileSync(join(KIT, 'src', 'frame-height.js'), 'utf8')
  const posts = []
  let rootHeight = 640
  const queued = []
  const listeners = []
  const docStub = {
    documentElement: { clientHeight: 400, getBoundingClientRect: () => ({ height: rootHeight }) },
    body: { scrollHeight: 0 },
    addEventListener: (type, fn) => listeners.push([type, fn]),
  }
  const win = {
    innerHeight: 400,
    parent: { postMessage: (m, target) => posts.push([m, target]) },
    requestAnimationFrame: (fn) => queued.push(fn),
    addEventListener: () => {},
  }
  class RO {
    constructor(fn) {
      this.fn = fn
    }
    observe() {}
  }
  new Function('document', 'window', 'ResizeObserver', src)(docStub, win, RO)
  queued.splice(0).forEach((fn) => fn())
  assert.deepEqual(posts, [[{ type: 'cc-kit.frame-height', height: 640 }, '*']])
  listeners.find(([t]) => t === 'load')[1]()
  queued.splice(0).forEach((fn) => fn())
  assert.equal(posts.length, 1, 'no change, no post')
  rootHeight = 50000
  listeners.find(([t]) => t === 'toggle')[1]()
  queued.splice(0).forEach((fn) => fn())
  assert.deepEqual(posts.at(-1)[0], { type: 'cc-kit.frame-height', height: 20000 })
  // The script names nothing of the mail: no text, no attribute, no query of its elements.
  assert.doesNotMatch(src.replace(/\/\/.*$/gm, ''), /textContent|innerText|innerHTML|querySelector|getElementsBy|getAttribute|\.src\b|\.href\b|location|fetch|XMLHttpRequest|cookie|storage/i)
})

const evilNote = { id: 'n1', quote: EVIL, anchor: { prefix: '', suffix: '', occurrence: 0, length: 5, at: 0 }, text: EVIL, rev: 1, author: { access: 'write', person: EVIL } }

test('no component writes document, answer or note text through innerHTML', async () => {
  const m = await mountAll()
  m.panel.pushNotes({ global: EVIL, notes: [evilNote], rev: 2 })
  m.panel.pushAsk({ type: 'history', turns: [{ question: EVIL, quote: EVIL, answer: `**b** ${EVIL}`, error: EVIL }], pick: { models: [EVIL], efforts: [] } })
  m.panel.pushAsk({ type: 'state', phase: 'thinking' })
  m.panel.pushAsk({ type: 'delta', text: EVIL })
  m.panel.pushAsk({ type: 'tool', name: EVIL, detail: EVIL })
  m.panel.pushAsk({ type: 'answer', text: `[x](${EVIL}) ${EVIL}` })
  m.panel.pushAsk({ type: 'end', message: EVIL, error: true })
  await flush()
  assert.deepEqual(m.doc.markupWrites, [])
  // The hostile text is there, as text: no element of it was made.
  const tags = new Set([...all(m.doc.body)].map((e) => e.nodeName))
  assert.ok(!tags.has('SCRIPT'), 'no script element')
  for (const img of byTag(m.doc.body, 'img')) assert.equal(img.getAttribute('onerror'), null)
  assert.ok(m.doc.body.textContent.includes('<img src=x onerror="alert(1)">'), 'the markup shows as text')
  // The grep: no source file and not the bundle sets markup.
  const write = /\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML\s*\(|document\.write(ln)?\s*\(|createContextualFragment/
  for (const f of readdirSync(join(KIT, 'src')).filter((n) => n.endsWith('.mjs'))) {
    const code = readFileSync(join(KIT, 'src', f), 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
    assert.doesNotMatch(code, write, f)
  }
  assert.doesNotMatch(readFileSync(join(KIT, 'dist', 'cc-kit.js'), 'utf8'), write, 'dist/cc-kit.js')
})

test('no component sends, posts or opens without a click', async () => {
  const opened = []
  globalThis.open = (...a) => opened.push(a)
  try {
    const m = await mountAll()
    // Everything that is not a click: pushes, typing, a selection change, keys other than Enter.
    m.panel.pushNotes({ global: 'g', notes: [evilNote], rev: 2 })
    m.panel.pushAsk({ type: 'history', turns: [], pick: { models: ['sonnet'], efforts: ['low'] } })
    m.panel.pushAsk({ type: 'state', phase: 'ready' })
    m.panel.pushAsk({ type: 'answer', text: 'see https://example.com' })
    const [askInput] = byTag(m.ask.el, 'textarea')
    askInput.value = 'a question'
    askInput.dispatch('input')
    askInput.dispatch('keydown', { key: 'a' })
    askInput.dispatch('keydown', { key: 'Enter', shiftKey: true })
    const globalInput = byTag(m.global.el, 'textarea')[0]
    globalInput.value = 'for Claude'
    globalInput.dispatch('input')
    m.doc.dispatch('selectionchange')
    m.rendered.root.dispatch('mouseup')
    m.tabs.select('ask')
    await flush()
    await flush()
    const sends = ['post', 'ask.start', 'ask.say', 'ask.close', 'ask.continue', 'overlay.discuss', 'notes.add', 'notes.change', 'notes.remove']
    const made = m.panel.calls.map((c) => c[0])
    for (const s of sends) assert.ok(!made.includes(s), `${s} without a click: ${JSON.stringify(m.panel.calls)}`)
    // What did happen: reads, and the note for Claude saved as typed (a write, not a send).
    assert.deepEqual([...new Set(made)].sort(), ['ask.pick', 'notes.list', 'notes.setGlobal'])
    assert.ok(m.panel.calls.filter((c) => c[0] === 'ask.pick').every((c) => JSON.stringify(c[1]) === '{}'), 'pick only read')
    assert.deepEqual(opened, [])

    // Now the clicks, each doing its one thing.
    const count = (name) => m.panel.calls.filter((c) => c[0] === name).length
    byTag(m.rendered.root, 'a')[0].click()
    assert.deepEqual(m.panel.calls.at(-1), ['post', { type: 'cc-kit.link', url: 'https://example.com/a?b=1&c=2' }])
    button(m.ask.el, 'Ask').click()
    assert.equal(count('ask.say'), 1, 'a running chat is continued')
    // That turn ends before the next question (Ask waits while a turn runs, S-9).
    m.panel.pushAsk({ type: 'answer', text: 'ok' })
    askInput.value = 'again'
    askInput.dispatch('keydown', { key: 'Enter' })
    assert.equal(count('ask.say'), 2, 'Enter asks too')
    button(m.ask.el, 'End chat').click()
    assert.equal(count('ask.close'), 1)
    button(m.ask.el, 'Continue in a tab').click()
    assert.equal(count('ask.continue'), 1)
    m.discuss.el.click()
    assert.equal(count('overlay.discuss'), 1)
    button(m.tabs.el, 'Ask').click()
    assert.deepEqual(m.panel.calls.at(-1), ['post', { type: 'cc-kit.tab', tab: 'ask' }])
    button(m.error.el, 'Try again').click()
    assert.deepEqual(m.panel.calls.at(-1), ['post', { type: 'cc-kit.retry' }])
    button(m.notes.el, '⋯').click()
    button(m.notes.el, 'Remove').click()
    assert.deepEqual(m.panel.calls.at(-1), ['notes.remove', 'n1'])
    assert.deepEqual(opened, [])
  } finally {
    delete globalThis.open
  }
})

test('Markdown answers render no raw HTML', () => {
  const doc = new FakeDocument()
  const box = doc.createElement('div')
  box.appendChild(kit.renderMarkdown(`# Title\n\n**bold** <b>raw</b> ${EVIL}\n\n<div onclick="x()">block</div>\n\n[site](https://evil.example/?a=1) ![pic](https://evil.example/p.png)\n\n\`\`\`\n<script>code</script>\n\`\`\``, doc))
  const tags = new Set([...all(box)].map((e) => e.nodeName))
  for (const bad of ['B', 'IMG', 'SCRIPT', 'A', 'IFRAME']) assert.ok(!tags.has(bad), `no ${bad}`)
  assert.ok(tags.has('H1') && tags.has('STRONG') && tags.has('PRE'))
  assert.ok(box.textContent.includes('<b>raw</b>'))
  assert.ok(box.textContent.includes('<div onclick="x()">block</div>'))
  // A link is its text and its full address, not a link.
  assert.ok(box.textContent.includes('site <https://evil.example/?a=1>'))
  assert.deepEqual(doc.markupWrites, [])
})

test('a read guest gets the notes without controls, and nothing for Ask (no ccPanel.ask)', { timeout: 10000 }, async () => {
  const m = await mountAll({ access: 'read', panel: fakePanel({ ask: false }) })
  m.panel.pushNotes({ global: 'for Claude', notes: [evilNote], rev: 2 })
  assert.equal(m.ask.el, null)
  // No way to change a note: no ⋯ menu, no Edit or Remove even with it asked for, no field at the foot.
  assert.ok(m.notes.el.textContent.includes(evilNote.text), 'the note is listed')
  for (const name of ['⋯', 'Edit', 'Remove', 'Add note']) assert.equal(button(m.notes.el, name), undefined, name)
  assert.equal(byTag(m.notes.el, 'button').filter((b) => b.getAttribute('aria-label') === 'Note actions').length, 0)
  assert.equal(byTag(m.notes.el, 'textarea').length, 0)
  assert.equal(byTag(m.global.el, 'textarea').length, 0)
  assert.ok(m.global.el.textContent.includes('for Claude'))
  // An older app: nothing at all.
  const bare = await mountAll({ panel: fakePanel({ notes: false, ask: false, discuss: false }) })
  assert.equal(bare.notes.el, null)
  assert.equal(bare.global.el, null)
  assert.equal(bare.discuss.el, null)
})

test('the renderer keeps the allow-listed classes, drops the rest, and drops all with classes: none', () => {
  const doc = new FakeDocument()
  const input = () => parsed(doc, el(doc, 'span', { class: 'lozenge lozenge-success x-evil' }, 'Done'), el(doc, 'dl', { class: 'facts' }, el(doc, 'dt', {}, 'k')))
  const kept = kit.renderDocument(doc.body, { html: '' }, { doc, parse: input })
  const span = byTag(kept.root, 'span')[0]
  assert.equal(span.getAttribute('class'), 'lozenge lozenge-success')
  assert.equal(byTag(kept.root, 'dl')[0].getAttribute('class'), 'facts')
  const none = kit.renderDocument(doc.body, { html: '' }, { doc, parse: input, classes: 'none' })
  assert.equal(byTag(none.root, 'span')[0].getAttribute('class'), null)
})

test('notes are marked where their quote is, and a selection gives a note anchor', () => {
  const doc = new FakeDocument()
  const r = kit.renderDocument(doc.body, { html: '' }, { doc, parse: () => parsed(doc, el(doc, 'p', {}, 'The quick ', el(doc, 'em', {}, 'brown'), ' fox.')) })
  assert.equal(r.text(), 'The quick brown fox.')
  const { quote, anchor } = kit.makeAnchor(r.text(), 4, 15)
  const where = kit.markNotes(r, [{ id: 'a', quote, anchor }, { id: 'gone', quote: 'nowhere', anchor }])
  assert.deepEqual(where.get('a'), { start: 4, end: 15 })
  assert.equal(where.get('gone'), null)
  // A highlight, not an element: the tree is as it was, and the note spans the <em>.
  assert.deepEqual(doc.highlighted(), ['quick brown'])
  assert.equal(byTag(r.root, 'mark').length, 0, 'no element wraps the text')
  assert.equal(r.text(), 'The quick brown fox.')
  // Highlighted again: this document's old ranges go first.
  kit.markNotes(r, [{ id: 'a', quote, anchor }])
  assert.deepEqual(doc.highlighted(), ['quick brown'])
  // A selection inside the document.
  const em = byTag(r.root, 'em')[0]
  const sel = r.selection({ rangeCount: 1, isCollapsed: false, getRangeAt: () => ({ startContainer: em.firstChild, startOffset: 0, endContainer: em.firstChild, endOffset: 5 }) })
  assert.equal(sel.text, 'brown')
  assert.equal(sel.quote, 'brown')
})

test('connect joins a chunked state and passes other messages on', () => {
  const panel = fakePanel()
  const got = []
  kit.connect({ init: (i) => got.push(['init', i.access, i.tab, i.features, i.person]), state: (s) => got.push(['state', s]), message: (m) => got.push(['message', m]), failed: (f) => got.push(['failed', f]) }, { panel })
  const text = JSON.stringify({ big: 'x'.repeat(50) })
  panel.pushMessage({ type: 'cc-kit.init', access: 'write', tab: 'ask', person: 'Ann' })
  panel.pushMessage({ type: 'cc-kit.chunk', id: 1, i: 0, n: 2, text: text.slice(0, 20) })
  panel.pushMessage({ type: 'cc-kit.chunk', id: 1, i: 1, n: 2, text: text.slice(20) })
  // A broken stream is dropped whole.
  panel.pushMessage({ type: 'cc-kit.chunk', id: 2, i: 1, n: 2, text: 'x' })
  panel.pushMessage({ type: 'cc-kit.init', access: 'admin' })
  panel.pushMessage({ hello: 1 })
  panel.pushMessage({ type: 'cc-kit.failed', message: 'no', retry: true })
  assert.deepEqual(got, [
    ['init', 'write', 'ask', { notes: true, ask: true, discuss: true }, 'Ann'],
    ['state', { big: 'x'.repeat(50) }],
    ['message', { hello: 1 }],
    ['failed', { message: 'no', retry: true }],
  ])
  // It says hello once, on connect (holder mode's greeting on an app before overlays.perView).
  assert.deepEqual(panel.calls.filter((c) => c[0] === 'post'), [['post', { type: 'cc-kit.hello' }]])
})

test('postLink posts http(s) only', () => {
  const panel = fakePanel()
  assert.equal(kit.postLink('javascript:alert(1)', panel), false)
  assert.equal(kit.postLink('mailto:a@b.c', panel), false)
  assert.equal(kit.postLink('https://x.test', panel), true)
  assert.deepEqual(panel.calls, [['post', { type: 'cc-kit.link', url: 'https://x.test/' }]])
})

test('Continue in a tab calls ccPanel.ask.continue(); a throw or a refusal shows its error, never silent', async () => {
  for (const fail of ['throws', 'rejects']) {
    const doc = new FakeDocument()
    const panel = fakePanel()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const ask = kit.mountAsk(root, { doc, panel, canContinue: true })
    await flush()
    button(ask.el, 'Continue in a tab').click()
    await flush()
    assert.deepEqual(panel.calls.filter((c) => c[0] === 'ask.continue'), [['ask.continue']])
    const alert = [...all(ask.el)].find((e) => e.getAttribute && e.getAttribute('role') === 'alert')
    assert.equal(alert.hidden, true, 'no error when it went')
    panel.ask.continue =
      fail === 'throws'
        ? () => {
            throw new TypeError('ask.continue is not available')
          }
        : () => Promise.reject(new Error('only the owner may continue'))
    button(ask.el, 'Continue in a tab').click()
    await flush()
    assert.equal(alert.hidden, false, fail)
    assert.match(alert.textContent, fail === 'throws' ? /not available/ : /only the owner/)
    ask.destroy()
  }
})

test('mountAsk hears the app with ccPanel.ask.on(type, fn), one listener per push type', async () => {
  const doc = new FakeDocument()
  const panel = fakePanel()
  const root = doc.createElement('div')
  doc.body.appendChild(root)
  const ask = kit.mountAsk(root, { doc, panel, canContinue: true })
  await flush()
  assert.deepEqual(panel.askListening().sort(), ['answer', 'delta', 'end', 'history', 'state', 'tool'])
  panel.pushAsk({ type: 'history', turns: [{ question: 'first?', answer: 'one' }], pick: { models: [], efforts: [] } })
  panel.pushAsk({ type: 'state', phase: 'thinking' })
  panel.pushAsk({ type: 'delta', text: 'streamed ' })
  panel.pushAsk({ type: 'answer', text: 'streamed answer' })
  await flush()
  assert.match(ask.el.textContent, /first\?/)
  assert.match(ask.el.textContent, /streamed answer/)
  ask.destroy()
  assert.deepEqual(panel.askListening(), [], 'destroy unsubscribes every type')
})


test('S-9: Ask waits while a turn runs: the running question keeps its answer, the new one stays in the box', async () => {
  const doc = new FakeDocument()
  const panel = fakePanel()
  const root = doc.createElement('div')
  doc.body.appendChild(root)
  const ask = kit.mountAsk(root, { doc, panel })
  await flush()
  const input = byTag(ask.el, 'textarea')[0]
  const askButton = button(ask.el, 'Ask')
  const enter = () => input.dispatch('keydown', { key: 'Enter' })
  input.value = 'first question'
  askButton.click()
  await flush()
  panel.pushAsk({ type: 'state', phase: 'thinking' })
  panel.pushAsk({ type: 'delta', text: 'part of the first ' })
  assert.equal(askButton.disabled, true, 'Ask is off during the turn')
  input.value = 'second question'
  enter()
  askButton.click()
  await flush()
  assert.deepEqual(panel.calls.filter((c) => c[0] === 'ask.start' || c[0] === 'ask.say').map((c) => c[1].question), ['first question'])
  assert.equal(input.value, 'second question', 'the new question waits in the box')
  panel.pushAsk({ type: 'answer', text: 'the first answer' })
  panel.pushAsk({ type: 'state', phase: 'ready' })
  await flush()
  const turns = [...all(ask.el)].filter((e) => e.getAttribute && /cc-kit-turn( |$)/.test(e.getAttribute('class') || ''))
  assert.equal(turns.length, 1)
  assert.match(turns[0].textContent, /first question/)
  assert.match(turns[0].textContent, /the first answer/)
  assert.equal(askButton.disabled, false, 'Ask is on again')
  enter()
  await flush()
  assert.deepEqual(panel.calls.filter((c) => c[0] === 'ask.say').map((c) => c[1].question), ['second question'])
  ask.destroy()
})

test('S-10: a note being edited keeps what was typed when the notes change anywhere', async () => {
  const doc = new FakeDocument()
  const one = { id: 'n1', quote: 'the fox', anchor: { prefix: '', suffix: '', occurrence: 0, length: 7, at: 0 }, text: 'saved text', rev: 1, author: { access: 'owner' } }
  const panel = fakePanel({ state: { global: '', notes: [one], rev: 1 } })
  const root = doc.createElement('div')
  doc.body.appendChild(root)
  const notes = kit.mountNotes(root, { doc, panel, canWrite: true })
  await flush()
  button(notes.el, '⋯').click()
  button(notes.el, 'Edit').click()
  const box = byTag(notes.el, 'textarea')[0]
  assert.equal(box.value, 'saved text')
  box.value = 'what the owner is typing'
  box.dispatch('input')
  // A write guest adds a note meanwhile: the list redraws.
  const two = { ...one, id: 'n2', text: "the guest's note", author: { access: 'write', person: 'Ann' } }
  panel.pushNotes({ global: '', notes: [one, two], rev: 2 })
  await flush()
  const after = byTag(notes.el, 'textarea')[0]
  assert.equal(after.value, 'what the owner is typing')
  assert.match(notes.el.textContent, /Ann \(guest\)/)
  button(notes.el, 'Save').click()
  await flush()
  assert.deepEqual(panel.calls.filter((c) => c[0] === 'notes.change'), [['notes.change', 'n1', { text: 'what the owner is typing' }]])
  // The note gone elsewhere ends the edit.
  button(notes.el, '⋯').click()
  button(notes.el, 'Edit').click()
  panel.pushNotes({ global: '', notes: [two], rev: 3 })
  await flush()
  assert.equal(byTag(notes.el, 'textarea').length, 1, 'the edit box went; only the foot field is left')
  notes.destroy()
})

test('N9: a document\'s span[data-action] stays a plain span: no button the kit never wired', async () => {
  const doc = new FakeDocument()
  const root = doc.createElement('div')
  doc.body.appendChild(root)
  const html = parsed(doc, el(doc, 'p', {}, 'Pictures are hidden. ', el(doc, 'span', { 'data-action': 'show-images', title: 'Show' }, 'Show images')))
  const r = kit.renderDocument(root, { html: 'ignored' }, { doc, parse: () => html })
  assert.equal(byTag(r.root, 'button').length, 0)
  const span = byTag(r.root, 'span').find((s) => s.textContent === 'Show images')
  assert.ok(span, 'the label stays as text')
  assert.equal(span.getAttribute('data-action'), null)
})

test('S-8: the model and effort picks go back to default: a select on default sends null (null clears, {} only reads)', async () => {
  const doc = new FakeDocument()
  const panel = fakePanel()
  // The app's contract (ask-service pick): null clears a field, undefined keeps it, {} reads the saved pick.
  let saved = { model: 'opus' }
  const LISTS = { models: ['sonnet', 'opus'], efforts: ['low', 'high'] }
  panel.ask.pick = (choice) => {
    panel.calls.push(['ask.pick', choice])
    if (Object.keys(choice).length) {
      for (const k of ['model', 'effort']) {
        if (choice[k] === null) delete saved[k]
        else if (choice[k] !== undefined) saved[k] = choice[k]
      }
    }
    return Promise.resolve({ ...LISTS, ...saved })
  }
  const root = doc.createElement('div')
  doc.body.appendChild(root)
  const ask = kit.mountAsk(root, { doc, panel })
  await flush()
  const [model, effort] = byTag(ask.el, 'select')
  assert.equal(model.value, 'opus', 'the saved pick shows')
  effort.value = 'high'
  effort.dispatch('change')
  await flush()
  assert.deepEqual(saved, { model: 'opus', effort: 'high' })
  model.value = ''
  model.dispatch('change')
  await flush()
  effort.value = ''
  effort.dispatch('change')
  await flush()
  assert.deepEqual(panel.calls.filter((c) => c[0] === 'ask.pick').slice(1).map((c) => c[1]), [
    { model: 'opus', effort: 'high' },
    { model: null, effort: 'high' },
    { model: null, effort: null },
  ])
  assert.deepEqual(saved, {}, 'both back to default')
  assert.equal(model.value, '')
  assert.equal(effort.value, '')
  ask.destroy()
})

test('F3: Continue in a tab shows only once the chat has a session (stored turns or an answer), and hides after it', async () => {
  const doc = new FakeDocument()
  const panel = fakePanel()
  const root = doc.createElement('div')
  doc.body.appendChild(root)
  const ask = kit.mountAsk(root, { doc, panel, canContinue: true })
  await flush()
  const cont = button(ask.el, 'Continue in a tab')
  assert.equal(cont.hidden, true, 'a new chat has nothing to continue')
  panel.pushAsk({ type: 'history', turns: [], pick: { models: [], efforts: [] } })
  assert.equal(cont.hidden, true)
  panel.pushAsk({ type: 'state', phase: 'thinking' })
  panel.pushAsk({ type: 'answer', text: 'an answer' })
  assert.equal(cont.hidden, false, 'an answer came: there is a session')
  cont.click()
  await flush()
  assert.equal(cont.hidden, true, 'continued: the session went to the tab')
  panel.pushAsk({ type: 'answer', text: 'a new one' })
  assert.equal(cont.hidden, false)
  panel.pushAsk({ type: 'end', message: 'The earlier session could not be resumed', error: true })
  assert.equal(cont.hidden, true)
  panel.pushAsk({ type: 'history', turns: [{ question: 'q', answer: 'a' }], pick: { models: [], efforts: [] } })
  assert.equal(cont.hidden, false, 'stored turns: their session')
  panel.pushAsk({ type: 'history', turns: [{ question: 'q', answer: 'a' }], pick: { models: [], efforts: [] }, continuedIn: 't1' })
  assert.equal(cont.hidden, true, 'continued elsewhere')
  ask.destroy()
  // Never for a copy that may not continue (a write guest), whatever the pushes.
  const gp = fakePanel()
  const g = kit.mountAsk(root, { doc, panel: gp, canContinue: false })
  await flush()
  const gc = button(g.el, 'Continue in a tab')
  assert.equal(gc.hidden, true)
  // The same pushes that showed it above: an answer, then stored turns. It stays hidden.
  gp.pushAsk({ type: 'state', phase: 'thinking' })
  gp.pushAsk({ type: 'answer', text: 'an answer' })
  assert.equal(gc.hidden, true, 'a session, but this copy may not continue')
  gp.pushAsk({ type: 'history', turns: [{ question: 'q', answer: 'a' }], pick: { models: [], efforts: [] } })
  assert.equal(gc.hidden, true)
  g.destroy()
})

test('Ask looks like the mock-up: the transcript fills the tab, the input at the foot, the line says what Claude gets', async () => {
  const doc = new FakeDocument()
  const panel = fakePanel()
  const root = doc.createElement('div')
  doc.body.appendChild(root)
  // An older page still passing `about` gets no "About:" line: the window says what it is about.
  const ask = kit.mountAsk(root, { doc, panel, word: 'mail', about: 'About: the mail', canContinue: true, notesInAsk: true })
  await flush()
  assert.doesNotMatch(ask.el.textContent, /About:/)
  const [body, foot] = ask.el.childNodes
  assert.equal(body.getAttribute('class'), 'cc-kit-ask-body')
  assert.equal(foot.getAttribute('class'), 'cc-kit-ask-foot')
  const empty = byClass(body, 'cc-kit-ask-empty')
  assert.equal(empty.textContent, 'Ask about this mail. Claude reads the whole mail; nothing is sent anywhere.Select text in it and pick Ask about this to ask about a part.')
  assert.equal(empty.hidden, false)
  // The foot, top to bottom: quote chip (none yet), the context line, the box, then one row ending with Ask.
  const context = byClass(foot, 'cc-kit-ask-context-text')
  const endChat = button(byClass(foot, 'cc-kit-ask-context'), 'End chat')
  assert.equal(endChat.hidden, true, 'End chat sits on the line above the box, hidden until a chat runs')
  const chip = byClass(foot, 'cc-kit-ask-quote')
  const [input] = byTag(foot, 'textarea')
  assert.deepEqual([...foot.childNodes].map((n) => n.getAttribute('class')), ['cc-kit-ask-quote', 'cc-kit-ask-context', 'cc-kit-input', 'cc-kit-ask-row'])
  assert.equal(chip.hidden, true)
  assert.equal(context.textContent, 'Claude gets: the whole mail')
  assert.equal(input.getAttribute('placeholder'), 'Ask about it…')
  const row = byClass(foot, 'cc-kit-ask-row')
  const shown = (n) => !n.hidden
  assert.deepEqual(byTag(row, 'button').filter(shown).map((b) => b.textContent), ['Ask'], 'no End chat, no Continue before a chat')
  assert.equal(byTag(row, 'select').length, 2, 'model and effort, kept')
  // A quote: the chip, the line, the placeholder; its ✕ asks about the whole mail again.
  ask.setQuote('the quick reply')
  assert.equal(chip.hidden, false)
  assert.match(chip.textContent, /^“the quick reply”✕$/)
  assert.equal(button(chip, '✕').getAttribute('aria-label'), 'Ask about the whole mail instead')
  assert.equal(context.textContent, 'Claude gets: the whole mail with this part marked')
  assert.equal(input.getAttribute('placeholder'), 'Ask about the marked part…')
  ask.setNoteCount(2)
  assert.equal(context.textContent, 'Claude gets: the whole mail with this part marked and your notes')
  button(chip, '✕').click()
  assert.equal(chip.hidden, true)
  assert.equal(context.textContent, 'Claude gets: the whole mail and your notes')
  ask.setNoteCount(0)
  assert.equal(context.textContent, 'Claude gets: the whole mail')
  // A turn: the person's message (quote above the question), then Claude's with the model picked; End chat while the
  // chat runs, Continue in a tab once it has a session.
  const [modelSelect] = byTag(row, 'select')
  modelSelect.value = 'sonnet'
  ask.setQuote('the quick reply')
  input.value = 'what is meant?'
  button(row, 'Ask').click()
  panel.pushAsk({ type: 'state', phase: 'thinking' })
  panel.pushAsk({ type: 'answer', text: 'A thank-you.' })
  await flush()
  assert.equal(empty.hidden, true)
  const me = byClass(body, 'cc-kit-msg-me')
  assert.deepEqual([...me.childNodes].map((n) => n.textContent), ['the quick reply', 'what is meant?'])
  const ai = byClass(body, 'cc-kit-msg-ai')
  assert.equal(byClass(ai, 'cc-kit-msg-lbl').textContent, 'Claude · sonnet')
  assert.match(ai.textContent, /A thank-you\./)
  // The row stays the mock-up's one line while a chat runs: End chat is on the line above, not in it.
  assert.deepEqual(byTag(row, 'button').filter(shown).map((b) => b.textContent), ['Continue in a tab', 'Ask'])
  assert.equal(endChat.hidden, false)
  panel.pushAsk({ type: 'end', message: 'The chat was closed.' })
  assert.deepEqual(byTag(row, 'button').filter(shown).map((b) => b.textContent), ['Continue in a tab', 'Ask'])
  assert.equal(endChat.hidden, true, 'End chat only while it runs')
  ask.destroy()
  // Without notesInAsk the line never claims the notes (the app's Ask sends only what the page's onAsk gives).
  const plain = kit.mountAsk(root, { doc, panel: fakePanel(), word: 'issue' })
  plain.setNoteCount(3)
  assert.equal(byClass(plain.el, 'cc-kit-ask-context-text').textContent, 'Claude gets: the whole issue')
  plain.destroy()
  // A word that is not one is not shown: the default.
  const odd = kit.mountAsk(root, { doc, panel: fakePanel(), word: '<b>x</b>' })
  assert.equal(byClass(odd.el, 'cc-kit-ask-context-text').textContent, 'Claude gets: the whole document')
  odd.destroy()
})

test("mountAsk shows a state push's notice beside the phase, as text (D15)", async () => {
  const doc = new FakeDocument()
  const panel = fakePanel()
  const root = doc.createElement('div')
  doc.body.appendChild(root)
  const ask = kit.mountAsk(root, { doc, panel, canContinue: true })
  await flush()
  panel.pushAsk({ type: 'state', phase: 'thinking', notice: `Open a Claude tab here once ${EVIL}` })
  await flush()
  assert.match(ask.el.textContent, /Thinking… · Open a Claude tab here once/)
  assert.equal(byTag(ask.el, 'img').length + byTag(ask.el, 'script').length, 0, 'the notice is text, never markup')
  panel.pushAsk({ type: 'state', phase: 'ready' })
  await flush()
  assert.doesNotMatch(ask.el.textContent, /Open a Claude tab/)
  ask.destroy()
})


// ---- The mail window's drawer and selection menu ----

/** A rendered mail with the drawer (Ask, Notes), the notes, Ask and the selection menu wired as a plugin page does. */
async function mountMail({ access = 'owner', panel = fakePanel(), doc = new FakeDocument() } = {}) {
  const root = doc.createElement('div')
  doc.body.appendChild(root)
  const rendered = kit.renderDocument(root, { html: '' }, { doc, panel, parse: () => parsed(doc, el(doc, 'p', {}, 'Thanks for the ', el(doc, 'em', {}, 'quick'), ' reply. Thanks again.')) })
  const canWrite = access !== 'read'
  const askPane = doc.createElement('div')
  const notesPane = doc.createElement('div')
  const ask = canWrite ? kit.mountAsk(askPane, { doc, panel, canContinue: access === 'owner' }) : { el: null }
  const notes = kit.mountNotes(notesPane, { doc, panel, canWrite, rendered, access })
  const list = []
  if (ask.el) list.push({ id: 'ask', label: 'Ask', panel: askPane })
  list.push({ id: 'notes', label: 'Notes', panel: notesPane })
  const drawer = kit.mountSideTabs(root, { doc, panel, drawer: true, tabs: list })
  const menu = kit.mountSelectionMenu(rendered, { doc, panel, canWrite, ask, notes, drawer })
  await flush()
  return { doc, panel, root, rendered, ask, notes, drawer, menu }
}

/** Selects text [start, end) of the rendered mail (one text node per call site keeps it simple) and tells the menu. */
function select(m, start, end) {
  const nodes = []
  const walk = (n) => (n.nodeType === 3 ? nodes.push(n) : n.childNodes.forEach(walk))
  walk(m.rendered.root)
  const point = (at) => {
    let count = 0
    for (const t of nodes) {
      if (at <= count + t.nodeValue.length) return [t, at - count]
      count += t.nodeValue.length
    }
    throw new Error('outside the text')
  }
  const [sn, so] = point(start)
  const [en, eo] = point(end)
  m.doc.selection = {
    rangeCount: 1,
    isCollapsed: false,
    cleared: 0,
    getRangeAt: () => ({ startContainer: sn, startOffset: so, endContainer: en, endOffset: eo }),
    removeAllRanges() {
      this.cleared++
    },
  }
  m.doc.dispatch('selectionchange')
}

const items = (m) => byTag(m.menu.el, 'button').map((b) => labelOf(b))
const callsOf = (panel, name) => panel.calls.filter((c) => c[0] === name)
// 'Thanks for the quick reply. Thanks again.': 0-6 is the first "Thanks", 28-34 the second.
const FIRST = [0, 6]
const SECOND = [28, 34]

test('drawer: closed at mount, the tabs of today without drawer mode', async () => {
  const m = await mountMail()
  assert.equal(m.drawer.isOpen(), false)
  assert.equal(m.drawer.el.hidden, true)
  assert.ok(m.drawer.el.getAttribute('class').includes('cc-kit-drawer'))
  // Without drawer mode nothing changes: shown, no ✕, always "open".
  const doc = new FakeDocument()
  const plain = kit.mountSideTabs(doc.body, { doc, panel: fakePanel(), tabs: [{ id: 'ask', label: 'Ask', panel: doc.createElement('div') }] })
  assert.equal(plain.el.hidden, false)
  assert.equal(plain.isOpen(), true)
  assert.equal(button(plain.el, '✕'), undefined)
})

test('drawer: open() from the page opens it on the tab named, else on the current one; toggle closes it again', async () => {
  const changes = []
  const doc = new FakeDocument()
  const panel = fakePanel()
  const tabs = [
    { id: 'ask', label: 'Ask', panel: doc.createElement('div') },
    { id: 'notes', label: 'Notes', panel: doc.createElement('div') },
  ]
  const d = kit.mountSideTabs(doc.body, { doc, panel, drawer: true, tabs, selected: 'notes', onOpenChange: (open, byUser) => changes.push([open, byUser]) })
  d.open()
  assert.equal(d.isOpen(), true)
  assert.equal(d.el.hidden, false)
  assert.equal(d.selected(), 'notes', 'the remembered tab')
  d.toggle()
  assert.equal(d.isOpen(), false)
  d.open('ask')
  assert.equal(d.selected(), 'ask')
  d.open('nope')
  assert.equal(d.selected(), 'notes', 'an unknown tab: the one the person last chose (here the page\'s pick)')
  assert.deepEqual(changes, [[true, false], [false, false], [true, false]])
  // Opening from code posts nothing (the remembered tab is the person's click only).
  assert.equal(callsOf(panel, 'post').length, 0)
})

test("drawer: the host's drawer message reaches connect()'s drawer handler, its tab checked", () => {
  const panel = fakePanel()
  const got = []
  kit.connect({ drawer: (d) => got.push(d) }, { panel })
  panel.pushMessage({ type: 'cc-kit.drawer', toggle: true })
  panel.pushMessage({ type: 'cc-kit.drawer', tab: 'notes' })
  panel.pushMessage({ type: 'cc-kit.drawer', tab: 'Bad Tab!' })
  assert.deepEqual(got, [{ toggle: true }, { toggle: false, tab: 'notes' }, { toggle: false }])
})

test('drawer: opens on Ask about this, on Ask with the quote; Note leaves it shut', async () => {
  const m = await mountMail()
  select(m, ...SECOND)
  assert.deepEqual(items(m), ['Ask about this', 'Note', 'Discuss'])
  button(m.menu.el, 'Note').click()
  assert.equal(m.drawer.isOpen(), false, 'Note shows its box at the selection only')
  button(m.doc.body, 'Cancel').click()
  select(m, ...SECOND)
  button(m.menu.el, 'Ask about this').click()
  assert.equal(m.drawer.isOpen(), true)
  assert.equal(m.drawer.selected(), 'ask')
  assert.ok(m.ask.el.textContent.includes('“Thanks”'), 'the quote chip above the input')
})

test('drawer: while it is open the root has cc-kit-drawer-pushed (the column reflows beside it); closing or destroy takes it off', async () => {
  const m = await mountMail()
  const pushed = () => (m.doc.documentElement.getAttribute('class') || '').split(' ').includes('cc-kit-drawer-pushed')
  assert.equal(pushed(), false)
  m.drawer.open('notes')
  assert.equal(pushed(), true)
  m.drawer.close()
  assert.equal(pushed(), false)
  m.drawer.open()
  m.drawer.destroy()
  assert.equal(pushed(), false)
})

test('drawer: going away open reports closed (destroy, the page unloading); closed, it reports nothing', () => {
  const doc = new FakeDocument()
  doc.defaultView.addEventListener = (type, fn) => {
    doc.viewListeners = doc.viewListeners || {}
    ;(doc.viewListeners[type] = doc.viewListeners[type] || new Set()).add(fn)
  }
  doc.defaultView.removeEventListener = (type, fn) => doc.viewListeners && doc.viewListeners[type] && doc.viewListeners[type].delete(fn)
  const fire = (type) => [...((doc.viewListeners || {})[type] || [])].forEach((fn) => fn({ type }))
  const mount = (log) => {
    const panel = doc.createElement('div')
    return kit.mountSideTabs(doc.body, { doc, drawer: true, tabs: [{ id: 'notes', label: 'Notes', panel }], onOpenChange: (open, byUser) => log.push([open, byUser]) })
  }
  const log = []
  const d = mount(log)
  d.open()
  d.destroy()
  assert.deepEqual(log, [[true, false], [false, false]])
  d.destroy()
  assert.equal(log.length, 2, 'once')
  const log2 = []
  const d2 = mount(log2)
  d2.destroy()
  assert.deepEqual(log2, [], 'closed: nothing to report')
  const log3 = []
  const d3 = mount(log3)
  d3.open()
  fire('pagehide')
  assert.deepEqual(log3, [[true, false], [false, false]])
  assert.equal(d3.isOpen(), false)
  d3.destroy()
  assert.equal(log3.length, 2)
})

test('drawer: its ✕ closes it', async () => {
  const m = await mountMail()
  m.drawer.open()
  button(m.drawer.el, '✕').click()
  assert.equal(m.drawer.isOpen(), false)
  assert.equal(m.drawer.el.hidden, true)
})

test('Ask about this sends { question, quote }; the quote ✕ sends a plain question', async () => {
  const m = await mountMail()
  select(m, ...FIRST)
  button(m.menu.el, 'Ask about this').click()
  const [input] = byTag(m.ask.el, 'textarea')
  input.value = 'what is meant?'
  button(m.ask.el, 'Ask').click()
  assert.deepEqual(callsOf(m.panel, 'ask.start').at(-1), ['ask.start', { question: 'what is meant?', quote: 'Thanks' }])
  m.panel.pushAsk({ type: 'answer', text: 'ok' })
  m.panel.pushAsk({ type: 'end' })
  select(m, ...FIRST)
  button(m.menu.el, 'Ask about this').click()
  button(m.ask.el, '✕').click()
  input.value = 'and the whole mail?'
  button(m.ask.el, 'Ask').click()
  assert.deepEqual(callsOf(m.panel, 'ask.start').at(-1), ['ask.start', { question: 'and the whole mail?' }])
})

test("a long selection's Ask quote is cut to the app's longest, so the question is not refused", async () => {
  const doc = new FakeDocument()
  const panel = fakePanel()
  const ask = kit.mountAsk(doc.body, { doc, panel, canContinue: true })
  await flush()
  ask.setQuote('x'.repeat(12000))
  byTag(ask.el, 'textarea')[0].value = 'q'
  button(ask.el, 'Ask').click()
  const quote = callsOf(panel, 'ask.start')[0][1].quote
  assert.equal(quote.length, kit.ASK_QUOTE_MAX)
  assert.ok(quote.endsWith('…'))
})

test("Note: notes.add gets the selection's quote and anchor; the noted text is highlighted after the push", async () => {
  const m = await mountMail()
  select(m, ...SECOND)
  button(m.menu.el, 'Note').click()
  const box = byTag(m.doc.body, 'div').find((d) => d.getAttribute('class') === 'cc-kit-notebox')
  assert.ok(box, 'the box under the selection')
  assert.equal(box.style.top, '128px', 'under the selection (its bottom plus the gap)')
  byTag(box, 'textarea')[0].value = 'which one?'
  button(box, 'Add note').click()
  await flush()
  const [, added] = callsOf(m.panel, 'notes.add')[0]
  assert.equal(added.quote, 'Thanks')
  assert.equal(added.text, 'which one?')
  assert.deepEqual(added.anchor, kit.makeAnchor(m.rendered.text(), ...SECOND).anchor)
  assert.equal(box.parentNode, null, 'the box closes once the app has the note')
  assert.equal(m.doc.selection.cleared, 1)
  // Nothing is highlighted until main pushes the note; then exactly the second "Thanks" is.
  assert.deepEqual(m.doc.highlighted(), [])
  m.panel.pushNotes({ global: '', notes: [{ id: 'n1', ...added, rev: 1, author: { access: 'owner' } }], rev: 1 })
  assert.deepEqual(m.doc.highlighted(), ['Thanks'])
  const [range] = m.doc.defaultView.CSS.highlights.get('cc-kit-note')
  assert.equal(range.startOffset, 8, 'the second one: offset 8 of the text node " reply. Thanks again."')
})

test('the note box: nothing typed adds nothing (Add note disabled, Enter ignored); Cancel and a press outside close it', async () => {
  const m = await mountMail()
  const boxOf = () => byTag(m.doc.body, 'div').find((d) => d.getAttribute('class') === 'cc-kit-notebox')
  select(m, ...FIRST)
  button(m.menu.el, 'Note').click()
  button(boxOf(), 'Cancel').click()
  assert.equal(boxOf(), undefined)
  select(m, ...FIRST)
  button(m.menu.el, 'Note').click()
  m.doc.dispatch('mousedown', { target: m.rendered.root })
  assert.equal(boxOf(), undefined, 'a press outside cancels')
  select(m, ...FIRST)
  button(m.menu.el, 'Note').click()
  const inside = byTag(boxOf(), 'textarea')[0]
  m.doc.dispatch('mousedown', { target: inside })
  assert.ok(boxOf(), 'a press inside keeps it')
  const add = button(boxOf(), 'Add note')
  assert.equal(add.disabled, true, 'disabled while the field is empty')
  inside.dispatch('keydown', { key: 'Enter' })
  inside.value = '   '
  inside.dispatch('input', {})
  assert.equal(add.disabled, true, 'blanks are empty')
  inside.dispatch('keydown', { key: 'Enter' })
  add.click()
  await flush()
  assert.equal(callsOf(m.panel, 'notes.add').length, 0, 'no note that says nothing')
  assert.ok(boxOf(), 'the box stays for the text')
  inside.value = 'this one'
  inside.dispatch('input', {})
  assert.equal(add.disabled, false)
  inside.dispatch('keydown', { key: 'Enter' })
  await flush()
  assert.equal(callsOf(m.panel, 'notes.add').length, 1)
  assert.equal(callsOf(m.panel, 'notes.add')[0][1].text, 'this one')
})

test('the note box keeps the text and shows the refusal when the app refuses the note', async () => {
  const panel = fakePanel()
  panel.notes.add = () => Promise.reject(new Error('Notes: at most 200 notes'))
  const m = await mountMail({ panel })
  select(m, ...FIRST)
  button(m.menu.el, 'Note').click()
  const box = byTag(m.doc.body, 'div').find((d) => d.getAttribute('class') === 'cc-kit-notebox')
  byTag(box, 'textarea')[0].value = 'kept'
  button(box, 'Add note').click()
  await flush()
  assert.ok(box.parentNode, 'still open')
  assert.equal(byTag(box, 'textarea')[0].value, 'kept')
  assert.ok(box.textContent.includes('at most 200 notes'))
})

test("Discuss: with no note on the selection, notes.add with no text comes before discuss({ preselect: 'new' }); with one, no second note", async () => {
  const m = await mountMail()
  select(m, ...SECOND)
  button(m.menu.el, 'Discuss').click()
  await flush()
  await flush()
  const order = m.panel.calls.map((c) => c[0]).filter((n) => n === 'notes.add' || n === 'overlay.discuss')
  assert.deepEqual(order, ['notes.add', 'overlay.discuss'])
  assert.equal(callsOf(m.panel, 'notes.add')[0][1].text, '')
  assert.deepEqual(callsOf(m.panel, 'overlay.discuss')[0], ['overlay.discuss', { preselect: 'new' }])
  // The note is in (main pushed it): Discuss on the same text adds no second one.
  const note = { id: 'n1', ...callsOf(m.panel, 'notes.add')[0][1], rev: 1, author: { access: 'owner' } }
  m.panel.pushNotes({ global: '', notes: [note], rev: 1 })
  select(m, ...SECOND)
  button(m.menu.el, 'Discuss').click()
  await flush()
  await flush()
  assert.equal(callsOf(m.panel, 'notes.add').length, 1)
  assert.equal(callsOf(m.panel, 'overlay.discuss').length, 2)
  // The same words elsewhere are another place: that one is noted first.
  select(m, ...FIRST)
  button(m.menu.el, 'Discuss').click()
  await flush()
  await flush()
  assert.equal(callsOf(m.panel, 'notes.add').length, 2)
})

test('Discuss: a refused note shows its error at the menu and opens nothing', async () => {
  const panel = fakePanel()
  panel.notes.add = () => Promise.reject(new Error('Notes: at most 200 notes'))
  const m = await mountMail({ panel })
  select(m, ...FIRST)
  button(m.menu.el, 'Discuss').click()
  await flush()
  await flush()
  assert.equal(callsOf(panel, 'overlay.discuss').length, 0)
  assert.equal(m.menu.el.hidden, false)
  assert.ok(m.menu.el.textContent.includes('at most 200 notes'))
})

test('a read view shows no menu items it cannot use; an older app shows only what it has', async () => {
  const reader = await mountMail({ access: 'read', panel: fakePanel({ ask: false }) })
  select(reader, ...FIRST)
  assert.deepEqual(items(reader), [])
  assert.equal(reader.menu.el.hidden, true, 'no menu at all')
  // A write view whose app has notes and Ask but no page Discuss.
  const older = await mountMail({ panel: fakePanel({ discuss: false }) })
  select(older, ...FIRST)
  assert.deepEqual(items(older), ['Ask about this', 'Note'])
  // An app with none of them: nothing.
  const bare = await mountMail({ panel: fakePanel({ notes: false, ask: false, discuss: false }) })
  select(bare, ...FIRST)
  assert.deepEqual(items(bare), [])
})

test("tab labels change after mount, and the notes' count is told on every change", async () => {
  const counts = []
  const doc = new FakeDocument()
  const panel = fakePanel()
  const notes = kit.mountNotes(doc.body, { doc, panel, canWrite: true, onCount: (n) => counts.push(n) })
  await flush()
  const d = kit.mountSideTabs(doc.body, { doc, panel, drawer: true, tabs: [{ id: 'notes', label: 'Notes', panel: notes.el }] })
  panel.pushNotes({ global: '', notes: [evilNote], rev: 2 })
  panel.pushNotes({ global: 'g', notes: [evilNote], rev: 3 })
  assert.deepEqual(counts, [0, 1], 'once per change of the count')
  d.setLabel('notes', `Notes ${counts.at(-1)}`)
  assert.ok(button(d.el, 'Notes 1'))
})

test('a click on a note flashes its text; destroy takes the document\'s highlights out; no highlight support lists only', async () => {
  const m = await mountMail()
  const { quote, anchor } = kit.makeAnchor(m.rendered.text(), ...FIRST)
  m.panel.pushNotes({ global: '', notes: [{ id: 'n1', quote, anchor, text: 't', rev: 1, author: { access: 'owner' } }], rev: 1 })
  assert.equal(kit.focusNote(m.rendered, 'n1'), true)
  assert.deepEqual(m.doc.highlighted('cc-kit-note-flash'), ['Thanks'])
  assert.equal(kit.focusNote(m.rendered, 'gone'), false)
  // A second document on the page keeps its own highlights when the first goes.
  const other = kit.renderDocument(m.root, { text: 'Thanks too' }, { doc: m.doc, panel: m.panel })
  kit.markNotes(other, [{ id: 'o1', quote: 'too', anchor: kit.makeAnchor('Thanks too', 7, 10).anchor }])
  assert.deepEqual(m.doc.highlighted().sort(), ['Thanks', 'too'])
  m.rendered.destroy()
  assert.deepEqual(m.doc.highlighted(), ['too'])
  assert.deepEqual(m.doc.highlighted('cc-kit-note-flash'), [], 'its flash went with it')
  // A browser with no CSS custom highlights: the notes are located, listed, nothing drawn, nothing thrown.
  const plain = await mountMail({ doc: new FakeDocument({ highlights: false }) })
  plain.panel.pushNotes({ global: '', notes: [{ id: 'n1', quote, anchor, text: 't', rev: 1, author: { access: 'owner' } }], rev: 1 })
  assert.ok(plain.notes.el.textContent.includes('Thanks'))
  assert.equal(kit.focusNote(plain.rendered, 'n1'), true, 'it still scrolls to the text')
})


test('Notes as the mock-up: cards (quote, text, who), the empty state, a ⋯ menu with Edit and Remove, a card click shows the text', async () => {
  const m = await mountMail()
  const empty = [...all(m.notes.el)].find((e) => e.getAttribute && e.getAttribute('class') === 'cc-kit-notes-empty')
  assert.equal(empty.textContent, 'Notes go to Claude with Discuss. To note a part, select it in the document and pick Note.')
  assert.equal(empty.hidden, false)
  assert.equal(byTag(m.notes.el, 'h3').length, 0, 'no heading: the tab says Notes')
  const { quote, anchor } = kit.makeAnchor(m.rendered.text(), ...FIRST)
  m.panel.pushNotes({
    global: '',
    notes: [
      { id: 'n1', quote, anchor, text: 'mine', rev: 1, author: { access: 'owner' } },
      { id: 'n2', quote: '', anchor: null, text: 'on the whole mail', rev: 1, author: { access: 'write', person: 'Ann' } },
    ],
    rev: 1,
  })
  assert.equal(empty.hidden, true)
  const cards = [...all(m.notes.el)].filter((e) => e.getAttribute && /(^| )cc-kit-note( |$)/.test(e.getAttribute('class') || ''))
  assert.equal(cards.length, 2)
  assert.deepEqual(cards.map((c) => labelOf(c)), ['ThanksmineYou⋯', 'on the whole mailAnn (guest)⋯'], 'no numbers; who wrote it')
  // The ⋯ menu: closed until asked, Edit and Remove inside; a press outside closes it.
  assert.equal(button(cards[0], 'Edit'), undefined)
  button(cards[0], '⋯').click()
  assert.ok(button(m.notes.el, 'Edit') && button(m.notes.el, 'Remove'))
  m.doc.dispatch('mousedown', { target: m.doc.body })
  assert.equal(button(m.notes.el, 'Edit'), undefined)
  // A click on the card (not on its controls) scrolls to the text and flashes it; a note with no quote has no place.
  const card = [...all(m.notes.el)].find((e) => e.getAttribute && e.getAttribute('data-note') === 'n1')
  byTag(card, 'div').find((d) => d.getAttribute('class') === 'cc-kit-note-text').dispatch('click')
  assert.deepEqual(m.doc.highlighted('cc-kit-note-flash'), ['Thanks'])
})

test('connect passes a person only with write access and a name of guest length', () => {
  const panel = fakePanel()
  const got = []
  kit.connect({ init: (i) => got.push(i.person) }, { panel })
  panel.pushMessage({ type: 'cc-kit.init', access: 'read', tab: '', person: 'Ann' })
  panel.pushMessage({ type: 'cc-kit.init', access: 'owner', tab: '', person: 'Ann' })
  panel.pushMessage({ type: 'cc-kit.init', access: 'write', tab: '', person: 'x'.repeat(61) })
  panel.pushMessage({ type: 'cc-kit.init', access: 'write', tab: '', person: 7 })
  panel.pushMessage({ type: 'cc-kit.init', access: 'write', tab: '' })
  assert.deepEqual(got, ['', '', '', '', ''])
})

test('a write guest sees "You" on its own notes when the page passes init.person to mountNotes', async () => {
  const doc = new FakeDocument()
  const panel = fakePanel({ state: { global: '', notes: [
    { id: 'n1', quote: '', anchor: null, text: 'mine', rev: 1, author: { access: 'write', person: 'Ann' } },
    { id: 'n2', quote: '', anchor: null, text: 'theirs', rev: 1, author: { access: 'owner' } },
  ], rev: 1 } })
  const root = doc.createElement('div')
  const notes = kit.mountNotes(root, { doc, panel, canWrite: true, access: 'write', person: 'Ann' })
  await flush()
  assert.match(notes.el.textContent, /mineYou/)
  assert.match(notes.el.textContent, /theirsThe owner/)
  notes.destroy()
})

test('a card says when its note was added ("You · just now"), redrawn on a tick; the Notes tab label', async () => {
  const doc = new FakeDocument()
  let tickFn = null
  let cleared = 0
  doc.defaultView.setInterval = (fn) => {
    tickFn = fn
    return 7
  }
  doc.defaultView.clearInterval = (id) => {
    if (id === 7) cleared++
  }
  let clock = new Date(2026, 10, 30, 12, 0, 0).getTime()
  const panel = fakePanel({ state: { global: '', notes: [
    { id: 'n1', quote: '', anchor: null, text: 'mine', rev: 1, author: { access: 'owner' }, at: clock - 5000 },
    { id: 'n2', quote: '', anchor: null, text: 'old app', rev: 1, author: { access: 'owner' } },
  ], rev: 1 } })
  const root = doc.createElement('div')
  const notes = kit.mountNotes(root, { doc, panel, canWrite: true, access: 'owner', now: () => clock })
  await flush()
  const bylines = () => byTag(notes.el, 'small').map((s) => s.textContent)
  assert.deepEqual(bylines(), ['You · just now', 'You'], 'no time for a note an older app stored')
  clock += 5 * 60000
  tickFn()
  assert.deepEqual(bylines(), ['You · 5 min ago', 'You'])
  notes.destroy()
  assert.equal(cleared, 1, 'the tick goes with it')
  assert.equal(kit.notesLabel(0), 'Notes')
  assert.equal(kit.notesLabel(1), 'Notes 1')
  assert.equal(kit.notesLabel(12), 'Notes 12')
})

test('noteTime: just now, minutes, hours today, yesterday, a date; nothing for no time', () => {
  const now = new Date(2026, 10, 30, 12, 0, 0).getTime()
  const at = (...a) => new Date(...a).getTime()
  assert.equal(kit.noteTime(now - 59000, now), 'just now')
  assert.equal(kit.noteTime(now + 30000, now), 'just now', 'a clock a little behind main')
  assert.equal(kit.noteTime(now - 60000, now), '1 min ago')
  assert.equal(kit.noteTime(now - 59 * 60000, now), '59 min ago')
  assert.equal(kit.noteTime(at(2026, 10, 30, 9, 30), now), '2 h ago')
  assert.equal(kit.noteTime(at(2026, 10, 30, 0, 5), now), '11 h ago')
  assert.equal(kit.noteTime(at(2026, 10, 29, 23, 0), now), 'yesterday')
  assert.equal(kit.noteTime(at(2026, 10, 28, 15, 0), now), 'Nov 28')
  assert.equal(kit.noteTime(at(2025, 11, 31, 15, 0), now), 'Dec 31, 2025')
  for (const bad of [undefined, null, 'x', NaN, 0, -1]) assert.equal(kit.noteTime(bad, now), '')
})

test('the byline: You for your own notes, else the owner, the guest by name, the plugin', () => {
  const owner = { access: 'owner' }
  const ann = { access: 'write', person: 'Ann' }
  assert.equal(kit.noteByline(owner, { access: 'owner' }), 'You')
  assert.equal(kit.noteByline(ann, { access: 'owner' }), 'Ann (guest)')
  assert.equal(kit.noteByline(owner, { access: 'write', person: 'Ann' }), 'The owner')
  assert.equal(kit.noteByline(ann, { access: 'write', person: 'Ann' }), 'You')
  assert.equal(kit.noteByline(ann, { access: 'write', person: 'Bob' }), 'Ann (guest)')
  assert.equal(kit.noteByline({ access: 'write' }, { access: 'owner' }), 'A guest')
  assert.equal(kit.noteByline({ plugin: true }, { access: 'owner' }), 'Added by the plugin')
})

test('the field at the foot of Notes adds a note on the whole document; a refusal keeps the text; a read view has no field', async () => {
  const doc = new FakeDocument()
  const panel = fakePanel()
  const root = doc.createElement('div')
  doc.body.appendChild(root)
  const notes = kit.mountNotes(root, { doc, panel, canWrite: true, word: 'issue', access: 'owner' })
  await flush()
  const [field] = byTag(notes.el, 'textarea')
  assert.equal(field.getAttribute('placeholder'), 'A note on the whole issue…')
  assert.match(notes.el.textContent, /select it in the issue and pick Note\./)
  field.value = 'check the date'
  button(notes.el, 'Add note').click()
  await flush()
  assert.deepEqual(panel.calls.filter((c) => c[0] === 'notes.add').at(-1), ['notes.add', { quote: '', anchor: null, text: 'check the date' }])
  assert.equal(field.value, '', 'cleared once the app has it')
  field.value = 'by Enter'
  field.dispatch('keydown', { key: 'Enter' })
  await flush()
  assert.equal(panel.calls.filter((c) => c[0] === 'notes.add').at(-1)[1].text, 'by Enter')
  panel.notes.add = () => Promise.reject(new Error('Notes: at most 200 notes'))
  field.value = 'kept'
  button(notes.el, 'Add note').click()
  await flush()
  assert.equal(field.value, 'kept')
  assert.match(notes.el.textContent, /at most 200 notes/)
  notes.destroy()
  const read = kit.mountNotes(root, { doc, panel: fakePanel(), canWrite: false })
  await flush()
  assert.equal(byTag(read.el, 'textarea').length + byTag(read.el, 'button').length, 0)
  read.destroy()
})

test('the note box and the selection menu as the mock-up: amber quote, hint, Add note, a toast; icons that are not the names', async () => {
  const m = await mountMail()
  select(m, ...SECOND)
  const named = byTag(m.menu.el, 'button')
  assert.deepEqual(named.map((b) => b.textContent), ['✦Ask about this', '✎Note', '→Discuss'])
  for (const b of named) assert.equal(byTag(b, 'span')[0].getAttribute('aria-hidden'), 'true', 'the icon is not read out')
  button(m.menu.el, 'Note').click()
  const box = byTag(m.doc.body, 'div').find((d) => d.getAttribute('class') === 'cc-kit-notebox')
  assert.equal(byTag(box, 'div').find((d) => d.getAttribute('class') === 'cc-kit-note-q').textContent, '“Thanks”')
  assert.equal(byTag(box, 'textarea')[0].getAttribute('placeholder'), 'Your note on this part… (Enter to add)')
  assert.match(box.textContent, /Goes to Claude with Discuss/)
  const field = byTag(box, 'textarea')[0]
  field.value = 'why twice?'
  field.dispatch('input', {})
  button(box, 'Add note').click()
  await flush()
  const shown = byTag(m.doc.body, 'div').find((d) => d.getAttribute('class') === 'cc-kit-toast')
  assert.equal(shown.textContent, 'Note added · it goes to Claude with Discuss')
  assert.equal(shown.getAttribute('role'), 'status')
})

test('drawer: the Ask button reopens it on the tab the person last chose, not on the one Ask about this selected', async () => {
  const m = await mountMail()
  m.drawer.open()
  button(m.drawer.el, 'Notes').click()
  m.drawer.close()
  select(m, ...FIRST)
  button(m.menu.el, 'Ask about this').click()
  assert.equal(m.drawer.selected(), 'ask')
  m.drawer.toggle()
  assert.equal(m.drawer.isOpen(), false)
  m.drawer.toggle()
  assert.equal(m.drawer.isOpen(), true)
  assert.equal(m.drawer.selected(), 'notes', 'the person chose Notes')
})

test('"already noted" without a rendered document compares the start and the end', async () => {
  const doc = new FakeDocument()
  const panel = fakePanel()
  const notes = kit.mountNotes(doc.body, { doc, panel, canWrite: true })
  await flush()
  const anchor = { prefix: '', suffix: '', occurrence: 0, length: 6, at: 0 }
  panel.pushNotes({ global: '', notes: [{ id: 'n1', quote: 'Thanks', anchor, text: '', rev: 1, author: { access: 'owner' } }], rev: 1 })
  assert.equal(notes.hasNoteAt({ start: 0, end: 6, quote: 'Thanks' }), true)
  // The same start and quote, a longer selection (its quote kept short): another note.
  assert.equal(notes.hasNoteAt({ start: 0, end: 9, quote: 'Thanks' }), false)
})
