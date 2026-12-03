// design-next §3.3 fixture: ctx.overlay.buttons for the `e2e-thing` type (and one button per header slot for
// `e2e-slots`, below). Four buttons, so with an
// opener's four the toolbar folds into "…": "Mark" flips to "Unmark" after a click (main asks
// again once the click settled) and takes 300 ms (busy meanwhile); "Close it" answers
// { close: true }. Each run reports what it was told through ctx.notify (the e2e reads it).
exports.activate = (ctx) => {
  let marked = false
  ctx.overlay.buttons('e2e-thing', (o) => [
    {
      id: 'mark',
      label: marked ? 'Unmark' : 'Mark',
      run: async (info) => {
        await new Promise((resolve) => setTimeout(resolve, 300))
        marked = !marked
        ctx.notify(`ran mark on ${JSON.stringify(info.type.data)} from ${info.opener}`)
      }
    },
    { id: 'alpha', label: 'Alpha', run: () => ctx.notify('ran alpha') },
    { id: 'beta', label: 'Beta', disabled: o.type.data === null, run: () => ctx.notify('ran beta') },
    { id: 'close', label: 'Close it', run: () => ({ close: true }) }
  ])
  // One button in each header slot for the `e2e-slots` type (overlay-toolbar's "slots").
  ctx.overlay.buttons('e2e-slots', () => [
    { id: 'mail', label: 'The mail', slot: 'start', run: () => ctx.notify('slot mail clicked') },
    { id: 'done', label: 'Done', run: () => ctx.notify('slot done clicked') },
    { id: 'read', label: 'Mark read', icon: 'check', slot: 'icon', run: () => ctx.notify('slot read clicked') }
  ])
  // The other half of overlay-toolbar's "switch": a start toggle, not pressed (this window is the issue).
  // Its click answers a notice the first time and throws a refusal the next: core shows both in the clicking view.
  let mailClicks = 0
  ctx.overlay.buttons('e2e-switch', () => [
    {
      id: 'mail',
      label: 'The mail',
      slot: 'start',
      pressed: false,
      run: () => {
        mailClicks += 1
        if (mailClicks > 1) throw new Error('Only the owner can switch to the mail')
        void ctx.notify('switch mail clicked')
        return { notice: 'Marked unread' }
      }
    }
  ])
}
