// The reply's layout, apart from the page so node:test runs it: `plan(state)` turns the host's state into a flat
// list of parts (pure, no DOM), and `build(parts, doc, renderMarkdown)` draws them into one detached element,
// which the page hands to the kit's renderDocument through its `parse` option, so the whole reply is one
// rendered document (one selection, one set of note anchors) and still goes through the kit's sanitizer.
// Text goes in only as text nodes and through the kit's Markdown renderer (allow-listed tags, no HTML).
;(function (root) {
  'use strict'

  const AFTER_TOOL = '… after a tool call'

  /**
   * The parts of the reply: `{ kind: 'rule' }` between blocks, `{ kind: 'marker', text }` before a block that
   * came after a tool call, `{ kind: 'markdown', text }` for a block. Anything that is not a block with text is
   * left out (the state is the host's, but a page never trusts its shape).
   */
  function plan(state) {
    const blocks = state && Array.isArray(state.blocks) ? state.blocks : []
    const parts = []
    for (const b of blocks) {
      if (!b || typeof b.text !== 'string' || b.text.trim() === '') continue
      if (parts.length > 0) parts.push({ kind: 'rule' })
      if (b.afterTool === true) parts.push({ kind: 'marker', text: AFTER_TOOL })
      parts.push({ kind: 'markdown', text: b.text })
    }
    return parts
  }

  /** The parts drawn into a new `div` (not attached anywhere). */
  function build(parts, doc, renderMarkdown) {
    const box = doc.createElement('div')
    for (const p of parts) {
      if (p.kind === 'rule') box.appendChild(doc.createElement('hr'))
      else if (p.kind === 'marker') {
        const m = doc.createElement('p')
        m.setAttribute('class', 'meta')
        m.appendChild(doc.createTextNode(p.text))
        box.appendChild(m)
      } else if (p.kind === 'markdown') {
        const section = doc.createElement('div')
        section.appendChild(renderMarkdown(p.text, doc))
        box.appendChild(section)
      }
    }
    return box
  }

  const api = { AFTER_TOOL, plan, build }
  if (typeof module === 'object' && module && module.exports) module.exports = api
  else root.annotateReply = api
})(typeof globalThis !== 'undefined' ? globalThis : this)
