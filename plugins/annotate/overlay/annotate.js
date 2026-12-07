/* global document, ccKit, ccPanel, annotateReply */
// The overlay page (kit 0.2.0, the mail window's layout): Claude's last reply as one sanitized Markdown document
// (reply.js lays it out, the kit renders it) with the noted passages highlighted, a selection menu (Ask about this,
// Note, Discuss: see discussAction) and a drawer over the right edge, closed until asked for, with two tabs: Notes (the notes, and at
// their foot the field for a note on the whole reply: the note for Claude) and Ask (the kit's chat about the reply).
// Discuss with Claude is core's, in the overlay's header; the header's Notes and Ask buttons open this view's drawer
// (the host's page.drawer, heard by connect's `drawer`).
//
// The host's makePage sends the state to this copy, and again when Claude wrote more in the same turn: then only the
// document and what anchors in it (the notes, the selection menu) are drawn again; the drawer and the Ask chat stay
// mounted (Ask hears its history only on connect). Nothing here sends without a click: Discuss sends through core's
// popover. What the page posts to its host is the drawer's state and the notes' count, for the header buttons.
const main = document.getElementById('main')
const side = document.getElementById('side')
const line = (text, cls) => {
  const p = document.createElement('p')
  if (cls) p.setAttribute('class', cls)
  p.appendChild(document.createTextNode(text))
  return p
}
const panel = () => (typeof ccPanel === 'object' && ccPanel ? ccPanel : null)
const post = (m) => {
  const p = panel()
  if (p && typeof p.post === 'function') p.post(m)
}
const errText = (err) => (err && err.message ? err.message : 'That did not work.')

let init = { access: 'read', tab: 'notes', features: ccKit.features() }
/** Mounted once per connection: { drawer, ask, notesPane, mounted }. */
let shell = null
/** What one state drew: the document, its notes and its selection menu. */
let drawn = []

const destroy = (list) => {
  for (const m of list) m.destroy()
}
const resetAll = () => {
  destroy(drawn)
  drawn = []
  if (shell) destroy(shell.mounted)
  shell = null
  main.replaceChildren()
  side.replaceChildren()
}

function mountShell(canWrite) {
  const mounted = []
  const notesPane = document.createElement('div')
  const askPane = document.createElement('div')
  const ask = canWrite ? ccKit.mountAsk(askPane, { word: 'reply', canContinue: init.access === 'owner' && init.features.ask }) : { el: null, destroy() {} }
  mounted.push(ask)
  const tabs = [{ id: 'notes', label: 'Notes', panel: notesPane }]
  if (ask.el) tabs.push({ id: 'ask', label: 'Ask', panel: askPane })
  // The header's Notes and Ask are drawn pressed while this drawer is open on them (the host keeps one state for
  // every view). The kit reports the drawer closed when it goes away open, so a released copy leaves nothing pressed.
  let open = false
  let drawer = null
  const report = () => post({ type: 'annotate.drawer', open, tab: drawer ? drawer.selected() : null })
  drawer = ccKit.mountSideTabs(side, {
    tabs,
    selected: init.tab,
    drawer: true,
    onOpenChange: (on) => {
      open = on
      report()
    },
    onSelect: () => {
      if (open) report()
    },
  })
  mounted.push(drawer)
  return { drawer, ask, notesPane, mounted }
}

/**
 * A Discuss waiting for its note: the selection and when it was asked (the person writes the note in the box first).
 * Gone on the redraw (the box goes with the notes), on Cancel or a press outside the box, and after PENDING_MS.
 */
let pending = null
const PENDING_MS = 120000

/** Core's Discuss popover, on the reply's tab (the spec's `discuss.tabId`, preselected when the page names nothing). */
function openDiscuss() {
  const p = panel()
  Promise.resolve()
    .then(() => p.overlay.discuss())
    .catch((err) => ccKit.toast(errText(err)))
}

/**
 * The selection's Discuss. The kit's own item opens core's popover on New session and first stores the passage as a
 * note with no text ("(no text)" in Notes). A note on a reply belongs to the tab that wrote it, and a note says
 * something, so this one: a passage already noted opens the popover on the reply's tab at once; one not noted yet
 * opens the note box under it, and the popover follows once the person added the note (Add note, a click). Cancel
 * sends nothing.
 */
function discussAction(notes) {
  const p = panel()
  if (!p || !p.overlay || typeof p.overlay.discuss !== 'function') return null
  return {
    id: 'discuss',
    label: 'Discuss',
    run: (sel) => {
      pending = null
      if (!p.notes || !notes.el || notes.hasNoteAt(sel)) return openDiscuss()
      pending = { sel, at: Date.now() }
      notes.noteAt(sel)
    },
  }
}

/** The note box's note arrived (onCount): the waiting Discuss opens its popover. */
function notesChanged(notes) {
  if (!pending) return
  if (Date.now() - pending.at > PENDING_MS) {
    pending = null
    return
  }
  if (!notes.hasNoteAt(pending.sel)) return
  pending = null
  openDiscuss()
}

/** `node` or an ancestor has class `cls` (a walk: the tests' small DOM has no closest()). */
const within = (node, cls) => {
  for (let n = node; n && n.nodeType === 1; n = n.parentNode) {
    const c = n.getAttribute('class')
    if (c && c.split(' ').includes(cls)) return n
  }
  return null
}
// The person left the note box (a press outside it, or its Cancel): the waiting Discuss is dropped.
document.addEventListener(
  'mousedown',
  (e) => {
    if (!pending) return
    const t = e && e.target
    if (!within(t, 'cc-kit-notebox') || within(t, 'cc-kit-ghost')) pending = null
  },
  true
)

/** The notes' foot field ("A note on the whole reply…"), to carry what is typed there over a redraw. */
function footField(node) {
  if (node.nodeType === 1 && node.nodeName === 'TEXTAREA' && node.getAttribute('aria-label') === 'New note') return node
  for (const c of node.childNodes) {
    const found = footField(c)
    if (found) return found
  }
  return null
}

/** The selection menu's Discuss button (a walk, not a selector: the tests' small DOM has none). */
function findDiscuss(node) {
  if (node.nodeType === 1 && node.nodeName === 'BUTTON' && node.getAttribute('data-action') === 'discuss') return node
  for (const c of node.childNodes) {
    const found = findDiscuss(c)
    if (found) return found
  }
  return null
}

ccKit.connect({
  init(info) {
    init = info
    resetAll()
  },
  loading() {
    resetAll()
    main.appendChild(line('Loading…', 'hint'))
  },
  failed(f) {
    resetAll()
    drawn.push(ccKit.mountError(main, { message: f.message, retry: f.retry }))
  },
  drawer(d) {
    if (!shell) return
    const { drawer } = shell
    // The header button of the tab already open closes the drawer; the other one switches it to its tab.
    if (d.toggle && drawer.isOpen() && (!d.tab || drawer.selected() === d.tab)) drawer.close()
    else drawer.open(d.tab)
  },
  state(s) {
    const canWrite = init.access !== 'read'
    if (!shell) {
      main.replaceChildren()
      shell = mountShell(canWrite)
    }
    const { drawer, ask, notesPane } = shell
    // The notes are drawn again with the document (they anchor in it): what is typed in their foot field and not
    // added yet stays, focus included.
    const oldFoot = footField(notesPane)
    const typed = oldFoot ? { value: oldFoot.value, focused: document.activeElement === oldFoot } : null
    destroy(drawn)
    drawn = []
    pending = null
    main.replaceChildren()

    if (s && s.cut) main.appendChild(line('This reply is too long to read whole: it shows its end.', 'hint'))
    const hint = line('', 'hint')
    main.appendChild(hint)
    const box = annotateReply.build(annotateReply.plan(s), document, ccKit.renderMarkdown)
    const rendered = ccKit.renderDocument(main, { html: '' }, { parse: () => box })
    drawn.push(rendered)
    // (Assigned after the mount: the kit may call onCount from inside mountNotes.)
    let notes = null
    notes = ccKit.mountNotes(notesPane, {
      canWrite,
      rendered,
      word: 'reply',
      access: init.access,
      person: init.person,
      onCount: (n) => {
        drawer.setLabel('notes', ccKit.notesLabel(n))
        post({ type: 'annotate.notes', count: n })
        if (notes) notesChanged(notes)
      },
    })
    drawn.push(notes)
    const foot = typed && typed.value ? footField(notesPane) : null
    if (foot) {
      foot.value = typed.value
      if (typed.focused && typeof foot.focus === 'function') foot.focus()
    }
    if (!notes.el) hint.appendChild(document.createTextNode('Notes need a newer cc-cockpit.'))
    else if (canWrite) hint.appendChild(document.createTextNode('Select a passage to note it, ask about it or discuss it with Claude.'))
    else hint.remove()

    const actions = []
    const discuss = canWrite ? discussAction(notes) : null
    if (discuss) actions.push(discuss)
    const menu = ccKit.mountSelectionMenu(rendered, { canWrite, ask, notes, drawer, discuss: false, actions })
    drawn.push(menu)
    // The kit draws its own items with an icon and a plugin's action without one: give Discuss the kit's arrow
    // (decoration only, the button's name stays "Discuss").
    const b = menu.el && findDiscuss(menu.el)
    if (b) {
      const ico = document.createElement('span')
      ico.setAttribute('class', 'cc-kit-ico')
      ico.setAttribute('aria-hidden', 'true')
      ico.appendChild(document.createTextNode('→'))
      b.insertBefore(ico, b.firstChild)
    }
  },
})
