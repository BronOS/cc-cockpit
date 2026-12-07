'use strict'
// The overlay's notes key, and keeping this plugin's keys under the app's cap.
//
// Main keeps a plugin's notes per key and project, at most 1,000 keys (shared/notes-limits.ts MAX_NOTES_KEYS);
// past it a write that would make a new key is refused. A key with no notes and an empty note for Claude is
// deleted by main (notes-service.ts commit), and a delivered Discuss removes what it sent, so most keys free
// themselves. Notes the person wrote and never sent stay, one key per turn, and the app has no way to list a
// plugin's keys, so this plugin keeps its own list (ctx.storage, most recent last) and empties the oldest past
// KEEP_KEYS: their notes are on replies far back in some session, and emptying them frees the key in main.

/** The characters a notes key may hold (the app's rule, `ccc guide api` › Notes); anything else becomes `_`. */
const KEY_CHAR = /[A-Za-z0-9._:@#+=~/-]/
const KEY_MAX = 200
/** Keys kept with their notes; the older ones are emptied. Far under the app's 1,000. */
const KEEP_KEYS = 200
const STORE_KEY = 'noteKeys'

/** `annotate:<sessionId>:<turnId>`, cut to the app's 200 characters. */
function noteKey(sessionId, turnId) {
  const clean = (s) =>
    Array.from(String(s), (ch) => (KEY_CHAR.test(ch) ? ch : '_'))
      .join('')
      .slice(0, 80)
  return `annotate:${clean(sessionId)}:${clean(turnId)}`.slice(0, KEY_MAX)
}

/**
 * The list of keys this plugin opened, in `ctx.storage`. `touch(key)` moves a key to the end and empties the
 * oldest past `keep` (never one `isOpen(key)` says is on screen). Calls run one at a time; a failure is logged.
 */
function keyIndex(ctx, opts = {}) {
  const keep = opts.keep || KEEP_KEYS
  const isOpen = opts.isOpen || (() => false)
  const log = opts.log || ((t) => ctx.log.warn(t))
  let queue = Promise.resolve()

  /**
   * Empty `key`'s notes; false when it was opened meanwhile and kept. Open is checked again after every await: the
   * person may reopen that turn while a list or a remove is in flight, and its notes are on screen then (they were
   * emptied under the open overlay before this check).
   */
  const empty = async (key) => {
    if (isOpen(key)) return false
    // An app with no notes keeps none: nothing to empty, the key just leaves the list.
    if (typeof ctx.notes !== 'function') return true
    const notes = ctx.notes(key)
    const state = await notes.list()
    if (isOpen(key)) return false
    for (const note of state.notes || []) {
      // A note removed meanwhile (another view, a Discuss) is refused as gone: nothing left to do for it.
      await notes.remove(note.id).catch(() => undefined)
      if (isOpen(key)) return false
    }
    if (state.global) await notes.setGlobal('')
    return true
  }

  const touch = (key) => {
    queue = queue
      .then(async () => {
        const stored = await ctx.storage.get(STORE_KEY)
        const list = (Array.isArray(stored) ? stored : []).filter((k) => typeof k === 'string' && k !== key)
        list.push(key)
        const dropped = []
        for (let i = 0; list.length - dropped.length > keep && i < list.length; i++) {
          if (!isOpen(list[i])) dropped.push(list[i])
        }
        // A key that could not be emptied stays listed, so the next touch tries it again.
        const gone = new Set()
        for (const k of dropped) {
          try {
            // Opened meanwhile: kept, and listed again (a later touch tries it once it is closed).
            if (await empty(k)) gone.add(k)
          } catch (err) {
            log(`could not empty the notes of ${k}: ${err && err.message ? err.message : String(err)}`)
          }
        }
        await ctx.storage.set(
          STORE_KEY,
          list.filter((k) => !gone.has(k))
        )
      })
      .catch((err) => log(`could not update the notes keys: ${err && err.message ? err.message : String(err)}`))
    return queue
  }

  return { touch }
}

module.exports = { KEEP_KEYS, KEY_MAX, STORE_KEY, noteKey, keyIndex }
