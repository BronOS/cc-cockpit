// Fixture plugin for terminal-buttons.spec.ts: a plugin's side of its terminal buttons. It records every click it hears
// to $HOME/terminal-buttons.json (a temp dir in the e2e run), with the ctx members it was given, so the spec can check
// that a click arrives as { tabId, buttonId } and that nothing lets a plugin press a button.
const fs = require('node:fs')
const path = require('node:path')

exports.activate = (ctx) => {
  const out = path.join(process.env.HOME, 'terminal-buttons.json')
  const seen = { clicks: [], members: typeof ctx.terminalButtons === 'object' ? Object.keys(ctx.terminalButtons) : null }
  const save = () => fs.writeFileSync(out, JSON.stringify(seen))
  save()
  ctx.terminalButtons.onClick((e) => {
    seen.clicks.push(e)
    save()
  })
}
