// The renderer: a document's HTML (or plain text) drawn through the allow-list sanitizer (sanitize.mjs: an inert
// parse, a walk into plain data, fresh elements; never innerHTML), plus what a page needs around it: text offsets,
// the selection as a note anchor, pictures that arrive later, notes highlighted in place, and links that only ask the
// host (postLink on a click).
import { ALLOWED_CLASSES, MAIL_CLASSES, TAG_CLASSES, isImageDataUrl, render, sanitizeTree } from './sanitize.mjs'
import { locate, makeAnchor } from './anchor.mjs'
import { postLink } from './connect.mjs'
import { elementsOf, env, h, listen, textNodesOf, toggleClass } from './dom.mjs'

/** Classes the sanitizer itself adds (an image placeholder): kept with `classes: 'none'`. */
const OWN_CLASSES = new Set(['img-missing'])

/** The parse of a document's HTML: inert (no script runs, nothing loads). */
const defaultParse = (html) => new DOMParser().parseFromString(html, 'text/html')

/** Drops every caller class from a sanitized tree (`classes: 'none'`). */
function stripClasses(nodes) {
  for (const n of nodes) {
    if ('text' in n) continue
    n.attrs = n.attrs.filter(([k, v]) => k !== 'class' || OWN_CLASSES.has(v))
    stripClasses(n.children)
  }
}

/** The text offset in `root` of a DOM boundary point (node, offset), or null when it is not inside root. */
export function offsetOf(root, node, offset) {
  let count = 0
  let found = null
  const walk = (n) => {
    if (n.nodeType === 3) {
      if (n === node) found = count + Math.min(offset, n.nodeValue.length)
      else count += n.nodeValue.length
      return
    }
    const kids = n.childNodes || []
    for (let i = 0; i < kids.length && found === null; i++) {
      if (n === node && i === offset) {
        found = count
        return
      }
      walk(kids[i])
    }
    if (found === null && n === node) found = count
  }
  walk(root)
  return found
}

/** The text node and offset in it at text offset `at` of `root` (the end of the last node for the very end). */
function pointAt(root, at) {
  let count = 0
  let last = null
  for (const t of textNodesOf(root)) {
    const len = t.nodeValue.length
    if (at < count + len) return { node: t, offset: at - count }
    count += len
    last = t
  }
  return last && at === count ? { node: last, offset: last.nodeValue.length } : null
}

/** Draws `input` into `target`; see README "Renderer". */
export function renderDocument(target, input, opts = {}) {
  const { doc, panel } = env(opts)
  const root = h(doc, 'div', { class: 'cc-kit-doc' })
  const offs = []
  if (input && typeof input.html === 'string') {
    const parsed = (opts.parse || defaultParse)(input.html)
    const tree = sanitizeTree(parsed && parsed.body ? parsed.body : parsed)
    if (opts.classes === 'none') stripClasses(tree)
    root.appendChild(render(tree, doc))
  } else {
    toggleClass(root, 'cc-kit-text', true)
    root.appendChild(doc.createTextNode(input && typeof input.text === 'string' ? input.text : ''))
  }
  const assetOf =
    typeof opts.assets === 'function'
      ? opts.assets
      : (id) => (opts.assets && Object.prototype.hasOwnProperty.call(opts.assets, id) ? opts.assets[id] : null)

  const setAsset = (id, dataUrl) => {
    if (typeof id !== 'string' || !isImageDataUrl(dataUrl)) return false
    let found = false
    for (const e of elementsOf(root)) {
      if (String(e.nodeName).toLowerCase() !== 'img' || e.getAttribute('data-asset') !== id) continue
      e.setAttribute('src', dataUrl)
      if (e.parentNode && e.parentNode.getAttribute) toggleClass(e.parentNode, 'pending', false)
      found = true
    }
    return found
  }
  for (const e of [...elementsOf(root)]) {
    if (String(e.nodeName).toLowerCase() !== 'img') continue
    const id = e.getAttribute('data-asset')
    const url = id ? assetOf(id) : null
    if (url) setAsset(id, url)
  }

  // A link asks the host on a click (the frame never navigates); the host opens only the document's own links.
  const onLink = typeof opts.onLink === 'function' ? opts.onLink : (url) => postLink(url, panel)
  listen(
    root,
    'click',
    (event) => {
      for (let n = event.target; n && n !== root; n = n.parentNode) {
        if (n.nodeType === 1 && String(n.nodeName).toLowerCase() === 'a') {
          if (typeof event.preventDefault === 'function') event.preventDefault()
          const href = n.getAttribute('href')
          if (href) onLink(href)
          return
        }
      }
    },
    offs
  )

  target.appendChild(root)
  if (opts.start === 'end') {
    root.scrollTop = root.scrollHeight
    target.scrollTop = target.scrollHeight
  }

  const text = () => {
    let s = ''
    for (const t of textNodesOf(root)) s += t.nodeValue
    return s
  }
  const rendered = {
    root,
    text,
    selection(sel) {
      const s = sel || (doc.getSelection ? doc.getSelection() : null)
      if (!s || !s.rangeCount || s.isCollapsed) return null
      const range = s.getRangeAt(0)
      const start = offsetOf(root, range.startContainer, range.startOffset)
      const end = offsetOf(root, range.endContainer, range.endOffset)
      if (start === null || end === null || end <= start) return null
      const full = text()
      const selected = full.slice(start, end)
      if (!selected.trim()) return null
      return { start, end, text: selected, ...makeAnchor(full, start, end) }
    },
    rangeOf(start, end) {
      const a = pointAt(root, start)
      const b = pointAt(root, end)
      if (!a || !b || typeof doc.createRange !== 'function') return null
      const range = doc.createRange()
      range.setStart(a.node, a.offset)
      range.setEnd(b.node, b.offset)
      return range
    },
    setAsset,
    destroy() {
      for (const off of offs.splice(0)) off()
      clearNoteHighlights(rendered)
      if (root.parentNode) root.parentNode.removeChild(root)
    },
  }
  return rendered
}

// Notes are drawn with CSS custom highlights, never by wrapping text in elements: a re-wrap on every notes push
// (another view's note) rebuilt the text nodes under the person's live selection, which dropped it and the selection
// menu with it. A highlight changes no DOM, and one note may span several elements. The registry is the page's, one
// per document, shared by every rendered document of the page (a mail and its aside): each rendered document owns
// only its own ranges in it and takes them out again on destroy().
const HIGHLIGHT = 'cc-kit-note'
const FLASH = 'cc-kit-note-flash'
const FLASH_MS = 1200

/** rendered -> Map of note id -> Range: what this document added to the shared highlight. */
const drawn = new WeakMap()

/** The page's highlight registry and Highlight class, or null when the browser has none (notes are then listed only). */
function highlights(doc) {
  const view = (doc && doc.defaultView) || globalThis
  const css = view && view.CSS
  const Highlight = view && view.Highlight
  if (!css || !css.highlights || typeof Highlight !== 'function') return null
  return { registry: css.highlights, Highlight }
}

/** The shared highlight named `name` (made and registered on first use). */
function shared(hl, name) {
  let one = hl.registry.get(name)
  if (!one) {
    one = new hl.Highlight()
    hl.registry.set(name, one)
  }
  return one
}

/** Takes this document's ranges out of the shared highlight (destroy, or before a new draw). */
export function clearNoteHighlights(rendered) {
  const mine = drawn.get(rendered)
  if (!mine) return
  drawn.delete(rendered)
  const hl = highlights(rendered.root.ownerDocument)
  if (!hl) return
  const one = hl.registry.get(HIGHLIGHT)
  const flash = hl.registry.get(FLASH)
  for (const range of mine.values()) {
    if (one) one.delete(range)
    if (flash && flash.has(range)) hl.registry.delete(FLASH)
  }
}

/** Highlights every note it can find in the document; the map says where each is (null: its quote is gone). */
export function markNotes(rendered, notes) {
  clearNoteHighlights(rendered)
  const where = new Map()
  const full = rendered.text()
  for (const note of Array.isArray(notes) ? notes : []) {
    if (!note || typeof note.id !== 'string') continue
    where.set(note.id, locate(full, note))
  }
  // The ranges are kept even with no highlight support: focusNote still scrolls to the text.
  const mine = new Map()
  for (const [id, at] of where) {
    if (!at) continue
    const range = rendered.rangeOf(at.start, at.end)
    if (range) mine.set(id, range)
  }
  drawn.set(rendered, mine)
  const hl = highlights(rendered.root.ownerDocument)
  if (hl && mine.size) {
    const one = shared(hl, HIGHLIGHT)
    for (const range of mine.values()) one.add(range)
  }
  return where
}

/** Scrolls note `id`'s text into view and flashes it; false when it is not highlighted in this document. */
export function focusNote(rendered, id) {
  const mine = drawn.get(rendered)
  const range = mine && mine.get(id)
  if (!range) return false
  // A Range has no scrollIntoView: its first element does.
  let target = range.startContainer
  while (target && target.nodeType !== 1) target = target.parentNode
  if (target && typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'center' })
  const hl = highlights(rendered.root.ownerDocument)
  if (hl) {
    const flash = new hl.Highlight(range)
    flash.priority = 1 // over the note's own highlight
    hl.registry.set(FLASH, flash)
    setTimeout(() => {
      // Only this flash: a later click's flash stays its full time.
      if (hl.registry.get(FLASH) === flash) hl.registry.delete(FLASH)
    }, FLASH_MS)
  }
  return true
}

export { ALLOWED_CLASSES, MAIL_CLASSES, TAG_CLASSES }
