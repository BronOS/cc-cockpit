'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const tr = require('../dist/lib/transcript')
const f = require('./fixtures')

const SID = '1b2c3d4e-0000-4000-8000-000000000001'
const lines = (entries) => f.jsonl(entries).trim().split('\n')

test('projectRoots: CLAUDE_CONFIG_DIR (a comma list too), else ~/.claude', () => {
  assert.deepEqual(tr.projectRoots({}, '/home/me'), [path.join('/home/me', '.claude', 'projects')])
  assert.deepEqual(tr.projectRoots({ CLAUDE_CONFIG_DIR: '/c1' }, '/home/me'), [path.join('/c1', 'projects')])
  assert.deepEqual(tr.projectRoots({ CLAUDE_CONFIG_DIR: ' /c1 , /c2,/c1' }, '/home/me'), [path.join('/c1', 'projects'), path.join('/c2', 'projects')])
  assert.deepEqual(tr.projectRoots({ CLAUDE_CONFIG_DIR: ' , ' }, '/home/me'), [path.join('/home/me', '.claude', 'projects')])
})

test('isPrompt: origin.kind decides when present, a real prompt may start with <', () => {
  assert.equal(tr.isPrompt(f.prompt('fix the bug')), true)
  assert.equal(tr.isPrompt(f.prompt('<pasted_content id="x">log</pasted_content> what is this?')), true)
  assert.equal(tr.isPrompt(f.prompt('<task-notification>done</task-notification>', { origin: { kind: 'task-notification' } })), false)
  assert.equal(tr.isPrompt(f.prompt('Another Claude session says hi', { origin: { kind: 'peer' }, isMeta: true })), false)
  // A list content with text blocks (an image beside the text) is a prompt too.
  assert.equal(tr.isPrompt({ type: 'user', origin: { kind: 'human' }, message: { content: [{ type: 'image' }, { type: 'text', text: 'see' }] } }), true)
})

test('isPrompt: tool results, meta, sidechain, compact summaries and other types are not prompts', () => {
  assert.equal(tr.isPrompt(f.toolResult()), false)
  assert.equal(tr.isPrompt(f.prompt('Stop hook feedback: x', { isMeta: true })), false)
  assert.equal(tr.isPrompt(f.prompt('subagent task', { isSidechain: true })), false)
  assert.equal(tr.isPrompt(f.oldPrompt('This session is being continued...', { isCompactSummary: true })), false)
  assert.equal(tr.isPrompt({ type: 'api-request-blob', message: { content: 'fix the bug' } }), false)
  assert.equal(tr.isPrompt(null), false)
  assert.equal(tr.isPrompt({ type: 'user', message: {} }), false)
})

test("isPrompt: with no origin, Claude Code's own markup is not a prompt", () => {
  assert.equal(tr.isPrompt(f.oldPrompt('plain question')), true)
  for (const t of ['<command-name>/model</command-name>', '<local-command-stdout>x</local-command-stdout>', '<bash-input>ls</bash-input>', 'Caveat: the messages below', '  <system-reminder>x</system-reminder>', '   ']) {
    assert.equal(tr.isPrompt(f.oldPrompt(t)), false, t)
  }
  assert.equal(tr.isPrompt({ type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } }), false)
})

test('lastTurn: text blocks in order, tool calls between them mark the next block', () => {
  const last = f.text('All done. Should I also update the docs?')
  const ask = f.prompt('refactor x')
  const turn = tr.lastTurn(
    lines([
      f.prompt('old prompt'),
      f.text('old answer'),
      ask,
      f.thinking(),
      f.text('I will read the file first.'),
      f.toolUse('Read'),
      f.toolResult(),
      f.toolUse('Edit'),
      f.toolResult(),
      f.text('Changed x. Two questions:'),
      f.thinking(),
      last,
      f.toolUse('Bash'),
      f.toolResult(),
    ])
  )
  assert.deepEqual(turn.blocks, [
    { text: 'I will read the file first.', afterTool: false },
    { text: 'Changed x. Two questions:', afterTool: true },
    { text: 'All done. Should I also update the docs?', afterTool: false },
  ])
  // The prompt's uuid: the same however much Claude writes in the turn.
  assert.equal(turn.turnId, ask.uuid)
  assert.equal(tr.lastTurn(lines([ask, f.text('first')])).turnId, ask.uuid)
  assert.ok(last.uuid)
  assert.equal(turn.started, true)
})

test('lastTurn: a reply that starts after tool calls marks its first block', () => {
  const turn = tr.lastTurn(lines([f.prompt('go'), f.toolUse(), f.toolResult(), f.text('Found it.')]))
  assert.deepEqual(turn.blocks, [{ text: 'Found it.', afterTool: true }])
})

test('lastTurn: sidechain lines are skipped, meta and tool-result users do not start a turn', () => {
  const turn = tr.lastTurn(
    lines([
      f.prompt('check the logs'),
      f.text('Looking.'),
      f.toolUse('Agent'),
      f.text('subagent text', { isSidechain: true }),
      f.prompt('subagent prompt', { isSidechain: true }),
      f.toolResult(),
      f.prompt('Stop hook feedback: room message', { isMeta: true }),
      f.oldPrompt('<task-notification>bg job done</task-notification>'),
      f.oldPrompt('[Image: original 100x100]', { isMeta: true }),
      f.text('The logs show a timeout.'),
    ])
  )
  assert.deepEqual(
    turn.blocks.map((b) => b.text),
    ['Looking.', 'The logs show a timeout.']
  )
})

test('lastTurn: an in-progress turn shows what is there, or nothing yet', () => {
  const before = [f.prompt('first'), f.text('first answer')]
  const busy = tr.lastTurn(lines([...before, f.prompt('second'), f.thinking(), f.toolUse()]))
  assert.deepEqual(busy.blocks, [])
  assert.equal(busy.turnId, null)
  const some = tr.lastTurn(lines([...before, f.prompt('second'), f.text('Starting.'), f.toolUse()]))
  assert.deepEqual(some.blocks, [{ text: 'Starting.', afterTool: false }])
})

test('lastTurn: empty input, torn and foreign lines, repeated uuids, blank text', () => {
  assert.deepEqual(tr.lastTurn([]), { blocks: [], turnId: null, started: false })
  const t = f.text('once')
  const turn = tr.lastTurn([
    JSON.stringify(f.prompt('q')),
    '{"type":"assistant","message":{"content":[{"type":"text","text":"to',
    JSON.stringify({ type: 'api-request-blob', message: { content: [{ type: 'text', text: 'blob' }] } }),
    JSON.stringify(t),
    JSON.stringify(t),
    JSON.stringify(f.text('   ')),
    'null',
    '[1,2]',
  ])
  assert.deepEqual(turn.blocks, [{ text: 'once', afterTool: false }])
})

test('lastTurn: no prompt in the lines (or one with no uuid) keys on a hash of the first text block', () => {
  const a = f.text('tail of a long turn')
  const turn = tr.lastTurn(lines([a]))
  assert.equal(turn.started, false)
  assert.match(turn.turnId, /^[0-9a-f]{32}$/)
  // More text in the same turn keeps it.
  assert.equal(tr.lastTurn(lines([a, f.toolUse(), f.text('more')])).turnId, turn.turnId)
  const bare = f.prompt('q')
  delete bare.uuid
  const noUuid = tr.lastTurn(lines([bare, f.text('tail of a long turn')]))
  assert.equal(noUuid.started, true)
  assert.equal(noUuid.turnId, turn.turnId)
})

test('findTranscript: any project folder, a bad id never reaches a path, a symlink is not followed', async () => {
  const config = f.tempConfig()
  const file = f.writeTranscript(config, SID, [f.prompt('q'), f.text('a')], '-Users-me-proj')
  const roots = [path.join(config, 'projects')]
  assert.equal(await tr.findTranscript(SID, roots), file)
  assert.equal(await tr.findTranscript('ffffffff-0000-4000-8000-000000000000', roots), null)
  for (const bad of ['../x', 'a/b', '', '.hidden', 'x'.repeat(200), null]) assert.equal(await tr.findTranscript(bad, roots), null, String(bad))
  assert.equal(await tr.findTranscript(SID, [path.join(config, 'missing')]), null)

  const other = f.tempConfig()
  const link = path.join(other, 'projects', '-p')
  fs.mkdirSync(link, { recursive: true })
  fs.symlinkSync(file, path.join(link, `${SID}.jsonl`))
  assert.equal(await tr.findTranscript(SID, [path.join(other, 'projects')]), null)
})

test('findTranscript: with several roots the newest file wins', async () => {
  const a = f.tempConfig()
  const b = f.tempConfig()
  const old = f.writeTranscript(a, SID, [f.prompt('q')])
  const fresh = f.writeTranscript(b, SID, [f.prompt('q')])
  const past = new Date(Date.now() - 60000)
  fs.utimesSync(old, past, past)
  assert.equal(await tr.findTranscript(SID, [path.join(a, 'projects'), path.join(b, 'projects')]), fresh)
})

test('readTail: a cut drops the partial first line', async () => {
  const dir = f.tempDir()
  const file = path.join(dir, 't.jsonl')
  fs.writeFileSync(file, 'aaaaaaaaaa\nbbbb\ncccc\n')
  assert.deepEqual(await tr.readTail(file, 1000), { lines: ['aaaaaaaaaa', 'bbbb', 'cccc'], cut: false })
  assert.deepEqual(await tr.readTail(file, 12), { lines: ['bbbb', 'cccc'], cut: true })
})

test('readLastReply: statuses, and cut only when the turn started before the tail', async () => {
  const config = f.tempConfig()
  const roots = [path.join(config, 'projects')]
  assert.deepEqual(await tr.readLastReply('../etc', roots), { status: 'bad-session' })
  assert.deepEqual(await tr.readLastReply(SID, roots), { status: 'no-transcript' })
  f.writeTranscript(config, SID, [f.prompt('q'), f.toolUse()])
  assert.deepEqual(await tr.readLastReply(SID, roots), { status: 'no-text' })

  const long = 'x'.repeat(2000)
  f.writeTranscript(config, SID, [f.prompt('q'), f.text(long), f.toolUse(), f.toolResult(), f.text('the end')])
  const whole = await tr.readLastReply(SID, roots)
  assert.equal(whole.status, 'ok')
  assert.equal(whole.cut, false)
  assert.equal(whole.blocks.length, 2)
  const tail = await tr.readLastReply(SID, roots, 1200)
  assert.equal(tail.status, 'ok')
  assert.equal(tail.cut, true)
  assert.deepEqual(tail.blocks, [{ text: 'the end', afterTool: true }])
  // A prompt inside the tail: the whole turn is there, even though the file was cut.
  f.writeTranscript(config, SID, [f.prompt('old'), f.text(long), f.prompt('new'), f.text('short')])
  const fresh = await tr.readLastReply(SID, roots, 1000)
  assert.equal(fresh.cut, false)
  assert.deepEqual(fresh.blocks, [{ text: 'short', afterTool: false }])
})
