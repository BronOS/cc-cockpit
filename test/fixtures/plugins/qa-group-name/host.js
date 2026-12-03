// QA fixture (test/e2e/qa-split-rows.spec.ts): $HOME/into.json holds the open's options (into, groupName, focus), passed
// through untouched so that a wrong type reaches the app; what came back, or the error, is appended to $HOME/into.log.
const fs = require('node:fs')
const path = require('node:path')

const home = process.env.HOME

exports.activate = (ctx) => {
  ctx.commands.register('open', async () => {
    const log = (entry) => fs.appendFileSync(path.join(home, 'into.log'), JSON.stringify(entry) + '\n')
    try {
      log({ result: await ctx.sessions.openShell(JSON.parse(fs.readFileSync(path.join(home, 'into.json'), 'utf8'))) })
    } catch (err) {
      log({ error: String(err && err.message) })
    }
  })
}
