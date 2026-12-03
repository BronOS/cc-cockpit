// A short notice at the foot of the page ("Note added · it goes to Claude with Discuss"): one at a time, text only,
// gone after a few seconds. role=status, so a screen reader says it without taking the focus.
import { h, setText } from './dom.mjs'

const SHOWN_MS = 2600
const shown = new WeakMap() // document → { el, timer }

export function toast(text, opts = {}) {
  const doc = opts.doc || globalThis.document
  if (!doc || typeof text !== 'string' || !text) return
  let t = shown.get(doc)
  if (!t || !t.el.parentNode) {
    t = { el: h(doc, 'div', { class: 'cc-kit-toast', role: 'status' }), timer: null }
    shown.set(doc, t)
    ;(doc.body || doc.documentElement).appendChild(t.el)
  }
  setText(t.el, text)
  if (t.timer !== null) clearTimeout(t.timer)
  const mine = t
  mine.timer = setTimeout(() => {
    mine.timer = null
    if (mine.el.parentNode) mine.el.parentNode.removeChild(mine.el)
  }, Number.isFinite(opts.ms) ? opts.ms : SHOWN_MS)
}
