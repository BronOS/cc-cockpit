// The side column's tabs (Details · Ask, a plugin's Reply). D7: the first tab is the last one the owner chose
// (makePage keeps it, from the { type: 'cc-kit.tab' } a click posts here) or the page's pick (a draft opens Reply).
// Under 700 px the bar sits at the bottom and a chosen tab opens full height with "← Back" (cc-kit.css).
//
// Drawer mode (`drawer: true`, the mail window's Ask / Notes / Reply): closed at mount, 380 px fixed at the right edge
// when open (full width under 700 px); the root gets `cc-kit-drawer-pushed` while it is open, so the page's column
// reflows beside it (cc-kit.css); a ✕ in the tab bar closes it.
// It opens only from the page's code (the host's Ask button through connect()'s `drawer` handler, the selection
// menu's Ask about this). The tab it opens on is the remembered last used one; whether it is open is never
// remembered (each view, each window starts closed).
import { env, h, listen, setText, show, toggleClass } from './dom.mjs'

const TAB_ID = /^[a-z][a-z0-9-]{0,39}$/

export function mountSideTabs(container, opts = {}) {
  const { doc, panel } = env(opts)
  const offs = []
  const drawer = opts.drawer === true
  const tabs = (Array.isArray(opts.tabs) ? opts.tabs : []).filter((t) => t && TAB_ID.test(t.id) && t.panel)
  const bar = h(doc, 'div', { class: 'cc-kit-tabbar', role: 'tablist' })
  const back = h(doc, 'button', { type: 'button', class: 'cc-kit-tab-back' }, '← Back')
  const body = h(doc, 'div', { class: 'cc-kit-tabbody' }, drawer ? null : back)
  const el = h(doc, 'div', { class: drawer ? 'cc-kit-tabs cc-kit-drawer' : 'cc-kit-tabs' }, bar, body)
  const buttons = new Map()
  let current = null
  // The tab the person last chose (a click), else the page's pick: where the drawer opens when no tab is named. Not
  // the current one: Ask about this selects Ask by code, and the next Ask button press must still open on Notes when
  // that was the person's last choice.
  let chosen = null
  let open = false

  const select = (id, byUser = false) => {
    if (!buttons.has(id)) return
    current = id
    for (const t of tabs) {
      const on = t.id === id
      const b = buttons.get(t.id)
      b.setAttribute('aria-selected', on ? 'true' : 'false')
      b.setAttribute('tabindex', on ? '0' : '-1')
      toggleClass(b, 'cc-kit-tab-on', on)
      show(t.panel, on)
    }
    if (!drawer) toggleClass(el, 'cc-kit-tabs-open', byUser)
    if (typeof opts.onSelect === 'function') opts.onSelect(id, byUser)
  }
  /**
   * The drawer going away open says so (onOpenChange(false, false)): a page that told its host "open" (the header's
   * Ask drawn pressed) must not leave it pressed after its copy is released or the page unloads.
   */
  const goneClosed = () => {
    if (!drawer || !open) return
    open = false
    show(el, false)
    toggleClass(el, 'cc-kit-drawer-open', false)
    if (doc.documentElement) toggleClass(doc.documentElement, 'cc-kit-drawer-pushed', false)
    if (typeof opts.onOpenChange === 'function') opts.onOpenChange(false, false)
  }
  const setOpen = (on, byUser) => {
    if (!drawer || on === open) return
    open = on
    show(el, on)
    toggleClass(el, 'cc-kit-drawer-open', on)
    // The page's column moves aside for it (wider than 700 px): the document reflows beside the drawer, never under it.
    if (doc.documentElement) toggleClass(doc.documentElement, 'cc-kit-drawer-pushed', on)
    if (typeof opts.onOpenChange === 'function') opts.onOpenChange(on, byUser)
  }
  for (const t of tabs) {
    const b = h(doc, 'button', { type: 'button', role: 'tab', class: 'cc-kit-tab', 'data-tab': t.id }, String(t.label))
    listen(
      b,
      'click',
      () => {
        chosen = t.id
        select(t.id, true)
        // The person chose it: the host keeps it as the last used tab (the owner's views only).
        if (panel && typeof panel.post === 'function') panel.post({ type: 'cc-kit.tab', tab: t.id })
      },
      offs
    )
    buttons.set(t.id, b)
    bar.appendChild(b)
    t.panel.setAttribute('role', 'tabpanel')
    body.appendChild(t.panel)
  }
  if (drawer) {
    bar.appendChild(h(doc, 'span', { class: 'cc-kit-grow' }))
    const x = h(doc, 'button', { type: 'button', class: 'cc-kit-drawer-close', 'aria-label': 'Close', title: 'Close' }, '✕')
    listen(x, 'click', () => setOpen(false, true), offs)
    bar.appendChild(x)
    // Closed at mount, every time: the open state is the view's, never remembered.
    show(el, false)
    // The page unloading (its copy released, a reload) reports the open drawer closed too, as destroy does; a browser
    // that is simply gone runs nothing, so the host still has to forget a view it no longer hears from.
    const view = doc.defaultView
    if (view && typeof view.addEventListener === 'function') listen(view, 'pagehide', goneClosed, offs)
  } else {
    listen(back, 'click', () => toggleClass(el, 'cc-kit-tabs-open', false), offs)
  }
  const openOn = (tab) => {
    const id = typeof tab === 'string' && buttons.has(tab) ? tab : chosen
    if (id && id !== current) select(id, false)
    setOpen(true, false)
  }
  container.appendChild(el)
  const first = typeof opts.selected === 'string' && buttons.has(opts.selected) ? opts.selected : tabs.length ? tabs[0].id : null
  if (first) select(first, false)
  chosen = first
  return {
    el,
    select: (id) => select(id, false),
    selected: () => current,
    /**
     * Drawer: opens on `tab` when it is one of the tabs, else on the tab the person last chose. Without drawer mode:
     * selects.
     */
    open(tab) {
      openOn(tab)
    },
    close: () => setOpen(false, false),
    toggle: () => (open ? setOpen(false, false) : openOn()),
    isOpen: () => (drawer ? open : true),
    /** A tab's label after mount ("Notes 2"); text only. */
    setLabel(id, label) {
      const b = buttons.get(id)
      if (b) setText(b, String(label))
    },
    destroy() {
      for (const o of offs.splice(0)) o()
      goneClosed()
      if (el.parentNode) el.parentNode.removeChild(el)
    },
  }
}
