// A plugin tab toggle (design.md §3 "Plugin tab toggles") is the person's alone, like the tab flag and the room mark: a
// switch with `replies` hands that tab's replies to its plugin, so a plugin, hook or `ccc` path that could flip one would
// let any plugin read any tab. Its one writer is TabManager.setPluginToggle, reached only from the shell page's
// `tabs.pluginToggle` (registerToggleHandlers in ipc/toggle-handlers.ts, wired in index.ts). Checked on code lines.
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


/** Code lines of index.ts, and the registerToggleHandlers call's lines (from its opening to its closing `})`). */
function indexParts(): { code: string[]; block: string[] } {
  const lines = codeLines(readFileSync(join(ROOT, 'src', 'main', 'index.ts'), 'utf8'))
  const open = lines.findIndex(({ text }) => text.trim() === 'registerToggleHandlers(router, {')
  expect(open).toBeGreaterThan(0)
  const close = lines.findIndex(({ text }, i) => i > open && text === '  })')
  expect(close).toBeGreaterThan(open)
  return { code: lines.map((l) => l.text), block: lines.slice(open, close + 1).map((l) => l.text) }
}

const count = (lines: string[], re: RegExp): number => lines.reduce((n, l) => n + (l.match(new RegExp(re.source, 'g'))?.length ?? 0), 0)

describe('a plugin switch is flipped only from the shell page', () => {
  it('setPluginToggle is named in code only by the tab manager and index.ts', () => {
    expect(filesOf(sites(/\bsetPluginToggle\b/))).toEqual(['src/main/index.ts', 'src/main/tabs/tab-manager.ts'])
  })

  it('in index.ts it is named once, inside the toggle handlers', () => {
    const { code, block } = indexParts()
    expect(count(code, /\bsetPluginToggle\b/)).toBe(1)
    expect(count(block, /\bsetPluginToggle\b/)).toBe(1)
    expect(block.join('\n')).toContain('tabs.setPluginToggle(projectId, tabId, key, on, replies)')
  })

  it('the channel is named only by the shared channel lists, the toggle handlers and the shell renderer', () => {
    const found = sites(/(['"`])tabs\.pluginToggle\1/)
    for (const f of filesOf(found)) {
      expect(['src/shared/ipc.ts', 'src/shared/guest-class.ts', 'src/main/ipc/toggle-handlers.ts'].includes(f) || f.startsWith('src/renderer/'), f).toBe(true)
    }
    expect(filesOf(found)).toContain('src/main/ipc/toggle-handlers.ts')
  })

  it('no plugin, host, hook, socket, session or CLI code names the writer or the channel', () => {
    const dirs = ['src/main/plugins', 'src/host', 'src/main/socket', 'src/main/sessions', 'src/main/hooks', 'src/main/rooms', 'src/cli', 'src/sdk', 'plugins']
    const files = dirs.flatMap((d) => sources(join(ROOT, d))).filter((p) => !p.includes('node_modules'))
    expect(files.length).toBeGreaterThan(20)
    const forbidden = [/\bsetPluginToggle\b/, /(['"`])tabs\.pluginToggle\1/]
    const found = files.flatMap((p) =>
      codeLines(readFileSync(p, 'utf8'))
        .filter(({ text }) => forbidden.some((re) => re.test(text)))
        .map(({ line }) => `${relative(ROOT, p)}:${line}`)
    )
    expect(found).toEqual([])
  })

  it('in server mode index.ts wires no reply sink and sends no catalogue', () => {
    const { code } = indexParts()
    const text = code.join('\n')
    expect(text).toMatch(/hookHandler\([^;]{0,400}?server\s*\?\s*undefined\s*:\s*createReplySink\(/)
    expect(text).toContain('function sendToggleCatalog(projectId: string): void {\n    if (server) return')
    expect(count(code, /\bcreateReplySink\(/)).toBe(1)
  })

  it("the host API's toggle calls cannot write a switch: they only set busy and unavailable", () => {
    const api = readFileSync(join(ROOT, 'src', 'main', 'plugins', 'host-api.ts'), 'utf8')
    const handlers = [...api.matchAll(/'(tabToggles\.[a-zA-Z]+)':/g)].map((m) => m[1])
    expect(handlers.sort()).toEqual(['tabToggles.setBusy', 'tabToggles.setUnavailable'])
  })
})
