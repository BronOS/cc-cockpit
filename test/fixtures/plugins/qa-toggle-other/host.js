// QA fixture for qa-speak-toggles.spec.ts: a second plugin with its own replies switch, beside toggle-reader. It
// records every reply it is handed and the switch ids each sessions list shows it, to $HOME/qa-toggle-other.json, so a
// spec can prove it gets nothing from a tab where only another plugin's switch is on, and never sees that plugin's ids.
const fs = require('node:fs')
const path = require('node:path')

exports.activate = (ctx) => {
  const out = path.join(process.env.HOME, 'qa-toggle-other.json')
  const seen = { replies: [], toggles: [] }
  const save = () => fs.writeFileSync(out, JSON.stringify(seen))
  save()
  ctx.sessions.onChange((list) => {
    seen.toggles.push(list.map((s) => s.toggles ?? []))
    save()
  })
  ctx.sessions.onReply((r) => {
    seen.replies.push(r)
    save()
  })
}
