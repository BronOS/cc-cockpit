// QA harness for the Speak run's real-app journeys (not part of the suite: it runs only with QA_ROOT set). It launches
// the built app with a temp data dir but the person's real HOME, PATH and shell, so Claude tabs run the real `claude` on
// the person's login (haiku turns), links the real plugins (Speak, Inbox, QA's qa-feed and qa-cal), then serves steps:
// each file `<QA_ROOT>/cmd/<n>.js` is the body of an async function of (c, page, expect, ctx) run inside this test, and
// its result (or error) is written to `<QA_ROOT>/out/<n>.json`. A step `return 'quit'` ends the run. The data dir is
// kept, so a later run over the same QA_ROOT starts with the voices already installed.
//
// Never the person's own data dir: CC_COCKPIT_DATA_DIR is always `<QA_ROOT>/data`, which gives the app its own profile
// and single-instance lock.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { HostStatus } from '../../src/main/plugins/host-manager'
import { expect, launchCockpit, test } from './fixtures'

const ROOT = process.env.QA_ROOT
const PLUGINS: Array<[string, string]> = [
  // A pinned copy of the commit under review (QA_SPEAK_DIR), never the live checkout: its merges during the run
  // restarted the worker mid-journey (the worker quits when its code changes) and left the host on older code.
  ['bronos.speak', process.env.QA_SPEAK_DIR || join(homedir(), 'Projects', 'cc-cockpit-speak')],
  ['bronos.inbox', join(homedir(), 'Projects', 'cc-cockpit', '.claude', 'worktrees', 'r005', 'inbox')],
  ['qa.feed', join(homedir(), 'Projects', 'cc-cockpit', '.claude', 'worktrees', 'r005', 'qa', 'qa-feed')],
  ['qa.cal', join(homedir(), 'Projects', 'cc-cockpit', '.claude', 'worktrees', 'r005', 'qa', 'qa-cal')],
  // Autopilot only when asked (round 2, D16): its global rules folder must point at a test folder before it is
  // enabled (plugin-settings.json below), never the person's ~/.config/cc-cockpit-autopilot.
  ...(process.env.QA_AUTOPILOT_DIR ? [['bronos.autopilot', process.env.QA_AUTOPILOT_DIR] as [string, string]] : [])
]

test.skip(!ROOT, 'QA harness: set QA_ROOT')

test('QA real-app harness', async () => {
  test.setTimeout(4 * 3600_000)
  const root = ROOT as string
  const fresh = !existsSync(join(root, 'data'))
  if (fresh) {
    for (const d of ['data', 'home', 'project', 'project2', 'cmd', 'out']) mkdirSync(join(root, d), { recursive: true })
    writeFileSync(
      join(root, 'data', 'app.json'),
      JSON.stringify({
        schemaVersion: 1,
        claudeTabOnOpen: false,
        confirmTabClose: false,
        zoneAutoHide: false,
        webAccess: { enabled: false },
        // `<root>/plugin-settings.json`: app-level plugin settings in place before any plugin is enabled.
        ...(existsSync(join(root, 'plugin-settings.json'))
          ? { pluginSettings: JSON.parse(readFileSync(join(root, 'plugin-settings.json'), 'utf8')) as unknown }
          : {})
      })
    )
  }
  const { cockpit: c, close } = await launchCockpit({
    root,
    env: {
      HOME: homedir(),
      SHELL: process.env.SHELL || '/bin/zsh',
      PATH: process.env.PATH,
      // Haiku for every Claude tab, without `/model`: Claude Code 2.1.332 saves `/model <x>` as the person's default in
      // ~/.claude/settings.json (it did, once, in this run; restored). The env var picks the model and writes nothing.
      ANTHROPIC_MODEL: 'haiku',
      FAKE_CLAUDE_LOG: undefined,
      FAKE_CLAUDE_PASTE_LOG: undefined,
      CC_COCKPIT_SHELL_MIN_LIFE_MS: undefined
    }
  })
  try {
    if (fresh) {
      for (const [id, dir] of PLUGINS) {
        await c.hook('linkPlugin', dir)
        await c.hook('enablePlugin', c.projectDir, id)
      }
    }
    await expect
      .poll(async () => {
        const s = await c.hook<HostStatus>('hostStatus', c.projectDir)
        return s.running && PLUGINS.every(([id]) => s.plugins.some((p) => p.id === id && p.state === 'active'))
      }, { timeout: 60_000 })
      .toBe(true)
    writeFileSync(
      join(root, 'harness.json'),
      JSON.stringify({ dataDir: c.dataDir, projectDir: c.projectDir, project2: realpathSync(join(root, 'project2')), ccc: join(c.dataDir, 'bin', 'ccc'), started: Date.now() })
    )
    const ctx: Record<string, unknown> = {}
    const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor
    const done = new Set(readdirSync(join(root, 'out')))
    for (;;) {
      const next = readdirSync(join(root, 'cmd'))
        .filter((f) => f.endsWith('.js') && !done.has(f.replace(/\.js$/, '.json')))
        .sort((a, b) => Number.parseInt(a) - Number.parseInt(b))[0]
      if (!next) {
        await new Promise((r) => setTimeout(r, 200)) // the harness's own command poll, not a test wait
        continue
      }
      const outName = next.replace(/\.js$/, '.json')
      done.add(outName)
      let result: unknown
      try {
        const body = readFileSync(join(root, 'cmd', next), 'utf8')
        result = { ok: await new AsyncFunction('c', 'page', 'expect', 'ctx', body)(c, c.page, expect, ctx) }
      } catch (e) {
        result = { error: e instanceof Error ? `${e.message}\n${e.stack}` : String(e) }
      }
      writeFileSync(join(root, 'out', outName), JSON.stringify(result, null, 1))
      if ((result as { ok?: unknown }).ok === 'quit') break
    }
  } finally {
    await close({ keepFiles: true })
  }
})
