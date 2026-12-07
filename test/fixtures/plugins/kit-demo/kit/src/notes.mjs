// The notes list and the note for Claude, on the app's Notes API (ccPanel.notes: main keeps them, every view
// sees the same). Writes are the person's: Add note, Save and Remove are clicks; the note for Claude saves as it is typed (a write,
// not a send), so Esc loses nothing. A read guest's list has no controls. All text goes in as text nodes.
import { markNotes, focusNote } from './document.mjs'
import { locate } from './anchor.mjs'
import { clear, env, errorText, h, listen, setText, show } from './dom.mjs'
import { toast } from './toast.mjs'

/** "by guest Ann" and the like: who wrote a note, from main's record (never the page's word). */
export function authorLabel(author) {
  if (!author || typeof author !== 'object') return ''
  if (author.plugin === true) return 'added by the plugin'
  if (author.access === 'owner') return 'by the owner'
  if (author.access === 'write') return typeof author.person === 'string' && author.person ? `by guest ${author.person}` : 'by a guest'
  return ''
}

/**
 * The byline on a note card, from main's record of the author (never the page's word) and the viewer: "You" for the
 * viewer's own notes (the owner's, seen by the owner; a guest's own, by name), else who wrote it.
 */
export function noteByline(author, me = {}) {
  if (!author || typeof author !== 'object') return ''
  if (author.plugin === true) return 'Added by the plugin'
  if (author.access === 'owner') return me.access === 'owner' ? 'You' : 'The owner'
  if (author.access === 'write') {
    const person = typeof author.person === 'string' && author.person ? author.person : ''
    if (person && me.access === 'write' && me.person === person) return 'You'
    return person ? `${person} (guest)` : 'A guest'
  }
  return ''
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/**
 * When a note was added, as the card says it: "just now", "5 min ago", "3 h ago", "yesterday", "Nov 28" (another
 * year: "Nov 28, 2025"). `at` is main's time (ms); '' when there is none (a note an older app stored) or it is odd.
 * A clock a little behind main's still reads "just now".
 */
export function noteTime(at, now = Date.now()) {
  if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) return ''
  const s = Math.max(0, Math.floor((now - at) / 1000))
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  const then = new Date(at)
  const today = new Date(now)
  const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
  if (at >= midnight) return `${Math.floor(s / 3600)} h ago`
  if (at >= midnight - 86400000) return 'yesterday'
  const day = `${MONTHS[then.getMonth()]} ${then.getDate()}`
  return then.getFullYear() === today.getFullYear() ? day : `${day}, ${then.getFullYear()}`
}

/** The Notes tab's label for n notes: "Notes", "Notes 1" (the mock-up's; pages pass it to the tabs' setLabel). */
export const notesLabel = (n) => (Number.isInteger(n) && n > 0 ? `Notes ${n}` : 'Notes')

/** How often the cards' times are redrawn (minutes are the finest step). */
const TIME_TICK_MS = 30000

const QUOTE_SHOWN = 160
const shortQuote = (q) => (q.length > QUOTE_SHOWN ? `${q.slice(0, QUOTE_SHOWN - 1)}…` : q)

/** The document's kind as the page names it ('mail', 'issue'): one lowercase word or two (as mountAsk's). */
const WORD = /^[a-z][a-z -]{0,29}$/

const NONE = { el: null, destroy() {}, compose() {}, noteAt() {}, hasNoteAt: () => false, state: () => null }
/** The note box's gap under the selection, and its room kept on screen. */
const BOX_GAP = 8
const BOX_WIDTH = 340
const BOX_HEIGHT = 190

export function mountNotes(container, opts = {}) {
  const { doc, panel } = env(opts)
  const api = panel && panel.notes
  if (!api) return NONE
  const canWrite = opts.canWrite === true
  const word = typeof opts.word === 'string' && WORD.test(opts.word) ? opts.word : 'document'
  const me = { access: typeof opts.access === 'string' ? opts.access : canWrite ? '' : 'read', person: typeof opts.person === 'string' ? opts.person : '' }
  const offs = []
  let state = null
  /**
   * The note being edited: its id and its one textarea, kept across draws. Every notes change anywhere redraws the
   * list, and the box used to be made again from the saved text, so a write guest's new note wiped what the owner was
   * typing (review S-10; drafts survive, design §6). The same element goes back in, with its text, caret and focus.
   */
  let editing = null // { id, input }
  let menuFor = null // the note whose ⋯ menu is open
  let draft = null // the selection a new note is for
  let box = null // the note box at a selection: { el, off }
  let count = -1
  const now = typeof opts.now === 'function' ? opts.now : Date.now
  /** The cards' time lines, redrawn on a tick without redrawing the list (an edit in progress is left alone). */
  const times = [] // [small, byline, at]

  // The mock-up's Notes tab: the cards fill the tab (or the empty state), a field at the foot adds a note on the
  // whole document.
  const empty = h(
    doc,
    'p',
    { class: 'cc-kit-notes-empty' },
    `Notes go to Claude with Discuss. To note a part, select it in the ${word} and pick `,
    h(doc, 'b', {}, 'Note'),
    '.'
  )
  const list = h(doc, 'div', { class: 'cc-kit-notes-list', role: 'list' })
  const error = h(doc, 'p', { class: 'cc-kit-error-line', role: 'alert', hidden: true })
  const draftBox = h(doc, 'div', { class: 'cc-kit-note-draft', hidden: true })
  const body = h(doc, 'div', { class: 'cc-kit-notes-body' }, draftBox, empty, list, error)
  const el = h(doc, 'section', { class: 'cc-kit-notes', 'aria-label': 'Notes' }, body)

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

  // The foot: a note on the whole document (no quote), Add note or Enter.
  if (canWrite) {
    const footInput = h(doc, 'textarea', { class: 'cc-kit-input', rows: '2', 'aria-label': 'New note', placeholder: `A note on the whole ${word}…` })
    const addWhole = () => {
      const text = footInput.value.trim()
      if (!text) return
      Promise.resolve()
        .then(() => api.add({ quote: '', anchor: null, text }))
        .then(() => {
          // Cleared only once the app has it: a refusal keeps the text.
          if (footInput.value.trim() === text) footInput.value = ''
          ok()
        }, fail)
    }
    listen(
      footInput,
      'keydown',
      (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
          if (typeof e.preventDefault === 'function') e.preventDefault()
          addWhole()
        }
      },
      offs
    )
    el.appendChild(
      h(
        doc,
        'div',
        { class: 'cc-kit-notes-foot' },
        footInput,
        h(doc, 'div', { class: 'cc-kit-notes-row' }, h(doc, 'span', { class: 'cc-kit-grow' }), button('Add note', addWhole))
      )
    )
  }

  const drawDraft = () => {
    clear(draftBox)
    show(draftBox, !!draft)
    if (!draft) return
    const input = h(doc, 'textarea', { class: 'cc-kit-input', rows: '3', 'aria-label': 'Note', placeholder: 'Your note' })
    const sel = draft
    draftBox.appendChild(h(doc, 'div', { class: 'cc-kit-note-q' }, `“${shortQuote(sel.quote)}”`))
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

  /** Scrolls the document to the note's text and flashes it (a card click; a note with no quote has no place). */
  const showNote = (note) => {
    if (!note.quote) return
    if (opts.rendered) focusNote(opts.rendered, note.id)
    if (typeof opts.onFocus === 'function') opts.onFocus(note)
  }

  const draw = () => {
    const active = editing && doc.activeElement === editing.input
    const caret = active ? [editing.input.selectionStart, editing.input.selectionEnd] : null
    clear(list)
    times.length = 0
    const notes = state ? state.notes : []
    show(empty, notes.length === 0)
    for (const note of notes) {
      const card = h(doc, 'div', { class: note.quote ? 'cc-kit-note cc-kit-note-placed' : 'cc-kit-note', role: 'listitem', 'data-note': note.id })
      if (note.quote) {
        // The quote is the card's keyboard way to the text; a click anywhere else on the card does the same.
        card.appendChild(button(shortQuote(note.quote), () => showNote(note), { class: 'cc-kit-note-q', title: `Show it in the ${word}` }))
        listen(
          card,
          'click',
          (e) => {
            const t = e && e.target
            if (t && typeof t.closest === 'function' && t.closest('button, textarea, .cc-kit-note-menu')) return
            showNote(note)
          },
          offs
        )
      }
      if (editing && editing.id === note.id && canWrite) {
        const input = editing.input
        card.appendChild(input)
        card.appendChild(
          h(
            doc,
            'div',
            { class: 'cc-kit-row cc-kit-notes-row' },
            button('Cancel', () => {
              editing = null
              draw()
            }, { class: 'cc-kit-ghost' }),
            button(
              'Save',
              () => {
                const text = input.value.trim()
                editing = null
                if (text && text !== note.text) run(api.change(note.id, { text }))
                draw()
              },
              { class: 'cc-kit-primary' }
            )
          )
        )
      } else {
        // A note added with nothing typed (a highlight alone, or Discuss's own note on a selection).
        if (note.text) card.appendChild(h(doc, 'div', { class: 'cc-kit-note-text' }, note.text))
        else card.appendChild(h(doc, 'div', { class: 'cc-kit-note-text cc-kit-note-empty' }, '(no text)'))
        const by = noteByline(note.author, me)
        const when = noteTime(note.at, now())
        if (by || when) {
          const small = h(doc, 'small', { class: 'cc-kit-note-by' }, [by, when].filter(Boolean).join(' · '))
          if (when) times.push([small, by, note.at])
          card.appendChild(small)
        }
        if (canWrite) {
          // Edit and Remove sit in a small menu on the card (⋯, shown on hover and on focus), not under every note.
          const open = menuFor === note.id
          const more = button('⋯', () => {
            menuFor = open ? null : note.id
            draw()
          }, { class: 'cc-kit-note-more', 'aria-label': 'Note actions', title: 'Note actions', 'aria-expanded': open ? 'true' : 'false' })
          card.appendChild(more)
          if (open) {
            card.appendChild(
              h(
                doc,
                'div',
                { class: 'cc-kit-note-menu' },
                button('Edit', () => {
                  const input = h(doc, 'textarea', { class: 'cc-kit-input', rows: '3', 'aria-label': 'Note' })
                  input.value = note.text
                  editing = { id: note.id, input }
                  menuFor = null
                  draw()
                  if (typeof input.focus === 'function') input.focus()
                }),
                button('Remove', () => {
                  menuFor = null
                  draw()
                  run(api.remove(note.id))
                })
              )
            )
          }
        }
      }
      list.appendChild(card)
    }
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
    if (menuFor && !s.notes.some((n) => n.id === menuFor)) menuFor = null
    draw()
  }
  const off = api.onChange(apply)
  if (typeof off === 'function') offs.push(off)
  Promise.resolve()
    .then(() => api.list())
    .then(apply, fail)
  // A press outside an open ⋯ menu closes it.
  listen(
    doc,
    'mousedown',
    (e) => {
      if (menuFor === null) return
      const t = e && e.target
      if (t && typeof t.closest === 'function' && t.closest('.cc-kit-note-menu, .cc-kit-note-more')) return
      menuFor = null
      draw()
    },
    offs
  )
  const view = doc.defaultView || globalThis
  if (typeof view.setInterval === 'function') {
    const tick = view.setInterval(() => {
      for (const [small, by, at] of times) setText(small, [by, noteTime(at, now())].filter(Boolean).join(' · '))
    }, TIME_TICK_MS)
    offs.push(() => view.clearInterval(tick))
  }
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
   * The note box under a selection: its quote, a field, Cancel and Add note. Add note (or Enter) writes the note with the
   * text typed; with nothing typed it does nothing (Add note stays disabled), so a slip of Enter never stores a note
   * that says nothing. A quote alone still reaches Claude through the selection's Discuss, which adds it on purpose.
   * The box stays until the app has it, so a refusal shows here with the text kept. Esc
   * never reaches the page (the app closes the whole window on it), so Cancel and a click outside are the ways out.
   */
  const noteAt = (sel, rect) => {
    if (!canWrite || !sel || typeof sel.quote !== 'string' || !sel.quote) return
    closeBox()
    const boxOffs = []
    const input = h(doc, 'textarea', { class: 'cc-kit-input', rows: '3', 'aria-label': 'Note', placeholder: 'Your note on this part… (Enter to add)' })
    const boxError = h(doc, 'p', { class: 'cc-kit-error-line', role: 'alert', hidden: true })
    const add = h(doc, 'button', { type: 'button', class: 'cc-kit-primary' }, 'Add note')
    const cancel = h(doc, 'button', { type: 'button', class: 'cc-kit-ghost' }, 'Cancel')
    const boxEl = h(
      doc,
      'div',
      { class: 'cc-kit-notebox', role: 'dialog', 'aria-label': 'Note on the selection' },
      h(doc, 'div', { class: 'cc-kit-note-q' }, `“${shortQuote(sel.quote)}”`),
      input,
      boxError,
      h(doc, 'div', { class: 'cc-kit-row cc-kit-notebox-row' }, h(doc, 'span', { class: 'cc-kit-grow cc-kit-notebox-hint' }, 'Goes to Claude with Discuss'), cancel, add)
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
    // Disabled while the field is empty (whitespace counts as empty, as the foot field's Add note).
    const syncAdd = () => {
      if (!adding) add.disabled = input.value.trim() === ''
    }
    syncAdd()
    listen(input, 'input', syncAdd, boxOffs)
    const submit = () => {
      if (adding || input.value.trim() === '') return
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
            toast('Note added · it goes to Claude with Discuss', { doc })
          },
          (err) => {
            adding = false
            syncAdd()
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
