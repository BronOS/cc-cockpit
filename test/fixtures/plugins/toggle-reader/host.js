// Fixture plugin for tab-toggles.spec.ts: a plugin's side of its tab toggles. It records the replies it is handed, the
// switch ids each sessions list shows it, marker clicks and serverMode, to $HOME/toggle-reader.json (a temp dir in the e2e
// run), and its commands drive busy and unavailable. It never flips a switch: tryWrite records every ctx member named like
// a writer (none should exist).
const fs = require('node:fs')
const path = require('node:path')

exports.activate = (ctx) => {
  const out = path.join(process.env.HOME, 'toggle-reader.json')
  const seen = { replies: [], toggles: [], clicks: [], serverMode: ctx.serverMode }
  const save = () => fs.writeFileSync(out, JSON.stringify(seen))
  save()
  let lastOn
  ctx.sessions.onChange((list) => {
    seen.toggles.push(list.map((s) => s.toggles ?? []))
    lastOn = list.find((s) => (s.toggles ?? []).length > 0)?.tabId
    save()
  })
  ctx.sessions.onReply((r) => {
    seen.replies.push(r)
    save()
  })
  ctx.tabToggles.onMarkerClick((e) => {
    seen.clicks.push(e)
    save()
  })
  ctx.commands.register('busy', () => {
    if (lastOn) ctx.tabToggles.setBusy(lastOn, 'read', true)
  })
  ctx.commands.register('idle', () => {
    if (lastOn) ctx.tabToggles.setBusy(lastOn, 'read', false)
  })
  ctx.commands.register('unavailable', () => ctx.tabToggles.setUnavailable('mark', 'Needs a voice first'))
  ctx.commands.register('available', () => ctx.tabToggles.setUnavailable('mark', null))
  // A Claude tab the plugin opens: it starts with every switch off, whatever the person ticked for new tabs.
  ctx.commands.register('openTab', async () => {
    const opened = await ctx.sessions.open({})
    seen.opened = opened.tabId
    save()
  })
  ctx.commands.register('tryWrite', () => {
    const writers = []
    for (const key of Object.keys(ctx.tabToggles)) if (!['setBusy', 'setUnavailable', 'onMarkerClick'].includes(key)) writers.push(`ctx.tabToggles.${key}`)
    for (const key of Object.keys(ctx.sessions)) if (/toggle/i.test(key)) writers.push(`ctx.sessions.${key}`)
    seen.writers = writers
    save()
  })
}
