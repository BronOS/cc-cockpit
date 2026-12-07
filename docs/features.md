# cc-cockpit in detail

The full behaviour of the app, for anyone who wants more than the [README](../README.md). The design and the reasons
behind it are in [design.md](design.md).

## Features

- One window per project (a folder), a project picker, restore of the last open projects; each
  window reopens at its last size, place and maximised / full-screen state. One bar across the
  top holds the project's name and path, the other windows' Claude strip (the bundled Sessions plugin's), a "+" and
  the gear (on macOS it is the title bar, traffic lights included: the strip takes only its entries' width, so the
  rest of the bar drags the window and a double-click zooms or minimises it as System Settings says). The "+" (or File > Open Project…) brings the
  picker back to open another project.
- A colour per project, to tell windows apart: Settings > This Project > Colour picks None, one of
  eight palette colours (red, orange, yellow, green, teal, blue, purple, grey; each tuned per
  theme) or Custom… (the system colour panel). The project's window gets a 3px line along its top
  edge and a faint tint of its top bar, and a dot by its name there, on its entries in other
  windows' top bars and in the project picker; a change shows in every window at once.
- Many tabs: the tab strip never grows past the centre column. Tabs shrink to a minimum width, then
  the strip scrolls (the mouse wheel scrolls it sideways, the active tab is brought into view, the
  edges fade where tabs are hidden), and an "All tabs" list button appears while tabs are hidden.
- Terminal tabs (`claude` or a shell), `claude --resume` on restore. A tab whose process ends
  normally closes: a Claude or command tab on exit code 0 (`/exit`, a command that finishes), a
  terminal on any exit code (a shell reports its last command's status, so Ctrl+D can exit 1).
  Otherwise it stays with an "exited" banner with Restart / Close (a failed Claude or command, a
  shell killed by a signal or ended within 1 s of starting). Settings > General > Tabs > "When a tab's
  process exits" can keep every exited tab instead.
- Selecting text while a program owns the mouse (Claude Code selects and copies by itself): hold Option
  (macOS) or Shift (Linux) while dragging for the terminal's own selection, then Cmd/Ctrl+C. Claude Code's
  own copy goes to the clipboard of the machine it runs on, so in a remote window or a browser view this
  is the way to your own clipboard.
- A project that opens with no tabs (nothing restored, no plugin tab) starts one Claude tab in the
  project folder; closing the last tab later leaves the window empty. Settings > General >
  Tabs > "Open a Claude tab when a project opens with no tabs" (on by default) turns it off.
- Closing a tab that is still running (the ×, Cmd+W, the palette's Close Tab, the tab menu) asks
  first, naming the tab and, for Claude, its status; Cancel is the default. "Don't ask again" in
  the question, or Settings > General > Tabs > "Ask before closing a tab that is still
  running" (on by default), turns it off. A tab whose process already ended closes at once.
  A page tab with unsaved text (an editor file) always asks, whatever that setting says, and so do
  closing its window, reopening it for a setting that needs a new window (window transparency;
  Cancel keeps the window as it is) and quitting (on macOS, Cancel there also cancels a logout or
  shutdown that asked the app to quit). In a browser (web access), closing, reloading or leaving
  the page while one of its page tabs holds unsaved text gets the browser's own "Leave site?"
  question. A remote server's window on the desktop (Remote servers) asks when you close it while
  one of its page tabs holds unsaved text (Discard and Close, or Cancel). Known limit: quitting the
  app, and the app's own reloads and closes of that window (signing in again, the tunnel coming
  back on another port, Forget, the project closed on the server) do not ask, so save there first.
- Ctrl+Tab (Ctrl on every platform; Cmd+Tab is macOS's app switcher) goes back to the tab you were
  in before. Hold Ctrl and press Tab again to walk further back through the tabs in recent order,
  Shift+Tab or the arrow keys to step back; after a moment an overlay lists the tabs, and letting go
  of Ctrl picks the highlighted one. Esc cancels, Enter picks. Move the mouse over the list and it
  stays open after the release, for a click. Both chords can be rebound in Settings (Switch to
  Recent Tab). Known limit: the chord is not seen while the keyboard is in a plugin's panel page
  (a sandboxed frame keeps its keys); a web panel forwards it, and the overlay then waits for a click or Enter. A page
  tab (an editor file) forwards it too, but the keyboard stays in the page: the switcher's arrows and Enter also act in
  the editor and letting go of Ctrl does not pick, so pick with a click.
- Tab flags, to come back to the tab that matters while Claude works in many: right-click a tab
  (or Shift+F10 on it) > Flag and pick one of six colours (red, orange, yellow, green, blue,
  purple), Edit note… for a short reminder (up to 80 characters; Enter saves, Esc cancels), Clear
  flag to remove it. Toggle Tab Flag (Cmd+Shift+F, Ctrl+Shift+F on Linux; in the palette and
  Settings > Keybindings) flags the current tab with the last colour you picked, or clears its flag.
  Any tab kind can be flagged. A flagged tab gets a coloured bar along its bottom edge, its note as
  the first line of the tooltip, and stays wider than other tabs when the strip is crowded; when it
  scrolls out of view, that edge of the strip shows its colour, the All tabs button gets a dot, and
  All tabs lists flagged tabs first with colour and note, as the Ctrl+Tab switcher does. When a
  flagged Claude tab finishes and waits for input while you are in another tab, its bar pulses
  until you select it (a steady tint instead when the OS asks for reduced motion). Flags are kept
  until cleared, also across a restart of the app; the Sessions panel lists flagged sessions in a
  group at the top, and other windows' top bars underline a flagged entry in its colour. Only you
  set a flag: plugins can read it, never write it.
- Plugin switches in a Claude tab's menu: a plugin can add up to two (Speak's "Read aloud", say). Right-click a Claude
  tab: each such plugin has a section under its name with its switches; tick one to turn it on for that tab. While one is
  on, the tab shows a small marker that pulses while the plugin works on it; click the marker to tell the plugin (stop
  reading, say). A greyed switch says why it cannot work yet (what is missing). A new tab starts with all off, unless you
  ticked "Turn on in new tabs" under a switch (in any Claude tab's menu): then each Claude tab you open yourself from the
  desktop window (the + button, the new-tab menu, a shortcut, Split ▸) starts with that switch on. That choice
  is yours, kept by the cockpit for every project until you untick it or uninstall the plugin; ticking it does not change
  the tab whose menu you used, and it is skipped while the switch is greyed. Tabs a plugin or Claude opens (a team's, say),
  Ask's Continue in a tab, a guest's, a browser view's and the tab a window opens with start with all off. A switch
  stays on across a restart while its plugin is installed. A switch that reads Claude's replies hands that plugin each reply
  of that tab once Claude finishes the turn (up to 64 KiB of text), and nothing from other tabs. Only you flip them, from
  the desktop window; browser views, guests and server mode do not show them.
- Drag a tab left or right to move it; a bar shows where it lands, Escape puts it back, and the
  new order is kept after a restart. The tab menu (right-click) has Move left / Move right too.
  The strip doesn't scroll by itself while you drag, so with more tabs than fit, move a tab out of
  view in steps.
- Settings > Appearance > Tabs > "Close button position" puts each tab's × before its
  label (Left) or after it (Right, the default), in every open window at once. An overlay's ×
  follows the same setting.
- Transparent project windows: Settings > Appearance > Window > "Transparent background"
  lets the desktop show through the top bar, tabs, terminal and side zones while text, menus,
  dialogs, overlays and the settings screen stay solid. A window is made see-through or solid when
  it opens, so after a change the window you changed it in offers "Reopen window": it closes and
  opens again with its tabs as after a restart (Claude conversations resume, shells start fresh,
  anything running is stopped); "Later", and every other open window, keep how they were made
  until they are next opened.
  "See-through" (Whole window, or Main area only: the side and bottom panels stay solid, the top
  bar, tabs and terminal see-through), "Background opacity" (40–100 %, default 80 %) and "Blur behind" (off by default; macOS vibrancy, Windows 11
  acrylic) change every transparent window at once. Linux has no blur, and needs a compositing
  window manager for transparency.
- The terminal font, apart from the app's own: Settings > Appearance > Terminal sets the
  family, size, line height, letter spacing and weights of every terminal (tabs and overlays), live
  in every window; "Reset to defaults" goes back to JetBrains Mono Nerd Font 13. The family is a
  searchable dropdown: Bundled (two Nerd Fonts that come with the app, so a zsh or starship theme's
  icons draw with nothing installed), Installed (the monospaced fonts on this computer) and
  Custom… (a CSS font list typed by hand); the preview line shows whether a font's icons draw.
- Bundled fonts (in `src/renderer/assets/fonts`, loaded by the app only, never installed on the
  system): JetBrains Mono Nerd Font Mono (Nerd Fonts v3.5.1, JetBrains Mono 2.304), SIL Open Font
  License 1.1, and MesloLGS NF (romkatv/powerlevel10k-media), Apache License 2.0; the licence
  texts sit next to the font files and ship in the packaged app (`Resources/fonts/`).
- Your own commands in the new-tab menu: a label and a command line (`lazygit`, `npm run dev`,
  `docker compose logs -f | grep api`), app-wide (Settings > General) and per
  project (Settings > This Project); the menu lists Claude, Shell, the app-wide entries, then the
  project's. An entry opens a tab named after its label that runs the command in your login shell
  (`$SHELL -l -i -c <command>`, so your aliases, functions and PATH work) in the project folder.
  The tab keeps its own copy of the command (editing the entry later does not change it). After a
  relaunch such tabs come back "not started" and run only when you click Restart. Set an entry to
  "Overlay" instead of "Tab" and it opens over the tabs in a full-size terminal overlay (marked
  "overlay" in the menu): handy for `lazygit` or `yazi`. Esc goes to the program; the overlay
  closes when the program exits, or with Cmd+Shift+W. Overlays are not restored. Overlays are centered dialogs, 75 % of
  the window by default; a plugin's spec can ask for `size: 'large'` (about 90 %) or `'full'` (the whole window below
  the top bar).
- Claude status from hooks: tab dots (core), and through the bundled Sessions plugin (`cockpit.sessions`, on by default,
  ships with the app) a top-bar strip of the other windows' sessions and a Sessions panel (left zone) with notes,
  steps and changed files (a click opens the file through "Plugin used to open files", the built-in `git diff` overlay
  without one). The card of the tab the window shows has its frame in the accent colour. A permission
  prompt, a question from Claude and a plan approval all show as needing you and sort first.
  With the plugin off there is no strip and no panel; tabs, dots, `ccc sessions` and notifications work as before.
  The strip also has one chip per connected server (see "Remote servers" › "Other machines in the strip").
  A Sessions panel placed before 0.10 keeps its zone, order and size.
- Session names: a Claude tab is named after the topic Claude Code puts in its terminal title (`File tree plugin`),
  in the tab strip and the Sessions panel, its spinner glyph left out; "Claude N" until Claude has one. Plugins see it
  as `title` in `ctx.sessions`.
- The last prompt under each session is what the person typed: Claude Code's own markup in a user turn is taken out
  (a `<system-reminder>`, a `<task-notification>`, an agent message, a `!` command's output). A turn made only of that
  markup keeps the prompt before it; a slash command reads `/name args`, a shell command `! command`.
- Changed files per session (the Sessions plugin's setting, Settings > Plugins > Sessions, 10 by default; a value set
  before 0.10 in Appearance and keys is moved there once): the Sessions panel lists that many of a session's changed
  files; the rest are behind Show all (N more) / Hide (N) under the list.
- Session gist (off by default; Settings > General > Claude sessions): after a turn ends, Claude Haiku
  writes a one-line summary of the session from its last five prompts, shown in the Sessions panel in place of the last
  prompt (which stays as the tooltip). It uses your Claude Code login (`claude -p --model haiku --safe-mode`, so none of
  your hooks or MCP servers run and no transcript is kept), one small request per gist: only when the prompts changed,
  at most one a minute per tab and two at once. Failures are logged only. Turning it off cancels runs and hides gists.
- Rate limits from the status line (on by default; Settings > General > Claude sessions): Claude tabs run the app's
  status line command, which passes the plan's 5-hour and weekly usage, the session's cost and its context fill to
  plugins (`ctx.sessions.rateLimits`, `SessionInfo.costUsd` / `contextPercent`) and then runs your own status line from
  your Claude settings, so it looks as before. Turning it off applies to tabs started afterwards.
- Keep the computer awake while Claude is working (on by default; Settings > General > Claude sessions): while any
  Claude tab in any window is working, the computer does not idle-sleep; it may sleep again a minute after the last one
  stops. A tab waiting for your permission does not count. The display can still sleep, and closing a laptop's lid or
  choosing Sleep still sleeps it (on Linux, see below). macOS shows the hold in `pmset -g assertions`; Windows uses
  `SetThreadExecutionState`. Linux needs systemd: the app takes a logind sleep lock (`systemd-inhibit --what=sleep
  --mode=block`, listed as `cc-cockpit` / "Claude is working" by `systemd-inhibit --list`) over the system bus, so it
  works on any desktop (Hyprland included) and on a server with no session bus; with no `systemd-inhibit` on PATH only
  Electron's own request is made, which only GNOME-style desktops answer. On Linux the lock blocks only system sleep:
  the screen still dims, locks and turns off, and closing the lid still sleeps the computer (logind's default), but a
  Sleep you pick from a menu (`systemctl suspend`) is refused while the lock stands (`systemctl suspend -i` overrides
  it, asking for your password). polkit allows the lock to a desktop session and to a systemd user unit (measured
  with the user also logged in at the desktop; a lingering user unit with nobody logged in was not run); a process
  outside any login session (started with `su` or `runuser` over ssh, a system service) is refused, which the app logs
  once ("keep awake: systemd-inhibit exited before the release ... Access denied"); the setting still shows on. The
  lock goes away with the app, even when it crashes. A browser of a desktop shows the switch but cannot change it; a
  server's browsers can.
- Sending text into a session through a gate (see limitations), with queueing while Claude is busy.
- Typing in a Claude tab takes it over from plugins: once you type or paste there, plugins can no longer send text into it and their queued texts are dropped (clicks, focus and terminal replies do not count; Discuss with Claude still works).
- Drop files or folders from Finder or your file manager on a Claude or shell tab in the desktop window and their paths are
  pasted into it, as Terminal.app does: absolute, backslash-escaped for a shell (an ASCII space and the shell characters;
  other characters, a screenshot name's narrow space included, stay as they are), separated by a space with one after the
  last, and no Enter. Nothing is copied. It is your own paste, as Cmd+V would be (the tab counts as typed in), and the
  drop also selects the pane and takes the keyboard there, as a click would. While Claude is asking for a permission nothing is pasted (a key could answer it) and a
  notice says to drop again once it is answered; any other time it goes in. A path with a control, bidi or invisible
  character is not pasted and a notice says why. Command, page and Terminal panel tabs take
  no drops. In a browser view or a remote server's window a drop on a tab uploads instead (see "Web access" › "Uploads").
- Zones with movable, collapsible panels (move or hide one from the "…" in its header or a
  right-click on its icon); an overlay stack (terminal, html, url).
- Panel order: each zone keeps one ordered list of panels, saved per project and applied the same after a restart.
  Move up, Move down and Move to top (disabled at the first or last panel) are in both the icon's right-click menu
  and the header "…" menu. An icon can also be dragged in its strip: a line shows where it lands, a drop on the
  other zone's strip moves it there at that place, Escape cancels, and a press that barely moves is still a click.
  A strip stays a drop target while its zone is collapsed or auto-hidden. "Move to …" still puts a panel at the end
  of the other zone. Dragging is mouse only; the keyboard has the menu items.
- Side zones give way to a narrow terminal (Settings > General > Side panels, on by default, minimum
  terminal width 720 px, 400 to 2000): when the window narrows so the terminal would be under the minimum, the right
  zone's panels hide first, then the left one's; as it widens they come back, left first, each once the terminal keeps
  the minimum plus 48 px with it shown (no flapping at the threshold). The icon strips stay; a click on an icon, the
  zone's toggle key or `ctx.panels.show` shows a hidden zone, and it stays until the window next shrinks. Only zones the
  app hid come back: one the person closed stays closed, and the saved layout never records an auto-hide. A zone dragged
  wider never pushes the other one out; the window's next shrink decides.
- Two-way html overlays: `ctx.overlay.start(spec)` returns `{ result, post, onMessage, close, focus, onButton, setButtons,
  onDiscuss }`; the page's `ccPanel.post(message)` without a `result` key reaches `onMessage` and keeps the overlay open,
  `ccPanel.post({ result })` still closes it, and the host's posts wait until the page has loaded. Messages up to 1 MiB
  less 8 KiB, routed by main only between the overlay and the plugin and window that opened it. Esc dismisses without
  asking the page.
- Overlay toolbar, loader and Discuss with Claude: every overlay (terminal, html, url) has one header row: its title, then
  on the right Discuss with Claude, the labelled buttons, a divider, the icon buttons and the close button (✕ on the side
  Settings > Appearance names). The buttons are the opener's (up to 4) and those other plugins add to overlays of the
  same `type` (`ctx.overlay.buttons`: the Inbox's Done on a Gmail message, the reviewer's Edit on a file); a button may
  sit right after the title (`slot: 'start'`) or among the icons (`slot: 'icon'`, its label as the tooltip). More than
  6 buttons fold other plugins' buttons into "…" first; the opener's own title-side and icon buttons never fold. An overlay opens at once with a spinner
  and "Still loading…" after 10 s; ✕ and Esc work throughout. Discuss with Claude is core's: it shows for a typed overlay
  (or one whose opener answers `onDiscuss`), lists this window's Claude tabs and New session, sends `About: <title>` and the context through the send gate (queued while the tab is busy) and selects the
  tab. A "Discuss prompt" (Settings › General, overridable per project under This Project; empty by default) is appended to every such message, after the context and never cut. A plugin whose overlay has no type and no `onDiscuss` shows only ✕ (an older plugin looks as before).
- Notes and Ask in a plugin's window: a plugin that draws a document in its own window (`overlays.perView`, `notes: { key }`
  in `ctx.overlay.start`, say `jira:PROJ-123`) gets notes kept by the app: notes on selected text and one "note for
  Claude", shared live by every screen showing the window, kept over Esc and restarts, per project and plugin; each note
  keeps its author (you, a guest's invite name, or the plugin). You and write guests write them, read-only guests see
  them. Caps: 200 notes, 4,000 characters each and for the note for Claude; a note past a cap is refused, never cut.
  Discuss with Claude sends the notes as their own part, marked as data and saying who wrote each ("note by guest
  Ann"), never cut (the document gives way; notes alone too long refuse the send and say why); once the text reaches the
  Claude tab, the notes it carried are removed (one edited meanwhile stays; a send still queued keeps them).
  **Ask** is a chat with Claude about the window's document, from the page (`ccPanel.ask`): yours is a regular
  `claude -p` session in the project folder with your settings, CLAUDE.md, plugins, hooks, MCP servers and permission
  rules; anything that would ask permission is denied (nothing can answer a prompt there yet). A write guest's Ask has no
  tools and none of your customizations (it answers from the document); a read-only guest has none. Claude starts on the
  first question; reopening the window (after Esc or a restart) shows the chat and the next question continues the same
  session; **Continue in a tab** opens that session in a regular Claude tab and takes you there (the window closes; reopen it any time). The model and effort pick is remembered.
  Limits: one chat per window copy, 3 per plugin per window, 6 in the app; a question at most 10,000 characters, an
  answer cut at 100,000, a turn 5 minutes, a chat ended after 15 idle minutes (its history stays).
  In a project folder Claude Code has never trusted, your Ask answers from the document only (like a guest's) and says so:
  open a Claude tab in the folder once and accept its question, then ask again.
- Discuss from the page: a window's page can open the toolbar's Discuss with Claude popover from its own button
  (`ccPanel.overlay.discuss()`); you send from the popover. It starts on the opener's or the active Claude tab, or on New
  session when the page asks (`{ preselect: 'new' }`, as a mail window's Discuss on a selection does). Send arms after about a second, Enter and Space in it do
  nothing, the page keeps the keyboard, and a page cannot open it more than 5 times a minute (none for 2 s after you
  cancelled one). Not for read-only guests.
- Parts: a window can show another plugin's page beside its own: Gmail or Calendar says which issues a mail or event
  names, and the Jira plugin, when the key is one of its projects', draws the issue next to it (side by side on a wide
  window, stacked below 1280 px, one at a time behind a switch below 700 px; the divider is remembered per device). Each
  part has a strip with its plugin's name and ✕. Discuss and Ask take the part's text too. A guest sees a part only when
  both plugins are shown to it; otherwise it sees the window without the part.
- The overlay kit (`kit/`): optional components for those windows (a sanitizing document renderer, a selection menu,
  notes, the note for Claude, the Ask chat, side tabs, an Original frame, a Discuss button, an error state) and a host
  helper that replays one window's state to every screen. Plugins copy a pinned version into their repo; the app never
  serves it, so a plugin works the same on an older app (without notes and Ask).
- Component stylesheet: the panel SDK adopts `components.css` (buttons, inputs, rows, chips, a spinner and the like, all
  in a low-priority `@layer cc`) before the plugin's own CSS, so plugin pages look like the app's and any rule of the
  plugin still wins; `ccc guide style` lists the classes, and the bundled plugins use them.
- Slots: a plugin can place a slot in one of its panels (`ctx.panels.slots`, at the top or the bottom) and another plugin
  draws it (`contributes.slots`, `ctx.slots.onOpen`): the Inbox places an `agenda` slot, the Calendar fills it. The
  shell draws the frame and a port joins it to the provider only. With several providers of a type, Settings > This Project
  picks one (or "None"); with none picked nothing is drawn. The top bar's strip of other windows' sessions is the
  app slot `sessions-strip`; the plan usage meter before the gear is the app slot `usage-meter`.
- Plugin system: install from git, from the Marketplace, or link a folder, per-project enable, a sandboxed panel
  per plugin, a host API (settings, storage, exec, schedule, badges, overlays, notify, opening a web page in the
  system browser with `ctx.openExternal`...). A panel's icon is drawn in
  the strip's text colour (only its shape counts), so it follows the theme, hover and open states.
- Plugin notifications: `ctx.notify(text, { title, sound, action })`. `sound` rings a short sound from the window (the
  same on every OS; Settings > General > Notifications > "Notification sounds" turns it off; at most one per
  5 s per window). "Sound" there picks it, one for all notifications: a built-in tone made in the app (Chime, the
  default, Bell, Ping, Soft pop, Two-tone, Marimba) or a sound file from the system's sound folders (Linux
  `/usr/share/sounds` and `~/.local/share/sounds`, macOS `/System/Library/Sounds` and `~/Library/Sounds`, Windows
  `%WINDIR%\Media`), with "▶ Play" to hear it. A plugin can offer the same picker in its settings (`"format": "sound"`,
  first entry "App default") and ring the person's pick for its own notifications; it never names a file, and an id
  the app no longer offers rings the app's sound. `action: { label }` makes the notification clickable (a button on macOS and Windows) and the call
  resolves `{ clicked: true }`, so a calendar plugin can join the meeting on a click; it waits at most 10 minutes.
- Panel headers: a plugin can put a short muted text ("3 open", "synced 2 min ago") after its panel's title and up to
  three icon buttons (refresh, add, search, filter, settings, open external, check, sort, or its own SVG) before the
  "…" menu (`ctx.panels.header`, clicks through `ctx.panels.onAction`). A busy button spins and ignores clicks. The
  header is cleared when the plugin stops or reloads.
- Plugin storage: `ctx.storage` is per project; `ctx.appStorage` (with an atomic `increment`) and `ctx.appDataDir` are
  shared by every project window, for state that must add up across windows. Both are kept when the plugin is
  uninstalled (only secrets are deleted). App storage is written to disk about 300 ms after a change and at quit, so
  a crash of the app can lose the last fraction of a second of it.
- Plugin secrets and sign-ins: core has no accounts. A plugin brings its own sign-in: a token in a
  "secret" field of its settings form, `ctx.secrets` (a per-plugin store encrypted with the OS
  keychain), the optional `ctx.oauth` helper (system browser, loopback redirect, PKCE, refresh),
  or a CLI login in a terminal overlay (`ctx.overlay.open`, `ctx.exec`). Secret values never reach
  a renderer. On Linux they need an unlocked Secret Service keyring or KWallet; the app picks the Secret Service
  by itself on desktops Electron doesn't know (Hyprland, sway) when one is on the session bus, and otherwise the
  error says what to start. An `accounts.json` left in the data dir by an earlier build is unused and can be
  deleted by hand.
- Plugin services: a plugin declares `services.provides` / `uses` (a name and a whole-number major version) in
  `plugin.json` and calls other plugins of the same project with `ctx.services` (`provide`, `use`, `emit`; handle
  methods are async, `handle.on(event, fn)` listens). Calls and events carry plain data only (copied with
  `structuredClone`). With two providers of one service, Settings > This Project > "Plugin used for <service>" picks
  one for the project (it restarts the project's plugin host). A missing provider does not block enabling a
  plugin: the consumer runs, its calls throw, and the Plugins page warns (also for a version mismatch).
  Inside a provider's method, `ctx.services.caller()` is the id of the calling plugin, for per-caller counts or caps.
  A plugin that reads every provider of a name (Inbox reading every `inbox-feed`) declares it in `services.collects`
  and calls `ctx.services.useAll` (0.9.7+): all providers answer, events come from each with its id, and the
  Plugins page shows no pick or warning for a name only such plugins use.
- Open-file hook: a plugin with `contributes.openFile` takes a click on a changed file in the Sessions panel
  through `ctx.files.onOpen({ path, tabId })` (path relative to the project; main checks the tab and the path).
  With several such plugins, or to keep the built-in viewer, Settings > This Project > "Plugin used to open files"
  picks one per project. The built-in viewer opens when the plugin is not active, has no listener, its listener
  fails, or it does not answer within 2 s, and for a file outside the project. A plugin whose `openFile` has
  `whenPicked: true` (the Editor) is a candidate only when the project picks it, never the default.
- Plugins open tabs: a Claude tab with `ctx.sessions.open` (a prompt as an argument, a model and effort, and environment
  variables from a fixed list, today Claude Code's experimental Code Mode, kept with the tab across restarts) and a plain
  shell tab with `ctx.sessions.openShell` (the person's "+" > shell: their login shell, with no command or environment
  from the plugin). Both take a cwd inside the project folder (checked by real path), open unselected unless the
  plugin passes `focus: true` for a click, and share one budget of 5 a minute per plugin.
- Edges-only scrolling in the shell and in every plugin page: no scrollbar at rest, the content fading out over the top
  or bottom 24px while content is hidden past that edge, the thin bar while scrolling (gone about a second later) or with
  the pointer near the right edge; the bar's strip is always reserved, so rows never shift. Overridable by the plugin. On
  macOS the bars are hidden this way only while they are classic (a mouse connected and "Show scroll bars" on Automatic,
  or Always), measured again when the window gets the focus, resizes or the pointer moves; overlay bars stay the system's.
  A page whose own document scrolls gets a veil in its background colour instead of the fade.
- Themes, commands, a command palette and editable keybindings, a Settings screen (`Cmd+,`) with one page per
  kind of setting, each setting on exactly one: General (tabs, side panels, notifications and sound, session gist,
  app-wide new-tab commands, the `ccc` command line, updates), Appearance (theme, window background, tab close
  button, terminal font), Keybindings, Plugins (installed plugins and the marketplace in one list; a card's gear opens
  the plugin's global settings), This Project (colour, enabled plugins and their project settings, the project's
  new-tab commands, panel zones, slot and service picks) and Projects.
- Keybindings from a panel: on the desktop the app's chords (Cmd/Ctrl/Alt chords of the key table) also work while a plugin
  panel or slot (Sessions, Usage, Files...) has the focus: main sees the key before the sandboxed frame, runs the command for
  the active tab and takes the keyboard into the shell. Chords the table lacks and bare keys stay with the panel. In a
  browser view and a remote window the panel page forwards the listed chords to the shell (the web shell's page-tab way); not run on a packaged Mac.
- Global values and project overrides: a plugin's project settings have a global value (Settings > Plugins, the card's
  gear), and Settings > This Project shows each field under "Use global" (the default) or an override of its own; a
  secret field works the same way. A plugin's app settings stay app-wide. A panel header shows a gear for a plugin with
  settings, which opens This Project at that plugin (its global page when it has no project settings). A plugin whose
  form cannot hold its settings can add an html page under the form (`contributes.settings.page`); the Inbox's rules
  editor is one. `ccc plugin config <id> --scope global|project key=value` and `--use-global key` do the same from a tab.
- The `ccc` command line tool, the `hello` reference plugin and an example plugin to copy.
- Operable by Claude: inside a tab, `ccc guide [topic]` prints bundled docs (CLI, plugin API,
  panels, web view, dev loop; works with the app closed) and a SessionStart note points Claude
  at it. A core Claude skill and the skills of enabled plugins load into the Claude tabs the app
  starts (`--plugin-dir` on a generated tree in the data dir; nothing is written to `~/.claude`).
- Plugins extend `ccc` with their own commands (`contributes.cli`, `ctx.cli.register`) and bring
  Claude skills (`contributes.skills`).
- A built-in browser plugin (`cockpit.browser`, on by default, ships with the app): a web view
  panel; `ccc browser open <url|file>` shows a page, a local file or a dev server in it,
  `ccc browser url`, `ccc browser reload`. Local files are served read-only through a
  `cc-preview` scheme. Webview panels are a core primitive (`"kind": "webview"`, `ctx.webview`).
  A full browser (tabs, history, devtools) is not built.
- A built-in reviewer plugin (`cockpit.reviewer`, on by default, ships with the app): click a file a session changed
  to see its diff (side by side or unified; the choice is remembered), select text to attach notes, write one comment
  for the file, then send the review to Claude with Discuss (the session you came from) or New session, or open the file
  in the editor with Edit. "Add note" floats just under the selection (or press `a`). A draft is kept when you close it, and a second click on a file under review brings it to the
  front. Edit appears only when a plugin provides the `editor` service. Other plugins can open the same overlay on a
  text of their own (the `reviewer` service's `annotate`: a ticket, a mail): one read-only pane, the same notes and
  buttons, no diff and no Edit. Or on HTML (a Jira issue with its panels, mentions, tables, comments and
  screenshots), sanitized against an allow-list and rendered as a document; notes go on selected text and are
  highlighted again when the draft reopens. No header row repeats the title (the overlay's title bar has it);
  the caller's `url` is an open-in-browser icon at the end of the document's first heading (the link opens in the
  system browser); key fields can show as a compact grid with coloured lozenges and name chips, or in a details column at the right
  (`aside`); the notes are a compact list under the comment, with no sidebar; links in the HTML and the details column open in the system browser on a click (http and https only, and only links present in what the caller sent; a drag-select ending on a link does not open it). A caller can hand a second document to show beside
  the first (`companion`: the Jira issue a mail is about): two columns side by side, each scrolling on its own under
  a header row that stays put (each column's label, an "Open in Gmail ↗" / "Open in Jira ↗" style button and its key
  fields, both cells the same height), a divider you drag (remembered), each header above its own document when the
  overlay is narrow; notes go on either, and Claude is told which document each is in. Esc closes the review even while an
  image is shown larger. The tab picker starts on the tab you are looking at unless the caller names one. A mail
  (`kind: 'mail'`, app 0.13.0) is shown in a reading layout: a narrow column of larger text, calm links, the subject
  first, the sender with an avatar and the time, no tint on unread mail; its remote pictures are quiet placeholders that
  the caller can fill later without the document moving (`update`), and buttons in the document (`data-action`, e.g.
  Show images) come back to the caller as a service event. A mail can also open in its **Original** view (`originals`,
  app 0.13.0): the message as its sender made it (its layout, colours and styles, e.g. a Jira notification's issue card
  with the old value struck through in red and the new one on green) on a light "paper" page under the app-themed
  header, in a frame that runs no script and loads nothing from the web; an **Original | Reader** switch sits above
  the document, and the caller hears each switch (Gmail remembers it per sender).
  The `annotate` path (another plugin's document in the Reviewer, with `companion` and `originals`) is deprecated and
  goes in 0.29.0: Jira, Gmail, Calendar and Chat now draw their documents in their own windows (notes and Ask above).
  The Reviewer's window shows on every screen of yours and on shown guests' screens (see "Web access" › "Guests"). Its
  notes are shared across the screens: they appear live everywhere, each note keeps its author (a guest's invite name;
  yours has none), write guests add and edit notes, read-only guests see them and cannot edit. Discuss sends the shared
  set and then deletes only the notes it sent unchanged (and the general note only if unchanged); a note added or edited
  meanwhile stays. A read-only guest's Close hides the window for them only.
  The reviewer renders markdown (Rendered / Source switch; the diff first when there is one) and previews images
  (10 MiB) and PDFs (pdf.js, 25 MiB, notes on selected text by page).
- A built-in editor plugin (`cockpit.editor`, on by default, ships with the app): Edit (Files, a review) opens the file
  in a tab of the main tab bar, edited with CodeMirror 6 (highlighting for TS/JS, Go, PHP, Python, JSON, YAML,
  Markdown, HTML, CSS and shell; search and replace, multi-cursor, folding, comment toggle), in the theme's colours and
  the terminal font. It autosaves after you stop typing (default 3 s, 0 off; an autosave set for micro before carries
  over, except 5, micro's old default, which reads as unset) and when you leave the tab; Ctrl+S saves at once. A save never overwrites a change made on disk meanwhile
  (Claude writing the file): a clean tab reloads by itself (the cursor stays, changed lines flash), one with unsaved
  text merges Claude's change into yours, saved with a notice when clean; lines you both changed show Claude's version
  above yours (Keep mine, Take Claude's, Keep both; ⚠ in the tab title, nothing saved until all are resolved). A file
  deleted on disk keeps its tab with Save (recreate) or Close. Binary, non-UTF-8 and
  files over 5 MB open read-only, and a file over 16 MB is not shown at all (the tab says why); a binary file goes to
  the reviewer instead. A file that turns read-only while the tab has unsaved text keeps the text and the dot (the bar
  says it cannot be saved there; Reload drops it), and it is saved once the file is writable again. A tab with unsaved text shows a dot and
  closing it asks. In a file tab, Ctrl+P (quick open: the project's files, fuzzy filtered, ripgrep's ignore rules)
  and Ctrl+Shift+H or the context menu's Find in files (plain text, case, whole word or regex; results by file, a click
  opens the tab at the line; Ctrl+Shift+F is Toggle Tab Flag by default and reaches the editor only once that is
  rebound in Settings > Keybindings, which lists a key two commands share) need [ripgrep](https://github.com/BurntSushi/ripgrep) (`brew install ripgrep`, `sudo pacman -S ripgrep`, `sudo
  apt install ripgrep`); without it they say so. A plain click on a file (Sessions, Files) still opens the Reviewer;
  pick "Editor (a file tab)" under "Plugin used to open files" in Settings > This Project to open its tab instead.
  "Open in micro" on the tab opens [micro](https://micro-editor.github.io) in a terminal overlay (a
  colour scheme and a path-to-micro setting); `ccc edit <file>[:line[:col]]` opens the file's tab at that position (marked with the unseen dot, never selected, so it cannot take the screen from a terminal being typed in; an open tab moves its cursor and gets the dot again; a missing or binary file is refused), and the Editor's skill tells Claude to use it to point at code. micro is an optional
  dependency, not shipped: install it with `brew install micro` (Mac), `sudo pacman -S micro` or `sudo apt install
  micro` (Linux). Without it, Open in micro shows that command and the `microPath` setting instead of failing silently.
  Editor, continued:
  - Language servers: TypeScript/JavaScript (`typescript-language-server`), Go (`gopls`), PHP (`intelephense`, else
    `phpactor`) and Python (`basedpyright`, else `pyright`) give diagnostics, hover, completion, signature help,
    go-to-definition, find references, rename, format, code actions and document symbols. A missing server is not an
    error: the file is highlighted and a bar shows the install command. The app setting `servers` (language,
    extensions, argv) adds or overrides one. A server runs your project's tooling, as in any IDE. A definition outside
    the project (`node_modules`, module cache) opens read-only.
  - Claude's changes: lines changed against git `HEAD` get a bar in the gutter (hover shows the old lines, a click
    opens the Reviewer's diff); the Reviewer's notes for the file show there too, and "Add review note" on a selection
    (Ctrl/Cmd+Shift+N, or the context menu) adds one.
  - Ask Claude (Ctrl/Cmd+L, or the context menu on a selection): a question with the path, lines and selection, sent
    to a new session by default (or a Claude tab you pick, the last used one listed first) through the send gate, so it waits
    for *waiting for input*. All of the file's review notes go with it, after the selection (`Review notes on this
    file:`, each in the Reviewer's own form, `1. Lines 40-44:` with its quote and the note, those on the asked lines
    marked `(on the asked lines)`), on the lines the gutter shows them, so unsaved edits above a note do not throw it
    off; cut at 8,000 characters with `(review cut: too long)`. As with the Reviewer's Discuss, the sent notes are then
    deleted from the Reviewer once a Claude tab's prompt shows they arrived (a queued send when the tab takes it;
    watched for an hour); cut notes, a failed send or a note edited meanwhile stay. Needs Reviewer 0.3.0 or newer for
    the notes, and one with `removeNotes` for the delete.
  - Quick chat (Ctrl/Cmd+K on a selection, or the context menu): a short headless Claude, read-only (Read, Grep, Glob; no settings, hooks
    or MCP servers), proposes a replacement shown as an inline diff with Accept and Reject; Claude never writes the
    file. The chat's header has a model and an effort picker, preselected from the app settings `quickChatModel`
    (default `sonnet`) and `quickChatEffort` (default `default`: no `--effort`, Claude Code decides; else low, medium,
    high, xhigh or max); a change applies to the chat's next question (the answer running keeps its own), which goes
    to a new headless Claude resuming the same session. The host checks both values against its own lists. The last
    pick a question went with is remembered app-wide (every window, after a restart) and starts the next chat, until
    either setting is changed: then the settings win again. These runs leave transcripts in `~/.claude`, so the Usage
    panel counts them.
  - Mod+click or Alt+click adds a cursor; the page tab follows Ctrl+Tab, drag, flags and restore like any tab.
- Page tabs: a plugin can draw a tab of the main tab bar as its own page (`contributes.tabs`, `ctx.tabs`); the editor
  is the first. Such a tab holds unsaved text, so its page stays loaded while you switch (the 6 most recent; a tab
  without unsaved text that left them loads afresh when selected), survives a plugin restart and a browser reconnect,
  and closing a tab with unsaved text asks (see closing a tab above). A plugin has at most 64 page tabs per project.
  A page tab can be a split pane or a tab group member (Tab groups and split view), for example a file beside Claude; alone it fills the whole tab area.
  Unsaved text is counted per view: a browser that has the project open can make the desktop's close ask about a tab
  until that browser disconnects. Plugins can also run long-running
  child processes with `ctx.processes` (argv only, 16 per plugin, killed with the plugin).
- A built-in file tree (`cockpit.files`, on by default, ships with the app): a Files panel (left zone) with the
  whole project folder, so any file can be opened and discussed with Claude, changed or not. A click opens it through
  "Plugin used to open files" (the reviewer by default: the diff for a changed file, the file itself otherwise, with
  notes, Discuss and New session); Edit opens it in the editor. "Open with" rules (app setting) send chosen extensions to the system app, a
  terminal command in an overlay or a new tab (`{file}` as one argument), or the viewer; the menu lists them all. Hidden files and git-ignored files are shown (ignored
  ones dimmed) unless the app settings "Hide hidden files" / "Hide ignored files" are on; `.git` is never shown.
  Folders load when expanded and are watched (`fs.watch`) while open; git marks (M, A, ?, R, U, D) follow the work
  tree and the index. The filter box searches git's tracked and untracked files (not ignored ones), or a bounded walk
  outside git. A right-click menu (also the context-menu key and Shift+F10; files 0.2.0): Open, Open with default app,
  Reveal in Finder / Show in Explorer / Open in file manager, Ask Claude about this file (a new Claude tab whose prompt names
  the path), Open terminal here (a folder's: a selected shell tab in that folder), Copy path, Copy relative path,
  Rename…, New file…, New folder… and Move to Trash. Move to Trash asks in the
  app's own dialog and is recoverable; Open with default app refuses folders, executables, app bundles and script or
  program types (`.sh`, `.command`, `.exe`, `.js`, `.jar`...). In a browser view of the project (web access, server mode, a
  remote window) the menu also has Download on a file and, on a folder and the project folder, Download as .zip and
  Download as .zip with .git and node_modules (both always listed); see "Downloads" under Web access. For an owner or a
  write guest the menu on a folder and the project folder also has Upload here…, and files dragged from the device onto a
  folder row, a file row (its folder) or the empty area (the project folder) upload there; see "Uploads" under Web access.
  Upload temps (`.cc-upload-*`) are never listed.
- Usage (`cockpit.usage`, on by default, ships with the app): a meter at the end of the top bar (today's API-equivalent
  spend and the plan's rate-limit use) and a Usage panel with Today / 7 days / 30 days totals, tokens by kind, the plan's
  5-hour and weekly windows (as Claude Code reports them through the status line; a window past its reset is hidden),
  and spend by project, model and session. It reads Claude Code's transcripts in `~/.claude/projects` (subagents
  included) incrementally; one window scans for all. Amounts are what Anthropic's API would bill at list prices, not
  what a subscription costs.
- Annotate (`cockpit.annotate`, on by default, ships with the app): notes on Claude's last reply. Hover over a Claude
  tab's terminal and a small pencil button shows in its bottom-right corner, just above Claude's prompt box (click it),
  or run "Annotate: Annotate last reply" from the command palette for the selected Claude tab. An overlay shows the
  reply of the tab's last turn as Markdown (read from Claude Code's transcript, so every text block of the turn, the ones
  between tool calls included). Select a passage for Ask about this, Note (a box under the selection; the noted passage
  stays highlighted) or Discuss (on a passage with no note yet, the note box first; once the note is added, the send popover opens on the
  same tab). The header's
  Notes and Ask open a drawer at the right: the notes, with a field at their foot for a note on the whole reply, and a
  side chat about the reply. Discuss with Claude in the header sends the notes, quoted, as data, straight to the reply's
  tab (queued while it is busy; when the tab is gone or not ready, the list of Claude tabs opens instead); its ▾ lists the
  Claude tabs with the reply's tab first. The title names the tab when it has a
  name or topic. Notes are kept per reply over Esc and restarts until they are sent.
  The button is the desktop window's only (not in a browser view, for a guest or in server mode); the command works in
  every view.
- Bundled plugins (browser, reviewer, editor, files, sessions, usage, annotate) can be switched off for the whole app (Settings > Plugins, "Off in all
  projects") or per project, and replaced through the existing picks: another plugin providing `editor` / `reviewer` in
  the provider pick, another file handler in "Plugin used to open files". Ids starting with `cockpit.` are reserved for
  plugins that ship with the app; the template plugins are `example.hello` and `example.plugin` (renamed from
  `cockpit.hello` and `cockpit.example`: a link under an old id no longer loads, so unlink it and link the folder again;
  its settings, switches and storage stay under the old id). If you linked your own
  copy of `cockpit.reviewer` or `cockpit.editor` earlier, unlink it (`ccc plugin unlink`): the app drops such a linked
  record at start with a log line and uses the bundled plugin (settings and per-project switches carry over).
- Plugin dev loop from a tab: `ccc plugin new|link|unlink|list|logs`. `link` asks you to confirm
  in a native dialog, since a linked plugin runs with full access. A linked folder is watched and reloads on edits,
  except a nested folder with its own `plugin.json`, which is another plugin; `plugin new` also writes into a folder
  that holds other files, refusing only to overwrite one. `ccc plugin config <id> [key=value...]` reads and sets
  a plugin's settings (never a secret field), `ccc panel show <plugin>/<panel>` reveals a panel, and `ccc guide types`
  prints the SDK types.
- Per-plugin limits: a plugin may open 5 tabs a minute and send 30 texts a minute through `ctx.sessions`, and a room
  member sends 20 room messages a minute (60 in one room); `roomsPerProject` (5 rooms open at once in a project, at
  most 20), `membersPerRoom` (20 members in one room, at most 50) and `panesPerGroup` ("Panes a plugin may fill in a
  group": a plugin's `beside` places a split pane only while the group has fewer, 4 by default, from 2 to 8) are
  limits too. Each limit has a global value, set in Settings > General
  ("Plugin limits") for every plugin, and a per-plugin override in Settings > Plugins (the plugin's "Limits"): a
  plugin gets its override, else the global value, else the built-in default. The plugin's Limits view marks each
  value "global" (with the value) or "set for this plugin", and "Use global" drops the override; on the General page
  "Use default" drops a global value. Counting stays per plugin: a global 10 gives every plugin its own 10. A change
  applies at the next open or send, with no restart. From a shell outside cockpit: `ccc plugin limits <id>` prints a
  plugin's values, each marked `(plugin)`, `(global)` or `(default)`, `ccc plugin limits <id> opensPerMinute=10` sets
  one and `--default <key>` drops an override; `ccc plugin limits --global` prints the global values and takes the
  same `key=value` and `--default <key>`. Keys, defaults and ceilings (for a global value and an override alike):
  `opensPerMinute` 5 (at most 60), `sendsPerMinute` 30 (300), `roomSendsPerMember` 20 (120), `roomSendsPerRoom` 60
  (600), `roomsPerProject` 5 (20), `membersPerRoom` 20 (50), `panesPerGroup` 4 (8, and at least 2). They are stored app-wide in `app.json` (`pluginLimitsGlobal`, `pluginLimits`), never in the plugin; the
  write is refused for a caller with a tab token (shell only), reading is allowed. Uninstalling a plugin drops its own
  limits; the global values stay.

## Rooms

A room lets Claude tabs message each other and share documents, under rules main enforces. A plugin makes the room and
puts tabs in it (it opens a tab into the room, or hands a tab a one-time invite that the tab redeems itself with `ccc
room join <invite>`); you never build one, but you see and steer it. A tab is in one room at a time.

- **What you see:** a member tab has a room marker in the tab strip and in the Sessions panel (title and name in the
  tooltip; the Sessions panel marker needs `cockpit.sessions` 0.3.0, bundled with this release). A badge on the tab counts
  room messages held for it. The tab's context menu has "Deliver room messages
  automatically" (the mark) and "Room...", which opens the room dialog: members with their status and held counts,
  Remove, the room's documents (read-only), the last 200 events of the log, Pause and Resume. An ended room stays
  viewable until its plugin deletes it. Pause, Resume and the mark are yours alone: a plugin cannot do any of
  them (a plugin can remove a member with `ctx.rooms.remove`, and with `closeTab: true` also close its tab when the app opened it for the room and you never typed in it). Remove asks "Cancel / Remove" in the dialog first (Remove is armed after about a second) and does not work on an
  ended room. When you close a member's tab, the room's coordinators get a message from `system`, "<name> left: tab
  closed".
- **`ccc room`** (inside a Claude tab): `ccc room [status] [--json]`, `join <invite>`, `leave`, `send <name|all> <text...>`
  (or `-` for stdin; at most 20,000 characters, longer text goes in a doc), `read`, `doc ls`, `doc get <path>`,
  `doc put <path> -` and `doc append <path> -` (adds to the end; appends never lose each other's text); put and append
  take `--file <file>` instead of `-` where there is no stdin (Code Mode's REPL). Names are lower case (`a-z`, digits, `-`, up to 31 characters; `all`, `plugin`, `person`, `user`
  and `system` are reserved). The sender is always the caller's own tab, set by main.
- **How messages arrive (pull model):** nothing is pasted into a tab. A message waits in the member's queue and the tab
  gets a fixed pointer, "N room messages waiting: run ccc room read" ("1 room message waiting: ..." for one), and reads
  them itself. `ccc room read` prints
  the oldest messages that fit about 25,000 characters, each fenced as `[cockpit room "<title>" <nonce>] from <name> (a
  room member, not the person)`, and removes them only once `ccc` confirms it wrote them out. A read that never reached
  Claude is repeated, so a message is shown at least once and never lost (possibly twice). The pointer comes at the
  Stop hook (a blocked Stop that keeps Claude working; at most 5 in a row, then the badge holds it until your next
  prompt, your Resume of the room or your click on the badge) or, when Claude is waiting for input, as one paste. A
  message sent in the second after a tab starts waits and is offered when that second ends.
- **Typed tabs and the mark:** every tab joins a room with the mark on, your own tabs included, so typing in a member
  tab no longer holds its room messages for good. With the mark on, a message reaches the tab even after you typed in
  it: still only as the pointer, the text only through that tab's own `ccc room read`, and never on top of something
  you have not sent yet. So a key you press while the tab waits for input (an arrow, a scroll, anything but an answer to
  a permission prompt) still holds the paste until your next prompt or your "Deliver anyway"; at the end of Claude's
  turn the pointer comes as usual. That is a deliberate trade: a member that read a hostile
  page can then make the pointer appear in a tab you work in. Turn the mark off in the tab menu when you want that tab's
  own conversation kept out of the room: a tab you have typed into then gets no pointer on its own, its messages are
  held and the badge shows the count; click the badge to paste the pointer yourself, or turn the mark back on. Only you
  change the mark (no plugin, hook or `ccc` can set or clear it), and it belongs to that tab in that room: joining
  another room starts marked again, and a restart keeps what you set. While you have an unsubmitted draft in a marked
  tab, nothing is pasted; the badge then offers "Deliver anyway", which adds the pointer to whatever is in the box.
  Clearing the mark delivers nothing.
- **Pause:** Pause in the room dialog holds all delivery. A room pauses itself after 100 deliveries with no input from you
  in any member tab. After a restart (or Settings › Window's "Reopen window") a room comes back paused, with its members
  restored (they count as typed); resume it in the dialog. Closing the project's window ends its rooms' memberships, as
  closing each member tab would.
- **Documents:** in the app's data folder (`rooms/<id>/docs/`), outside every project. `shared/` is read by every member
  and written by coordinators; `members/<name>/` is written and read by that member and read by coordinators. A
  refused document answers like a missing one. UTF-8 text, 256 KiB each, 20 MiB per room (one total for all folders: a
  member that fills its own can keep a coordinator from writing `shared/`) and at most 1000 files and folders. The plugin
  reads and writes all of them and exports when it wants.
- **Limits:** a plugin has at most 5 rooms in a project, a room 20 members (defaults: `roomsPerProject` up to 20, `membersPerRoom` up to 50, set like the other plugin limits; lowering one removes nothing); sending is capped per member and per room (see
  the plugin limits above); a member may have 100 messages waiting and a room 1,000,000 characters of them, and at most 20
  invites wait. A room ends when its plugin ends it or is disabled, removed or revoked; room calls of a
  plugin that is off are refused. The log (`rooms/<id>/log.jsonl`, message text included) is capped at 20 MiB.
- In a browser: reading is allowed; the badge click, the mark, Pause and Resume count from a browser only in server mode
  Remove asks for approval in every open view (first answer wins, 5 minutes, then nothing is removed); Reveal folder is
  desktop only.

## Tab groups and split view

Two ways to keep tabs together, each one tab in the strip, while every member stays its own tab (dot, status, flag,
Claude session):

- A **tab group** (❐) shows **one member at a time** in the whole tab area. Pick which from its **▾ n** list or with
  Ctrl+Tab; the others keep running. For a Claude tab with its helpers (a Team lead and its members, say): ten tabs
  side by side would be unreadable. A member can itself be a split (see below). At most 16 tabs, a split member's panes
  counting one each.
- A **split** (◫) shows its members **side by side**, like tmux panes, with dividers. At most 8 panes.

A tab is plain, in one group or in one split (which may itself be a member of a tab group), never two at once. A project can have several of each (32 in all);
they, their layout and their names come back after a restart, like the tabs. Terminal tabs (Claude, Shell, command)
and page tabs (an editor file tab, any plugin's page) can be members: a file can sit beside Claude. Overlays and
plugin panels cannot.

**In the strip** a group or split is one tab: its kind mark (❐ or ◫), its label (the name you gave it, else a tab
group's first member's title, a split's members' titles joined by " + "; a tab group adds " · <shown member>" when that
is not its first), **▾ n** (the members) and a ✕. It carries the shown (tab group) or focused (split) member's own marks
as a plain tab does: flag, room, toggles, a tab group's status dot (a split's tab has none: it stands for several
tabs). The other members' marks are on their rows in the ▾ list. A **!** on the ▾ says that a member you are not
looking at **needs permission** (a tab group's hidden members, a split's members while you are on another tab, a
zoomed split's hidden panes); waiting for input does not raise it. A zoomed split shows ⤢. Cmd+1…9 count strip
tabs, so a group or split is one.

The **▾ list** has a row per member (its mark, title, status, flag, with a ✕ that closes that member); the current one
is bold on a highlighted background. A split inside a tab group is a **◫ Split** heading with a row per pane under it:
the heading shows the split (right-click: Split ▸, Equalize, Ungroup split, Close split…; its ✕ closes the split), a
pane row shows the split with that pane focused, and right-clicking any row gives that tab's own menu while the list
stays open. A click on a row shows that member (a tab group) or moves the keyboard to its pane (a split). Below the rows: **Ungroup** (the current member), **Rename group…** / **Rename split…**, **Equalize**
(a split), **Ungroup all** (every member becomes a plain tab where it is; nothing closes) and **Close all (n tabs)…**.
Right-clicking the group's tab gives the current member's own menu followed by the same group items. The ✕ on a group's
tab and Close all close **every member**, after one question that lists them and what still runs (unsaved files
separately, then the button says "Discard and close n tabs"); it always asks and has no "Don't ask again". The tab
switcher (Ctrl+Tab) lists every member as its own entry, with a hint (❐ in group "Lead", ◫ in split); picking one
shows it in its group or focuses its pane.

How to make one:

- **Group ▸** in a plain tab's menu: **New group with** another plain tab or a split (a tab group of the two where this
  tab stood), or **Add to group** for an existing tab group (a full one is greyed). A split's pane menu has **Group
  split ▸**, which brings the whole split into a tab group as one member (its name, if you gave it one, is dropped). A
  member's menu has **Ungroup** instead: the tab becomes a plain tab right after its old group or split (a pane of a
  split inside a tab group leaves the whole group).
- **Split ▸** in a tab's menu: **New tab** to the right or below (the New tab menu opens where the new pane will be:
  Claude, Shell, your tab commands, starting on the last choice used for a split in this project, else Shell; Escape or
  a click elsewhere makes nothing), or any other tab outside a tab group to the right or below: that tab comes beside
  the one you right-clicked, which stays where it is. Split ▸ on a tab group's member keeps it in the group: the member
  becomes a split there (a ◫ Split heading in the ▾ list), and Split ▸ on a pane of such a split places inside it.
  Also Cmd+Shift+D / Cmd+Alt+Shift+D and the palette.
- **Drag a tab** from the strip down into the terminal area: about 24px below the strip the drag switches to pane
  mode; each pane has four edge zones and a preview says where it goes ("Right of npm dev"). Escape, or a drop in the
  middle of a pane or outside the area, cancels. A tab group's member is not a drop target (Group ▸ is the way in).
- **Drag a pane by its header bar** to another pane's edge in the same split (a plain split, or a split inside a tab
  group) to rearrange it, with the same preview. A click on the header only focuses that pane; Escape or a drop outside
  the zones cancels; the keyboard stays with the pane that had it. Guests cannot.
- The palette's Show Tab Beside (Right)… / (Below)…: the tab you pick comes beside the pane you are in, and the
  keyboard stays where it was.

In the strip a group or split moves as one tab (drag it, or Move left / right); a plain tab dragged past it lands where
you drop it, never inside it.

Which member a tab group shows, and which pane of a split has the keyboard, is per window and per browser view. When
the member you look at goes because of something you did here (its ✕, Cmd+W, Ungroup, moving it to the Terminal
panel, ending it with your own keys), the group shows its next member (else the previous one) with the keyboard. When
it goes because of anything else (another view, a plugin, a process ending on its own), that next member is shown with
the keyboard off, until you click or use a chord: another screen's act never puts your typing into another Claude. When
a tab group ends elsewhere (Ungroup all, or its last but one member left) the tab you look at stays shown. A browser
view streams only the member a tab group shows (a split: every pane).

**A split inside a tab group** shows as one member: its ▾ row reads "◫ A + B" with its panes' marks, and picking it
shows the split with the pane you last used there. That row's menu has Split ▸, Equalize, **Ungroup split** (the whole
split leaves as its own split, right after the group) and Close split… (n tabs). Inside it the split works as any
split: dividers, zoom, the keyboard in one pane; when one of its panes closes, the pane that took its space is shown.
Ungroup all keeps it a split; Close all closes every tab. Members are not reordered inside a group, and nothing moves
from one group to another.

Working in a split:

- Exactly one pane has the keyboard: the one you clicked or moved to, outlined while more than one
  pane shows. Each pane has a thin header with its name, its status (in words when it waits for you)
  and "Opened by <plugin name> (<id>)" for a tab a plugin opened. A page pane's body is the plugin's page, drawn over the
  pane; its text, cursor and unsaved changes stay while you move, resize or ungroup the panes. The page frames of a
  split's panes stay loaded together; more than 6 shown at once is allowed, and the rest keep the 6 most recent rule.
- When the pane you type in goes away because of something you did here (its ×, Cmd+W, Ungroup), the pane that took its
  space gets the keyboard. When you end it with your own keys (Ctrl+D or `exit` in a shell, within about a second and a
  half of your last key in that window or browser), the pane you used last in the split gets the keyboard (the split's
  first pane if you used none, the remaining tab when the split ends). When it goes because of anything else
  (another view, a plugin, a process ending on its own), no pane has the keyboard until you click one or use a pane chord:
  nothing you type meanwhile reaches a terminal you did not pick, and the chords that act on the
  focused pane (Close Tab, the flag, split, move, resize, zoom) do nothing until then. A view never
  follows its tab into an arrangement made elsewhere: a pane you type in that another view moves
  out of its split, or whose split is ungrouped there, stays shown on its own; one moved into
  another split leaves you on what is left of the old one. When you ungroup here, or move the
  other of two panes out, the pane you type in stays shown and keeps the keyboard.
- Dividers drag (the panes are drawn scaled while you drag; the terminals take their new size once,
  on release), move with the arrow keys when focused, and a double-click makes that split even.
  Divider sizes are the split's, the same in every view. A pane never gets smaller than 20 columns by
  5 rows (a split that would go below is disabled in the menu with the reason) or a tenth of its split.
- A page pane takes the keyboard only when you click into it or use a pane chord, never when it
  loads. Which pane has the keyboard is decided by the cockpit's own page, not by the plugin's page:
  a click inside a page frame counts when the pointer was seen next to the frame just before. A chord
  typed in a page pane (Cmd+W, Ask Claude, Split) acts on that pane's tab, and a chord from a pane
  the cockpit cannot place is dropped, not run on another pane. Known limits: a plugin page that does
  not use the SDK and focuses itself can steal the keys from another pane; with the keys off, a click
  in a page pane needs one more click to take them. Firefox and Safari may give the cockpit no
  focus signal for a click into a frame, so there a page pane takes the keys from its header or a chord.
- **Ask Claude** from a page pane beside a Claude pane preselects that Claude pane (the one you used
  last in the split, else the first); a Claude tab that never ran a prompt is skipped. Outside a
  split it still preselects New session.
- A view too small for a split (under about 40x6 per pane even with even splits, say a phone) shows
  only the focused pane, automatically, with ⤢ on the split's tab. A plugin's pane that would make a split zoom like
  that opens as a plain tab instead.

| Command | macOS | Linux |
|---|---|---|
| Split Right | ⌘⇧D | Ctrl+Shift+D |
| Split Down | ⌥⇧⌘D | Ctrl+Alt+Shift+D |
| New Claude Tab in Split | ⌥⌘T | Ctrl+Alt+T |
| New Shell Tab in Split | ⌥⇧⌘T | Ctrl+Alt+Shift+T |
| New tab: <label> in Split (each of your tab commands with a key) | none until you give one | none until you give one |
| Ungroup (the focused pane or shown member) | ⌘⇧X | Ctrl+Shift+X |
| Focus Pane Left / Right / Above / Below | ⌥⌘ + arrow | Ctrl+Alt + arrow |
| Resize Pane (moves the focused pane's divider) | ⌥⇧⌘ + arrow | Ctrl+Alt+Shift + arrow |
| Zoom Pane (again: back) | ⌘⇧Enter | Ctrl+Shift+Enter |
| Move Pane Left / Right / Up / Down, Show Tab Beside…, Equalize Panes, Ungroup All | palette | palette |

The "in Split" commands open the new tab beside the focused pane with no menu (to its right when the
pane is wider than tall as drawn, else below), or as a new split beside a plain tab. Their default is
the new-tab chord plus Alt, so they have none when that chord is taken. On GNOME and Ubuntu desktops
Ctrl+Alt+T opens a terminal: rebind it in Settings > Keybindings. In a browser they have no chord by
default (New Claude Tab keeps Ctrl+Alt+T and New Shell Tab Ctrl+Alt+Shift+T there, see Web access);
the palette runs them.

All of them can be rebound in Settings > Keybindings. Zoom is per view and never saved; zooming
again, selecting a hidden member or a focus chord brings the panes back. In a browser on a Mac,
Chrome keeps ⌥⌘← / ⌥⌘→ (its tab switch), so Focus Pane Left / Right are ⌃⌥⌘← / ⌃⌥⌘→ there. On
Linux, older GNOME and KDE setups bind Ctrl+Alt+arrows to workspaces (Omarchy's Hyprland does not):
rebind Focus Pane there.

Selecting a split sizes every pane it shows to this screen (as selecting a tab does); a pane a zoom
hides does not take part.

**Plugins.** A plugin can open a new tab into a tab group (`into` on `ctx.sessions.open`, `openShell`, `openCommand`
and `ctx.rooms.open`, see `ccc guide`): appended as the group's last member, or with a plain tab a new group of the
two; it is never shown or selected, so it never takes your screen or your keys. Or beside another tab (`beside`), as a
split pane that never takes the keyboard. A plugin's split panes stack evenly: one it opens below a pane that is
already in a column (or right of one in a row) joins that column, and every pane there gets an equal share. Your own
Split ▸ halves the pane you split and leaves the others at the sizes you gave them. A plugin fills a split only up to
`panesPerGroup` panes (4 by default; see Plugin limits) and never makes a pane smaller than 20x5 cells, and fills a tab
group up to 16 tabs: past any of these, or when the tab it names is in a split outside a tab group (for `into`; a pane of a split inside one adds the new tab
to that group) or a tab group (for
`beside`), its tab opens as an ordinary tab instead. A plugin never moves a tab that is already open, takes one out of
a group or changes what a group shows. Only terminal tabs can be opened this way; a page tab can be the anchor.

Limits: at most 16 tabs per tab group (a split inside counts its panes), 8 panes per split, splits 4 deep, 32 groups and
splits per project. Groups
come back after a restart; a tab that failed to restore (and is tried again next time) comes back without its group. An
older app reads a tab group as a split (and keeps at most 8 of its tabs), so open a project in this version or newer
once it has tab groups.

## Terminal panel

A place for quick shells that stays put across tabs, as in VS Code's terminal panel: open it, run something, close it
while it runs, open it again and carry on. It is the core panel **Terminal** (a `>_` icon), in the bottom zone at
first and closed; like any panel it can move to the left or right zone or be hidden from its header's menu.

- **Toggle** with `Ctrl+\`` (Ctrl on macOS too: Cmd+\` is the system's window cycling) or the zone strip's icon. When
  the panel is not on screen it opens and takes the keyboard (an empty panel gets a new shell first); when it is on
  screen and has the keyboard it closes and the keyboard goes back to the main tab area; on screen without the
  keyboard it takes it. `Ctrl+Shift+\`` opens a new shell in the panel. Both can be rebound in Settings > Keybindings.
  With a dialog, the palette or a terminal overlay open the toggle does nothing.
- **Its strip** lists the panel's tabs (name, an exit mark, a ×) and a **New terminal** button: Shell, or one of your
  custom commands (an entry that opens as an overlay still opens as an overlay). A tab's menu (right-click, or Shift+F10)
  has Move left, Move right, Restart (an exited one), Move to tab area and Close. An empty panel shows "No terminals"
  and a Shell button.
- **Moving tabs**: a shell or command tab's menu in the main strip has **Move to Terminal panel**; the panel opens on
  this screen with that tab selected and the keyboard. **Move to tab area** brings it back and selects it there. It
  stays the same tab either way: same process, same output, nothing restarts. Moving a tab out of a split or a tab group takes
  it out of it. Claude and page tabs stay in the main area.
- **Hiding never stops anything**: closing the panel, hiding it or collapsing its zone (`Cmd+J`) leaves its tabs
  running; what they print meanwhile is there when you open it again. Closing a panel tab asks as any running tab does.
- **Keys**: commands act on the area you last clicked or typed in. With the keyboard in the panel, Cmd+W closes the
  panel's tab and the tab switch chords step through its tabs (no switcher); everything else (Cmd+1..9, a new Claude
  tab, flags, split and pane commands) acts on the main area. A menu, the palette or a window switch does not move the
  keys from one area to the other. When you end a panel tab with your own keys (Ctrl+D or `exit`), the panel's next tab
  gets the keyboard; the keyboard never jumps to the main area by itself.
- **Per screen**: each window and each browser view opens and closes the panel on its own (a browser that never opened
  it starts closed); where the panel sits is shared. Its tabs come back in the panel after a restart (which tab was
  selected in it does not). Panel tabs are not in the main strip, its tab count, Cmd+1..9 or the switcher, and they
  have no flag.
- **Guests** never see the panel or its tabs. Moving a tab a guest can see into the panel takes it from that guest at
  once (the guest's page reconnects without it); moving it back shows it again.

Limits: one Terminal panel per window, shell and command tabs only. No plugin API and no `ccc` command for it: a plugin
opens tabs in the main area, though you may move a plugin's command tab into the panel. A window whose tabs are all in
the panel opens its main area on "No tabs yet". Panel terminals take no file drops (no upload and, on the desktop, no
pasted path) and no pastes of uploads. In server mode
the panel is drawn only in browser views.

## Web access

Open the cockpit in a browser on another device (a laptop, a phone): the same project window, tabs, terminals, panels
and overlays, live on both screens at once, any of them able to act. Claude keeps running on this computer. Design and
reasons: [design-web.md](design-web.md).

**Turn it on:** Settings > General > Web access. It is on by default and listens on this computer only (`127.0.0.1:7330`, port 1024 to
65535); a browser on this Mac still needs the access link. Turn it off there and it stays off; if the port is taken the
card shows web access as failed and the app runs on. The card shows the access link as text and a QR code (behind Show, so a screenshot does not leak it); open it
in the browser and the device is signed in. "Add a device" makes a one-time link. The top bar shows a chip while web
access is on (and a warning while a risky choice is on); it opens the devices list with Disconnect, Revoke and Revoke
all. Every new device raises a desktop notification. A browser attaches to one project window; closing that window with
a browser attached asks "Close for everyone" or "Keep running".

**Sign-in modes:**
- *Access link* (default): a long random link, `<address>/#t=<token>`; the page posts it once, gets a device cookie and
  clears the URL. Regenerate takes it back.
- *Password*: set on the desktop (needs a working keychain); works with no one at the desktop. At least 8 characters,
  12 once others can reach the address (a network bind, an external address, server mode); a shorter one set before
  keeps working, and the card and `ccc web status` say to change it. Wrong passwords are slowed, more so the longer
  they keep coming, never locked out; 20 wrong tries in 10 minutes raise a notice.
- *Desktop confirm*: the browser shows a code; type it into the request card on the desktop to allow it.
- *None*: no sign-in, anyone who reaches the address is in. Only for a proxy that signs people in. Revoke means nothing.

Whoever is signed in is the person at the keyboard: a shell and Claude on this computer, plugin accounts, files (a
guest's device is the exception: see Guests below). The
Host and Origin checks, the device cookie and the log (sign-ins and revokes, never terminal text) apply in every mode.

A signed-in browser holds two things: the device cookie, and a device key the page keeps in its own storage for this
exact address (port included) and sends with each request. A cookie alone signs nothing in, so another web server on
the same computer that the browser visits (cookies ignore ports) cannot reuse it. **Devices signed in before this
change have no key and must sign in again** once (they are listed as revoked in `web-access.log`). Clearing the
browser's site data for the address signs it out the same way. A connection that sends nothing within 10 seconds is
closed, and only so many not-yet-signed-in connections are kept at once; signed-in browsers are never affected.

**Reaching it from another device:**
- *Same network (LAN):* set "Listen on" to `0.0.0.0` (or one address of the computer). A network bind over plain http,
  or with no sign-in, asks for a confirm first (Cancel keeps the old address). Open `http://<computer's LAN IP>:7330`;
  add the name you use to "Allowed host names" if it is not the IP. The link, the password and everything typed
  travel unencrypted: use it only on a network you trust, or add a certificate and key file (https).
- *Tailscale:* keep it on `127.0.0.1` and run `tailscale serve --bg --https=443 http://127.0.0.1:7330`; set "External
  address" to `https://<machine>.<tailnet>.ts.net` (the same name goes into the allowed hosts). Every peer then looks
  like 127.0.0.1, so sign-in does the work, not the address. Tailscale itself can be the sign-in (mode None) because
  only your tailnet reaches the proxy; the app stays on loopback so nobody goes around it.
- *SSH tunnel:* keep loopback and run `ssh -L 7330:127.0.0.1:7330 <host>`, then open `http://localhost:7330` on the
  other computer (the default Host and Origin already fit). Use a different local port with an "External address" for it.
- Any other reverse proxy: set "External address" to its public origin and keep the bind on loopback.

**What a browser does differently** (the table is design-web.md §6.1): a link opens as a notice you click, not in a new
tab by itself; notifications and sounds stay on the host; "Reveal in the file manager" and "Open with the system" are
refused; folder dialogs, plugin linking and OAuth sign-ins are done on the desktop, and Settings › Projects has no
Open button (it would open a window on the desktop's screen; a server's browsers keep it); URL overlays, and the
Browser panel of a project open on a desktop, show "available on the desktop" (in server mode the panel is streamed to the browser, see Server mode); window controls, full screen and the update notice are not shown. With no theme
picked ("Follow the system"), each browser shows the light or dark built-in of its own system setting, not the
computer's; a picked theme is the same everywhere. On a computer with no display (server mode) the approvals move to the browser: see Server mode below. A terminal has one
size for all places (the one that typed, clicked or selected its tab last, or "Fit to this screen"; a window or browser tab brought back to the front takes it at your first click or key there, not by itself). An HTML overlay or a plugin's settings page is
open in one place at a time, with Take over on the others.

**For plugin authors:** nothing has to change for a panel to work in a browser, with three rules. Load everything by a
URL relative to the page (`../dist/x.js`), never root-absolute (`/dist/x.js`): the page is served under a path prefix
(`/p/<token>/`), and `ccc plugin link` and the marketplace check warn about the others. Expect several pages of your
panel at once, one per view: `ctx.panels.post(id, msg)` goes to all of them, `ctx.panels.post(id, msg, { view })` with
the `view` the listener was given answers only the page that asked, and your calls made from a listener act in that view.
Do not depend on URL overlays, on file-manager calls or on native dialogs working for a person in a browser, nor on
`ctx.webview` when the project is open on a desktop (the browser shows a placeholder); in server mode a webview panel works. `ccc guide panels` and `ccc guide api` carry the same text.

**Downloads.** With web access on, a file or folder of the project can go to the device you are looking at. Right-click it
in the Files panel in a browser view (a plain browser, server mode's browsers, or a remote server's window) and choose
Download: a file downloads as itself, a folder as a `.zip` built on the server and streamed (nothing is stored). The
download starts at once in the view you clicked, with no question; your browser shows its progress and where it saved
(on a phone, in the Files app). If the browser did not count your click as a gesture (a slow folder count), the page shows
"report.pdf is ready - Download" to click instead; a refusal shows as a notice in the page with the reason.
- *Zips:* "Download as .zip" leaves out `.git` and `node_modules` below the folder, "Download as .zip with .git and
  node_modules" keeps them. Symbolic links, sockets and other special files are left out and counted, as is anything the
  walk cannot read. The limit is 2 GiB of file bytes and 20,000 entries (counted first, in at most 10 seconds: "too large"
  or "too many files to count"); past a cap while streaming, the transfer is cut, never a zip that looks whole.
- *Claude can offer one:* `ccc download <path>` (Claude or a shell tab of the project) opens a dialog in every browser
  view of the project with the full path (and the real path of a link), the size, "outside the project" and "this file can
  run programs when opened" warnings, and, for a folder, a checkbox for `.git` and `node_modules` (never ticked for you).
  Download and Cancel work after about a second; the first answer wins and Claude is not told which. With no browser
  attached in server mode the offer waits 10 minutes; on a desktop with no browser it fails, "this project is on this
  computer". At most 3 offers wait and 10 are made per 10 minutes per project window.
- *What is never downloaded:* a file the outside rule refuses (the home's hidden folders except the usual toolchains,
  `/proc`, `/sys`, `/dev`, `/run`, the Library keychain, cookie and application-support folders on macOS), the app's own
  data folder anywhere, `/` or the home as a zip, a FIFO, socket or device. The Files panel only reaches the project;
  outside paths come only from `ccc download`, behind the dialog. Dot files inside the project (`.env`) can be downloaded.
- *Limits and safety:* a download link works once, for 60 seconds, only for the view and signed-in device it was made for;
  2 downloads at a time per device and 3 zips at once. Revoking or disconnecting a device, leaving None mode and stopping
  the gateway cut running downloads. A browser's own pause of more than a minute ends one (no resume). Nothing is opened
  after it is saved, and the browser's and the OS's warnings about program files still apply.
- *The desktop:* a local project's own window has no Download (the file is on that computer; Reveal is there).

**Uploads.** The other direction: put files from the device you are looking at into the project (a browser view, or a
remote server's window). In the Files panel choose Upload here… on a folder or the project folder, or drag files from
Finder or your file manager onto a folder row, a file row (its folder) or the empty area below the rows; or drop files on,
or paste a copied file or screenshot into, a Claude or shell tab. A paste counts only when the clipboard holds files and
no text (a copy from Excel, Word or Copy image pastes its text as before). A tab drop or paste opens a folder chooser
(preset to the folder this device used last for the project); Files uploads straight into the folder you named.
- *Clashes:* a name that exists is asked about before anything is written: Replace, Keep both (`name (1).ext`) or Cancel,
  one answer for the whole upload. Replace is not offered over a folder or a link. Replace keeps the file's permissions
  and writes through a temp, so a half-written file never shows under the real name.
- *A tab upload ends with the paths pasted into the prompt*, backslash-escaped for a shell, absolute for you, relative to
  the tab's folder for a guest. Nothing presses Enter. It is pasted only when the tab is the one shown with its keys on (and, in a Claude tab, Claude is waiting for input,
  checked by the server at the moment it writes the paths);
  otherwise the notice holds the paths with Paste path, and Copy when there is text to copy (not with the keys off, or for a
  path with a control or invisible character). Paste path is refused while Claude asks for a permission.
- *What is never uploaded:* folders (named in the result, the drop's files still go), more than 100 files at once, and a file over 2 GiB (either refuses the whole upload), `.git` or anything under a `.git` folder (a `.git` file too), the app's data folder, and anything that
  would pass the project folder or leave it through a link. The server's free disk must cover the upload plus 1 GiB. A
  name with a control or invisible character is refused.
- *Limits and safety:* 2 uploads at once per device and 6 in all, 20 uploads started per 10 minutes per device. The bytes go in
  chunks that adapt to the link (1 MiB to start, 256 KiB to 8 MiB), each retried up to 3 times at 1, 5 and 20 seconds;
  60 seconds with no bytes, Cancel, leaving the page, revoking or disconnecting the device, leaving None mode, stopping the
  gateway, closing the window or a guest losing access end it and delete the temp (`.cc-upload-*`, swept at the next start
  if the server died or could not delete it). After Cancel or 60 seconds with no bytes, files already placed stay and their paths still paste
  (Paste path works once the link is back).
  Only the owner and write guests upload; a read guest sees no menu item, and main refuses it.
- *The desktop:* a local project's own window has no upload (the files are on that computer): a drop on a tab in the
  desktop window pastes its path instead (see the tab drop under Features).

**Guests.** Invite another person into one project: a friend or a colleague who watches (**Read-only**) or pairs with
you (**Write**), from a plain browser or from their own cc-cockpit app. A guest is a web device of its own kind, bound
to one project, a role and the tabs you share; everything else of your cockpit stays out of their reach: other
projects, the tabs you did not share, every plugin you did not show to guests, settings, web access and devices,
notices, approvals that are yours. Design and reasons: [design-guests.md](design-guests.md).
- *Before you invite:* web access must be on with sign-in Access link, Password or Desktop confirm; under None an
  invite is refused, and switching to None is refused while any guest or invite exists, naming them (with None a guest
  who dropped their cookie would be you). The guest must reach the address: on a LAN that is a network bind with a
  certificate (https), or plain http with its confirm, which sends the guest's cookie and keystrokes unencrypted; over
  the internet a tunnel you run to the web access port (Tailscale Funnel, cloudflared, ngrok) with "External address"
  set to its public origin, so the link carries that address. TLS ends at cloudflared's and ngrok's servers (they see
  the cookie and terminal text), at this computer with Funnel. An invite made while web access listens on this computer
  only is made anyway, with a warning that nobody else can open it yet.
- *Invite from the app:* with web access on, the project window's top bar has **Share** (once the project has guests
  or invites it becomes the **Live** chip, whose list has **Invite…**). **Invite a guest** asks for a name (what you and
  others see, plain text, at most 60 characters, unique among the guests here), the role, **All tabs, now and later**
  or **Selected tabs** (ticked from the project's tabs), and **Access lasts** 1 day (the default), 7 days or **Until
  removed**. It lists the plugins guests see now, with **Change in Settings**, and says "Scrollback from before now is
  visible in shared tabs." **Create invite** shows the link once with Copy: the app keeps only a hash of it, so a lost
  link means a new invite. A link works once and expires 24 hours after it was made if nobody opened it; the lifetime
  counts from when the guest joins. Choosing Write shows the warning in full: a write guest can run anything as you.
- *Invite from a shell* (server mode only; on a desktop invites are made in the app window):
  `ccc web invite --project <id|path> --name <name> --role read|write [--tabs all|<id>,<id>] [--lifetime 1d|7d|forever]`
  prints the link alone on stdout, never logged (`--json` adds the invite and guest ids and the expiry). In server
  mode your browser may also invite and switch a guest to write, behind the same armed confirm as other approvals;
  that is the one widening of access a browser may make.
- *Joining:* the guest opens the link in a browser (a browser signed in as you is refused: "This browser is signed in
  as the host. Open the invite in a private window."); the page posts the token once, gets a guest device and clears
  the address bar. One device per invite: a second device needs another invite for the same person; one device may
  have the project open in 2 browser tabs at once. A used, expired or broken link says so and asks for a new invite.
- *What a guest sees:* the shared tabs live (terminal output, Claude's status on the tab strip, page tabs such as the
  editor's files when shared), the panels of plugins you show to guests, a banner "Guest · read-only — <your name>'s
  cc-cockpit" with who else is here, and "Nothing shared right now" when no tab is. Sharing a tab shares its
  scrollback. Your other projects, unshared tabs (and their status, asks and overlays), hidden plugins' panels, pages
  and URLs, the sessions strip, notices and sounds, rooms, your folder paths and the project's settings never reach a
  guest; a guessed address answers as if it did not exist. Tabs a hidden plugin opened are not shared even with All
  tabs. A guest has no settings, layout, flag, rename or room controls.
- *Read-only guests* type nothing (keys, mouse and paste do not reach the terminal), never change a terminal's size,
  get no downloads, uploads, approvals, quick chat or Ask Claude, and cannot open tabs or files (they read the page tabs you
  share). A plugin that does not check who is looking gets their clicks dropped (they see it, they cannot use it).
- *Write guests* type into the shared tabs (which includes answering Claude's permission prompts), open Claude and
  shell tabs (at most 4 at a time; they join that guest's tabs and every all-tabs guest's, carry the guest's name in
  the tooltip, and stay when the guest leaves), close the tabs they opened (closing one of yours asks you: **Close tab**
  or **Keep open**, kept open after a minute with no answer), edit and save files, use quick chat and Ask Claude (your
  account and quota), download files to their own device (Files › Download while Files is shown to guests, and
  `ccc download` offers started from a shared tab), and upload files from it (Files › Upload here, a drop on Files or a
  shared tab; a tab's pasted path is relative to the tab's folder). They answer a Trash confirm in server mode; on a desktop a guest's
  Allow is ignored (Deny only, as for your own browser). Tabs a plugin opens while a guest uses it (an editor tab for a
  file they open, a Files "Open with" command) are the plugin's, not the guest's: they do not count toward the guest's
  4, carry no guest name, and join a guest's view only by its scope, so a selected-tabs guest sees a file it opened
  only once you share that tab with them (**Share with <name>**); an all-tabs guest sees it at once. A terminal's size
  moves to a write guest only when they type or use Fit to this screen, never by opening or clicking a tab. Their
  typing counts as a person's typing (`typed`), so plugins stop pasting into that tab. **A write guest has your
  shell**: typing in a shared tab runs commands here as you, and from a shell they can read your files, mail and plugin
  data and give themselves lasting access (a new device, an SSH key). Kicking ends their session, not what they ran.
  Invite only someone you would hand your unlocked laptop.
- *Plugins:* hidden from guests by default, bundled ones included. Each plugin's card in Settings › Plugins has a
  **Guests** choice (Hidden, Shown app-wide) with what showing it gives read-only and write guests; it also says whether the plugin's windows (overlays) reach guests; a project overrides
  it in its own settings page. Showing a plugin is done in the cockpit window on the host (a desktop host's browser
  may only hide one; in server mode your browser may show one behind the armed confirm). A plugin that checks who is
  looking (Files and Editor do) limits what guests see and do: Files and Editor refuse a read-only guest any change and
  keep guests inside the project folder. Editor gives a read-only guest only the file of a tab shared with them: no
  quick open, no find in files, no other file, no quick chat or Ask Claude. A write guest's click on a file in Files
  opens it in the editor, never a preview overlay; a binary file is refused, and so are Open with rules that open a
  terminal overlay or the system's app (a rule that opens a command in a new tab runs for them as for you). Sessions is
  never shown to guests (it sees every window's tabs). Usage, if you show it, shows guests the spend and rate-limit
  windows of your whole Claude account, not only this project. A plugin that does not check: a read-only guest sees
  what the plugin pushes to its panels, slots and tabs, and nothing they click or type reaches it, so a page that asks
  for its state first shows them nothing (Usage stays blank for a read-only guest until its numbers change); a write
  guest uses it like you.
- *Plugin windows (overlays):* a plugin that opts in (`overlays.perView`; the Reviewer does) and is shown to guests
  shows its windows on their screens too, each guest with its own live copy. A read-only guest sees the window and
  cannot act in it; its ✕ hides the window for that guest only (it stays hidden for them until the window is gone). A
  write guest can act in it, for instance add Reviewer notes, and its ✕ closes the window for everyone, you included.
  In a window with notes, a write guest adds and edits notes (marked "note by guest <name>") and may Ask (with no tools:
  it answers from the document; its chat is kept only while the app runs and ends at any change of its access); a
  read-only guest sees the notes and cannot Ask. Continue in a tab is yours only. A part from another plugin shows only
  when that plugin is shown to the guest too.
  A plugin that does not opt in shows guests "Open on <your name>'s screen. <Plugin> does not show its windows to
  guests."; Settings › Plugins says which case a shown plugin is. What another plugin opens in a shown plugin (a mail
  Gmail opens in the Reviewer) reaches guests only when that plugin is shown to them too. This follows what plugins ask
  each other to show: if a shown plugin fetches a hidden plugin's data itself and displays it as its own, a guest sees
  it, as with panels. Terminal windows from a shared tab are shown as before; windows from `ccc overlay --html` stay on
  your screens.
- *The guest list:* the Live chip (with the number of guests here now) opens it: each guest's name, role, tabs, when
  their access ends, whether they are here, away or offline, the tab they look at and whether they are typing.
  **Read-only** / **Write** switches the role (the guest's page reconnects under the new role): Write first asks "Let
  <name> type in shared tabs?" with the write warning and **Allow write**; making a guest read-only applies at once, but
  says so first when they have unsaved editor changes, since those are lost; **Kick** removes a guest,
  **Revoke invite** cancels one not used yet. A selected-tabs guest is given another tab from the tab's menu, **Share
  with <name>**. From a shell: `ccc web guests [--json]`, `ccc web kick <guest id|name>` (`--invite <id>` for an
  invite) and `ccc web role <guest id|name> read|write` (`write` in server mode only); they work on a desktop too.
  Revoke all in the devices list includes guests, and turning web access off disconnects them.
- *Presence:* every view shows who is here (avatars on the tabs: who looks at it, who is typing, who typed last); a
  guest sees others only on tabs it can see ("elsewhere" otherwise, never typing). Your name there is **Your name for guests** in
  Settings › General › Web access (default "Host"). Nothing of it is saved or given to plugins.
- *When access ends:* a kick shows the guest "<your name> removed you." and clears their terminals; a lifetime's end
  "Your access ended."; a closed project "The host closed this project." (the page retries); a role switch reconnects their page with a line naming the new
  role, a change of shared tabs or shown plugins reconnects it. A guest whose access ended who opens the address again
  gets "Your guest access ended. Ask the host for a new invite.", never your sign-in form. Guests survive a restart of
  the app until their lifetime ends; forgetting the project removes its guests. What a guest already saw cannot be
  recalled; a kick closes their connections at once.
- *Joining from another cc-cockpit app:* the guest pastes the invite link into **Connect to server…** › **Link** in
  their app's picker; the project opens in a Remote servers window, listed as "Guest at <address>". When your web access
  serves https with its own (self-signed) certificate, the link carries that certificate's fingerprint: their app asks
  once, **Trust this certificate?** with the address and the SHA-256 fingerprint, and then accepts only that certificate
  for that address. A different certificate is refused with no question; Forget, then a new invite, fixes it. A guest's
  server entry signs in only with invites and keeps the invite's address (no automatic reopen, no session counts in
  the strip).

**Known limitations (guests)**
- No turn-taking: you and a write guest typing in one tab at once interleave, and both can answer the same permission
  prompt. Presence shows who is typing and who typed last.
- A kick stops what the guest receives next; what they saw, copied or ran stays. A write guest's commands can outlive
  the kick (a started program, a new device or key): treat what a write guest could reach as exposed.
- A role switch or a change of shared tabs or plugins reconnects the guest's page (a blink); a downgrade loses the
  guest's unsaved editor changes.
- A plugin whose page asks its plugin for its state first shows a read-only guest nothing unless the plugin checks who
  is looking.
- Guests get no notices, sounds or desktop notifications; plugins do not see presence.
- Nothing logs what a guest did; `web-access.log` has only the invites, joins, role and scope changes and ends, by the
  guest's name and device (never the link).
- Joining from another cc-cockpit app over a self-signed certificate is tested end to end against a host on this same
  computer only, not one on another machine. The server-mode guest spec (a `ccc web invite` link end to end) passes
  on macOS; it has not run on a Linux server yet.
- In the guest's own app, a guest window that the host's page sends to the picker stays open with a message instead of
  closing (a page may not move the focus without a click).

## Server mode

Run cc-cockpit on a machine with no display (a home server, a VM) and use it only from browsers, over web access. The
model is web access's: one person, several devices, every signed-in device is that person. What changes is that no
desktop exists, so what web access keeps on the desktop moves: who gets in is set from a shell on the server (`ccc web`),
who is in is shown by the log, `ccc web status` and the browsers' card, and approving what runs as code is done in the
browser. It runs on Linux (a machine with no display) and on macOS (your own login session, see "On macOS" below); on
Windows `--server` prints "server mode runs on Linux and macOS only" and exits 1. Design and reasons:
[design-web.md](design-web.md) §9.

**Start:** `cc-cockpit --server`, or just `cc-cockpit` on Linux when neither `DISPLAY` nor `WAYLAND_DISPLAY` is set
(it then prints one line saying it detected that). `ssh -X` sets `DISPLAY`, so such a session gets the desktop; use
`--server` to force server mode. On Linux the app re-executes itself in place with the headless switches (same pid, stdout and
exit status kept), so a manual run stays in the terminal, Ctrl-C quits, and a unit's main process is the app. macOS has no
re-exec and detects nothing: only `--server` starts a server there (below). Where the
runtime cannot re-execute in place it starts a child and watches its parent instead, chosen at start with no change for
you. It starts the web gateway and the CLI socket before any project opens; if either fails (the port is taken) it
prints the reason and exits 1. Web access is turned on and said once ("turned web access on"); turning it off, and
Desktop confirm, are refused (nobody could answer it). The change is written to `app.json`, so a later desktop start on
the same data dir (a desktop session started with no display variables, by a unit or over ssh, counts as a server run)
finds web access on, listening on its stored address; turn it off in Settings › Web access there. A stored risky setting with no confirm (a network bind with no
sign-in or plain http) is refused, never made safer: nothing listens, start prints the exact `ccc web set ... --confirm`
line, and the app keeps running so you can run it.

**systemd** (a user unit, not shipped):

```ini
# ~/.config/systemd/user/cc-cockpit.service
[Unit]
Description=cc-cockpit (server mode)

[Service]
ExecStart=/usr/bin/cc-cockpit --server
# Optional, mode 0600: CLAUDE_CODE_OAUTH_TOKEN=... (see Claude login)
EnvironmentFile=-%h/.config/cc-cockpit-server.env
Restart=on-failure
RestartSec=5
# New files (data dir, key file, sockets, and what tabs write) readable by this user only
UMask=0077
# No core dumps: one would put secrets, tokens and session keys from memory on disk
LimitCORE=0

[Install]
WantedBy=default.target
```

`loginctl enable-linger <user>` starts the user manager at boot and `systemctl --user enable --now cc-cockpit` starts
the app. `systemctl --user stop` ends it in under a second; tabs are saved and Claude tabs resume on the next start, and
open browser tabs reconnect by themselves. Output goes to `journalctl --user -u cc-cockpit`, which never holds a link.
Never run it as root: Chromium's sandbox refuses, and the app never passes `--no-sandbox`.

**On macOS** a server runs in your own login session: macOS has no headless display mode, so the app is started the way
the desktop is, and never shows a window, a Dock icon or a menu bar. Only `--server` starts one (never detected), with no
re-exec. It keeps the Mac from idle sleep for the whole run (the display may sleep), and it does not use the keychain
(secrets in the key file, below; Chromium's own cookie key off the keychain too), because nobody would be at the screen
to answer a prompt. Desktop and server run one at a time on a Mac: whichever starts second finds the data folder taken,
and `cc-cockpit --server` then prints "server mode: not started: cc-cockpit already runs with this data dir (the desktop
app or another server)" and exits 1; a desktop started while a server runs opens and focuses nothing (a log line says
so). Start it at login with a LaunchAgent (a user agent; a LaunchDaemon cannot, there is no login session at boot), which
is a plist you write, as with the systemd unit: not a `ccc web` command, because `ccc web` is the running app's surface
and a command that makes a network-reachable process start at every login is not one a Claude tab should be able to run.
Install the app in `/Applications` and open it once from Finder first (it is ad-hoc signed: Gatekeeper asks once), then
quit it. Run the block below in a shell, as you:

<!-- server-mode-plist:start -->
```sh
mkdir -p ~/Library/LaunchAgents ~/Library/Logs
cat > ~/Library/LaunchAgents/dev.cc-cockpit.server.plist <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>dev.cc-cockpit.server</string>
  <key>ProgramArguments</key>
  <array>
    <string>/Applications/cc-cockpit.app/Contents/MacOS/cc-cockpit</string>
    <string>--server</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <!-- A crash restarts it. A refusal (the data folder is taken), a failed start or Stop exits and stays down:
       no retry loop while the desktop runs. -->
  <key>KeepAlive</key>
  <dict>
    <key>Crashed</key>
    <true/>
  </dict>
  <!-- Unset, launchd throttles a background job's CPU and IO. -->
  <key>ProcessType</key>
  <string>Interactive</string>
  <!-- The app needs the login session (Aqua), not a boot-time daemon. -->
  <key>LimitLoadToSessionType</key>
  <string>Aqua</string>
  <!-- 63 is 0077: new files (data folder, key file, sockets, what tabs write) are yours only. -->
  <key>Umask</key>
  <integer>63</integer>
  <!-- No core dumps: one would put secrets, tokens and session keys from memory on disk. -->
  <key>SoftResourceLimits</key>
  <dict>
    <key>Core</key>
    <integer>0</integer>
  </dict>
  <key>HardResourceLimits</key>
  <dict>
    <key>Core</key>
    <integer>0</integer>
  </dict>
  <!-- launchd expands neither ~ nor a variable: the shell wrote your home folder's real path here. -->
  <key>StandardOutPath</key>
  <string>$HOME/Library/Logs/cc-cockpit-server.log</string>
  <key>StandardErrorPath</key>
  <string>$HOME/Library/Logs/cc-cockpit-server.log</string>
</dict>
</plist>
EOF
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/dev.cc-cockpit.server.plist
```
<!-- server-mode-plist:end -->

`bootstrap` loads it and, with `RunAtLoad`, starts it now and at every login. No token or secret goes in the plist (an
optional `CLAUDE_CODE_OAUTH_TOKEN` would go in its `EnvironmentVariables`, readable by you only; see Claude login). After an
update run `launchctl kickstart -k gui/$(id -u)/dev.cc-cockpit.server` (a replaced app leaves the old image running). To
remove it: `launchctl bootout gui/$(id -u)/dev.cc-cockpit.server`, then `rm ~/Library/LaunchAgents/dev.cc-cockpit.server.plist`.
Output goes to `~/Library/Logs/cc-cockpit-server.log` (a file, not a terminal, so it never holds a link: run `ccc web
add-device` for one; the wrapper is `~/Library/Application Support/cc-cockpit/bin/ccc`; the log grows, rotate it
yourself).

What differs on a Mac:
- **Sleep.** A sleeping Mac serves nothing. Server mode keeps it from idle sleep (the display may sleep). Closing a
  MacBook's lid sleeps it unless it is on power with an external display; a manual Sleep, a logout or a flat battery
  stops the server, and after a reboot it starts only once you log in.
- **Opening the app again** (Finder, Spotlight, `open -a`) reaches the running server, which shows a box
  with its address and Stop or Cancel ("Stop ends this run; the LaunchAgent starts it again at your next login"; after
  a Stop that you want to last, `launchctl bootout` it). It is the only box a server ever shows; the Dock icon macOS gives
  the reopened app is taken away again once you answer. Running the executable again without `--server` (a second
  process) loses the lock and shows the same kind of box from that launch; with `--server` it exits 1 as above.
- **Privacy prompts.** Claude tabs and shells read folders such as Desktop, Documents and Downloads, which
  macOS asks about once, at the Mac's screen, and again after an update (the signature changes with each build). Nobody
  answers them from a browser: grant them once when you set up. A bind other than loopback, with the firewall on, asks
  there too.
- **Edit keys in the Browser panel** (below): Cmd or Ctrl with A, Z, Shift+Z and Ctrl+Y select all, undo and redo in a
  streamed page on every server, whichever system the browser is on. Cmd+Left/Right and Cmd+Backspace in a text field of
  a streamed page do nothing yet (`docs/backlog/streamed-mac-line-edit-keys.md`).
- **Secrets and cookies.** The key file as on Linux; `--password-store=basic` is Linux's, and a Mac's server runs Chromium
  with `use-mock-keychain` instead, so the Browser panel's cookie key never touches the keychain. Cookies of the Browser
  panel and secrets do not move between the desktop and the server, as on Linux.
- **Not run:** a packaged and installed app under the LaunchAgent (a Mac server has been run from the unpacked build
  and the repo's Electron only), Gatekeeper's first open, Finder's routing of a reopen to the agent's process with the
  real bundle, App Nap (the measurements saw no slowdown with the app idle for 11 minutes but could not read the
  state), and what a display that has gone to sleep does to a streamed page. A Mac is not a server: it sleeps, restarts
  for updates and moves between networks.

**The first link:** with stdout a terminal and the mode access link, start prints the address and a one-time link
(works once, expires in 10 minutes). Under systemd or in a pipe it prints the address and a hint instead, so no live
link reaches the journal: run `ccc web add-device` in a shell on the server for one. The link is never written to
`web-access.log`, which records that a start link was issued and the sign-in that used it. If someone else opens it
first, that shows as an unknown device (Revoke it) and your own copy says "already used".

**Projects:** the browser's first page is the project picker, in the desktop picker's look: the projects open now (a
link each), the recent ones (newest first, with when each was last opened; a filter field with ↑/↓ and Enter) and
"Open folder…". On a new server with nothing open or recent it is a welcome naming the server and the user it runs as,
with one Open folder button. "Open folder…" opens a folder browser on the server's folders: it starts in the start folder
(`ccc web set --start-folder <path>`; by default the server user's home, and a start folder that is gone falls back to
home with a note), shows subfolders only (dot folders behind "Hidden folders"), with a filter, breadcrumbs and Up, and
marks folders that are git repositories or already projects. A click goes into a folder; Open takes the folder shown;
a double click (or Enter on a row) takes a folder at once. "Go to path" takes a pasted path (`~` is the home folder) and
completes it with Tab from the listings. A folder the server user cannot read says so in place. It reaches any folder
the server user can read, no more than a terminal tab does; at most 1000 folders are listed at once (it says so; type
the path to go further). A recent project whose folder is gone shows as missing with Relink… (the folder browser again:
the project opens in the folder you pick, without its old tabs) and Forget (asks in the row; removes the project and its
saved tabs). `ccc open <path>` from a server shell opens one too. A click on a session of another project in the top
bar's strip takes the browser tab to that project with that session's tab selected.

**`ccc web`** is run from a shell on the server, outside cc-cockpit (a Claude, shell or command tab is refused): `status
[--json]`, `revoke <id>|--all`, `invite`, `guests`, `kick` and `role` (see "Web access" › "Guests"), `link [--regenerate]`, `add-device`, `password` (from stdin, or asked twice with no
echo on a terminal, never an argument), `mode link|password|none`, `set` (bind, port, origin, hosts, TLS, `--confirm`,
and `--start-folder` for the folder browser, `''` for home) and `stop`. A network bind with plain http, or with no sign-in, applies only with its `--confirm`, as the Settings
confirm does on the desktop. On a desktop `ccc web` answers only `status`, `revoke`, `guests`, `kick` and `role … read`. `ccc guide cli` has the
details. The wrapper is `<data>/bin/ccc` (`~/.config/cc-cockpit/bin/ccc` on Linux); the app offers no install in server
mode, so start prints that path.

**Secrets without a keyring:** server mode keeps secrets (the access link, the password, plugin secrets, OAuth tokens)
in `<data>/secret.key`, made on first start with mode 0600: AES-256-GCM, so each stored value is useless without the
key. It is no more protected than `~/.claude/.credentials.json`: whoever reads the data folder as you, or root, reads
the secrets, and a backup of the data folder carries its key. Disk encryption is the server's job. A key file that is a
symlink, not yours, readable by others or not 32 bytes is refused with the reason and is never replaced; delete it by
hand and enter the secrets again. The desktop always uses the keychain and never the key file.

**Claude login:** `claude` in a browser terminal tab prints its sign-in URL and waits for a pasted code; the credentials
go to `~/.claude/.credentials.json` and stay. For a box that must never need that, run `claude setup-token` and put
`CLAUDE_CODE_OAUTH_TOKEN` in the unit's environment file; Claude tabs get that one variable (every other
`CLAUDE_CODE_*` is still dropped).

**Reaching it:** keep it on loopback and use an SSH tunnel (`ssh -L 7330:127.0.0.1:7330 <host>`) or `tailscale serve`,
both as under Web access above. A LAN bind works with the same confirms.

**What differs from a desktop**
- Approvals are in the browser, by any of your signed-in devices (a guest's only as "Web access" › "Guests" says). A plugin link (`ccc plugin link`, code that runs as you) and
  the Trash confirm ask in an in-page dialog: Allow is never the default, Enter does nothing, the dialog takes no
  keyboard focus from a terminal, and Allow works only after the dialog has been visible for about a second. A browser
  can also browse the server's folders and open one (or a recent project), relink or forget a missing project, close a
  project for everyone, revoke and disconnect
  devices, read the web access card and finish a plugin's OAuth sign-in. It cannot add or widen access (mode, bind,
  secrets, new devices): those are `ccc web`. Guests are the one exception: your browser may invite a guest and switch
  one to write, behind the same armed confirm.
- Nothing is shown on the server's screen. A link opens as a notice you click; a folder dialog, "Reveal in the file
  manager", "Open with the system" and URL overlays are refused ("not available in server mode"); the Browser panel works,
  streamed (below).
  A plugin OAuth sign-in redirects to a loopback address on the server, so its page fails in your browser: paste that
  failed address into the box the notice shows.
- Notices (`ctx.notify`, `ccc notify`) are in-page notices in the browsers of the project, with the tab title marked
  while one is unseen in a background tab. They do not reach a phone in a pocket: with no browser open a notice waits (up
  to its time-out) and a plugin that needs to reach you elsewhere has to do that itself. The app's own notices (a new
  device, a revoked plugin, a newer release, many failed sign-ins, a `ccc web` change of who may get in) are one stdout
  line each and are listed by `ccc web status`. The ones about access (a new device, failed sign-ins, `ccc web`
  writes such as a new password, a new link, another mode or bind) are also an in-page notice in every browser with a
  project open (one opened within 10 minutes still shows it; the project list shows none).
- A new device is seen in the card of every open browser, in `web-access.log` and in `ccc web status`, not in a desktop
  notification.
- Loopback is every local user. On a shared server anyone with a shell reaches 127.0.0.1, so mode None there (or the
  local end of an SSH tunnel on a shared client) hands the account to all of them.
- A revoke does not undo what an unlocked lost device already did from its shell (a started program, a changed file,
  a plugin linked). Revoke ends the device's access; treat what it could reach as exposed. The boundary is sign-in and the
  server's OS account.
- A desktop launch that meets a server: with a display, `cc-cockpit <folder>` on the server's own desktop does not
  open the folder in the server (it logs a line); the second launch asks the running one and shows a box "cc-cockpit
  runs in server mode on this machine (web access at ...)" with Stop and Cancel. Stop ends the server. On a Mac a
  second launch is also what `cc-cockpit --server` against a running desktop or server is: it exits 1 with a line
  (see "On macOS").
- A later desktop start on the same data folder finds web access on, and its stored secrets belong to the other store: the
  desktop asks for them again (a secret field shows "stored in the other mode", the access link cannot be shown until it
  is regenerated, the password must be set again; signed-in devices stay signed in), and the same in the other
  direction. Nothing moves between the keychain and the key file.
- With no theme picked, each browser follows its own light or dark setting (the server has none, and used to paint
  every browser light); a picked theme applies to all of them.
- The window is never seen (on a Mac it is created and never shown, with no Dock icon). Its page is kept hidden and never sizes a terminal: a terminal keeps the size the last
  browser gave it, and a new tab no browser has sized starts at 120x40. A crash of the hidden page reloads it with a
  log line. With no project open the app stays up with the gateway; it never shows a picker or quits on its own.

**The Browser panel** (`ccc browser open <url|file>`, and every third-party `"kind": "webview"` panel) works in server mode.
The page runs in an off-screen Chromium on the server, as the desktop's would, and its picture is streamed to the
browsers that show the panel; your clicks, keys and text go back. So a local file, a dev server on the server's
`localhost` (a Vite server with live reload) and an external site all load, and `ccc browser open|url|reload`, the
toolbar (back, forward, reload, URL and title, the load error) behave as on the desktop. Design and reasons:
[design-web-browser.md](design-web-browser.md).
- *How it feels:* streamed pictures, so there is some latency and a page can look a little soft on a high-DPI screen
  (it is drawn at CSS pixels, scale 1). A page that does not change costs nothing; an animated one costs server CPU
  and bandwidth. The page has one size, like a terminal: the last screen you clicked, typed or scrolled in sets it, and
  another screen shows the same picture letterboxed; "Fit to this screen" (in the panel's toolbar) takes the size of the
  screen you are on. A panel nobody shows (closed, or its browser tab in the background) stops painting. When many
  shown pages animate at once (past about four full-HD pages at 30 frames a second), the server lowers their frame
  rate together, never below 5 frames a second, so the server stays responsive; they go back to full rate as they calm down.
- *What works:* click, double click, drag, scroll, keys (letters with shortcuts, Enter, Tab, arrows, F-keys, a Mac's
  Cmd+arrows and Cmd+Backspace; the shell's own chords stay with the shell), all of it inside embedded cross-site
  frames too (a video player, a sign-in or payment form), typing including IME, dead keys and non-ASCII text, paste (Ctrl/Cmd+V),
  copy and cut (Ctrl/Cmd+C/X: the selection where the page's focus is goes to your clipboard, inside an embedded
  cross-site or same-origin frame too), and `<select>` dropdowns, in the page and inside embedded cross-site and
  same-origin frames (the browser draws
  its own list over the select; the page sees focus, `input` and `change`, not the mouse events of that click).
- *What does not:* file uploads (a file input does nothing), downloads, drag and drop into the page, sound, camera and
  other permissions, and URL overlays (`ccc overlay --url`, still refused). The page's own `alert`, `confirm` and
  `prompt` are silenced (`alert` returns at once, `confirm` answers no, `prompt` throws in the page). A `<select>`
  inside a same-site but cross-origin iframe (another port or subdomain of the same site), a sandboxed iframe (one
  kept in the page's process always; an isolated one was seen keyboard-only on a Linux server), a same-origin iframe that is scaled, rotated or otherwise transformed beyond a move, or a closed
  shadow root, and a `multiple` or `size` > 1 list, are keyboard-only (focus it, arrows, Enter); text selected inside
  such a frame is not copied by Ctrl/Cmd+C or cut. A Mac's Option+arrows and
  Option+Backspace (by word) work only on a macOS server, and a Mac's Ctrl+E and Ctrl+K on none. A touch drag on a phone
  is a mouse drag. A link that opens a new window (`window.open`,
  `target="_blank"`) becomes a link notice to click; it never opens a tab by itself.
- *A page that hangs:* a page whose script never stops (a busy loop) takes no input, and a reload or a load of the same
  site goes nowhere by itself. When a reload, an address-bar load, Back or Forward has not got anywhere after about 3 s and the page
  answers nothing for 2 s more, the server stops the page's process and loads that page again, and your browser shows
  "A page stopped answering, so cc-cockpit restarted it." What you typed into the hung page is
  dropped. Without a reload or a navigation nothing is restarted: a page that crashed on a Linux server whose crashes
  dump core (systemd-coredump) stays frozen for about 40 s until the server notices (a Reload in that time restarts it
  at once), then the panel shows no page until it is navigated again.
- *Limits:* at most 4 pages per project and 12 per app (a `ccc browser open` past that is refused with the reason).
  The page never runs in your browser and gets nothing from it but input, pasted text and its size.
- *Not tested:* a real IME and phone keyboards, a real phone, a real server with a desktop portal on the session bus
  (the page's `print()` and file choosers are cancelled on the server regardless).

**Installs** (what was run, not what is expected to work):
- macOS: the repo's Electron (`out/`) has been run as a server; a packaged app, the LaunchAgent above and the first open
  through Gatekeeper have not. No install is called supported on a Mac yet.
- Unpacked build (`npm run package:dir`): run. The smoke script (`node scripts/server-mode-smoke.mjs <executable>`)
  starts it with no display and no session bus, checks the pid, `ccc web status`, a sign-in, SIGTERM and that nothing is
  left, and passed with the network off too.
- `.deb`: installed and started on a Debian server (server mode). It ships `chrome-sandbox`, so it is the install
  expected to work. Up to 0.19.1 its Depends missed `libasound2` (and `libgbm1`), so on a bare server the first start
  failed with `libasound.so.2: cannot open shared object file` until `sudo apt install libasound2` (`libasound2t64` on
  trixie and Ubuntu 24.04); from 0.19.3 the package lists every library Electron links (`electron-builder.yml` › `deb`).
- AUR package (`packaging/aur`): unpublished and not run.
- AppImage: not run in server mode. It needs FUSE, and with no setuid sandbox helper it is inferred to abort where
  unprivileged user namespaces are restricted (Ubuntu 23.10 and later, most containers), because the app never passes
  `--no-sandbox`. Whether the in-place re-exec keeps its single mount is also unchecked.
- A stock Ubuntu Server, the systemd unit above with linger across a reboot, and `tailscale serve`: not run.
No install is called supported beyond what was run.

**Known limitations (server mode)**
- The packaged installs above are unverified except the unpacked build, on Linux and on macOS.
- macOS: one server or one desktop per data folder at a time; a sleeping or logged-out Mac serves nothing.
- A notice that needs a person reaches only open browsers.
- A first start killed between creating `secret.key` and writing it leaves a file the app refuses (wrong length): delete
  it and enter the secrets again.
- Relink and forget of a project are not available from the browser; open the folder by its new path instead.
- Downloads: no several files at once, no resume or ranges, no `.tar.gz`, no `.gitignore`-aware zips and no
  in-page progress; a streamed webview page's own downloads are still cancelled.
- Uploads: no folders, no resume after the page reloads (a reload cancels), no mtime kept, no `ccc upload` (Claude cannot ask
  for a file), no overlays or slots as a source, no uploads from the streamed Browser panel's own file inputs. Not run on
  Firefox, Safari or iOS, with a real Finder drop, with the clipboard cases (Excel, Word, Copy image), with the unhandled-drop
  navigation check, with a 1 GiB upload over the internet, or with Claude Code attaching an image from the pasted path.
- A start link read by someone else, a lost device that was unlocked, and a shared server's other users are exposures
  Revoke does not undo (above).

## Remote servers

Use a cc-cockpit that runs in server mode on another machine from this desktop app, in its own windows instead of a
browser tab. The project picker has a **Servers** section: each saved server shows its name, how it connects, its state
and its recent projects; **Connect to server…** opens a form with three tabs. Design and reasons:
[design-remote-desktop.md](design-remote-desktop.md).

**SSH (built in).** Type a **Host** (`devbox`, `me@box.example.com`, or an alias from `~/.ssh/config`), optionally a
user, port and **Name**, and choose how to sign in: *Agent and my keys* (the SSH agent, then the config's
`IdentityFile`s, else `~/.ssh/id_ed25519`, `id_ecdsa`, `id_rsa`), *Password*, or *Key file* (a path with a Browse button).
The agent is the config's `IdentityAgent` (1Password, Secretive) or `SSH_AUTH_SOCK` from your login environment. The app
needs no `ssh` on this machine. cc-cockpit must run in server mode on the server; the app runs the `ccc` at
`~/.config/cc-cockpit/bin/ccc`, else the one on the server's PATH. When the server's is elsewhere (a machine running both
the desktop app and a server with its own data dir: `<data dir>/bin/ccc`), set **ccc path on the server** under
**Advanced**; a connect that reached the desktop's `ccc` says so. Over the same SSH connection the
app runs `ccc web status --json` to find the server's port, version and scheme and `ccc web add-device` to pair this
device, and it listens on a loopback port of its own for the windows, so nothing but SSH is exposed.

- **Secrets.** The password or a key's passphrase is asked in a dialog when it is needed, never typed into the form. A
  wrong one is asked once more, then the connect fails. **Remember** (on by default) keeps it encrypted in the server's
  record; off, or with no keyring, it is held in memory until the app quits and asked again at the next launch. A key
  file is kept by path only. A key that needs a passphrase is skipped under *Agent and my keys* with a message to
  choose *Key file*.
- **Trust this host.** On a first connect the app shows the host's address, key type and SHA256 fingerprint and asks.
  Compare it with `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the server, then Trust. The key is kept with the
  server. If `~/.ssh/known_hosts` already lists the host (plain or hashed entries; the file is only read, never written),
  the app trusts that key without asking; `/etc/ssh/ssh_known_hosts` is read after it, and a file that cannot be read
  stops the connect rather than counting as empty. A key that **changed** is refused, never a question: if the server
  was reinstalled, open **Edit**, tick **Forget the trusted host key**, and connect again. A key of a type those files do
  not list for a host they list with other types is refused too (it could be an attack); if it is expected, add it with
  `ssh-keyscan`.
- **`~/.ssh/config`.** The app reads `HostName`, `User`, `Port`, `IdentityFile`, `IdentityAgent` and `Include`, with
  `Host` patterns as `ssh` matches them; what you type in the form wins, and the file is read again on every connect.
- **Not supported by the built-in client:** `ProxyJump` and `ProxyCommand` (a host that needs them is refused with a
  hint), `Match` blocks, FIDO (`sk-`) keys, certificates, and second-factor or other keyboard-interactive prompts. A
  host that needs any of these uses **My own tunnel**.

**My own tunnel.** You run `ssh` yourself, with your whole config. Fill in **SSH host** (only for the commands), **Server
port** (the server's web port, 7330 by default) and **Local port** (7331), then run the two commands the form shows:
`ssh -N -L 127.0.0.1:7331:127.0.0.1:7330 devbox` keeps the tunnel up, and `ssh devbox ccc web add-device` prints a
pairing link to paste into the form (on the server `ccc` may be at `~/.config/cc-cockpit/bin/ccc`). The app connects to
`127.0.0.1:<local port>`. If nothing answers there yet, the window shows the tunnel command and keeps trying every few
seconds; if something else answers, the app refuses to load it. The app cannot check that the process on that port is
your tunnel: a local process that imitates a cc-cockpit would receive the device cookie. The built-in client does not
have this exposure, because the app owns its port. When the device is revoked, Edit takes a fresh link.

**Pairing.** With SSH it is automatic, also again after a device was revoked. In password mode the server's own page
asks once, in the window. With None there is nothing to do. The device appears in the server's `ccc web status`.
A server updated to a release with device keys (see Web access) drops devices signed in before it, this app's
included: an SSH server pairs again by itself on the next open; a Direct server needs a fresh link (Edit).

**Connect Direct.** Choose **Link** and paste the access link the server printed, or one from `ccc web add-device`
(`https://server.example.com/#t=…`), or a guest invite link someone sent you (`#i=…`, see "Web access" › "Guests":
it may be a desktop cockpit, not only a server). A plain `http` link to a network address is not encrypted: the form says so
first, and connects only on a second click (**Connect anyway**).

**Edit.** A server's menu has **Edit**: change the host, user, port, sign-in, `ccc` path, ports or name. A changed host
or port drops the trusted host key, and a changed host, user, port or sign-in drops the remembered password and
passphrase. Saving an SSH server dials nothing; the next open asks for what it needs. A change of who answers (the
SSH host, port, user or `ccc` path, forgetting the trusted host key, any tunnel setting, a Direct link to another
address) wipes the server as Forget does but keeps the entry: its windows close and its cookie and the data its page
kept here go, so nothing of the old server's page runs against the new one.

**Windows.** Opening a remote project gives one window per project, with the desktop's shortcuts. Links clicked in a
remote session open in your own browser here, not on the server. In a remote project window the tab strip's **+** shows this app's own
picker (local projects and your servers), and **Close project** closes the project on the server and its window here.
A click on a session of another project in the top bar's strip opens that project in its own window (or brings its
window forward) with that tab selected. What a server's page makes this app do on its own is limited: a few such moves
per server every 10 seconds, at most 16 windows per server, and a move that takes the focus away from the page (to a
local window, the picker or another remote window) only right after your own click in that window; a key press does not
count, because the server sees what you type.

**Other machines in the strip.** Local and remote windows run different cockpits, so each top-bar strip shows its own
machine's sessions and a chip for the other one. In a local window the strip has one chip per connected server that has a
window open: the server's name with a dot and a number for the sessions waiting for you and the ones working (the
tooltip adds the idle ones), dimmed when the server cannot be reached; a click brings that server's window forward. The
counts come from the server (`GET /api/sessions`, every 5 seconds while one of its windows is open) and are all that
crosses: no session names, projects or text. A server too old to answer shows its name alone. In a remote window the strip
starts with **This computer**: a click brings forward the local project window you used last, or shows the picker when none
is open. The chips need the bundled Sessions plugin; plugins can read the same list with `ctx.sessions.machines()`, where
a server you did not name is `Server 1`, `Server 2` and so on (never its address).

**Downloads.** The remote window runs the server's page, so Files › Download and `ccc download` work as in a browser
(see "Web access" › "Downloads"); this app saves the result straight into your Downloads folder, with no save dialog. A
name already there gets " (1)", " (2)"; a leading dot and control characters are dropped from the name (a server cannot
save `.zshrc`). A native notice says "Saved report.pdf to Downloads" with Show in Finder / Show in folder, and the same text shows a
few seconds in a corner of the window (macOS may not show this app's native notices at all); nothing is ever opened.
Every save and refusal is also a line in the app's log. The window's download bar shows progress, and closing the window cancels what is running. The server's page is not
trusted: this app saves only after your click in that window (within 5 seconds of it; otherwise "not saved: click
Download again"), one download at a time per server, at most 3 per 10 seconds, at most 4 GiB each (a bigger one is
cancelled and its partial deleted), only from that server's own download address. A partial is kept under a hidden
`.cc-download-` name until it completes; leftovers of a crash older than a day are swept before the next save. On a
Downloads folder with no hard links (exFAT, FAT32, some network mounts) the file is copied to its name instead, never over
an existing entry; closing the window during that copy cancels it and removes the copy. On a Mac such a folder refuses the
save instead ("not saved: the Downloads folder is on a drive with no hard links, ..."): a copy would lose the quarantine mark
that makes macOS warn before opening a downloaded app or script. On a Mac, check that a saved file has the
quarantine mark (`xattr -p com.apple.quarantine`): not yet verified on a packaged build.

**Uploads.** Files › Upload here…, a drop on Files and a drop or paste on a tab work in the remote window as in a browser
(see "Web access" › "Uploads"): the window runs the server's page, which reads the files you choose or drop and sends
them to that server over the same connection; this app adds nothing and reads no file itself. The window's native file
chooser is the OS's. Closing the window cancels a running upload through the page's own `pagehide` cancel (best effort,
else the 60 s idle clock). Run: Upload here through Playwright's `filechooser` over Direct only. Not run: a drop on Files,
a drop or paste on a tab, the built-in SSH tunnel, My own tunnel, the native chooser on a packaged Mac.

**Forget vs revoke.** **Forget** removes the server from this app and drops its cookie, secrets and trusted host key
here; the device stays listed on the server until `ccc web revoke <device id>` (or Revoke in the browsers' card) there.

**Known limitations (remote servers)**
- Files are the server's: no Reveal in folder or Open with the system; Download and upload work (see "Remote servers" › "Downloads", "Uploads").
- A server with TLS on is refused over SSH and My own tunnel (the tunnel encrypts already); connect Direct with its address.
- No system notifications from remote sessions.
- The server's sshd must allow TCP forwarding (`AllowTcpForwarding`); the app says so when it does not.
- With no keyring the device cookie is not remembered: every launch pairs again, which adds a device on the server.
- The device key (see Web access) is kept by the server's page in the window's own storage on disk, as a
  browser profile keeps it; the app reads it from there for its own requests to the server and keeps it in memory only.
  The first window after a launch asks the server about its project once its page has loaded, so a project the server
  closed shows "not open" for a moment before it reopens.
- Windows is not supported.

## Updates and versions

- **Update notice.** Once at launch and then every 24 hours the app asks `api.github.com` for the latest release. If it
  is newer, each project window shows a dismissible bar with the new version. On a Mac it says to run
  `brew update && brew upgrade --cask cc-cockpit`; elsewhere it links to the release page. Both say to quit cc-cockpit before
  upgrading, or restart it afterwards. Dismissing hides that version; a newer one shows again. The app never downloads
  or installs anything, because replacing it under running Claude sessions would restart them. Failures (offline, a
  private repo answering 404) are silent. Only a plain `vX.Y.Z` tag is accepted.
- **The setting.** Settings > General > Updates > "Check for new versions" (on by default). Off makes no
  request at all and clears the notice.
- **Version warning.** After an upgrade over a running app, `ccc` is the new version and the app is the old one. A
  `ccc` command prints `ccc: the app is running version X, this ccc is version Y. Restart cc-cockpit.` on stderr (stdout
  stays clean for `--json`) and still runs. Hooks never print it. An old app sends no version, and then nothing is
  printed.
- **Packaged builds.** Linux x64: the AppImage was built and launched with a temporary data folder (via
  `--appimage-extract-and-run --no-sandbox`; a plain FUSE launch with the Chromium sandbox and Ubuntu are untested); the app started, bound its socket, and tokenless `ccc open`, `ccc sessions` and
  `ccc overlay --project` worked. The `.deb` was built and unpacked but not launched. A second build with a higher
  version started on the first one's data folder and kept the open project. macOS: v0.1.0 installed with `brew` on a Mac and
  ran, with the app allowed once at first launch; upgrading over a running app is untested. Test hooks are off in packaged apps by design (`isTestRun`,
  `main/test-run.ts`); a packaged build was not checked for that.

## Marketplace

Settings > Plugins lists the installed plugins together with the plugins of one or more static `index.json` files
(20 per page, with a search and the Installed / Available / Updates and category filters) and installs one after a
confirmation that shows the repo and the commit. A card shows the plugin's preview image when it has one. "Update all"
lists each marketplace-installed plugin with a newer listed version and updates them one at a time after one
confirmation (the same checks as a single update; a failure names its plugin and stops nothing else). Things to know:

- **Network.** At every launch the app fetches the default index from `raw.githubusercontent.com`, plus every index
  you added and every index an installed plugin was installed from, so those hosts see the request too. While the app
  is open it fetches again any index over an hour old or whose last fetch failed (checked every 15 minutes). The Plugins
  page refetches when an index is stale or failed, and adding or removing an index fetches. The default index is always
  fetched (removing it only hides its plugins) and there is no setting to turn the fetching off. It sends no account
  data, but the hosts see the request. Paging and search fetch nothing. Offline, the last cached index is used.
- **"Listed" does not mean reviewed.** The app checks the shape of an index and refuses a tag that has moved.
  The official index's CI also checks that an entry matches its repo (tag, commit, id, version) and a person reviews and
  merges a new listing, but nobody audits the plugin code; an index you add may have no checks at all, so there "listed"
  only means the index names it. A plugin runs with full access to your computer. The index pins the commit; it can also
  revoke a known-bad commit, which disables the plugin until you move to a safe version or uninstall it. Limits: a
  revocation takes effect at the next successful fetch (up to about 75 minutes, plus host caching, in a running app that is online), not on a
  first offline run with no cache (an install then is not checked against it either), never for linked or bundled plugins or installs with no recorded
  commit, and it cannot undo what the plugin already ran. Only the default index and the index a plugin came from
  enforce revocations.
- **The official index** is the repo [BronOS/cc-cockpit-marketplace](https://github.com/BronOS/cc-cockpit-marketplace), made from
  the `marketplace/` template. Its setup steps (`PUBLISH_TOKEN`, branch protection with no required approvals) are in
  [marketplace/README.md](../marketplace/README.md). Add your own index under Settings > Plugins › Marketplace indexes.
- **Previews and categories.** A listing may carry a `preview.png`, a logo card rather than a screenshot (the card shows it at 96x60) (PNG, at most 512 KiB, 640x400 to 1600x1000,
  1280x800 recommended) and one category (`integrations productivity ai developer appearance other`). The official index's CI checks and
  republishes the image beside `index.json`; the app fetches it lazily from the index's own folder, checks its sha256
  and caches it. A listing without a preview shows the name's initial; the index requires one only after the date in
  its `preview-policy.json`.
- **Index URLs** are https (or `file:` for a local index). `marketplaces` in app settings holds the list; it replaces
  the default list, while the default index is still fetched and still enforces revocations.
- Repos are shown as plain text, and from an index only as ASCII. Installing a plugin id through the Marketplace from a
  different repo, or from an unknown one while a project still has the id on, disables it in all projects until you
  enable it again (an install by git URL does not).
- To list your plugin, see [marketplace/README.md](../marketplace/README.md) or `ccc guide plugins`.

## The `ccc` command

Settings > General > Command line > "Install ccc command" symlinks
`~/.local/bin/ccc` to the wrapper in the data dir (an existing different `ccc` is left alone;
make sure `~/.local/bin` is on your PATH). At start-up, when nothing is at that path, the first project window asks once per
launch whether to install it (Yes / No, "Don't ask again"); the same Settings group has "Offer to install at start-up" to turn it
back on. Not asked when it is installed, when something else is there, or in a test run.

Before that question (app-wide: the ccc question waits until this one is answered, so two windows never show both), when Claude Code itself (`claude`) is not on the PATH the Claude tabs get (the login shell's
PATH, as a tab spawns with it), the first project window says so once per launch: "Claude Code was not found", with the
official install command and Copy (`curl -fsSL https://claude.ai/install.sh | bash` on macOS and Linux, the PowerShell
`irm https://claude.ai/install.ps1 | iex` on Windows), the other ways as text (Homebrew, npm with Node.js 22+), a link
to the setup docs and **Install in a new tab**: a command tab running that installer in front of you, which you can
stop, kept open after it ends so its output can be read; when it ends with 0 the app reads the login shell's environment
again (so a profile that adds `~/.local/bin` once it exists counts with no restart) and says whether new Claude tabs will
find `claude` (a notification on the desktop; on a server an in-page notice in the window's browsers and a stdout line).
The button is armed about a second after the dialog is seen. Settings > General > Claude Code shows the same command,
Copy and Install in a new tab (or the PATH line) for after the dialog was declined, and a Claude tab that ends within
two seconds of its start while `claude` is not found brings one notice per launch pointing there. The app never installs Claude Code by itself, and the command is
fixed in the app. When the installer's launcher (`~/.local/bin/claude`) is there but its folder is not on that PATH,
the dialog says so and gives the `export PATH=...` line instead (the login PATH is read at start: restart the app after
fixing it). "Don't ask again" or Settings > General > Claude Code > "Offer to install Claude Code at start-up" turns it
off. In server mode the first owner browser view gets the dialog (never a guest), Install runs the installer on the
server, and the server also prints one line (in `ccc web status` too). Not asked in a test run. No Install button on
Windows, where the app has no tab to run it in. Commands:

```
ccc open <path>                          open (or focus) a folder as a project
ccc session note <text>                  add a note to this tab's Claude session (inside a Claude tab)
ccc session steps <done>/<total>         set progress, e.g. 3/5 (inside a Claude tab)
ccc overlay [--project <path>] --terminal -- <argv...> | --url <http(s) url> | --html <file>
ccc sessions [--json]                    the Claude tabs of every window
ccc download <path>                      offer a file, or a folder as a .zip, to the browser views of this project (see "Web access" › "Downloads")
ccc notify <text>                        show a system notification (server mode: an in-page notice in the browsers)
ccc guide [topic]                        bundled docs for Claude and plugin authors (works offline)
ccc guide types                          the plugin SDK types
ccc plugin new|link|unlink|list|logs     the plugin dev loop (see `ccc guide dev-loop`)
ccc plugin config <id> [key=value...]    show or set a plugin's settings (never a secret field)
  [--scope app|global|project]           which value a set changes (an app, global or project field)
ccc plugin config <id> --use-global <key>...   drop this project's override: the field uses the global value
ccc panel show <plugin>/<panel>          reveal a plugin's panel in this project's window
ccc <plugin command> ...                 commands plugins declare (`ccc help` lists them in a tab)
ccc web status [--json] | revoke <id>|--all | stop     web access from a shell on the server, never from a cockpit tab
ccc web link|add-device|password|mode|set              server mode only: sign-in and where it listens (see "Server mode")
```

`ccc overlay --url` is refused in server mode (exit 1, "not available in server mode"): there is no desktop to draw the
page on. `ccc notify` in server mode reaches the browsers with the caller's project open, or every browser when it names
no project; one naming a project with no open window is dropped.

`ccc overlay` prints the result as JSON. Exit codes: 2 for a usage error (message on stderr), 1 when
the request is refused (and for `ccc web` when the app is not running), 124 when a plugin command exceeds its 30 s limit (its output is capped at 256 KiB), the app closes the connection or never answers, or the command's stdin is not closed within 40 s (pipe the input or redirect `</dev/null`), 0 otherwise. A plugin that is reloading or still starting is waited for inside the 30 s, so a command right after an edit runs in the new copy (a call already running in the old copy ends with 1). Inside any cockpit tab (Claude, shell or
command) or terminal overlay the window is known from the environment; outside the app, pass
`--project`. Only a Claude tab is a Claude session: `session note`/`steps` are refused elsewhere. When the app is not running `ccc`
exits 0 silently, so it can never fail a Claude hook; the exceptions are `guide` and `help`, which work offline, and
`ccc web`, which prints "cc-cockpit is not running" and exits 1. On Linux the wrapper of an AppImage build
works only while the app is running: the AppImage unpacks to a per-launch `/tmp/.mount_*` path,
so the wrapper's target is gone once the app quits (it then exits 0 silently, as above).

## Known limitations

- The status line passthrough chains only your status line's `command`; `padding`, `refreshInterval` and
  `hideVimModeIndicator` still apply because Claude Code merges them from your settings. A managed (enterprise)
  status line replaces the app's, so no usage is reported then. The plan usage only updates when some Claude tab's
  status line runs (after a message, or on your `refreshInterval`), and it is kept in memory only (empty after a
  restart until the first one). With no status line of your own, Claude Code gets an empty one from the app.

- Distribution: the Mac build is ad-hoc signed and not notarised, Intel Macs are not supported, there is no auto-updater
  (the app only shows a notice), and the update check cannot see a private repo, which answers 404.
- The reviewer's Original view (a mail as its sender made it) cannot run script, so: a link inside the message opens
  in the system browser on a click (http and https only; a mailto link opens from neither the message nor the Links
  list above it); a note cannot be made on the message's text
  (switch to Reader); each message's frame is as tall as the visible area and scrolls on its own (nothing can measure
  its content without script); and showing the pictures reloads the frame at its top.
- The editor does not have: Vim mode, a "since opened" mark, a "Claude is editing this file" lock, local history beyond
  undo, debugging (DAP), semantic tokens, call hierarchy or workspace symbol search; file create, rename and delete from
  a rename or code action are refused. One code action command runs per language server at a time: a second is
  refused until the first finishes, and one cancelled while the server still works on it holds the server until the
  server answers; after a few seconds the tab's bar says so and offers Restart. The `servers` setting names a command only, so a server runs with its own
  defaults: a Python virtualenv is found only through `pyrightconfig.json` or `[tool.pyright]`, and intelephense runs in
  its free tier. The four built-in servers were tested against fakes, not run for real. Quick open and find in files
  need ripgrep. A file of over 2 million characters gets no language server, and at most 256 files (16 per tab) are
  open in the servers at once. A definition outside the project never opens from system folders (`/proc`, `/sys`,
  `/dev`, `/run`) or from any hidden (dot) folder or file in your home (`.ssh`, `.config`, `.claude`, `.codex`, a
  project's `.env`...), except inside `node_modules` and the toolchain folders the servers use (`.nvm`, `.pyenv`,
  `.local/lib/python*`, `.local/share/uv`, `.cache/typescript`, `.composer/vendor`, `.cargo/registry` and the like:
  the full list is in docs/design-editor.md). A definition in another dot folder does not open.
- The reviewer and editor handle files inside the project only. A file a session edits outside its project keeps
  opening in the built-in viewer, because plugins only receive project-relative paths.
- The web view (browser plugin) cannot stop a hostile page from navigating its top level to an
  http(s) URL with data in the query (CSP does not cover that), so a folder shown with `ccc browser
  open` should hold only what the page may see.
- The send gate delivers text only while a session is *waiting for input* (idle is not sendable)
  and refuses text starting with `/`, `!`, `#` or `&`. A queued item can stay stuck while the tab sits in
  waiting (an idle_prompt promotion never auto-delivers); a Stop hook returning "block" or a
  permission dialog raised by a background task/subagent can still receive the paste. A tool's
  `PreToolUse` hook makes the tab non-sendable before its dialog opens, so this needs a hook that
  did not reach the app or a dialog without one (an MCP elicitation). The Enter that submits the
  paste is a real key: in a permission dialog it confirms the highlighted option, which can
  approve the permission.
- A tab leaves "needs permission" when Enter or an option digit is typed into it (no hook fires
  when a dialog is answered). After Esc, or Enter on "No", it keeps showing "needs permission"
  until Claude's next turn.
- A question from Claude (AskUserQuestion) or its plan-approval dialog (ExitPlanMode) shows as
  "needs you · question" / "needs you · plan approval" and holds sends like a permission prompt
  (plugins and `ccc sessions` see status `needs-permission` with that tool). It ends when Claude
  reports the tool done, not on a key; a cancelled question (Esc) keeps showing until Claude's
  next turn, and a background subagent's tool call while the dialog is up shows "working".
- Keep awake and an interrupted turn: a turn you interrupt with Esc sends no Stop hook, so the tab keeps showing
  "working" until its next prompt. Keep awake stops counting it once Claude Code reports it has sat at its prompt
  (about a minute later), so the computer may sleep about two minutes after the interrupt. Should that report not
  come, a working tab with no hook event for 30 minutes stops counting; a turn that thinks that long without a single
  tool call loses the hold the same way.
- Closing a whole project window, or quitting, does not ask, even with running tabs. With a browser attached to the
  window, closing it asks "Close for everyone" (the browser is told the window closed) or "Keep running for <device>":
  the window is hidden and its tabs keep running for the browser. Opening the project again (the project picker,
  `ccc open`, the dock, or starting the app again) shows it; a plugin or a click in a browser never does. On Linux there
  is no dock: a window kept running there comes back through the picker of another window, `ccc open` or starting the
  app again. Quitting closes the browsers with a notice ("quit on the host"); they do not reconnect on their own.
- Web access signs a browser in with the access link, a password or a desktop confirm (or not at all, None). A wrong
  password is slowed down (one shared limit for every sign-in, about one try a second once a burst is used up), never
  locked out; under a sustained flood of tries a new sign-in, the person's own too, is answered "busy" until it stops.
  Changing the password signs out every browser that signed in with the old one. With no working keychain no password
  can be set. Desktop confirm: one browser can wait at a time (another is told to try again; anyone who can reach the
  address can keep that one place taken, each time showing as a request to deny), and a request is gone after 2
  minutes or three wrong codes. The request card shows in every project window, not in the project picker window.
- Web access listens on 127.0.0.1 by default. Another address (0.0.0.0 for every network, or one of the computer's
  own) can be set in Settings; over plain http, or with no sign-in, it asks to confirm first (Cancel keeps the
  address as it was), and the top bar shows a warning while it is on. A confirm holds only while web access stays on
  with the same address, external address and certificate: changing one of them, or turning web access off, asks
  again. A bind or a sign-in mode edited by hand in `app.json` with no confirm does not listen (the confirm guards the
  settings page, not the file: whoever edits `app.json` can also write the confirm in it). With a certificate and key file it serves https; the files are
  read when web access starts, so a renewed certificate takes effect after turning web access off and on (or a
  restart). The bind is an IP address, never a name. Listening on 0.0.0.0, the link names the computer's first LAN
  IPv4 address; for a certificate made for a name, enter that name as the external address. With no sign-in, Revoke
  has no effect (anyone who can reach the address comes back in).
- Web access keeps a headless copy of each terminal in a worker. If that worker crashes or hangs, it is restarted and
  each copy starts again from the desktop window's screen of that tab (its scrollback up to 5,000 lines, the alternate
  screen, mouse and cursor modes). A tab whose desktop terminal was itself behind at that moment starts blank: a
  terminal that resyncs before its program redraws (a desktop page reload, a view that fell behind) then shows a blank
  screen until Claude redraws, and a shell tab until it prints again. After three restarts within a minute web access
  stops mirroring until it is turned on again, and the tabs run as with web access off.
- Turning web access on while tabs run starts each tab's copy from the desktop window's screen of it, at its current
  size, so a browser that opens such a tab sees what the desktop shows, a full-screen program (Claude Code, htop) on
  its alternate screen with mouse tracking included. The desktop has a few seconds to answer; meanwhile that tab's
  output waits (a program printing a lot pauses briefly) and its terminal queries are answered once the copy has
  started. If the desktop does not answer in time (its window still loading, for example), the copy starts blank and a
  browser sees only what the tab printed since, until its program redraws; a full-screen program that turned on the
  alternate screen and mouse tracking before then is shown on the normal screen, its redraws piling up as scrollback,
  until it starts again. Still lost, as for any copy: charsets, tab stops and the cursor position saved by the program.
  A desktop tab still catching up on output at that moment
  stays paced by the desktop until it has caught up, so it is not resynced from that copy. Turning it off closes the browsers with a notice and waits
  up to 5 seconds for a desktop tab that fell behind to be resynced before it ends the copies.
- While web access is on, the app itself answers a program's terminal queries (cursor position, device attributes,
  modes, the foreground, background and cursor colours from the theme of the place that typed in the tab last, else
  the one sizing it, else the computer's) and the terminals' own answers are dropped.
  Palette colour queries (OSC 4) go unanswered then, a see-through window reports the theme's background rather than
  the transparent one, and Shift+F3 / Ctrl+F3 (the same bytes as a cursor position reply) do not reach the program.
  A query the program sends in the moment web access is switched on or off can go unanswered.
  It can also be answered twice: switching web access off right after a query that the app already answered can let the
  desktop's own reply, still unparsed in its terminal, reach the program as well. A tab that was already running when
  web access was switched on (or whose copy was reset) is answered from the copy started from the desktop's screen, or
  from a blank one when the desktop did not answer, so a cursor position or mode query then reports the top-left corner
  and default modes rather than the program's real state.
- A terminal shown in several places (the desktop window and browsers) has one size: the place that typed last (after
  half a second without the other typing), that pressed "Fit to this screen", or where you clicked in the terminal or
  moved into it with the keyboard, selected its tab (a click in the tab bar, the tab switcher, a tab shortcut, or a new
  tab made with +; not a tab selected by a plugin or the Sessions panel, nor the neighbour of a closed tab), clicked or
  pressed a key in its window or browser tab after bringing it back to the front, or opened or reloaded the browser page
  (at once). Bringing a window back to the front alone takes nothing: an idle window that gets focus back because
  another window closed must not take the size from the place you are using. The others draw it at that size, scaled
  down (a smaller font, never below 70%; past that the terminal scrolls, kept at the bottom and the cursor) when it is
  larger than their pane, with empty space when it is smaller. A
  minimized window or a browser tab in the background never sizes a terminal while another place shows it; the size it
  had goes back to it when it is shown again, unless another place took the size meanwhile. A browser whose connection
  drops keeps the size for 5 seconds, so a reconnect (the same device) changes nothing; one that does not come back
  hands it on, and a later reconnect of that device takes it back unless another place took it meanwhile.
- Keys typed in a browser are the person's, as on the desktop: they mark the tab as typed in (plugins can no longer
  send to it) and answer Claude's dialogs. Keys from the desktop and browsers typing at once interleave, as two
  keyboards on one machine would; there is no turn-taking. When the last keys in a tab came from another place, its
  terminal shows "Typed last on <device>" (the browser's device name, or "Desktop"); never for your own typing, so
  never with web access off.
- A plugin's html overlay (a window such as the Reviewer's) shows on every screen of yours at once, desktop and
  browsers, each with its own live copy, when the plugin opts in (`overlays.perView`, the Reviewer does); no Take over.
  A plugin that does not opt in, and `ccc overlay --html`, keep one page in one place: where the overlay was opened (the
  place whose click opened it, else the desktop). The other places show "Open on <device> — Take over"; Take over loads
  the page there anew (as a reload: whatever the page had typed but not sent is lost) and the other place shows the note
  instead. When a browser holding such a page leaves (or reconnects), the page goes back to the desktop. A plugin's
  settings page is open in one place at a time too: where it was opened last; when that place closes it, a place showing
  the note loads it. A link clicked in an overlay opens on the screen it was clicked on.
- Some things only the desktop can do. In a browser, a link a page or plugin asks to open (`openExternal`, the update
  notice's release link) opens in a new tab at once when it follows the person's click by a few seconds at most, and
  otherwise shows as a notice to click (a browser blocks a tab nobody clicked for); the host's own browser is not opened. Showing a file in the file
  manager or opening it with its default app is refused with a message (the Files menu leaves those two items out in a
  browser; a plugin page reads `ccPanel.view.remote`, a UI hint only), and a plugin's OAuth sign-in says to sign in
  on the desktop. Notifications stay on the host, as on the desktop. While a browser is attached, Move to Trash
  confirms in an in-page dialog on every place (first answer wins) and a browser may answer Move too: the Trash is
  recoverable, and the person in the browser is often the one who asked; with none attached it is the native dialog. A URL overlay, or the Browser panel of a project open on a desktop, shows "available on the desktop". While a browser is attached,
  the confirm of `ccc plugin link` is an in-page dialog on every place (first answer wins); a browser can only Deny it
  (it says "Approve on the desktop"), Allow is the desktop's; with none attached it is the native dialog.
- A browser keeps some chords for itself and never passes them to the page: Ctrl+W, Ctrl+T, Ctrl+N (Cmd on a Mac),
  with or without Shift, and Ctrl+Tab / Ctrl+Shift+Tab. In a browser the cockpit's commands bound to one of them use
  the same chord with Alt (Option) added: New Claude Tab Ctrl+Alt+T (⌥⌘T on a Mac), New Shell Tab Ctrl+Alt+Shift+T,
  Close Tab Ctrl+Alt+W, Close Top Overlay Ctrl+Alt+Shift+W, the tab switcher Ctrl+Alt+Tab. The "in Split" commands (Tab groups and split view) have no chord there, since New Claude Tab and New Shell Tab take theirs; the palette runs them. The menus and the palette
  show the chord that works there; Settings > Keys shows and edits the desktop's. A command whose Alt chord belongs to
  another command has no chord in the browser (the palette still runs it), and a chord rebound to one the browser
  leaves alone works as it is. Which chords count follows the browser's system while the table is the host's: a Mac
  host's Cmd chords are Meta (Windows or Super key) chords in a Linux or Windows browser, which the system often takes,
  some Linux desktops take Ctrl+Alt+T for themselves, and on Windows (and Linux layouts with AltGr) Ctrl+Alt is AltGr, so on a layout where AltGr+T, W or N types a character the Alt chord takes it from the terminal. Ctrl+W typed in a browser terminal (a shell's "delete word")
  closes the browser tab.
- A session's name comes from Claude Code's terminal title: with `CLAUDE_CODE_DISABLE_TERMINAL_TITLE` set it stays
  "Claude N", and after `/clear` it keeps the old topic until Claude generates a new one. A restart starts with no name
  (and no gist) until Claude sets the title again.
- A harness block the person pasted into a prompt (a copied `<system-reminder>…</system-reminder>`) is taken out of
  the shown prompt too.
- The keybinding editor refuses ctrl+c, ctrl+d and ctrl+z; the app may take some chords before plugins.
- On Linux `Cmd` is Ctrl, so the default chords take Ctrl+T, Ctrl+W, Ctrl+B, Ctrl+J and Ctrl+O, which
  Claude Code and the shell use themselves (todos, delete-word, background, newline, transcript):
  the window takes them before the terminal sees them. Rebind them in Settings > Keybindings.
- A slot type with several providers and no pick draws nothing (the Plugins page asks for a pick). A url overlay's
  "…" menu (more than 6 buttons) hides the page under it while open, because a native view paints over the window.
  Discuss with Claude sends only into a Claude tab of the same window, or starts a new one.
- Esc while a window's page-opened Discuss popover is up closes the whole window, not just the popover: the page has the
  keyboard, so Esc goes to it. Notes, the note for Claude and the Ask chat are kept; the popover's own note is lost.
- Ask runs `claude -p`, so its conversations are written to `~/.claude/projects` (under the project folder's entry) like
  any Claude Code session, a write guest's included (it runs as you). Anything that would ask permission in Ask is
  denied: allow it in your permission rules, or Continue in a tab and answer there. Ask needs a Claude Code whose
  `claude --help` lists every flag it uses (it says which one is missing).
- A plugin that uses an app member added in 0.10 (slots, overlay buttons, `ctx.settingsPage`, a session `name`) checks
  `typeof` for it and says the app version in its README; the plugin API stays `api: 1`, so an older app runs it
  without the feature.
- Plugin settings schemas may not use regexes (`pattern`, `patternProperties`).
- On Linux the plugin secrets need a running, unlocked Secret Service keyring (gnome-keyring, KeePassXC) or KWallet; there
  is no plaintext fallback by design. The automatic Secret Service choice is made at start-up from the session bus.
- Plugin notifications: the chime plays even when the OS is in do-not-disturb mode (only the setting silences it), and
  only from an open project window. On Linux there is no action button, only the click on the notification, and
  whether a click or a dismissal reaches the app depends on the notification daemon; an unanswered one counts as not
  clicked after 10 minutes. Windows (unsupported) is untested.
- Notification sound picker: only the fixed system sound folders are listed (at most 300 files of up to 2 MiB, four
  folder levels deep), no file chooser. A picked file that goes away or does not decode rings the Chime (logged once in
  the window's console). Compressed AIFF-C files (macOS `ima4`, `ulaw`...) are not decoded; uncompressed AIFF is.
- `ctx.services.caller()` and the service calls are not a security boundary: all plugins of a project share one process.
- When a plugin update or dev reload removes a secret settings field or makes it a plain one, its
  encrypted value stays in `secrets.json` (no form or `ctx.settings` gets it) until the plugin is
  uninstalled or, for a project field, the project is forgotten.
- Forgetting a project while `secrets.json` cannot be written (a full disk) forgets the project but
  leaves its secret settings values encrypted in `secrets.json` (the log says so) until the plugin
  is uninstalled; nothing retries the cleanup.
- Transparent windows: on macOS the blur material is a fairly solid tint, so with "Blur behind" on
  the desktop shows mostly as colour (lower the opacity to see more). On Windows Electron documents
  that `transparent` needs a frameless window, which project windows are not there; untested.
- On Linux and Windows the File / Edit / Window menu bar is hidden; its shortcuts still work (the "+"
  in the top bar opens the project picker).
- Windows is not supported. Also not built: a plugin registry server and binary downloads.
- Rooms are not a security boundary: a tab's process runs as your OS user and a plugin host can run `ccc` too, so a
  prompted Claude or a plugin could drop its token and act as a shell (this is also why `ccc plugin limits` writes are
  only advisory). The rules prevent mistakes and keep a room message an advisory text behind a pointer, never your voice.
  Delivery is pull only: a tab that never runs `ccc room read` never sees its messages. `room` is a reserved core command
  name, so a plugin cannot contribute `ccc room`. A tab is in one room, rooms do not cross windows and you cannot make
  one yourself.
