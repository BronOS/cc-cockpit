// design-next §3 fixture (Task 14 e2e, test/e2e/overlay-toolbar.spec.ts). Every outcome is told
// through ctx.notify, which the e2e reads from the recorded notifications.
//   manual   an html overlay with `ready: 'manual'`; its page calls ccPanel.ready() on { go }
//   release  posts { go } to that page
//   opener   an html overlay with two opener buttons and no type: "Ping" notifies, "Rename"
//            relabels Ping through setButtons; no onDiscuss, so no Discuss button
//   thing    an html overlay of the type `e2e-thing` with an onDiscuss handler (context text); the
//            test.typebuttons fixture adds its type buttons. Its result is told as `thing <json>`.
//   slots    an html overlay of the type `e2e-slots` whose opener buttons fill the labelled and icon slots (Ask; an
//            open-external icon; a missing .svg icon that falls back to its label); test.typebuttons adds a start,
//            a labelled and an icon button to that type. Clicks are told as `slot <id> clicked`.
//   switch   an html overlay of the type `e2e-switch`: the opener's `start` toggle "Issue" (pressed) and a labelled
//            toggle "Ask" that a click flips through setButtons; test.typebuttons adds the toggle "The mail" (not
//            pressed) as a `start` button, so the two halves draw as one segmented control. Its title is a source's
//            name (`titleStyle: 'source'`).
exports.activate = (ctx) => {
  let manual = null
  ctx.commands.register('manual', () => {
    manual = ctx.overlay.start({ kind: 'html', file: 'page.html', title: 'Manual page', ready: 'manual' })
    manual.result.then((r) => ctx.notify(`manual ${JSON.stringify(r)}`))
  })
  ctx.commands.register('release', () => {
    if (manual) manual.post({ go: true })
  })
  ctx.commands.register('opener', () => {
    const handle = ctx.overlay.start({
      kind: 'html',
      file: 'page.html',
      title: 'Opener page',
      buttons: [
        { id: 'ping', label: 'Ping' },
        { id: 'rename', label: 'Rename' }
      ]
    })
    handle.onButton('ping', () => ctx.notify('ping clicked'))
    handle.onButton('rename', () => {
      handle.setButtons([
        { id: 'ping', label: 'Pong', primary: true },
        { id: 'rename', label: 'Renamed', disabled: true }
      ])
    })
    handle.result.then((r) => ctx.notify(`opener ${JSON.stringify(r)}`))
  })
  ctx.commands.register('thing', () => {
    const handle = ctx.overlay.start({
      kind: 'html',
      file: 'page.html',
      title: 'Thing',
      type: { name: 'e2e-thing', data: { id: 't1' } }
    })
    handle.onDiscuss(() => ({ text: 'context from the opener' }))
    handle.result.then((r) => ctx.notify(`thing ${JSON.stringify(r)}`))
  })
  ctx.commands.register('slots', () => {
    const handle = ctx.overlay.start({
      kind: 'html',
      file: 'page.html',
      title: 'Slots',
      type: { name: 'e2e-slots', data: { id: 's1' } },
      buttons: [
        { id: 'ask', label: 'Ask' },
        { id: 'open', label: 'Open in browser', icon: 'open-external', slot: 'icon' },
        { id: 'more', label: 'More actions', icon: 'icons/missing.svg', slot: 'icon' }
      ]
    })
    for (const id of ['ask', 'open', 'more']) handle.onButton(id, () => ctx.notify(`slot ${id} clicked`))
    handle.onDiscuss(() => ({ text: 'slots context' }))
  })
  ctx.commands.register('switch', () => {
    let asking = false
    const buttons = () => [
      { id: 'issue', label: 'Issue WEB-1', slot: 'start', pressed: true },
      { id: 'ask', label: 'Ask', pressed: asking }
    ]
    const handle = ctx.overlay.start({
      kind: 'html',
      file: 'page.html',
      title: '◆ Jira',
      titleStyle: 'source',
      type: { name: 'e2e-switch', data: { id: 'w1' } },
      buttons: buttons()
    })
    handle.onButton('ask', () => {
      asking = !asking
      handle.setButtons(buttons())
      ctx.notify(`ask pressed ${asking}`)
    })
    handle.onDiscuss(() => ({ text: 'switch context' }))
  })
}
