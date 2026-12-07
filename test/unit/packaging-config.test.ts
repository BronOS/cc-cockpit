// Task 35: the packaging config keeps the layout main relies on (the plan's smoke is manual, this
// guards the pieces that break silently). Reads electron-builder.yml, package.json and scripts only.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BUNDLED_PLUGINS } from '../../src/main/plugins/bundled'

const root = join(__dirname, '..', '..')
const yml = readFileSync(join(root, 'electron-builder.yml'), 'utf8')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
  scripts: Record<string, string>
  dependencies: Record<string, string>
  devDependencies: Record<string, string>
}

describe('electron-builder.yml', () => {
  it('clears shared write access from the packed app before making installers', () => {
    expect(yml).toMatch(/^afterPack: scripts\/after-pack\.cjs$/m)
  })

  it('never publishes and ships the build output with node-pty unpacked', () => {
    expect(yml).toMatch(/^publish: null$/m)
    // out/ holds cli, host, sdk/panel.js and preload next to main: all of it goes into app.asar.
    expect(yml).toMatch(/^ {2}- out\/\*\*$/m)
    expect(yml).toMatch(/^ {2}- node_modules\/node-pty\/\*\*$/m)
  })

  it('ships the web access worker and the packages it and the gateway load at run time', () => {
    // The worker is its own entry of the main build, out/main/mirror-worker.js, where main starts
    // it from (src/main/index.ts: join(__dirname, 'mirror-worker.js')); out/** carries it.
    const vite = readFileSync(join(root, 'electron.vite.config.ts'), 'utf8')
    expect(vite).toContain("'main/mirror-worker': resolve(__dirname, 'src/main/terminals/mirror-worker.ts')")
    expect(readFileSync(join(root, 'src', 'main', 'index.ts'), 'utf8')).toContain("nodeMirrorWorker(join(__dirname, 'mirror-worker.js'))")
    expect(yml).toMatch(/^ {2}- out\/\*\*$/m)
    // Required at run time (kept external by the build), so production dependencies, which
    // electron-builder copies into the package; a devDependency would be missing there. Pinned exactly.
    const runtime = {
      ws: '8.22.0',
      '@xterm/headless': '6.0.0',
      '@xterm/addon-serialize': '0.14.0',
      '@xterm/addon-unicode11': '0.9.0'
    }
    for (const [name, version] of Object.entries(runtime)) {
      expect(pkg.dependencies[name], name).toBe(version)
      expect(pkg.devDependencies[name], name).toBeUndefined()
    }
    // Nothing of it is unpacked or filtered out: plain JavaScript read from app.asar.
    expect(yml).not.toMatch(/^ {2}- '?!.*(xterm|ws|mirror)/m)
  })

  it('bundles ssh2 into main and ships none of its native parts', () => {
    // design-remote-desktop.md §8 "The library": a devDependency, so electron-vite bundles it into
    // out/main/ssh-client.js and electron-builder (production dependencies only) neither copies it
    // nor rebuilds its optional natives; a production dependency would ship node_modules/ssh2 with
    // whatever its install script built for plain Node. Pinned exactly.
    expect(pkg.devDependencies.ssh2).toBe('1.17.0')
    expect(pkg.dependencies.ssh2).toBeUndefined()
    expect(pkg.dependencies['cpu-features']).toBeUndefined()
    expect(pkg.dependencies.nan).toBeUndefined()
    // Nothing lists them for shipping by hand either: no files entry, no unpacking.
    expect(yml).not.toMatch(/ssh2|cpu-features|sshcrypto/)
    // The build stubs both optional requires so ssh2 takes its pure-JS path everywhere, and gives the
    // adapter its own entry (the in-Electron check loads it from out/ and from app.asar).
    const vite = readFileSync(join(root, 'electron.vite.config.ts'), 'utf8')
    expect(vite).toContain("'main/ssh-client': resolve(__dirname, 'src/main/remote/ssh-client.ts')")
    expect(vite).toContain("source === 'cpu-features' || source.endsWith('.node') ? SSH2_NATIVE_STUB : null")
    expect(vite).toContain('plugins: [ssh2PureJs, panelSdk]')
    // The lockfile marks ssh2 and everything it pulls in as dev-only, so `npm ci --omit=dev` (what
    // electron-builder collects) has none of them.
    const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')) as {
      packages: Record<string, { dev?: boolean; optional?: boolean }>
    }
    for (const name of ['ssh2', 'cpu-features', 'asn1', 'bcrypt-pbkdf', 'nan', 'buildcheck']) {
      expect(lock.packages[`node_modules/${name}`]?.dev, name).toBe(true)
    }
  })

  it('builds the panel SDK on its own, as one classic script the build checks', () => {
    // out/sdk/panel.js runs in plugin pages with no `require`: as an entry of the main build it
    // shared rolldown's runtime chunk once ssh2 was bundled, and every plugin panel lost its host.
    // Its own IIFE build has nothing to share, and the build fails if panel.js imports or requires.
    const vite = readFileSync(join(root, 'electron.vite.config.ts'), 'utf8')
    expect(vite).not.toContain("'sdk/panel':")
    expect(vite).toContain("output: { format: 'iife', entryFileNames: 'panel.js' }")
    expect(vite).toContain("sdk.code.includes('require(')")
  })

  it('ships the bundled plugins as plain files under resources/plugins', () => {
    // main reads them from process.resourcesPath/plugins (src/main/plugins/bundled.ts bundledRoot).
    expect(yml).toMatch(/^extraResources:$/m)
    expect(yml).toMatch(/^ {2}- from: plugins\/browser$/m)
    expect(yml).toMatch(/^ {4}to: plugins\/browser$/m)
    for (const name of ['reviewer', 'editor', 'files', 'sessions', 'usage', 'annotate']) {
      expect(yml).toMatch(new RegExp(`^ {2}- from: plugins/${name}$`, 'm'))
      expect(yml).toMatch(new RegExp(`^ {4}to: plugins/${name}$`, 'm'))
    }
    // Page sources, tests and docs stay out of the package: the filters list files, never the whole folder.
    const reviewer = yml.slice(yml.indexOf('- from: plugins/reviewer'), yml.indexOf('- from: plugins/editor'))
    expect(reviewer).toMatch(/^ {6}- overlay\/\*\*$/m)
    expect(reviewer).not.toMatch(/src|test|docs|FRICTION/)
    // The files plugin: its panel page and icon ship, its tests and design notes do not.
    const files = yml.slice(yml.indexOf('- from: plugins/files'), yml.indexOf('- from: plugins/sessions'))
    expect(files).toMatch(/^ {6}- panels\/\*\*$/m)
    expect(files).toMatch(/^ {6}- icons\/\*\*$/m)
    expect(files).not.toMatch(/src|test|docs|FRICTION/)
    // The sessions plugin: its panel, its top-bar slot page and its icon; never its tests.
    const sessions = yml.slice(yml.indexOf('- from: plugins/sessions'), yml.indexOf('- from: plugins/usage'))
    for (const dir of ['dist', 'panels', 'slots', 'icons']) expect(sessions).toMatch(new RegExp(`^ {6}- ${dir}/\\*\\*$`, 'm'))
    expect(sessions).not.toMatch(/src|test|docs|FRICTION/)
    // The usage plugin: the same parts (panel, top-bar slot page, icon); never its tests or fixtures.
    const usage = yml.slice(yml.indexOf('- from: plugins/usage'), yml.indexOf('- from: plugins/annotate'))
    for (const dir of ['dist', 'panels', 'slots', 'icons']) expect(usage).toMatch(new RegExp(`^ {6}- ${dir}/\\*\\*$`, 'm'))
    expect(usage).not.toMatch(/src|test|docs|FRICTION/)
    // The annotate plugin: its host, overlay page and the vendored kit's shipped files; never its tests or the kit's sources.
    const annotate = yml.slice(yml.indexOf('- from: plugins/annotate'), yml.indexOf('# The bundled terminal fonts'))
    for (const dir of ['dist', 'overlay', 'kit/dist', 'kit/host']) expect(annotate).toMatch(new RegExp(`^ {6}- ${dir}/\\*\\*$`, 'm'))
    expect(annotate).not.toMatch(/src|test|docs|FRICTION/)
    // Every bundled plugin ships its logo card for the Plugins page (usage was bundled later and first had none).
    for (const name of ['browser', 'reviewer', 'editor', 'files', 'sessions', 'usage', 'annotate']) {
      const end = yml.indexOf('\n  - from:', yml.indexOf(`- from: plugins/${name}`) + 1)
      const block = yml.slice(yml.indexOf(`- from: plugins/${name}`), end === -1 ? undefined : end)
      expect(block, name).toMatch(/^ {6}- preview\.png$/m)
      expect(existsSync(join(root, 'plugins', name, 'preview.png')), name).toBe(true)
    }
  })

  it('ships the skill folders every bundled plugin declares', () => {
    // A declared skill folder that is missing refuses the whole manifest (validate.ts reads SKILL.md
    // at load), and dev runs read the source tree: the editor's skills/ once shipped in no filter, so
    // the packaged cockpit.editor would not have loaded at all. Every bundled plugin, from the list main loads.
    for (const { dir } of BUNDLED_PLUGINS) {
      const manifest = JSON.parse(readFileSync(join(root, 'plugins', dir, 'plugin.json'), 'utf8')) as {
        contributes?: { skills?: { dir: string }[] }
      }
      const start = yml.indexOf(`- from: plugins/${dir}\n`)
      expect(start, dir).toBeGreaterThan(-1)
      const end = yml.indexOf('\n  - from:', start + 1)
      const block = yml.slice(start, end === -1 ? undefined : end)
      for (const skill of manifest.contributes?.skills ?? []) {
        const top = skill.dir.split('/')[0]
        expect(block, `${dir}: ${skill.dir}`).toMatch(new RegExp(`^ {6}- ${top}/\\*\\*$`, 'm'))
        expect(existsSync(join(root, 'plugins', dir, skill.dir, 'SKILL.md')), `${dir}: ${skill.dir}`).toBe(true)
      }
    }
  })

  it('points mac and Linux at the rendered app icon, and the files exist', () => {
    expect(yml).toMatch(/^ {2}icon: build\/icon\.icns$/m)
    expect(yml).toMatch(/^ {2}icon: build\/icon\.png$/m)
    // Rendered from build/icon.svg by `npm run build:icon` and committed; a missing one would
    // only show up as Electron's default icon in a packaged build.
    expect(readFileSync(join(root, 'build', 'icon.icns')).length).toBeGreaterThan(0)
    expect(readFileSync(join(root, 'build', 'icon.png')).length).toBeGreaterThan(0)
    expect(pkg.scripts['build:icon']).toContain('scripts/render-icon.cjs')
  })

  it('package script restores node-pty through a wrapper that runs the restore even on failure', () => {
    expect(pkg.scripts.package).toContain('scripts/package.mjs')
    const script = readFileSync(join(root, 'scripts', 'package.mjs'), 'utf8')
    expect(script.indexOf("'install-app-deps'")).toBeGreaterThan(script.indexOf("'--publish', 'never'"))
  })

  // Distribution plan Task 2: the workflows and the cask rely on these exact targets and names.
  it('builds mac as an arm64 dmg only, ad-hoc signed without the hardened runtime', () => {
    const mac = yml.slice(yml.indexOf('\nmac:'), yml.indexOf('\nlinux:'))
    expect(mac).toMatch(/^ {2}identity: '-'$/m)
    expect(mac).toMatch(/^ {2}hardenedRuntime: false$/m)
    expect(mac).toMatch(/^ {4}- target: dmg$/m)
    expect(mac).toMatch(/^ {6}arch: \[arm64\]$/m)
    expect(mac).not.toMatch(/x64|zip|universal/)
    expect(mac).toMatch(/^ {2}artifactName: cc-cockpit-\$\{version\}-mac-arm64\.\$\{ext\}$/m)
  })

  // Server mode on macOS (plan 20261119-server-mode-mac, decision 11): the same bundle is the desktop app and the
  // LaunchAgent's server, which hides its Dock icon at run time (the accessory policy, main/server-platform.ts). An
  // Info.plist key would hide the desktop's icon too, so `mac:` must not set one.
  it('keeps the mac bundle a Dock app: no Info.plist keys that hide it', () => {
    const mac = yml.slice(yml.indexOf('\nmac:'), yml.indexOf('\nlinux:'))
    expect(mac).not.toMatch(/extendInfo/)
    expect(mac).not.toMatch(/LSUIElement|LSBackgroundOnly/)
  })

  it('builds Linux as x64 AppImage and deb with fixed artifact names', () => {
    const linux = yml.slice(yml.indexOf('\nlinux:'))
    expect(linux).toMatch(/^ {4}- target: AppImage$/m)
    expect(linux).toMatch(/^ {4}- target: deb$/m)
    expect(linux.match(/arch: \[x64\]/g)).toHaveLength(2)
    expect(linux).not.toMatch(/arm64|ia32/)
    expect(linux).toMatch(/^ {2}artifactName: cc-cockpit-\$\{version\}-linux-x64\.\$\{ext\}$/m)
    // The placeholder address is deliberate.
    expect(linux).toMatch(/^ {2}maintainer: .*<noreply@cc-cockpit\.invalid>$/m)
  })
})

// The deb's Depends (electron-builder.yml `deb.depends`): a bare Debian server failed its first start with
// "libasound.so.2: cannot open shared object file" because electron-builder's default list has no libasound2.
// Each library the Electron binary links directly maps to the Debian package that ships it; libraries the
// binary carries or every system has are left out.
const DEB_PACKAGE_OF: Record<string, string> = {
  'libglib-2.0.so.0': 'libglib2.0-0',
  'libgobject-2.0.so.0': 'libglib2.0-0',
  'libgio-2.0.so.0': 'libglib2.0-0',
  'libnspr4.so': 'libnspr4',
  'libnss3.so': 'libnss3',
  'libnssutil3.so': 'libnss3',
  'libsmime3.so': 'libnss3',
  'libatk-1.0.so.0': 'libatk1.0-0',
  'libatk-bridge-2.0.so.0': 'libatk-bridge2.0-0',
  'libcups.so.2': 'libcups2',
  'libdbus-1.so.3': 'libdbus-1-3',
  'libcairo.so.2': 'libcairo2',
  'libgtk-3.so.0': 'libgtk-3-0',
  'libpango-1.0.so.0': 'libpango-1.0-0',
  'libX11.so.6': 'libx11-6',
  'libXcomposite.so.1': 'libxcomposite1',
  'libXdamage.so.1': 'libxdamage1',
  'libXext.so.6': 'libxext6',
  'libXfixes.so.3': 'libxfixes3',
  'libXrandr.so.2': 'libxrandr2',
  'libgbm.so.1': 'libgbm1',
  'libexpat.so.1': 'libexpat1',
  'libxcb.so.1': 'libxcb1',
  'libxkbcommon.so.0': 'libxkbcommon0',
  'libudev.so.1': 'libudev1',
  'libasound.so.2': 'libasound2',
  'libatspi.so.0': 'libatspi2.0-0'
}
// Shipped next to the binary (libffmpeg) or part of libc6 and libgcc-s1, which every system has.
const ALWAYS_THERE = new Set(['libffmpeg.so', 'libdl.so.2', 'libpthread.so.0', 'libm.so.6', 'libgcc_s.so.1', 'libc.so.6', 'ld-linux-x86-64.so.2'])

/** The `deb.depends` entries, each split into its alternatives ("libasound2 | libasound2t64"). */
function debDepends(): string[][] {
  const deb = yml.slice(yml.indexOf('\ndeb:\n'))
  const block = deb.slice(deb.indexOf('  depends:\n') + '  depends:\n'.length)
  const entries: string[][] = []
  for (const line of block.split('\n')) {
    if (!line.startsWith('    - ')) break
    entries.push(line.slice('    - '.length).split('|').map((alt) => alt.trim()))
  }
  return entries
}

describe('electron-builder.yml deb depends', () => {
  it('lists every library the Electron binary links, libasound2 and libgbm1 among them', () => {
    const firsts = new Set(debDepends().map((alts) => alts[0]))
    for (const pkgName of new Set(Object.values(DEB_PACKAGE_OF))) expect(firsts, pkgName).toContain(pkgName)
    // The rest of electron-builder's default list, which `depends` replaces.
    for (const pkgName of ['libnotify4', 'libxss1', 'libxtst6', 'xdg-utils', 'libuuid1', 'libsecret-1-0']) {
      expect(firsts, pkgName).toContain(pkgName)
    }
  })

  it('offers the t64 name for the packages Debian renamed in its time_t transition', () => {
    const alternatives = new Map(debDepends().map((alts) => [alts[0], alts.slice(1)]))
    for (const pkgName of ['libasound2', 'libgtk-3-0', 'libatspi2.0-0', 'libcups2', 'libatk1.0-0', 'libatk-bridge2.0-0', 'libglib2.0-0']) {
      expect(alternatives.get(pkgName), pkgName).toEqual([`${pkgName}t64`])
    }
  })

  // Catches an Electron upgrade that links a new library: on Linux with binutils (CI's ubuntu runner), the
  // binary's NEEDED entries must all be known above. Elsewhere there is no ELF binary to read.
  const electronBinary = join(root, 'node_modules', 'electron', 'dist', 'electron')
  const canRead = process.platform === 'linux' && existsSync(electronBinary) && (() => {
    try {
      execFileSync('readelf', ['--version'], { stdio: 'ignore' })
      return true
    } catch {
      return false
    }
  })()
  it.skipIf(!canRead)('knows every library in the Electron binary', () => {
    const dynamic = execFileSync('readelf', ['-d', electronBinary], { encoding: 'utf8' })
    const needed = [...dynamic.matchAll(/\(NEEDED\)\s+Shared library: \[([^\]]+)\]/g)].map((m) => m[1] ?? '')
    expect(needed).toContain('libasound.so.2')
    for (const lib of needed) {
      if (!ALWAYS_THERE.has(lib)) expect(Object.keys(DEB_PACKAGE_OF), lib).toContain(lib)
    }
  })
})
