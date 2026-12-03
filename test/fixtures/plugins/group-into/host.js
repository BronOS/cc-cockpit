// `into` fixture (test/e2e/tab-groups.spec.ts; design-tab-groups.md, the plugin option). The test writes the anchor
// tab's id to $HOME/anchor.txt; each command opens tabs into the anchor's tab group and appends what came back, or the
// error, as one JSON line to $HOME/into.log. `focus: true` is passed where noted: a placed `into` must still never be
// shown or take the person's keys. The result's `placed` is passed through untouched.
const fs = require('node:fs')
const path = require('node:path')

const home = process.env.HOME
const anchor = () => fs.readFileSync(path.join(home, 'anchor.txt'), 'utf8').trim()
const log = (entry) => fs.appendFileSync(path.join(home, 'into.log'), JSON.stringify(entry) + '\n')

exports.activate = (ctx) => {
  const run = (name, open) =>
    ctx.commands.register(name, async () => {
      try {
        log({ command: name, result: await open() })
      } catch (err) {
        log({ command: name, error: String(err && err.message) })
      }
    })
  run('open-shell', () => ctx.sessions.openShell({ focus: true, into: anchor() }))
  run('open-command', () =>
    ctx.sessions.openCommand({ argv: ['sh', '-c', 'echo "into-$((3+4))"; sleep 120'], title: 'Into', focus: true, into: anchor() })
  )
  // Back to back, no wait between calls; `count` (at most 20, so a broken cap cannot loop) from $HOME/count.txt. One
  // log line with every `placed`.
  ctx.commands.register('open-many', async () => {
    const count = Math.min(20, Number(fs.readFileSync(path.join(home, 'count.txt'), 'utf8').trim()))
    const placed = []
    try {
      for (let i = 0; i < count; i++) placed.push((await ctx.sessions.openShell({ into: anchor() })).placed)
      log({ command: 'open-many', placed })
    } catch (err) {
      log({ command: 'open-many', placed, error: String(err && err.message) })
    }
  })
  run('open-with-beside', () => ctx.sessions.openShell({ into: anchor(), beside: anchor() }))
  run('open-unknown', () => ctx.sessions.openShell({ into: 'no-such-tab-id' }))
  run('open-beside-member', () => ctx.sessions.openShell({ beside: anchor(), focus: true }))
}
