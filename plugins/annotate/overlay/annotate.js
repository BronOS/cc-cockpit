/* global document, ccKit, annotateReply */
// The overlay page: Claude's last reply as one sanitized Markdown document (reply.js lays it out, the kit
// renders it), a selection menu (Note, Ask about this), and two side tabs: Notes (the Discuss button, the note
// for Claude, which is the notes store's `global`, and the notes list) and Ask (the kit's chat about the reply).
// The host's makePage sends the state to this copy, and again when Claude wrote more in the same turn: then only
// the document and what anchors in it (the notes list, the selection menu) are drawn again; the side tabs, the
// note for Claude and the Ask chat stay mounted (Ask hears its history only on connect). Nothing here posts
// without a click; Discuss sends through core's popover.
const main = document.getElementById('main')
const side = document.getElementById('side')
const line = (text, cls) => {
  const p = document.createElement('p')
  if (cls) p.className = cls
  p.appendChild(document.createTextNode(text))
  return p
}
let init = { access: 'read', tab: 'notes', features: ccKit.features() }
/** The side, mounted once per connection: { notesList, hint, ask, sideTabs, mounted }. */
let shell = null
/** What one state drew: the document, its notes list and its selection menu. */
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
  notesPane.className = 'pane'
  mounted.push(ccKit.mountDiscussButton(notesPane, { label: 'Discuss with Claude' }))
  mounted.push(ccKit.mountGlobalNote(notesPane, { canWrite }))
  const notesList = document.createElement('div')
  notesPane.appendChild(notesList)
  const hint = document.createElement('div')
  notesPane.appendChild(hint)

  const askPane = document.createElement('div')
  askPane.className = 'pane'
  const ask = ccKit.mountAsk(askPane, { about: "About: Claude's last reply", canContinue: init.access === 'owner' && init.features.ask })
  mounted.push(ask)

  const tabs = [{ id: 'notes', label: 'Notes', panel: notesPane }]
  if (ask.el) tabs.push({ id: 'ask', label: 'Ask', panel: askPane })
  const sideTabs = ccKit.mountSideTabs(side, { tabs, selected: init.tab })
  mounted.push(sideTabs)
  return { notesList, hint, ask, sideTabs, mounted }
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
  state(s) {
    const canWrite = init.access !== 'read'
    if (!shell) {
      main.replaceChildren()
      shell = mountShell(canWrite)
    }
    destroy(drawn)
    drawn = []
    main.replaceChildren()
    shell.notesList.replaceChildren()
    shell.hint.replaceChildren()

    if (s && s.cut) main.appendChild(line('This reply is too long to read whole: it shows its end.', 'hint'))
    const box = annotateReply.build(annotateReply.plan(s), document, ccKit.renderMarkdown)
    const rendered = ccKit.renderDocument(main, { html: '' }, { parse: () => box })
    drawn.push(rendered)
    const notes = ccKit.mountNotes(shell.notesList, { canWrite, rendered })
    drawn.push(notes)
    if (!notes.el) shell.hint.appendChild(line('Notes need a newer cc-cockpit.', 'hint'))
    else if (canWrite) shell.hint.appendChild(line('Select a passage of the reply to attach a note to it.', 'hint'))

    const { ask, sideTabs } = shell
    const actions = []
    if (canWrite && notes.el) actions.push({ id: 'note', label: 'Note', run: (sel) => notes.compose(sel) })
    if (ask.el) actions.push({ id: 'ask', label: 'Ask about this', run: (sel) => (sideTabs.select('ask'), ask.setQuote(sel.text), ask.focus()) })
    if (actions.length) drawn.push(ccKit.mountSelectionMenu(rendered, { actions }))
  },
})
