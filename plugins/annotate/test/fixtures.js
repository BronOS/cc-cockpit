'use strict'
// Fake Claude Code transcripts in temp dirs, for the Annotate tests. Nothing here reads the real ~/.claude:
// every test passes its own config dir. Line shapes follow Claude Code 2.1.3xx (one content block per
// assistant line, `origin` on the person's prompts). (node --test runs this file too; it has no tests.)
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const made = []
test.after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true })
})

/** A new temp folder, removed after the last test of the file that required this one. */
function tempDir(prefix = 'cc-annotate-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  made.push(dir)
  return dir
}

/** A config dir with a `projects` folder. */
function tempConfig() {
  const dir = tempDir()
  fs.mkdirSync(path.join(dir, 'projects'), { recursive: true })
  return dir
}

let n = 0
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`

/** The person's prompt (a string content with `origin.kind: human`, as Claude Code writes a typed one). */
function prompt(text, extra = {}) {
  return { type: 'user', uuid: uuid(), isSidechain: false, origin: { kind: 'human' }, message: { role: 'user', content: text }, ...extra }
}

/** A user line with no `origin` (an older Claude Code): judged by its text. */
function oldPrompt(text, extra = {}) {
  return { type: 'user', uuid: uuid(), isSidechain: false, message: { role: 'user', content: text }, ...extra }
}

function toolResult(id = 'toolu_1') {
  return { type: 'user', uuid: uuid(), isSidechain: false, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } }
}

/** One assistant line holding one content block. */
function assistantBlock(block, extra = {}) {
  return { type: 'assistant', uuid: uuid(), isSidechain: false, message: { id: 'msg_1', role: 'assistant', content: [block] }, ...extra }
}
const text = (t, extra) => assistantBlock({ type: 'text', text: t }, extra)
const toolUse = (name = 'Read', extra) => assistantBlock({ type: 'tool_use', id: 'toolu_1', name, input: {} }, extra)
const thinking = (t = 'hmm', extra) => assistantBlock({ type: 'thinking', thinking: t }, extra)

const jsonl = (entries) => entries.map((e) => (typeof e === 'string' ? e : JSON.stringify(e))).join('\n') + '\n'

/** Write `<config>/projects/<enc>/<sessionId>.jsonl` and return its path. */
function writeTranscript(config, sessionId, entries, enc = '-work-alpha') {
  const dir = path.join(config, 'projects', enc)
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${sessionId}.jsonl`)
  fs.writeFileSync(file, jsonl(entries))
  return file
}

module.exports = { tempDir, tempConfig, uuid, prompt, oldPrompt, toolResult, assistantBlock, text, toolUse, thinking, jsonl, writeTranscript }
