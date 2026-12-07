'use strict'
// The page's layout (overlay/reply.js): the plan is pure; the build runs with the vendored kit's own
// renderMarkdown on a small fake DOM that refuses every markup write, so no reply text can reach innerHTML.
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
