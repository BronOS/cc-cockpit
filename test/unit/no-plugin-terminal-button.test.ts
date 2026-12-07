// A plugin terminal button's click (design.md §3 "Plugin terminal buttons") is the person's gesture, like a tab toggle's
// marker click: main hands it to one plugin only after the shell page's `terminalButtons.click` passed its checks. A
// host API, hook, socket or `ccc` path that reached HostManager.terminalButtonClick would let a plugin fake the person's
// click, for itself or for another plugin. The host event shares the channel's name (`terminalButtons.click`) and the
// bundled plugins legitimately name `terminalButtons`, so the main-side method is what is pinned. Checked on code lines.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '..', '..')

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name)
    if (e.isDirectory()) return sources(p)
    return /\.(ts|tsx|js|mjs|cjs)$/.test(e.name) ? [p] : []
  })
}

function codeLines(text: string): Array<{ line: number; text: string }> {
  return text
    .split('\n')
    .map((t, i) => ({ line: i + 1, text: t }))
    .filter(({ text: t }) => !/^\s*(\/\/|\/?\*)/.test(t))
}

/** Every `file:line` under src/ (and the bundled plugins) whose code matches `re`. */
function sites(re: RegExp): string[] {
  const files = [...sources(join(ROOT, 'src')), ...sources(join(ROOT, 'plugins'))].filter((p) => !p.includes('node_modules'))
  return files.flatMap((p) =>
    codeLines(readFileSync(p, 'utf8'))
      .filter(({ text }) => re.test(text))
      .map(({ line }) => `${relative(ROOT, p)}:${line}`)
  )
}

const filesOf = (found: string[]): string[] => [...new Set(found.map((s) => s.slice(0, s.lastIndexOf(':'))))].sort()
const count = (lines: string[], re: RegExp): number => lines.reduce((n, l) => n + (l.match(new RegExp(re.source, 'g'))?.length ?? 0), 0)

/** Code lines of index.ts, and the registerTerminalButtonHandlers call's lines (its opening to its closing `})`). */
function indexParts(): { code: string[]; block: string[] } {
  const lines = codeLines(readFileSync(join(ROOT, 'src', 'main', 'index.ts'), 'utf8'))
  const open = lines.findIndex(({ text }) => text.trim() === 'registerTerminalButtonHandlers(router, {')
  expect(open).toBeGreaterThan(0)
  const close = lines.findIndex(({ text }, i) => i > open && text === '  })')
  expect(close).toBeGreaterThan(open)
  return { code: lines.map((l) => l.text), block: lines.slice(open, close + 1).map((l) => l.text) }
}

describe("a terminal button's click comes only from the shell page", () => {
  it('terminalButtonClick is named in code only by the host manager, the handlers and index.ts', () => {
    expect(filesOf(sites(/\bterminalButtonClick\b/))).toEqual([
      'src/main/index.ts',
      'src/main/ipc/terminal-button-handlers.ts',
      'src/main/plugins/host-manager.ts'
    ])
  })

  it('in index.ts it is named only inside the terminal button handlers, wired once', () => {
    const { code, block } = indexParts()
    expect(count(code, /\bterminalButtonClick\b/)).toBe(count(block, /\bterminalButtonClick\b/))
    expect(block.join('\n')).toContain('terminalButtonClick: (projectId, tabId, key) => hosts.terminalButtonClick(projectId, tabId, key)')
    expect(count(code, /\bregisterTerminalButtonHandlers\(/)).toBe(1)
  })

  it('the shell channel is named only by the shared channel lists, the handlers, index.ts and the shell renderer', () => {
    // index.ts names the event `terminalButtons.changed` only; the click channel string is the handlers'.
    const found = sites(/(['"`])terminalButtons\.click\1/)
    for (const f of filesOf(found)) {
      const ok =
        ['src/shared/ipc.ts', 'src/shared/guest-class.ts', 'src/main/ipc/terminal-button-handlers.ts', 'src/main/plugins/host-manager.ts', 'src/host/ctx/index.ts'].includes(f) ||
        f.startsWith('src/renderer/')
      expect(ok, f).toBe(true)
    }
    expect(filesOf(found)).toContain('src/main/ipc/terminal-button-handlers.ts')
    // The host manager only emits the host event (the click it was handed), and the host only listens for it.
    const manager = readFileSync(join(ROOT, 'src', 'main', 'plugins', 'host-manager.ts'), 'utf8')
    expect(count(codeLines(manager).map((l) => l.text), /(['"`])terminalButtons\.click\1/)).toBe(1)
    expect(manager).toContain("rec.rpc.emit('terminalButtons.click', {")
  })

  it('no plugin, host, hook, socket, session or CLI code names the click', () => {
    const dirs = ['src/main/plugins', 'src/host', 'src/main/socket', 'src/main/sessions', 'src/main/hooks', 'src/main/rooms', 'src/cli', 'src/sdk', 'plugins']
    const files = dirs
      .flatMap((d) => sources(join(ROOT, d)))
      .filter((p) => !p.includes('node_modules'))
      // The host manager owns it (pinned above).
      .filter((p) => relative(ROOT, p) !== 'src/main/plugins/host-manager.ts')
    expect(files.length).toBeGreaterThan(20)
    const forbidden = [/\bterminalButtonClick\b/, /\bregisterTerminalButtonHandlers\b/, /terminal-button-handlers/]
    const found = files.flatMap((p) =>
      codeLines(readFileSync(p, 'utf8'))
        .filter(({ text }) => forbidden.some((re) => re.test(text)))
        .map(({ line }) => `${relative(ROOT, p)}:${line}`)
    )
    expect(found).toEqual([])
  })

  it("the host API has no terminal button method: a plugin's host can send nothing about a button", () => {
    const api = readFileSync(join(ROOT, 'src', 'main', 'plugins', 'host-api.ts'), 'utf8')
    expect([...api.matchAll(/'(terminalButtons\.[a-zA-Z]+)':/g)]).toEqual([])
  })

  it('in server mode index.ts sends no catalogue', () => {
    const { code } = indexParts()
    expect(code.join('\n')).toContain('function sendTerminalButtonCatalog(projectId: string): void {\n    if (server) return')
  })
})
