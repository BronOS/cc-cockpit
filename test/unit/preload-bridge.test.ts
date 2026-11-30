import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// The desktop page's preload (src/preload/index.ts): what it puts on `window.cockpit` is the whole of a
// page's reach into main and this machine, so its members are pinned here. `pathForFile` (a dropped
// File's path, for the desktop's terminal drop, renderer/tabs/terminal-drop.ts) is Electron's
// `webUtils.getPathForFile` and nothing else of `webUtils`, and no other source file names `webUtils`: a
// page anywhere else (the web shell, the remote window, a plugin frame) never gets a local path.

const exposed: Record<string, unknown> = {}
const getPathForFile = vi.fn<(file: unknown) => unknown>()

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: (key: string, api: unknown) => void (exposed[key] = api) },
  ipcRenderer: { invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn() },
  webUtils: { getPathForFile: (file: unknown) => getPathForFile(file) }
}))

await import('../../src/preload/index')

const ROOT = join(__dirname, '..', '..')
const PRELOAD = ['src', 'preload', 'index.ts'].join(sep)

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name)
    if (e.isDirectory()) return sources(p)
    return /\.(ts|tsx|js|mjs|cjs)$/.test(e.name) ? [p] : []
  })
}

/** Code lines only: a comment may name what it keeps out. */
const codeLines = (text: string): string[] => text.split('\n').filter((t) => !/^\s*(\/\/|\/?\*)/.test(t))

afterEach(() => getPathForFile.mockReset())

describe('the preload bridge', () => {
  it('exposes only `cockpit`, with exactly invoke, on and pathForFile', () => {
    expect(Object.keys(exposed)).toEqual(['cockpit'])
    expect(Object.keys(exposed['cockpit'] as object).sort()).toEqual(['invoke', 'on', 'pathForFile'])
  })

  it("pathForFile: Electron's answer for an OS file, '' for a File not from the OS, a throw or a non-string; never throws", () => {
    const pathForFile = (exposed['cockpit'] as { pathForFile(file: unknown): string }).pathForFile
    const file = { name: 'a.png' }
    getPathForFile.mockReturnValueOnce('/Users/me/a.png')
    expect(pathForFile(file)).toBe('/Users/me/a.png')
    expect(getPathForFile).toHaveBeenCalledWith(file)
    getPathForFile.mockReturnValueOnce('')
    expect(pathForFile({})).toBe('')
    getPathForFile.mockImplementationOnce(() => {
      throw new TypeError('not a File')
    })
    expect(pathForFile('not a file')).toBe('')
    getPathForFile.mockReturnValueOnce({ toString: () => '/x' })
    expect(pathForFile(file)).toBe('')
  })

  it('uses getPathForFile alone of webUtils', () => {
    const text = codeLines(readFileSync(join(ROOT, PRELOAD), 'utf8')).join('\n')
    const members = [...text.matchAll(/webUtils\.(\w+)/g)].map((m) => m[1])
    expect(new Set(members)).toEqual(new Set(['getPathForFile']))
  })

  it('no other source file names webUtils', () => {
    const found = sources(join(ROOT, 'src'))
      .filter((p) => relative(ROOT, p) !== PRELOAD)
      .filter((p) => codeLines(readFileSync(p, 'utf8')).some((t) => t.includes('webUtils')))
      .map((p) => relative(ROOT, p))
    expect(found).toEqual([])
  })
})
