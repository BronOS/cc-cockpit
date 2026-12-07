'use strict'
// Claude's last reply, read from Claude Code's own transcript. Layout (Claude Code 2.x, the same as the
// Usage plugin reads):
//
//   <config>/projects/<encoded cwd>/<sessionId>.jsonl
//
// `<config>` is $CLAUDE_CONFIG_DIR (a comma-separated list is read as several, as Claude Code's own tools
// do), else ~/.claude. One JSON object per line. Lines of other top-level types (`api-request-blob`,
// `attachment`, `system`, ...) are skipped; some carry a `message.content` too, so the type is matched
// strictly. An assistant line holds one content block (text, thinking, tool_use) of an API message.
//
// The files grow to many MB, so only the tail is read (TAIL_BYTES). The last turn is every main-chain
// assistant line after the last real prompt of the person: a user line that is not a tool result, not
// `isMeta` (peer messages, Stop hook feedback, image notes, skill bodies), not a compact summary, and, where
// Claude Code says who started the turn (`origin.kind`, 2.1.3xx), `human`. Older lines with no `origin` fall
// back to the text: Claude Code's own markup (`<command-name>`, `<local-command-stdout>`, `<bash-input>`,
// `<task-notification>`, system reminders), `Caveat:` and `[Request interrupted` are not prompts. A real prompt
// may start with `<` (a pasted block is `<pasted_content ...>`), which is why `origin` wins when present.
const nodeCrypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

/** Bytes read from a transcript's end; a turn longer than this shows its end only (`truncated`). */
const TAIL_BYTES = 8 * 1024 * 1024
/** A session id as Claude Code makes them (a UUID); anything else never becomes part of a path. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

/** The `projects` folders to look in, from the environment (copied from cockpit.usage's transcripts.js). */
function projectRoots(env = process.env, home = os.homedir()) {
  const raw = typeof env.CLAUDE_CONFIG_DIR === 'string' ? env.CLAUDE_CONFIG_DIR : ''
  const dirs = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const configs = dirs.length > 0 ? dirs : [path.join(home, '.claude')]
  return [...new Set(configs.map((d) => path.join(path.resolve(d), 'projects')))]
}

async function readdirSafe(dir) {
  try {
    return await fs.promises.readdir(dir, { withFileTypes: true })
  } catch {
    return []
  }
}

/**
 * The transcript of `sessionId` under `roots`, or null. Every project folder is looked in (the encoded cwd is
 * Claude Code's business); with several matches (two config dirs) the newest wins. A symlink is not followed.
 */
async function findTranscript(sessionId, roots) {
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return null
  let best = null
  for (const root of roots) {
    for (const entry of await readdirSafe(root)) {
      if (!entry.isDirectory()) continue
      const file = path.join(root, entry.name, `${sessionId}.jsonl`)
      let st
      try {
        st = await fs.promises.lstat(file)
      } catch {
        continue
      }
      if (st.isFile() && (!best || st.mtimeMs > best.mtimeMs)) best = { path: file, mtimeMs: st.mtimeMs }
    }
  }
  return best ? best.path : null
}

/**
 * The complete lines of the last `cap` bytes of `file`: `{ lines, cut }`, `cut` true when the file is longer
 * (its first, partial line is dropped). A last line with no newline yet is kept: it either parses (written
 * whole) or is skipped as a torn line by the caller.
 */
async function readTail(file, cap = TAIL_BYTES) {
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0)
  const handle = await fs.promises.open(file, flags)
  try {
    const { size } = await handle.stat()
    const start = Math.max(0, size - cap)
    const length = size - start
    const buf = Buffer.alloc(length)
    let got = 0
    while (got < length) {
      const { bytesRead } = await handle.read(buf, got, length - got, start + got)
      if (bytesRead === 0) break
      got += bytesRead
    }
    const lines = buf.subarray(0, got).toString('utf8').split('\n')
    if (start > 0) lines.shift()
    return { lines: lines.filter((l) => l.trim() !== ''), cut: start > 0 }
  } finally {
    await handle.close()
  }
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/** Text that marks Claude Code's own lines when a user line has no `origin`. */
const NOT_A_PROMPT = ['<', 'Caveat:', '[Request interrupted']

/** True for a user line that is the person's own prompt (header comment). */
function isPrompt(o) {
  if (!isObj(o) || o.type !== 'user' || o.isSidechain === true || o.isMeta === true || o.isCompactSummary === true) return false
  const c = isObj(o.message) ? o.message.content : undefined
  let text
  if (typeof c === 'string') text = c
  else if (Array.isArray(c)) {
    if (c.some((b) => isObj(b) && b.type === 'tool_result')) return false
    text = c
      .filter((b) => isObj(b) && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n')
  } else return false
  if (isObj(o.origin) && typeof o.origin.kind === 'string') return o.origin.kind === 'human'
  const t = text.trim()
  return t !== '' && !NOT_A_PROMPT.some((p) => t.startsWith(p))
}

/** Content blocks that are tool calls (Claude's own and the server's, such as web search). */
const TOOL_BLOCKS = new Set(['tool_use', 'server_tool_use'])

/**
 * The last turn of `lines` (raw JSONL): `{ blocks, turnId, started }`.
 * - `blocks`: the assistant text blocks in order, `{ text, afterTool }`, `afterTool` true when a tool call came
 *   between it and the text before it (or the turn's start).
 * - `turnId`: the uuid of the person's prompt that started the turn, so it stays the same while Claude writes
 *   more in that turn (the overlay and its notes are refreshed, not replaced); with no prompt in the lines (the
 *   turn began before the tail) or one without a uuid, a hash of the first text block. Null when there is no text.
 * - `started`: false when the tail holds no prompt (the turn began before it), so its start is missing.
 * Sidechain lines (subagents) are skipped; a line seen twice (same uuid) counts once; a torn line is skipped.
 */
function lastTurn(lines) {
  const entries = []
  for (const line of lines) {
    let o
    try {
      o = JSON.parse(line)
    } catch {
      continue
    }
    if (isObj(o) && (o.type === 'user' || o.type === 'assistant')) entries.push(o)
  }
  let from = -1
  for (let i = entries.length - 1; i >= 0; i--) {
    if (isPrompt(entries[i])) {
      from = i
      break
    }
  }
  const blocks = []
  const seen = new Set()
  let toolSince = false
  for (let i = from + 1; i < entries.length; i++) {
    const o = entries[i]
    if (o.type !== 'assistant' || o.isSidechain === true) continue
    if (typeof o.uuid === 'string') {
      if (seen.has(o.uuid)) continue
      seen.add(o.uuid)
    }
    const content = isObj(o.message) ? o.message.content : undefined
    const list = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []
    for (const b of list) {
      if (!isObj(b)) continue
      if (TOOL_BLOCKS.has(b.type)) toolSince = true
      else if (b.type === 'text' && typeof b.text === 'string' && b.text.trim() !== '') {
        blocks.push({ text: b.text, afterTool: toolSince })
        toolSince = false
      }
    }
  }
  let turnId = null
  if (blocks.length > 0) {
    const prompt = from >= 0 ? entries[from] : null
    turnId = prompt && typeof prompt.uuid === 'string' && prompt.uuid ? prompt.uuid : nodeCrypto.createHash('sha256').update(blocks[0].text).digest('hex').slice(0, 32)
  }
  return { blocks, turnId, started: from >= 0 }
}

/**
 * The last reply of `sessionId`: `{ status: 'ok', blocks, turnId, cut, file }`, or `{ status }` with
 * 'bad-session' (an id that is no id), 'no-transcript' or 'no-text'.
 */
async function readLastReply(sessionId, roots, cap = TAIL_BYTES) {
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return { status: 'bad-session' }
  const file = await findTranscript(sessionId, roots)
  if (!file) return { status: 'no-transcript' }
  const { lines, cut } = await readTail(file, cap)
  const turn = lastTurn(lines)
  if (turn.blocks.length === 0) return { status: 'no-text' }
  return { status: 'ok', blocks: turn.blocks, turnId: turn.turnId, cut: cut && !turn.started, file }
}

module.exports = { TAIL_BYTES, SESSION_ID, projectRoots, findTranscript, readTail, isPrompt, lastTurn, readLastReply }
