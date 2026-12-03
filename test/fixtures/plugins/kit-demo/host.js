// The overlay kit's demo (task 06): a perView, guests.aware plugin whose page uses every kit component, its host
// the kit's makePage. Its own vendored copy of the kit is in kit/ (test/unit/kit-build.test.ts keeps the bytes equal
// to cc-cockpit's kit/). Open: a document with notes; Open failing: the error state with Try again.
const { makePage } = require('./kit/host/shared-page.js')

const DOC_HTML =
  '<h1>DEMO-1: The quick brown fox</h1>' +
  '<p><span class="lozenge lozenge-success">Done</span> <span class="person">Ann</span></p>' +
  '<dl class="facts"><dt>Status</dt><dd>Done</dd><dt>Link</dt><dd><a href="https://example.com/demo-1">example.com/demo-1</a></dd></dl>' +
  '<p>The quick brown fox jumps over the lazy dog. Select a phrase to note it or ask about it.</p>'
const ORIGINAL_HTML = '<style>.card{border:1px solid #ccc;padding:8px}</style><div class="card"><b>DEMO-1</b> moved to <s>To Do</s> Done</div>'
// A tall designed mail for the measured Original frame: far taller than the window, a folded part that grows it, and
// what a mail must never run (an inline script, an onerror handler, a javascript: link), which the walk drops and both
// policies block.
// Mails sized by the frame's own height, which would resize the measured frame for ever without the script's settle:
// calc(3000px - 100vh), and a min-height media pair.
const LOOP_HTML = '<style>.x{height:calc(3000px - 100vh);background:#e8eef7}</style><div class="x">Sized by the frame.</div><p class="end">The end of the mail.</p>'
const MEDIA_HTML =
  '<style>.x{height:200px;background:#eef7e8}@media (max-height: 999px){.x{height:2000px}}</style><div class="x">Sized by a media query.</div><p class="end">The end of the mail.</p>'
// Three heights in a cycle (media queries on the frame's height): the frame stops at the tallest.
const CYCLE_HTML =
  '<style>.x{height:2000px;background:#f7eee8}@media (min-height: 1000px){.x{height:3000px}}@media (min-height: 2500px){.x{height:600px}}</style><div class="x">Sized in a cycle.</div><p class="end">The end of the mail.</p>'
// A bare mail (plain paragraphs, no design of its own): the paper keeps its margin.
const PLAIN_HTML = '<p>Hi Ann,</p><p>Thanks for the notes on the draft. I will send the next one on Friday.</p><p class="end">The end of the mail.</p>'
const TALL_HTML =
  '<style>body{background:#f4f1ea}.sec{padding:18px 30px;border-bottom:1px solid #e0d9ca;font:15px/1.6 Georgia,serif}</style>' +
  '<div class="sec"><h2>The long tail of small databases</h2></div>' +
  Array.from({ length: 40 }, (_, i) => `<div class="sec"><p>Section ${i + 1}. Most services we looked at keep under 2 GB of data for their whole life.</p></div>`).join('') +
  '<details><summary>More</summary>' + '<p>Folded text.</p>'.repeat(30) + '</details>' +
  '<script>parent.postMessage({ type: "evil", via: "mail-inline" }, "*")</script>' +
  '<img src="data:image/gif;base64,AAAA" onerror="parent.postMessage({ type: \'evil\', via: \'mail-onerror\' }, \'*\')">' +
  '<a href="javascript:parent.postMessage({ type: \'evil\', via: \'mail-href\' }, \'*\')">a link</a>' +
  '<p class="end">The end of the mail.</p>'
const TEXT = 'DEMO-1: The quick brown fox. Done. The quick brown fox jumps over the lazy dog.'

exports.activate = (ctx) => {
  const open = (failing, original = ORIGINAL_HTML) => {
    // The Ask button opens the clicking view's drawer (a read view gets no header buttons: its page has a Notes toggle).
    const handle = ctx.overlay.start({ kind: 'html', file: 'demo.html', title: 'Kit demo', notes: { key: 'demo:DEMO-1' }, buttons: [{ id: 'ask', label: 'Ask' }] })
    const page = makePage(handle, {
      ctx,
      // A guest never gets the original's raw HTML (an example of a projection).
      project: (state, from) => (from.access === 'owner' ? state : { ...state, original: null }),
      tabs: { ids: ['ask', 'notes'], first: 'ask' },
    })
    handle.onButton('ask', (from) => page.drawer(from, { toggle: true }))
    handle.onDiscuss(() => ({ text: TEXT }))
    if (typeof handle.onAsk === 'function') handle.onAsk(() => ({ text: TEXT }))
    const fill = () => page.set({ html: DOC_HTML, original, about: 'About: DEMO-1' }, { document: DOC_HTML })
    if (failing) page.fail('The demo failed on purpose.', { retry: fill })
    else fill()
    page.onMessage((m, from) => ctx.notify(`heard ${JSON.stringify(m)} from ${from.access}`))
    handle.result.then(() => page.dispose(), () => page.dispose())
  }
  ctx.commands.register('open', () => open(false))
  ctx.commands.register('fail', () => open(true))
  ctx.commands.register('tall', () => open(false, TALL_HTML))
  ctx.commands.register('loop', () => open(false, LOOP_HTML))
  ctx.commands.register('media', () => open(false, MEDIA_HTML))
  ctx.commands.register('cycle', () => open(false, CYCLE_HTML))
  ctx.commands.register('plain', () => open(false, PLAIN_HTML))
}
