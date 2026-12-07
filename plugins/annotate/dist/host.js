'use strict'
// Annotate for cc-cockpit: Claude's last reply in a large overlay, where the person selects passages and
// attaches notes ("this part needs this change", "my answer to that question"), writes one note for Claude
// about the whole reply, and sends it all back to the Claude tab with the app's Discuss with Claude.
//
// Two ways in, both ending in annotate(tabId):
// - the terminal button "Annotate last reply" core draws in each Claude pane of the owner's desktop window
//   (`contributes.terminalButtons`, `ctx.terminalButtons.onClick`; an older app has neither);
// - the command "Annotate: Annotate last reply", on the window's selected Claude tab (every view, browsers too).
//
// Owner only: the reply is the owner's Claude session, so even when the owner shows Annotate to guests, a guest's
// command is refused and a guest's copy of the overlay is hidden from it at connect (never sent the reply).
//
// The reply is read from Claude Code's transcript (lib/transcript.js). The notes are the app's (`notes: { key }`,
// one key per session and turn, lib/note-keys.js); core adds them to the Discuss text, so onDiscuss only says what
// they are about. The page is drawn with the vendored overlay kit (kit/, 0.2.0: the mail window's layout); the kit's
// host helper keeps the state and replays it to every view's copy. Discuss with Claude is core's header button; its
// main part sends to the reply's tab and its ▾ lists the tab first (`discuss: { tabId, main: 'tab' }`); the header's
// Notes and Ask open the clicking view's drawer.
//
// Plain JavaScript host, no build.

const transcript = require('./lib/transcript')
const { noteKey, keyIndex } = require('./lib/note-keys')
const { makePage } = require('../kit/host/shared-page.js')

const OVERLAY_FILE = 'overlay/annotate.html'
const BUTTON_ID = 'annotate'
const COMMAND_ID = 'annotate-last-reply'
const TITLE_MAX = 120
const ABOUT_MAX = 200
const TITLE = "Claude's last reply"
const DISCUSS_TEXT = 'My notes on your last reply. Each note quotes the passage it is about.'

/** The notice texts, one place (the tests compare them). */
const SAY = {
  noTab: 'That Claude tab is gone.',
  noActive: 'Select a Claude tab first: Annotate opens its last reply.',
  noSession: 'This Claude tab has no session yet. Try again once Claude has replied.',
  noTranscript: "Could not find this session's transcript in Claude Code's folder.",
  noText: 'Claude has not written any text in its last reply yet.',
  ownerOnly: "Annotate opens the owner's Claude replies: it is not available to guests.",
}

/**
 * A guest's `from` (main's word: a copy's connect, a message, Discuss, Ask, a command run). Absent or without
 * `access` is an older app, which has no guests at all; anything but 'owner' is a guest.
 */
const isGuest = (from) => from !== null && typeof from === 'object' && 'access' in from && from.access !== 'owner'

/**
 * The overlay handle as the kit's page helper sees it: the owner's copies only. A guest's copy is hidden from it the
 * moment it connects (`handle.hide`, for the overlay's life) and the kit never hears it, so it is never sent the
 * reply; a guest's message is dropped. Own properties over the real handle (which may be frozen), the rest
 * delegated.
 */
function ownerOnlyHandle(handle, log) {
  if (typeof handle.onConnect !== 'function') return handle
  handle.onConnect((from) => {
    if (!isGuest(from)) return
    try {
      if (typeof handle.hide === 'function') handle.hide({ copy: from.copy })
    } catch (err) {
      log(`could not hide a guest's copy: ${errText(err)}`)
    }
  })
  const view = Object.create(handle)
  const only = (method, at) => (fn) =>
    handle[method]((...args) => (isGuest(args[at]) ? undefined : fn(...args)))
  for (const [method, at] of [['onConnect', 0], ['onDisconnect', 0], ['onMessage', 1]]) {
    if (typeof handle[method] === 'function') Object.defineProperty(view, method, { value: only(method, at) })
  }
  return view
}

const errText = (err) => (err && err.message ? err.message : String(err))

/** The drawer's tabs, as the page names them (overlay/annotate.js), and the header button of each. */
const DRAWER_TABS = ['notes', 'ask']
const MAX_COUNT = 10000

/**
 * The header's Notes and Ask from what the owner's copies reported: Notes shows the notes' count (the drawer tab's
 * label, the kit's notesLabel), and a button is pressed while a copy's drawer is open on its tab (the newest report
 * wins; a copy that went away counts as closed).
 */
function headerButtons(ui) {
  const open = [...ui.open.values()]
  const on = open.length ? open[open.length - 1] : null
  return [
    { id: 'notes', label: ui.count > 0 ? `Notes ${ui.count}` : 'Notes', pressed: on === 'notes' },
    { id: 'ask', label: 'Ask', pressed: on === 'ask' },
  ]
}

/**
 * Keep the header buttons in step with the page (owner copies only: `owned` is ownerOnlyHandle's view). The page
 * posts `{ type: 'annotate.drawer', open, tab }` and `{ type: 'annotate.notes', count }`; anything else is ignored.
 * Labels only: nothing the page posts reaches Claude or opens anything.
 */
function trackHeader(handle, owned, page) {
  const ui = { open: new Map(), count: 0 }
  let shown = JSON.stringify(headerButtons(ui))
  const update = () => {
    const next = headerButtons(ui)
    const text = JSON.stringify(next)
    if (text === shown || typeof handle.setButtons !== 'function') return
    shown = text
    handle.setButtons(next)
  }
  page.onMessage((m, from) => {
    if (!m || typeof m !== 'object' || !from || typeof from.copy !== 'string') return
    if (m.type === 'annotate.drawer') {
      ui.open.delete(from.copy)
      if (m.open === true && DRAWER_TABS.includes(m.tab)) ui.open.set(from.copy, m.tab)
      update()
    } else if (m.type === 'annotate.notes' && Number.isInteger(m.count) && m.count >= 0 && m.count <= MAX_COUNT) {
      ui.count = m.count
      update()
    }
  })
  if (typeof owned.onDisconnect === 'function') {
    owned.onDisconnect((from) => {
      if (from && ui.open.delete(from.copy)) update()
    })
  }
}

/** The overlay's title and its `about`: the tab's name or topic when it has one, nothing in its place when not. */
function titleOf(tab) {
  const name = typeof tab.name === 'string' && tab.name.trim() ? tab.name.trim() : typeof tab.title === 'string' ? tab.title.trim() : ''
  const title = (name ? `${TITLE} · ${name}` : TITLE).slice(0, TITLE_MAX)
  const about = (name ? `${TITLE} in the Claude tab "${name}"` : TITLE).slice(0, ABOUT_MAX)
  return { title, about }
}

/**
 * Wire the plugin to `ctx`. `opts` is for tests: `env` and `home` (where the transcripts are), `keep` (notes
 * keys kept). Returns `{ annotate, annotateActive }`, both resolving when the work is done.
 */
function createAnnotate(ctx, opts = {}) {
  const roots = () => transcript.projectRoots(opts.env || process.env, opts.home)
  /** key -> { handle, page, tabId, text } of each overlay on screen. */
  const open = new Map()
  /** tabId -> the key of the overlay last opened for it. */
  const byTab = new Map()
  /** Tabs whose click is being handled (a double click opens one overlay). */
  const busy = new Set()
  const keys = keyIndex(ctx, { keep: opts.keep, isOpen: (k) => open.has(k) })

  const say = async (text) => {
    try {
      await ctx.notify(text, { title: 'Annotate' })
    } catch (err) {
      ctx.log.warn(`notify failed: ${errText(err)}`)
    }
  }

  /** What the page gets and what Ask and the link check read: the reply's blocks and their joined text. */
  const content = (reply) => {
    const text = reply.blocks.map((b) => b.text).join('\n\n')
    return { text, state: { blocks: reply.blocks, cut: reply.cut === true } }
  }

  const show = (tab, reply) => {
    const key = noteKey(tab.sessionId, reply.turnId)
    // The same turn (same prompt): Claude may have written more since. Keep the overlay and its notes, draw the
    // newer reply in every copy, and bring it to the front.
    const live = open.get(key)
    if (live) {
      const c = content(reply)
      live.text = c.text
      live.page.set(c.state, { document: c.text })
      live.handle.focus()
      return
    }
    // A new turn of the same tab replaces the older turn's overlay (its notes stay under the old key).
    const older = byTab.get(tab.tabId)
    if (older && open.has(older)) open.get(older).handle.close()

    const { title, about } = titleOf(tab)
    const c = content(reply)
    const handle = ctx.overlay.start({
      kind: 'html',
      file: OVERLAY_FILE,
      title,
      about,
      size: 'large',
      notes: { key },
      // The header's main part sends to this tab (an older app ignores `main` and starts a new session there).
      discuss: { tabId: tab.tabId, main: 'tab' },
      buttons: headerButtons({ open: new Map(), count: 0 }),
    })
    const owned = ownerOnlyHandle(handle, (t) => ctx.log.warn(t))
    const page = makePage(owned, { ctx, tabs: { ids: DRAWER_TABS, first: 'notes' } })
    trackHeader(handle, owned, page)
    // The header's Notes and Ask open (or close) the drawer of the view that clicked; a guest's click does nothing.
    if (typeof handle.onButton === 'function') {
      for (const tabName of DRAWER_TABS) {
        handle.onButton(tabName, (from) => (isGuest(from) ? undefined : page.drawer(from, { tab: tabName, toggle: true })))
      }
    }
    const entry = { handle, page, tabId: tab.tabId, text: c.text }
    // A guest never has a copy (hidden at connect); refused here as well, so nothing of the reply reaches one.
    handle.onDiscuss((from) => {
      if (isGuest(from)) throw new Error(SAY.ownerOnly)
      return { text: DISCUSS_TEXT }
    })
    if (typeof handle.onAsk === 'function') handle.onAsk((from) => (isGuest(from) ? null : { text: entry.text }))
    page.set(c.state, { document: c.text })
    open.set(key, entry)
    byTab.set(tab.tabId, key)
    const done = () => {
      page.dispose()
      if (open.get(key) && open.get(key).handle === handle) open.delete(key)
      if (byTab.get(tab.tabId) === key) byTab.delete(tab.tabId)
    }
    handle.result.then(done, (err) => {
      done()
      ctx.log.warn(`the overlay failed: ${errText(err)}`)
      return say(`Could not open the reply: ${errText(err)}`)
    })
    keys.touch(key)
  }

  /** Open (or focus) the last reply of the Claude tab `tabId` of this window. */
  const annotate = async (tabId) => {
    if (typeof tabId !== 'string' || busy.has(tabId)) return
    busy.add(tabId)
    try {
      const sessions = await ctx.sessions.list()
      const tab = (Array.isArray(sessions) ? sessions : []).find((s) => s && s.tabId === tabId)
      if (!tab) return await say(SAY.noTab)
      if (!tab.sessionId) return await say(SAY.noSession)
      const reply = await transcript.readLastReply(tab.sessionId, roots())
      if (reply.status === 'no-text') return await say(SAY.noText)
      if (reply.status !== 'ok') return await say(SAY.noTranscript)
      show(tab, reply)
    } catch (err) {
      ctx.log.warn(`annotate failed: ${errText(err)}`)
      await say(`Could not open the reply: ${errText(err)}`)
    } finally {
      busy.delete(tabId)
    }
  }

  /** The command: the window's selected Claude tab. */
  const annotateActive = async () => {
    const sessions = await ctx.sessions.list()
    const active = (Array.isArray(sessions) ? sessions : []).find((s) => s && s.active === true)
    if (!active) return say(SAY.noActive)
    return annotate(active.tabId)
  }

  return { annotate, annotateActive, open, say }
}

exports.activate = (ctx) => {
  const a = createAnnotate(ctx)
  // Returned promises keep the click's view for the calls made meanwhile (focus, notify), as the API asks.
  // `from` is main's word on who ran it (an older app passes none and has no guests): a guest is refused.
  ctx.commands.register(COMMAND_ID, (from) => (isGuest(from) ? a.say(SAY.ownerOnly) : a.annotateActive()))
  if (typeof ctx.terminalButtons === 'object' && ctx.terminalButtons && typeof ctx.terminalButtons.onClick === 'function') {
    ctx.terminalButtons.onClick(({ tabId, buttonId }) => (buttonId === BUTTON_ID ? a.annotate(tabId) : undefined))
  }
}

exports.deactivate = () => {}

exports._test = { createAnnotate, ownerOnlyHandle, isGuest, headerButtons, titleOf, SAY, DISCUSS_TEXT, OVERLAY_FILE, BUTTON_ID, COMMAND_ID }
