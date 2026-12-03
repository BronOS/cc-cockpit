/* global document, ccKit */
// Every kit component on one page (task 06's demo): the renderer with a selection menu (Ask about this, Note, Discuss)
// and note highlights, the Original frame, the Discuss button, the drawer (Ask · Notes, with Notes' own field for a
// note on the whole document) and the error state. The host's makePage sends the state, and its header Ask button opens this view's
// drawer (page.drawer). A read copy gets no header buttons, so it has its own Notes toggle. Nothing here posts without
// a click.
const main = document.getElementById('main')
const side = document.getElementById('side')
let mounted = []
let drawer = null
const reset = () => {
  for (const m of mounted) m.destroy()
  mounted = []
  drawer = null
  main.replaceChildren()
  side.replaceChildren()
}
let init = { access: 'read', tab: 'notes', features: ccKit.features() }

ccKit.connect({
  init(info) {
    init = info
  },
  loading() {
    reset()
    main.appendChild(document.createTextNode('Loading…'))
  },
  failed(f) {
    reset()
    mounted.push(ccKit.mountError(main, { message: f.message, retry: f.retry }))
  },
  drawer(d) {
    if (!drawer) return
    if (d.toggle && drawer.isOpen()) drawer.close()
    else drawer.open(d.tab)
  },
  state(s) {
    reset()
    const canWrite = init.access !== 'read'
    if (!canWrite) {
      const toggle = document.createElement('button')
      toggle.type = 'button'
      toggle.className = 'notes-toggle'
      toggle.appendChild(document.createTextNode('Notes'))
      toggle.addEventListener('click', () => drawer && (drawer.isOpen() ? drawer.close() : drawer.open('notes')))
      main.appendChild(toggle)
    }
    const doc = ccKit.renderDocument(main, { html: s.html })
    mounted.push(doc)
    mounted.push(ccKit.mountDiscussButton(main))
    if (s.original) mounted.push(ccKit.mountOriginal(main, { html: s.original, title: 'Original' }))

    const notesPane = document.createElement('div')
    const notes = ccKit.mountNotes(notesPane, {
      canWrite,
      rendered: doc,
      word: 'document',
      access: init.access,
      person: init.person,
      onCount: (n) => drawer && drawer.setLabel('notes', ccKit.notesLabel(n)),
    })
    mounted.push(notes)
    const askPane = document.createElement('div')
    const ask = canWrite ? ccKit.mountAsk(askPane, { word: 'document', canContinue: init.access === 'owner' && init.features.ask }) : { el: null, destroy() {} }
    mounted.push(ask)
    const tabs = []
    if (ask.el) tabs.push({ id: 'ask', label: 'Ask', panel: askPane })
    tabs.push({ id: 'notes', label: 'Notes', panel: notesPane })
    drawer = ccKit.mountSideTabs(side, { tabs, selected: init.tab, drawer: true })
    mounted.push(drawer)
    const count = notes.state() ? notes.state().notes.length : 0
    if (count) drawer.setLabel('notes', ccKit.notesLabel(count))

    mounted.push(ccKit.mountSelectionMenu(doc, { canWrite, ask, notes, drawer }))
  },
})
