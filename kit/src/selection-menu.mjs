// A small menu above a selection in a rendered document. Mouse and touch alike (it follows selectionchange); an
// action runs on its own click only, with the selection as it was.
//
// The page's three items, each shown only to a copy that may write (owner or write guest) whose app has the API:
// - Ask about this: the drawer opens on Ask with the selection as the question's quote.
// - Note: the note box under the selection (notes.noteAt).
// - Discuss: the selection becomes a note first when no note is on exactly that text yet (with no text: the note
//   carries the quote into Discuss's message), then core's Discuss popover opens on New session. The page never
//   sends: the person picks and sends in core's popover. A refused note shows its error here and opens nothing, so
//   Claude never gets a Discuss without the part the person meant.
// A plugin's own `actions` come after them.
import { env, errorText, h, listen, setText, show } from './dom.mjs'

export function mountSelectionMenu(rendered, opts = {}) {
  const doc = opts.doc || rendered.root.ownerDocument
  const { panel } = env(opts)
  const offs = []
  const error = h(doc, 'p', { class: 'cc-kit-error-line cc-kit-selmenu-error', role: 'alert', hidden: true })
  const menu = h(doc, 'div', { class: 'cc-kit-selmenu', role: 'toolbar', 'aria-label': 'Selection', hidden: true })
  const row = h(doc, 'div', { class: 'cc-kit-selmenu-row' })
  menu.appendChild(row)
  menu.appendChild(error)
  let current = null
  let rect = null
  const hide = () => {
    current = null
    show(menu, false)
  }
  const fail = (err) => {
    setText(error, errorText(err, 'That did not work.'))
    show(error, true)
    show(menu, true)
  }

  const canWrite = opts.canWrite === true
  const ask = opts.ask && opts.ask.el ? opts.ask : null
  const notes = opts.notes && opts.notes.el ? opts.notes : null
  const notesApi = panel && panel.notes
  const discussApi = panel && panel.overlay && typeof panel.overlay.discuss === 'function' ? panel.overlay : null
  const items = []
  if (canWrite && ask) {
    items.push({
      id: 'ask',
      icon: '✦',
      label: 'Ask about this',
      run: (sel) => {
        if (opts.drawer && typeof opts.drawer.open === 'function') opts.drawer.open('ask')
        ask.setQuote(sel.text)
        ask.focus()
      },
    })
  }
  if (canWrite && notes && notesApi && typeof notes.noteAt === 'function') {
    items.push({ id: 'note', icon: '✎', label: 'Note', run: (sel, at) => notes.noteAt(sel, at) })
  }
  if (canWrite && opts.discuss !== false && discussApi) {
    items.push({
      id: 'discuss',
      icon: '→',
      label: 'Discuss',
      run: (sel) => {
        const noted = !notesApi || (notes && typeof notes.hasNoteAt === 'function' && notes.hasNoteAt(sel))
        Promise.resolve()
          .then(() => (noted ? null : notesApi.add({ quote: sel.quote, anchor: sel.anchor, text: '' })))
          // An app before the preselect ignores the argument and preselects as it always did.
          .then(() => discussApi.discuss({ preselect: 'new' }))
          .catch(fail)
      },
    })
  }
  for (const action of Array.isArray(opts.actions) ? opts.actions : []) {
    if (action && typeof action.run === 'function') items.push({ id: String(action.id), label: String(action.label), run: (sel) => action.run(sel) })
  }
  for (const item of items) {
    // The icon is decoration (aria-hidden): the button's name stays its label.
    const b = h(doc, 'button', { type: 'button', 'data-action': item.id }, item.icon ? h(doc, 'span', { class: 'cc-kit-ico', 'aria-hidden': 'true' }, item.icon) : null, item.label)
    // Pressing the button must not clear the selection it acts on.
    listen(b, 'mousedown', (e) => e.preventDefault && e.preventDefault(), offs)
    listen(
      b,
      'click',
      () => {
        const sel = current
        const at = rect
        if (!sel) return
        hide()
        show(error, false)
        item.run(sel, at)
      },
      offs
    )
    row.appendChild(b)
  }
  const update = () => {
    show(error, false)
    const sel = items.length ? rendered.selection() : null
    if (!sel) return hide()
    current = sel
    const range = rendered.rangeOf(sel.start, sel.end)
    rect = range && typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : null
    if (rect) {
      // Above the selection (a phone's own menu sits below it), kept on screen.
      menu.style.left = `${Math.max(4, rect.left)}px`
      menu.style.top = `${Math.max(4, rect.top - 40)}px`
    }
    show(menu, true)
  }
  listen(doc, 'selectionchange', update, offs)
  listen(rendered.root, 'mouseup', update, offs)
  listen(rendered.root, 'keyup', update, offs)
  ;(doc.body || rendered.root).appendChild(menu)
  return {
    el: menu,
    destroy() {
      for (const off of offs.splice(0)) off()
      if (menu.parentNode) menu.parentNode.removeChild(menu)
    },
  }
}
