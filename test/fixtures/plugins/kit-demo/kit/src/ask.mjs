// The Ask chat on the app's Ask API (ccPanel.ask: Claude runs in the app, never in the page or the plugin).
// Answers render as Markdown with no raw HTML (chat-markdown.mjs's tree, built with createElement and text
// nodes); a link shows its full address as text and is not clickable. Nothing goes out without the person's
// click or Enter: Ask, End chat and Continue in a tab are buttons. An answer never fills anything by itself.
import { markdownTree } from './chat-markdown.mjs'
import { clear, env, errorText, h, listen, setText, show } from './dom.mjs'

/** An answer's DOM: allow-listed tags, text nodes only. */
export function renderMarkdown(text, doc = globalThis.document) {
  const frag = doc.createDocumentFragment()
  const build = (children, into) => {
    for (const c of children) {
      if (typeof c === 'string') {
        into.appendChild(doc.createTextNode(c))
        continue
      }
      if (c.tag === 'code') {
        into.appendChild(h(doc, 'code', {}, c.text))
      } else if (c.tag === 'pre') {
        into.appendChild(h(doc, 'pre', {}, h(doc, 'code', {}, c.text)))
      } else if (c.tag === 'br' || c.tag === 'hr') {
        into.appendChild(doc.createElement(c.tag))
      } else if (c.tag === 'a') {
        // Not a link: its text, then its address in full, so the person sees where it goes before copying it.
        const span = h(doc, 'span', { class: 'cc-kit-md-link' })
        build(c.children || [], span)
        if (typeof c.title === 'string' && c.title && span.textContent !== c.title) {
          span.appendChild(h(doc, 'span', { class: 'cc-kit-md-url' }, ` <${c.title}>`))
        }
        into.appendChild(span)
      } else {
        const e = doc.createElement(c.tag === 'root' ? 'div' : c.tag)
        build(c.children || [], e)
        into.appendChild(e)
      }
    }
  }
  build(markdownTree(typeof text === 'string' ? text : '').children, frag)
  return frag
}

// Ready shows nothing: the transcript and the armed Ask say it (the mock-up has no status line at rest).
const PHASES = { starting: 'Starting…', thinking: 'Thinking…', ready: '' }

/** The document's kind as the page names it ('mail', 'issue'): one lowercase word or two, shown as text. */
const WORD = /^[a-z][a-z -]{0,29}$/

/** At most `n` characters, the cut marked with "…". */
const short = (text, n) => (text.length > n ? `${text.slice(0, n - 1)}…` : text)

/** The app's longest Ask quote (shared/ask.ts): a longer selection is cut here, else the SDK refuses the question. */
export const ASK_QUOTE_MAX = 10000

/** The Ask push types (shared/overlay-envelope.ts AskPush), each heard with ccPanel.ask.on(type, fn). */
const ASK_PUSHES = ['history', 'state', 'delta', 'tool', 'answer', 'end']

/**
 * `fn()` as a promise: a synchronous throw (an SDK member missing or refusing its arguments) becomes a rejection, so
 * every click's error reaches the same catch and shows, never escaping the handler silently.
 */
function attempt(fn) {
  try {
    return Promise.resolve(fn())
  } catch (err) {
    return Promise.reject(err)
  }
}

export function mountAsk(container, opts = {}) {
  const { doc, panel } = env(opts)
  const api = panel && panel.ask
  if (!api) return { el: null, destroy() {}, setQuote() {}, setNoteCount() {}, focus() {} }
  const offs = []
  let turns = []
  let open = null // { question, quote?, answer, tools: [], error? } while a turn runs
  let running = false // a chat process is up (a state push came, no end since)
  let phase = null
  let quote = null
  /**
   * Whether the chat has a Claude session to continue, as far as the pushes say (they carry no session id): stored
   * turns not continued elsewhere, or an answer that came. Continue in a tab shows only then (QA F3: before any
   * answer it only ever drew main's "no session to continue yet"); after this view continued, or an end with an
   * error (a resume that failed drops the session), it hides until the next answer.
   */
  let hasSession = false
  /**
   * A turn is running: one this view asked (`open`), another view's streaming here, or main's phase says so (a page
   * loaded mid-turn). Ask waits then: main refuses a question during a turn ("Ask: busy"), and asking used to replace
   * `open`, so the running turn's question was lost and its answer streamed under an empty one (review S-9).
   */
  const busy = () => open !== null || phase === 'starting' || phase === 'thinking'

  const button = (label, onClick, extra = {}) => {
    const b = h(doc, 'button', { type: 'button', ...extra }, label)
    listen(b, 'click', onClick, offs)
    return b
  }
  // The kind of document ('mail', 'issue'): the empty state, the context line and the quote ✕ name it.
  const word = typeof opts.word === 'string' && WORD.test(opts.word) ? opts.word : 'document'
  const empty = h(
    doc,
    'p',
    { class: 'cc-kit-ask-empty' },
    `Ask about this ${word}. Claude reads the whole ${word}; nothing is sent anywhere.`,
    doc.createElement('br'),
    doc.createElement('br'),
    'Select text in it and pick ',
    h(doc, 'b', {}, 'Ask about this'),
    ' to ask about a part.'
  )
  const log = h(doc, 'div', { class: 'cc-kit-ask-log', role: 'log', 'aria-live': 'polite' })
  const status = h(doc, 'p', { class: 'cc-kit-ask-status' })
  const model = h(doc, 'select', { 'aria-label': 'Model' })
  const effort = h(doc, 'select', { 'aria-label': 'Effort' })
  const picks = h(doc, 'span', { class: 'cc-kit-ask-picks', hidden: true }, model, effort)
  const quoteText = h(doc, 'span', { class: 'cc-kit-ask-quote-text' })
  const quoteBox = h(doc, 'div', { class: 'cc-kit-ask-quote', hidden: true }, quoteText)
  const contextText = h(doc, 'span', { class: 'cc-kit-ask-context-text' })
  const context = h(doc, 'div', { class: 'cc-kit-ask-context' }, contextText)
  const input = h(doc, 'textarea', { class: 'cc-kit-input', rows: '3', 'aria-label': 'Ask', placeholder: 'Ask about it…' })
  const error = h(doc, 'p', { class: 'cc-kit-error-line', role: 'alert', hidden: true })
  /** Notes go with a question only when the page's onAsk puts them in (`notesInAsk`); the line says so when there are some. */
  let noteCount = 0
  const syncContext = () => {
    const notesToo = opts.notesInAsk === true && noteCount > 0
    setText(contextText, `Claude gets: the whole ${word}${quote ? ' with this part marked' : ''}${notesToo ? ' and your notes' : ''}`)
    input.setAttribute('placeholder', quote ? 'Ask about the marked part…' : 'Ask about it…')
  }
  const submit = () => {
    const question = input.value.trim()
    if (!question || busy()) return
    const q = quote ? { question, quote } : { question }
    open = { question, ...(quote ? { quote } : {}), ...(model.value ? { model: model.value } : {}), answer: '', tools: [] }
    input.value = ''
    setQuote(null)
    show(error, false)
    draw()
    attempt(() => (running && phase === 'ready' ? api.say(q) : api.start(q))).catch((err) => {
      if (open) {
        open.error = errorText(err, 'Not asked.')
        turns.push(open)
        open = null
        draw()
      }
    })
  }
  const askButton = button('Ask', submit, { class: 'cc-kit-primary' })
  quoteBox.appendChild(
    button('✕', () => setQuote(null), { class: 'cc-kit-ask-quote-x', 'aria-label': `Ask about the whole ${word} instead`, title: `Ask about the whole ${word} instead` })
  )
  listen(
    input,
    'keydown',
    (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        if (typeof e.preventDefault === 'function') e.preventDefault()
        submit()
      }
    },
    offs
  )
  // End chat ends the Claude process (ccPanel.ask.close). The chat keeps its session, so the next question resumes it
  // with the transcript as it is: a quiet button, shown only while a process runs.
  const end = button(
    'End chat',
    () =>
      attempt(() => api.close()).catch((err) => {
        setText(error, errorText(err, 'Not ended.'))
        show(error, true)
      }),
    { class: 'cc-kit-ask-end', title: 'End the Claude process; the next question resumes the chat' }
  )
  // On the line above the box, not in the row: the row stays the mock-up's one line (picks, Continue in a tab, Ask)
  // in the drawer's width while a chat runs.
  context.appendChild(end)
  const cont = button(
    'Continue in a tab',
    () => {
      // The SDK's name (ccPanel.ask.continue, the owner's; the app refuses anyone else).
      attempt(() => api.continue()).then(
        () => {
          hasSession = false
          syncContinue()
        },
        (err) => {
          setText(error, errorText(err, 'Not continued.'))
          show(error, true)
        }
      )
    },
    { class: 'cc-kit-ghost', title: 'Continue this chat in a Claude tab' }
  )
  const syncContinue = () => show(cont, opts.canContinue === true && hasSession)
  /** Ask is off while a turn runs (the question typed meanwhile stays in the box); End chat shows while a chat runs. */
  const syncBusy = () => {
    askButton.disabled = busy()
    show(end, running)
  }
  syncContinue()
  const el = h(
    doc,
    'section',
    { class: 'cc-kit-ask', 'aria-label': 'Ask' },
    h(doc, 'div', { class: 'cc-kit-ask-body' }, empty, log, status, error),
    h(
      doc,
      'div',
      { class: 'cc-kit-ask-foot' },
      quoteBox,
      context,
      input,
      h(doc, 'div', { class: 'cc-kit-ask-row' }, picks, h(doc, 'span', { class: 'cc-kit-ask-actions' }, cont, askButton))
    )
  )

  // A turn is the person's message (its quote above the question) and Claude's (label, tool lines, the answer).
  const turnEl = (t, live) => {
    const box = h(doc, 'div', { class: live ? 'cc-kit-turn cc-kit-turn-live' : 'cc-kit-turn' })
    if (t.question || t.quote) {
      const me = h(doc, 'div', { class: 'cc-kit-msg cc-kit-msg-me' })
      if (t.quote) me.appendChild(h(doc, 'div', { class: 'cc-kit-msg-q' }, short(t.quote, 160)))
      if (t.question) me.appendChild(h(doc, 'div', { class: 'cc-kit-turn-q' }, t.question))
      box.appendChild(me)
    }
    const ai = h(doc, 'div', { class: 'cc-kit-msg cc-kit-msg-ai' }, h(doc, 'div', { class: 'cc-kit-msg-lbl' }, t.model ? `Claude · ${t.model}` : 'Claude'))
    for (const tool of t.tools || []) ai.appendChild(h(doc, 'p', { class: 'cc-kit-turn-tool' }, tool))
    const answer = h(doc, 'div', { class: 'cc-kit-turn-a' })
    answer.appendChild(renderMarkdown(t.answer || '', doc))
    ai.appendChild(answer)
    if (t.error) ai.appendChild(h(doc, 'p', { class: 'cc-kit-error-line', role: 'alert' }, `⚠ ${t.error}`))
    box.appendChild(ai)
    return box
  }
  const draw = () => {
    clear(log)
    for (const t of turns) log.appendChild(turnEl(t, false))
    if (open) log.appendChild(turnEl(open, true))
    show(empty, turns.length === 0 && open === null)
    log.scrollTop = log.scrollHeight
    syncBusy()
  }
  const fillSelect = (select, values, picked, label) => {
    clear(select)
    // The default option is the label alone ("Model", "Effort"): short, so the row keeps one line beside the buttons.
    select.appendChild(h(doc, 'option', { value: '' }, label))
    for (const v of values) select.appendChild(h(doc, 'option', { value: v }, v))
    select.value = typeof picked === 'string' && values.includes(picked) ? picked : ''
  }
  const applyPick = (p) => {
    if (!p || !Array.isArray(p.models) || !Array.isArray(p.efforts)) return
    const strs = (a) => a.filter((v) => typeof v === 'string')
    fillSelect(model, strs(p.models), p.model, 'Model')
    fillSelect(effort, strs(p.efforts), p.effort, 'Effort')
    show(picks, true)
  }
  const pick = () => {
    // Both fields, always: a select on default sends null, which clears that field (the S-8 contract: null clears,
    // undefined keeps, {} is only a read). Sending {} for "both on default" read the saved pick back, so the
    // selects snapped back to it and the default could never be picked again (review S-8).
    const choice = { model: model.value || null, effort: effort.value || null }
    attempt(() => api.pick(choice)).then(applyPick, (err) => {
      setText(error, errorText(err, 'Not changed.'))
      show(error, true)
    })
  }
  listen(model, 'change', pick, offs)
  listen(effort, 'change', pick, offs)

  const onEvent = (ev) => {
    if (!ev || typeof ev !== 'object') return
    switch (ev.type) {
      case 'history':
        turns = Array.isArray(ev.turns)
          ? ev.turns.filter((t) => t && typeof t.question === 'string').map((t) => ({ question: t.question, quote: typeof t.quote === 'string' ? t.quote : undefined, answer: typeof t.answer === 'string' ? t.answer : '', error: typeof t.error === 'string' ? t.error : undefined }))
          : []
        applyPick(ev.pick)
        hasSession = turns.length > 0 && typeof ev.continuedIn !== 'string'
        syncContinue()
        if (typeof ev.continuedIn === 'string') setText(status, 'Continued in a Claude tab.')
        draw()
        return
      case 'state':
        running = true
        phase = ev.phase
        // D15: a notice from main (the owner's chat in a folder Claude Code has not trusted) stays beside the phase.
        setText(status, [PHASES[ev.phase] || '', typeof ev.notice === 'string' ? ev.notice : ''].filter(Boolean).join(' · '))
        syncBusy()
        return
      case 'delta':
        if (typeof ev.text !== 'string') return
        // Another view's question (the owner's chat shows in every owner view): its answer streams here too.
        if (!open) open = { question: '', answer: '', tools: [] }
        open.answer += ev.text
        draw()
        return
      case 'tool':
        if (typeof ev.name !== 'string') return
        if (!open) open = { question: '', answer: '', tools: [] }
        open.tools.push(typeof ev.detail === 'string' && ev.detail ? `Used ${ev.name}: ${ev.detail}` : `Used ${ev.name}`)
        draw()
        return
      case 'answer':
        if (!open) open = { question: '', answer: '', tools: [] }
        if (typeof ev.text === 'string') open.answer = ev.text
        if (typeof ev.error === 'string') open.error = ev.error
        else {
          hasSession = true
          syncContinue()
        }
        turns.push(open)
        open = null
        draw()
        return
      case 'end':
        running = false
        phase = null
        if (ev.error === true) {
          hasSession = false
          syncContinue()
        }
        if (open) {
          open.error = typeof ev.message === 'string' && ev.message ? ev.message : 'The chat ended.'
          turns.push(open)
          open = null
          draw()
        }
        setText(status, typeof ev.message === 'string' ? ev.message : '')
        syncBusy()
        return
      default:
    }
  }
  // One listener per push type: the SDK's ccPanel.ask.on(type, fn) (it throws on any other form). Each push carries
  // its type, so onEvent stays one switch.
  for (const type of ASK_PUSHES) {
    const off = api.on(type, onEvent)
    if (typeof off === 'function') offs.push(off)
  }
  // Reads the lists and the remembered pick; picks nothing.
  Promise.resolve()
    .then(() => api.pick({}))
    .then(applyPick, () => {})

  function setQuote(text) {
    quote = typeof text === 'string' && text.trim() ? text : null
    if (quote && quote.length > ASK_QUOTE_MAX) quote = `${quote.slice(0, ASK_QUOTE_MAX - 1)}…`
    setText(quoteText, quote ? `“${short(quote, 160)}”` : '')
    show(quoteBox, !!quote)
    syncContext()
  }
  container.appendChild(el)
  syncContext()
  draw()
  return {
    el,
    setQuote,
    /** The notes' count (mountNotes' onCount): with `notesInAsk`, the context line adds "and your notes". */
    setNoteCount(n) {
      noteCount = typeof n === 'number' && n > 0 ? n : 0
      syncContext()
    },
    focus() {
      if (typeof input.focus === 'function') input.focus()
    },
    destroy() {
      for (const o of offs.splice(0)) o()
      if (el.parentNode) el.parentNode.removeChild(el)
    },
  }
}
