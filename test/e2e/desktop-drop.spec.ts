// A drop on a Claude or shell tab in the desktop window pastes the dropped paths (renderer/tabs/terminal-drop.ts,
// design-upload.md §13 "Desktop drop"): the real chain from a drop of OS files (DevTools `Input.dispatchDragEvent`,
// which carries real paths, as Finder's drop does) through the preload's `pathForFile` (`webUtils.getPathForFile`
// in the sandboxed preload, a File crossing contextBridge) to the tab's xterm `paste`: the escaped paths typed into
// the line, a folder's too, no Enter, the tab counted as typed in. Nothing is uploaded or copied into the project.
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, launchCockpit, MAIN_TERMINAL, test, type Cockpit } from './fixtures'
import { centreOf, dropPaths, echoCount, escapePath, expectOneEcho, statusOf } from './upload-fixtures'

const sessionEntries = (c: Cockpit): Promise<Array<{ tabId: string; typed?: boolean }>> => c.hook('sessions', c.projectDir)

test('a drop on a desktop Claude tab pastes the escaped paths of a file and a folder, unsubmitted, as typed input; a shell tab too', async () => {
  test.setTimeout(120_000)
  const { cockpit: c, close } = await launchCockpit()
  // realpath: macOS's temp folder is behind /var -> /private/var, and the drop names the path it was given.
  const device = realpathSync(mkdtempSync(join(tmpdir(), 'ccc-e2e-device-')))
  try {
    const { page, projectDir } = c
    const before = readdirSync(projectDir).sort()
    await c.newTab('claude')
    await c.waitForTerminalText('FAKE-CLAUDE banner')
    await expect.poll(() => statusOf(c), { timeout: 15_000 }).toBe('waiting')
    expect((await sessionEntries(c))[0]?.typed).toBeFalsy()

    const shot = join(device, 'my shot (1).png')
    writeFileSync(shot, 'png')
    const folder = join(device, 'My photos')
    mkdirSync(folder)
    const echoes0 = await echoCount(c)
    // The keyboard elsewhere first: the drop takes it into the terminal it pasted into, as a click there would.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await dropPaths(page, await centreOf(page.locator(MAIN_TERMINAL)), [shot, folder])
    const line = `${escapePath(shot)} ${escapePath(folder)}`
    // In the line, not submitted: the fake echoes a line only on Enter (no Enter came with the paste).
    await c.waitForTerminalText(line)
    await page.waitForTimeout(500)
    expect(await echoCount(c)).toBe(echoes0)
    // The person's own input, as Cmd+V: the tab is typed in now (plugins can no longer send into it).
    await expect.poll(async () => (await sessionEntries(c))[0]?.typed).toBe(true)
    expect(await page.evaluate((sel) => document.activeElement?.closest(sel) !== null, MAIN_TERMINAL)).toBe(true)
    // The person's Enter submits it, exactly once, the line exactly the escaped paths.
    await page.keyboard.press('Enter')
    await expectOneEcho(c, echoes0, line)
    // Nothing was copied into the project.
    expect(readdirSync(projectDir).sort()).toEqual(before)

    // A path with a bidi character is never pasted (design-upload.md §4.3), not even beside a safe one: the
    // upload notice layer says why, with no Paste path and no Copy, and nothing reaches the line.
    const reversed = join(device, 'gnp.\u202eexe')
    writeFileSync(reversed, 'x')
    const echoes1 = await echoCount(c)
    const text1 = await c.terminalText()
    await dropPaths(page, await centreOf(page.locator(MAIN_TERMINAL)), [shot, reversed])
    const notice = page.getByTestId('upload-result')
    await expect(notice).toContainText('Not pasted: the path holds a character that cannot be pasted safely')
    await expect(notice.getByTestId('upload-paste')).toHaveCount(0)
    await expect(notice.getByTestId('upload-copy')).toHaveCount(0)
    await page.waitForTimeout(500)
    expect(await c.terminalText()).toBe(text1)
    expect(await echoCount(c)).toBe(echoes1)
    await notice.getByRole('button', { name: 'Dismiss' }).click()
    await expect(notice).toHaveCount(0)

    // A shell tab takes the drop the same way.
    await c.newTab('shell')
    await c.waitForTerminalText('FAKE-SHELL ready')
    const notes = join(device, 'notes & todo.txt')
    writeFileSync(notes, 'x')
    await dropPaths(page, await centreOf(page.locator(MAIN_TERMINAL)), [notes])
    await c.waitForTerminalText(escapePath(notes))
  } finally {
    await close()
    rmSync(device, { recursive: true, force: true })
  }
})
