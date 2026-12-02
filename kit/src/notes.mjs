// The notes list and the note for Claude, on the app's Notes API (ccPanel.notes: main keeps them, every view
// sees the same). Writes are the person's: Save and ✕ are clicks; the note for Claude saves as it is typed (a write,
// not a send), so Esc loses nothing. A read guest's list has no controls. All text goes in as text nodes.
import { markNotes, focusNote } from './document.mjs'
import { locate } from './anchor.mjs'
import { clear, env, errorText, h, listen, setText, show } from './dom.mjs'

/** "by guest Ann" and the like: who wrote a note, from main's record (never the page's word). */
export function authorLabel(author) {
  if (!author || typeof author !== 'object') return ''
  if (author.plugin === true) return 'added by the plugin'
  if (author.access === 'owner') return 'by the owner'
  if (author.access === 'write') return typeof author.person === 'string' && author.person ? `by guest ${author.person}` : 'by a guest'
  return ''
}

const QUOTE_SHOWN = 200
const shortQuote = (q) => (q.length > QUOTE_SHOWN ? `${q.slice(0, QUOTE_SHOWN - 1)}…` : q)

const NONE = { el: null, destroy() {}, compose() {}, noteAt() {}, hasNoteAt: () => false, state: () => null }
/** The note box's gap under the selection, and its room kept on screen. */
const BOX_GAP = 8
const BOX_WIDTH = 340
const BOX_HEIGHT = 170

export function mountNotes(container, opts = {}) {
  const { doc, panel } = env(opts)
  const api = panel && panel.notes
  if (!api) return NONE
  const canWrite = opts.canWrite === true
  const offs = []
  let state = null
  /**
   * The note being edited: its id and its one textarea, kept across draws. Every notes change anywhere redraws the
   * list, and the box used to be made again from the saved text, so a write guest's new note wiped what the owner was
   * typing (review S-10; drafts survive, design §6). The same element goes back in, with its text, caret and focus.
   */
  let editing = null // { id, input }
  let draft = null // the selection a new note is for
  let box = null // the note box at a selection: { el, off }
  let count = -1

  const head = h(doc, 'h3', { class: 'cc-kit-notes-head' }, 'Notes')
  const list = h(doc, 'ol', { class: 'cc-kit-notes-list' })
  const error = h(doc, 'p', { class: 'cc-kit-error-line', role: 'alert', hidden: true })
  const draftBox = h(doc, 'div', { class: 'cc-kit-note-draft', hidden: true })
  const el = h(doc, 'section', { class: 'cc-kit-notes', 'aria-label': 'Notes' }, head, draftBox, list, error)

  const fail = (err) => {
    setText(error, errorText(err, 'The note was not saved.'))
    show(error, true)
  }
  const ok = () => show(error, false)
  const run = (p) => Promise.resolve(p).then(ok, fail)

  const button = (label, onClick, extra = {}) => {
    const b = h(doc, 'button', { type: 'button', ...extra }, label)
    listen(b, 'click', onClick, offs)
    return b
  }

  const drawDraft = () => {
    clear(draftBox)
    show(draftBox, !!draft)
    if (!draft) return
    const input = h(doc, 'textarea', { class: 'cc-kit-input', rows: '3', 'aria-label': 'Note', placeholder: 'Your note' })
    const sel = draft
    draftBox.appendChild(h(doc, 'blockquote', { class: 'cc-kit-quote' }, `«${shortQuote(sel.quote)}»`))
    draftBox.appendChild(input)
    draftBox.appendChild(
      h(
        doc,
        'div',
        { class: 'cc-kit-row' },
        button(
          'Save',
          () => {
            const text = input.value.trim()
            if (!text) return
            draft = null
            drawDraft()
            run(api.add({ quote: sel.quote, anchor: sel.anchor, text }))
          },
          { class: 'cc-kit-primary' }
        ),
        button('Cancel', () => {
          draft = null
          drawDraft()
        })
      )
    )
    if (typeof input.focus === 'function') input.focus()
  }

  const draw = () => {
    const active = editing && doc.activeElement === editing.input
    const caret = active ? [editing.input.selectionStart, editing.input.selectionEnd] : null
    clear(list)
    const notes = state ? state.notes : []
    setText(head, notes.length ? `Notes ${notes.length}` : 'Notes')
    notes.forEach((note, i) => {
      const quote = button(`«${shortQuote(note.quote)}»`, () => {
        if (opts.rendered) focusNote(opts.rendered, note.id)
        if (typeof opts.onFocus === 'function') opts.onFocus(note)
      }, { class: 'cc-kit-quote-link' })
      const by = authorLabel(note.author)
      const li = h(doc, 'li', { class: 'cc-kit-note', 'data-note': note.id }, h(doc, 'span', { class: 'cc-kit-note-n' }, `${i + 1}.`), quote)
      if (editing && editing.id === note.id && canWrite) {
        const input = editing.input
        li.appendChild(input)
        li.appendChild(
          h(
            doc,
            'div',
            { class: 'cc-kit-row' },
            button(
              'Save',
              () => {
                const text = input.value.trim()
                editing = null
                if (text && text !== note.text) run(api.change(note.id, { text }))
                draw()
              },
              { class: 'cc-kit-primary' }
            ),
            button('Cancel', () => {
              editing = null
              draw()
            })
          )
        )
      } else {
        // A note added with nothing typed (a highlight alone, or Discuss's own note on a selection).
        if (note.text) li.appendChild(h(doc, 'p', { class: 'cc-kit-note-text' }, note.text))
        else li.appendChild(h(doc, 'p', { class: 'cc-kit-note-text cc-kit-note-empty' }, '(no text)'))
        if (by) li.appendChild(h(doc, 'span', { class: 'cc-kit-note-by' }, by))
        if (canWrite) {
          li.appendChild(
            h(
              doc,
              'div',
              { class: 'cc-kit-row' },
              button('Edit', () => {
                const input = h(doc, 'textarea', { class: 'cc-kit-input', rows: '3', 'aria-label': 'Note' })
                input.value = note.text
                editing = { id: note.id, input }
                draw()
                if (typeof input.focus === 'function') input.focus()
              }),
              button('✕', () => run(api.remove(note.id)), { 'aria-label': 'Remove note', title: 'Remove note' })
            )
          )
        }
      }
      list.appendChild(li)
    })
    if (opts.rendered) markNotes(opts.rendered, notes)
    if (notes.length !== count) {
      count = notes.length
      if (typeof opts.onCount === 'function') opts.onCount(count)
    }
    if (active && editing && editing.input.parentNode && typeof editing.input.focus === 'function') {
      editing.input.focus()
      if (caret && typeof editing.input.setSelectionRange === 'function' && caret[0] !== null) {
        try {
          editing.input.setSelectionRange(caret[0], caret[1])
        } catch {
          // a box that takes no selection
        }
      }
    }
  }

  const apply = (s) => {
    if (!s || typeof s !== 'object' || !Array.isArray(s.notes)) return
    state = s
    if (editing && !s.notes.some((n) => n.id === editing.id)) editing = null
    draw()
  }
  const off = api.onChange(apply)
  if (typeof off === 'function') offs.push(off)
  Promise.resolve()
    .then(() => api.list())
    .then(apply, fail)
  container.appendChild(el)
  draw()

  /** Closes the note box at the selection (Cancel, a click outside it, a new box, destroy). */
  const closeBox = () => {
    if (!box) return
    const b = box
    box = null
    b.off()
    if (b.el.parentNode) b.el.parentNode.removeChild(b.el)
  }

  /**
   * The note box under a selection: its quote, a field, Add and Cancel. Add (or Enter) writes the note, with the
   * text typed or none at all; the box stays until the app has it, so a refusal shows here with the text kept. Esc
   * never reaches the page (the app closes the whole window on it), so Cancel and a click outside are the ways out.
   */
  const noteAt = (sel, rect) => {
    if (!canWrite || !sel || typeof sel.quote !== 'string' || !sel.quote) return
    closeBox()
    const boxOffs = []
    const input = h(doc, 'textarea', { class: 'cc-kit-input', rows: '2', 'aria-label': 'Note', placeholder: 'Your note (optional)' })
    const boxError = h(doc, 'p', { class: 'cc-kit-error-line', role: 'alert', hidden: true })
    const add = h(doc, 'button', { type: 'button', class: 'cc-kit-primary' }, 'Add')
    const cancel = h(doc, 'button', { type: 'button' }, 'Cancel')
    const boxEl = h(
      doc,
      'div',
      { class: 'cc-kit-notebox', role: 'dialog', 'aria-label': 'Note on the selection' },
      h(doc, 'blockquote', { class: 'cc-kit-quote' }, `«${shortQuote(sel.quote)}»`),
      input,
      boxError,
      h(doc, 'div', { class: 'cc-kit-row cc-kit-notebox-row' }, cancel, add)
    )
    const at = rect || selectionRect(sel)
    if (at) {
      const view = doc.defaultView || globalThis
      const width = Number.isFinite(view.innerWidth) ? view.innerWidth : 0
      const height = Number.isFinite(view.innerHeight) ? view.innerHeight : 0
      const left = width ? Math.min(at.left, width - BOX_WIDTH - BOX_GAP) : at.left
      const top = height ? Math.min(at.bottom + BOX_GAP, height - BOX_HEIGHT) : at.bottom + BOX_GAP
      boxEl.style.left = `${Math.max(BOX_GAP, left)}px`
      boxEl.style.top = `${Math.max(BOX_GAP, top)}px`
    }
    let adding = false
    const submit = () => {
      if (adding) return
      adding = true
      add.disabled = true
      show(boxError, false)
      Promise.resolve()
        .then(() => api.add({ quote: sel.quote, anchor: sel.anchor, text: input.value.trim() }))
        .then(
          () => {
            if (!box || box.el !== boxEl) return
            closeBox()
            const s = doc.getSelection ? doc.getSelection() : null
            if (s && typeof s.removeAllRanges === 'function') s.removeAllRanges()
          },
          (err) => {
            adding = false
            add.disabled = false
            setText(boxError, errorText(err, 'The note was not saved.'))
            show(boxError, true)
          }
        )
    }
    listen(add, 'click', submit, boxOffs)
    listen(cancel, 'click', closeBox, boxOffs)
    listen(
      input,
      'keydown',
      (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
          if (typeof e.preventDefault === 'function') e.preventDefault()
          submit()
        }
      },
      boxOffs
    )
    // A press anywhere outside the box cancels it (the press that opened it came before this listener).
    listen(
      doc,
      'mousedown',
      (e) => {
        if (box && box.el === boxEl && !boxEl.contains(e.target)) closeBox()
      },
      boxOffs
    )
    box = { el: boxEl, off: () => boxOffs.splice(0).forEach((o) => o()) }
    ;(doc.body || container).appendChild(boxEl)
    if (typeof input.focus === 'function') input.focus()
  }

  /** Where the selection is on screen, from the rendered document. */
  const selectionRect = (sel) => {
    const range = opts.rendered && Number.isInteger(sel.start) ? opts.rendered.rangeOf(sel.start, sel.end) : null
    return range && typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : null
  }

  /**
   * Whether a note is on exactly this selection: one whose quote locates at the same start and end in the document.
   * Not the quote's text alone: "Thanks" twice in a mail is two places, and a note on one is not a note on the other.
   */
  const hasNoteAt = (sel) => {
    if (!state || !sel || !Number.isInteger(sel.start) || !Number.isInteger(sel.end)) return false
    if (!opts.rendered) {
      // No document to locate in: the anchor's own start and length (its length is the whole selection's).
      return state.notes.some((x) => x.quote === sel.quote && x.anchor && x.anchor.at === sel.start && x.anchor.length === sel.end - sel.start)
    }
    const full = opts.rendered.text()
    return state.notes.some((x) => {
      const at = locate(full, x)
      return at !== null && at.start === sel.start && at.end === sel.end
    })
  }

  return {
    el,
    compose(sel) {
      if (!canWrite || !sel || typeof sel.quote !== 'string') return
      draft = sel
      drawDraft()
    },
    noteAt,
    hasNoteAt,
    state: () => state,
    destroy() {
      closeBox()
      for (const o of offs.splice(0)) o()
      if (el.parentNode) el.parentNode.removeChild(el)
    },
  }
}

export function mountGlobalNote(container, opts = {}) {
  const { doc, panel } = env(opts)
  const api = panel && panel.notes
  if (!api) return { el: null, destroy() {} }
  const canWrite = opts.canWrite === true
  const saveMs = Number.isFinite(opts.saveMs) && opts.saveMs >= 0 ? opts.saveMs : 500
  const offs = []
  const el = h(doc, 'section', { class: 'cc-kit-global', 'aria-label': 'Note for Claude' })
  const error = h(doc, 'p', { class: 'cc-kit-error-line', role: 'alert', hidden: true })
  let value = ''
  let timer = null
  let typing = false

  if (!canWrite) {
    // Read only: the text, or nothing at all while there is none.
    const p = h(doc, 'p', { class: 'cc-kit-global-text' })
    el.appendChild(h(doc, 'h3', {}, 'Note for Claude'))
    el.appendChild(p)
    const apply = (s) => {
      if (!s || typeof s.global !== 'string') return
      setText(p, s.global)
      show(el, s.global !== '')
    }
    const off = api.onChange(apply)
    if (typeof off === 'function') offs.push(off)
    show(el, false)
    Promise.resolve()
      .then(() => api.list())
      .then(apply, () => {})
  } else {
    const open = h(doc, 'button', { type: 'button', class: 'cc-kit-global-open' }, '+ Note for Claude (optional)')
    const input = h(doc, 'textarea', { class: 'cc-kit-input', rows: '3', 'aria-label': 'Note for Claude', placeholder: 'What should Claude know?', hidden: true })
    el.appendChild(open)
    el.appendChild(input)
    el.appendChild(error)
    const unfold = (on) => {
      show(open, !on)
      show(input, on)
    }
    const save = () => {
      if (timer !== null) clearTimeout(timer)
      timer = null
      if (input.value === value) return
      value = input.value
      Promise.resolve(api.setGlobal(value)).then(
        () => show(error, false),
        (err) => {
          setText(error, errorText(err, 'The note was not saved.'))
          show(error, true)
        }
      )
    }
    listen(open, 'click', () => {
      unfold(true)
      if (typeof input.focus === 'function') input.focus()
    }, offs)
    listen(input, 'input', () => {
      typing = true
      if (timer !== null) clearTimeout(timer)
      timer = setTimeout(save, saveMs)
    }, offs)
    listen(input, 'blur', () => {
      typing = false
      save()
    }, offs)
    const apply = (s) => {
      if (!s || typeof s.global !== 'string') return
      // Another view's text, unless this one is being typed in (its own save comes after and wins).
      if (typing && timer !== null) return
      value = s.global
      input.value = s.global
      unfold(s.global !== '' || typing)
    }
    const off = api.onChange(apply)
    if (typeof off === 'function') offs.push(off)
    Promise.resolve()
      .then(() => api.list())
      .then(apply, () => {})
    offs.push(() => {
      if (timer !== null) save()
    })
  }
  container.appendChild(el)
  return {
    el,
    destroy() {
      for (const o of offs.splice(0)) o()
      if (el.parentNode) el.parentNode.removeChild(el)
    },
  }
}
