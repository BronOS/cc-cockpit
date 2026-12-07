'use strict'
// The page's layout (overlay/reply.js): the plan is pure; the build runs with the vendored kit's own
// renderMarkdown on a small fake DOM that refuses every markup write, so no reply text can reach innerHTML.
// Then the whole page (overlay/annotate.js) on the kit's fake DOM: what a redraw keeps, the drawer, the selection's
// Discuss.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { plan, build, AFTER_TOOL } = require('../overlay/reply.js')

class FakeNode {
  constructor(doc, nodeType, name) {
    this.ownerDocument = doc
    this.nodeType = nodeType
    this.nodeName = name
    this.childNodes = []
    this.attrs = {}
  }
  appendChild(c) {
    if (c.nodeType === 11) {
      for (const k of c.childNodes.splice(0)) this.appendChild(k)
      return c
    }
    c.parentNode = this
    this.childNodes.push(c)
    return c
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v)
  }
  getAttribute(k) {
    return k in this.attrs ? this.attrs[k] : null
  }
  set className(v) {
    this.attrs.class = v
  }
  set innerHTML(_) {
    throw new Error('markup write')
  }
  set outerHTML(_) {
    throw new Error('markup write')
  }
  insertAdjacentHTML() {
    throw new Error('markup write')
  }
  get textContent() {
    return this.nodeType === 3 ? this.nodeValue : this.childNodes.map((c) => c.textContent).join('')
  }
}
const fakeDoc = () => {
  const doc = {
    createElement: (tag) => new FakeNode(doc, 1, tag.toUpperCase()),
    createTextNode: (text) => Object.assign(new FakeNode(doc, 3, '#text'), { nodeValue: String(text) }),
    createDocumentFragment: () => new FakeNode(doc, 11, '#document-fragment'),
    write() {
      throw new Error('markup write')
    },
  }
  return doc
}
/** A compact view of a built tree: `tag(children)` or the text in quotes. */
const shape = (n) => (n.nodeType === 3 ? JSON.stringify(n.nodeValue) : `${n.nodeName.toLowerCase()}${n.attrs.class ? '.' + n.attrs.class : ''}(${n.childNodes.map(shape).join(' ')})`)

/** The vendored kit's page bundle, run as the page runs it (a classic script defining ccKit). */
function loadKit() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'kit', 'dist', 'cc-kit.js'), 'utf8')
  const sandbox = {}
  sandbox.globalThis = sandbox
  vm.runInNewContext(src, sandbox)
  return sandbox.ccKit
}

test('plan: blocks with rules between them, a marker before a block after a tool call', () => {
  assert.deepEqual(
    plan({
      blocks: [
        { text: 'One', afterTool: false },
        { text: 'Two', afterTool: true },
        { text: 'Three', afterTool: false },
      ],
    }),
    [
      { kind: 'markdown', text: 'One' },
      { kind: 'rule' },
      { kind: 'marker', text: AFTER_TOOL },
      { kind: 'markdown', text: 'Two' },
      { kind: 'rule' },
      { kind: 'markdown', text: 'Three' },
    ]
  )
  // The first block after tools is marked too; no rule before it.
  assert.deepEqual(plan({ blocks: [{ text: 'A', afterTool: true }] }), [
    { kind: 'marker', text: AFTER_TOOL },
    { kind: 'markdown', text: 'A' },
  ])
})

test('plan: a state of any other shape draws nothing it does not understand', () => {
  for (const s of [null, undefined, {}, { blocks: 'x' }, { blocks: [null, 5, { text: 7 }, { text: '  ' }] }]) assert.deepEqual(plan(s), [])
  assert.deepEqual(plan({ blocks: [{ text: 'ok', afterTool: 'yes' }] }), [{ kind: 'markdown', text: 'ok' }])
})

test('build: the kit renders the Markdown, markers are text, HTML in a reply stays text', () => {
  const kit = loadKit()
  assert.equal(typeof kit.renderMarkdown, 'function')
  const doc = fakeDoc()
  const box = build(
    plan({
      blocks: [
        { text: 'Done with **a**.', afterTool: false },
        { text: '<img src=x onerror=alert(1)> b?', afterTool: true },
      ],
    }),
    doc,
    kit.renderMarkdown
  )
  assert.equal(
    shape(box),
    'div(div(p("Done with " strong("a") ".")) hr() p.meta("… after a tool call") div(p("<img src=x onerror=alert(1)> b?")))'
  )
})

test("the page's path: the built reply through the vendored renderDocument is one document, notes anchor in it", async () => {
  // The kit's own fake DOM (cc-cockpit's kit/test; it records and refuses every markup write).
  const { FakeDocument, all } = await import('../../../kit/test/fake-dom.mjs')
  const kit = loadKit()
  const doc = new FakeDocument()
  const target = doc.createElement('div')
  const box = build(
    plan({
      blocks: [
        { text: 'First **part**.', afterTool: false },
        { text: 'Should I also update the docs?', afterTool: true },
      ],
    }),
    doc,
    kit.renderMarkdown
  )
  const rendered = kit.renderDocument(target, { html: '' }, { parse: () => box, doc, panel: {} })
  const text = rendered.text()
  assert.equal(text, `First part.${AFTER_TOOL}Should I also update the docs?`)
  // The marker keeps its allow-listed class through the sanitizer; the blocks keep their Markdown.
  const tags = [...all(rendered.root)].map((e) => `${e.nodeName.toLowerCase()}${e.getAttribute && e.getAttribute('class') ? '.' + e.getAttribute('class') : ''}`)
  assert.ok(tags.includes('p.meta'), tags.join(' '))
  assert.ok(tags.includes('strong') && tags.includes('hr'), tags.join(' '))
  // A note on a passage of the second block is found again in the rendered text.
  const start = text.indexOf('update the docs')
  const { quote, anchor } = kit.makeAnchor(text, start, start + 'update the docs'.length)
  // (Spread: the result is an object of the kit's vm realm.)
  assert.deepEqual({ ...kit.locate(text, { quote, anchor }) }, { start, end: start + 'update the docs'.length })
  assert.deepEqual(doc.markupWrites || [], [])
})

/**
 * The whole page (overlay/annotate.js) as a copy runs it: the vendored kit, reply.js and annotate.js in one realm
 * on the kit's fake DOM, with the kit's recording fake panel as ccPanel. `push` is the host's port.
 */
async function loadPage() {
  const { FakeDocument, fakePanel, flush, byTag, labelOf } = await import('../../../kit/test/fake-dom.mjs')
  const doc = new FakeDocument()
  const main = doc.createElement('div')
  const side = doc.createElement('div')
  doc.body.appendChild(main)
  doc.body.appendChild(side)
  doc.getElementById = (id) => ({ main, side })[id] || null
  const panel = fakePanel()
  const sandbox = { document: doc, ccPanel: panel, setTimeout, clearTimeout, setInterval, clearInterval }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  for (const rel of ['kit/dist/cc-kit.js', 'overlay/reply.js', 'overlay/annotate.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', rel), 'utf8'), sandbox, { filename: rel })
  }
  const push = async (m) => {
    panel.pushMessage(m)
    await flush()
  }
  // (Through JSON: the page's objects are of its own realm.)
  const posts = () => panel.calls.filter((c) => c[0] === 'post').map((c) => JSON.parse(JSON.stringify(c[1])))
  const docRoot = () => [...byTag(main, 'div')].find((e) => (e.getAttribute('class') || '').includes('cc-kit-doc'))
  const buttons = (root) => byTag(root, 'button').map((b) => labelOf(b))
  return { doc, main, side, panel, push, posts, docRoot, buttons, byTag, labelOf, flush }
}

const STATE = { blocks: [{ text: 'First **part**.', afterTool: false }], cut: false }

test("page: Claude writing more redraws the reply only; the drawer and the Ask chat stay mounted", async () => {
  const p = await loadPage()
  await p.push({ type: 'cc-kit.init', access: 'owner', tab: 'notes' })
  await p.push({ type: 'cc-kit.state', state: STATE })
  assert.equal(p.docRoot().textContent, 'First part.')
  const drawer = p.side.childNodes[0]
  assert.ok(drawer.getAttribute('class').includes('cc-kit-drawer'))
  assert.equal(drawer.hidden, true, 'closed until asked for')
  assert.deepEqual(p.buttons(drawer).slice(0, 2), ['Notes', 'Ask'])
  const askListening = p.panel.askListening()
  assert.ok(askListening.includes('history'), askListening.join(' '))

  await p.push({ type: 'cc-kit.state', state: { blocks: [...STATE.blocks, { text: 'Also this.', afterTool: true }], cut: false } })
  assert.equal(p.docRoot().textContent, `First part.${AFTER_TOOL}Also this.`)
  assert.equal(p.side.childNodes.length, 1)
  assert.equal(p.side.childNodes[0], drawer, 'the same drawer')
  assert.deepEqual(p.panel.askListening(), askListening, 'the same Ask, still listening')
  // One document: the old one is gone.
  assert.equal(p.byTag(p.main, 'div').filter((e) => (e.getAttribute('class') || '').includes('cc-kit-doc')).length, 1)
  assert.deepEqual(p.doc.markupWrites, [])
})

test("page: the header buttons' drawer message opens, switches and closes the drawer; the page reports it", async () => {
  const p = await loadPage()
  await p.push({ type: 'cc-kit.init', access: 'owner', tab: 'notes' })
  await p.push({ type: 'cc-kit.state', state: STATE })
  const drawer = p.side.childNodes[0]
  assert.deepEqual(p.posts().filter((m) => m.type === 'annotate.notes'), [{ type: 'annotate.notes', count: 0 }])
  await p.push({ type: 'cc-kit.drawer', tab: 'notes', toggle: true })
  assert.equal(drawer.hidden, false)
  await p.push({ type: 'cc-kit.drawer', tab: 'ask', toggle: true })
  assert.equal(drawer.hidden, false, 'the other button switches the tab')
  await p.push({ type: 'cc-kit.drawer', tab: 'ask', toggle: true })
  assert.equal(drawer.hidden, true, "the open tab's button closes it")
  assert.deepEqual(
    p.posts().filter((m) => m.type === 'annotate.drawer'),
    [
      { type: 'annotate.drawer', open: true, tab: 'notes' },
      { type: 'annotate.drawer', open: true, tab: 'ask' },
      { type: 'annotate.drawer', open: false, tab: 'ask' },
    ]
  )
})

/** Selects `phrase` in the page's document (one text node) and lets the selection menu see it; returns the menu. */
function selectPhrase(p, phrase) {
  const walk = (n, out = []) => (n.nodeType === 3 ? out.push(n) : n.childNodes.forEach((c) => walk(c, out)), out)
  const node = walk(p.docRoot()).find((t) => t.nodeValue.includes(phrase))
  const at = node.nodeValue.indexOf(phrase)
  p.doc.selection = {
    rangeCount: 1,
    isCollapsed: false,
    getRangeAt: () => ({ startContainer: node, startOffset: at, endContainer: node, endOffset: at + phrase.length }),
    removeAllRanges() {},
  }
  p.doc.dispatch('selectionchange')
  return p.doc.body.childNodes.find((n) => (n.getAttribute && n.getAttribute('class')) === 'cc-kit-selmenu')
}
const NOTED = { access: 'owner' }
const callsOf = (p, ...names) => p.panel.calls.filter((c) => names.includes(c[0]))

test("page: the selection's Discuss on a passage not noted yet opens the note box; the popover follows the note, never an empty one", async () => {
  const p = await loadPage()
  await p.push({ type: 'cc-kit.init', access: 'owner', tab: 'notes' })
  await p.push({ type: 'cc-kit.state', state: { blocks: [{ text: 'Keep the offsets.', afterTool: false }], cut: false } })
  const menu = selectPhrase(p, 'offsets')
  assert.deepEqual(p.buttons(menu), ['Ask about this', 'Note', 'Discuss'])
  // Discuss carries the kit's arrow as decoration only.
  const discuss = p.byTag(menu, 'button').find((b) => p.labelOf(b) === 'Discuss')
  assert.equal(discuss.textContent, '→Discuss')
  discuss.click()
  await p.flush()
  assert.deepEqual(callsOf(p, 'notes.add', 'overlay.discuss'), [], 'nothing stored, no popover yet')
  const box = p.doc.body.childNodes.find((n) => n.getAttribute && n.getAttribute('aria-label') === 'Note on the selection')
  assert.ok(box, 'the note box under the selection')
  p.byTag(box, 'textarea')[0].value = 'Which offsets?'
  p.byTag(box, 'button').find((b) => p.labelOf(b) === 'Add note').click()
  await p.flush()
  const [add] = callsOf(p, 'notes.add')
  assert.equal(add[1].quote, 'offsets')
  assert.equal(add[1].text, 'Which offsets?')
  assert.deepEqual(callsOf(p, 'overlay.discuss'), [], 'not before the app has the note')
  // The app's push with the note: the popover opens, with no preselect (the spec's tab).
  p.panel.pushNotes({ global: '', rev: 1, notes: [{ id: 'n1', quote: add[1].quote, anchor: add[1].anchor, text: 'Which offsets?', rev: 1, author: NOTED }] })
  await p.flush()
  assert.deepEqual(callsOf(p, 'overlay.discuss').map((c) => c.length), [1], 'once, with no argument')

  // A passage already noted: the popover at once, nothing added.
  selectPhrase(p, 'offsets')
  p.byTag(menu, 'button').find((b) => p.labelOf(b) === 'Discuss').click()
  await p.flush()
  assert.equal(callsOf(p, 'notes.add').length, 1)
  assert.equal(callsOf(p, 'overlay.discuss').length, 2)
})

test("page: Cancel in the note box drops the waiting Discuss; a later note there opens nothing", async () => {
  const p = await loadPage()
  await p.push({ type: 'cc-kit.init', access: 'owner', tab: 'notes' })
  await p.push({ type: 'cc-kit.state', state: { blocks: [{ text: 'Keep the offsets.', afterTool: false }], cut: false } })
  const menu = selectPhrase(p, 'offsets')
  p.byTag(menu, 'button').find((b) => p.labelOf(b) === 'Discuss').click()
  const box = p.doc.body.childNodes.find((n) => n.getAttribute && n.getAttribute('aria-label') === 'Note on the selection')
  const cancel = p.byTag(box, 'button').find((b) => p.labelOf(b) === 'Cancel')
  // (The fake body has no document above it: the press is dispatched on the document, as the kit's own tests do.)
  p.doc.dispatch('mousedown', { target: cancel })
  cancel.click()
  await p.flush()
  // The same passage noted some other way later.
  const text = p.docRoot().textContent
  const start = text.indexOf('offsets')
  const { anchor } = loadKit().makeAnchor(text, start, start + 7)
  p.panel.pushNotes({ global: '', rev: 1, notes: [{ id: 'n1', quote: 'offsets', anchor, text: 'x', rev: 1, author: NOTED }] })
  await p.flush()
  assert.deepEqual(callsOf(p, 'overlay.discuss'), [])
})

test('page: what is typed in the foot field and not added yet survives Claude writing more', async () => {
  const p = await loadPage()
  await p.push({ type: 'cc-kit.init', access: 'owner', tab: 'notes' })
  await p.push({ type: 'cc-kit.state', state: STATE })
  const foot = () => p.byTag(p.side, 'textarea').find((t) => t.getAttribute('aria-label') === 'New note')
  const before = foot()
  before.value = 'Half a thought'
  p.doc.activeElement = before
  await p.push({ type: 'cc-kit.state', state: { blocks: [...STATE.blocks, { text: 'More.', afterTool: false }], cut: false } })
  const after = foot()
  assert.notEqual(after, before, 'the notes were drawn again')
  assert.equal(after.value, 'Half a thought')
  assert.equal(after.focused, 1, 'and it keeps the focus')
  assert.deepEqual(callsOf(p, 'notes.add'), [], 'nothing added for the person')
})
