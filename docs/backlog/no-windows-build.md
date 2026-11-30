---
worth: later
where: electron-builder.yml:131
added: 2026-11-30
---
# No Windows build of the cockpit

`electron-builder.yml` builds macOS arm64 (dmg) and Linux x64 (AppImage, deb) only; `docs/design.md` §1 lists
"Windows builds" as out. A plugin that supports Windows therefore cannot be tried there. The Speak plugin
(`bronos.speak`, run 005) writes its Windows path (a named pipe, PowerShell's sound player, the zip uv) but marks it
untested for this reason (Oleg, 2026-11-29: "Mac + Linux now").

Known gaps a Windows build would hit: node-pty's Windows backend (ConPTY) and its rebuild in CI; `killChild`
(`src/main/kill-child.ts`) kills only the leader on win32, so `ctx.processes`' "process group SIGKILLed" promise does
not hold there; the CLI socket is a Unix socket; the second-instance and server-mode code refuse win32; signing and
an installer target (nsis); a Windows runner in `ci.yml` and `release.yml`.

The value decision is open: build it once someone wants the cockpit on Windows (Oleg or a marketplace user asking).
