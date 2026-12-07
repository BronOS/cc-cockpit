# Writing a plugin

A plugin is a folder (or git repo) with a `plugin.json` and built JavaScript. The app never
compiles anything and never runs a build at install. It runs with full Node access as the user,
so a person chooses to install or link it.

## Manifest (`plugin.json`)

```json
{
  "id": "acme.hello",
  "name": "Hello",
  "version": "1.0.0",
  "api": 1,
  "main": "dist/host.js",
  "contributes": {
    "panels": [{ "id": "hello", "title": "Hello", "icon": "icons/hello.svg",
                 "entry": "panels/hello.html", "defaultZone": "left" }],
    "settings": { "project": { "type": "object", "properties": {} },
                  "app": { "type": "object", "properties": {} } },
    "commands": [{ "id": "say-hello", "title": "Hello: Say hello", "key": "Cmd+Shift+H" }],
    "themes": [{ "id": "dusk", "file": "themes/dusk.json" }],
    "cli": [{ "name": "hello", "summary": "Say hello", "usage": "hello [name]" }],
    "skills": [{ "id": "hello", "dir": "skills/hello" }],
    "openFile": { "title": "Hello viewer" }
  },
  "services": { "provides": { "greetings": 1 }, "uses": { "triage": 1 } }
}
```

- `id`: lower case, reverse-DNS-like, at least two dot-separated labels, the last one starting
  with a letter (`acme.hello`). It becomes a folder name and a URL host. Ids starting with
  `cockpit.` (any letter case) are reserved for the plugins that ship with the app (`cockpit.browser`,
  `cockpit.reviewer`, `cockpit.editor`, `cockpit.files`, `cockpit.sessions`, `cockpit.usage`): `ccc plugin new`, link, install, the Marketplace and its index
  refuse one, and the app loads one only from its own bundled folder. A plugin becomes built in only
  through an app release, never by asking; under your own id a plugin can do everything a built-in
  one does (they use the same public API).
- `version`: semver (`1.2.3`). `api`: the plugin API major, currently `1`; others are refused.
- `main`: path to the host entry, optional (a theme-only plugin has none).
- All paths are plugin-relative, with `/` separators, no `..`, no absolute path. They must exist.
- `contributes` ids (panel, command, theme) match `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`.
- Known top-level keys: `id`, `name`, `version`, `api` (all four required), `main`, `contributes`,
  `services`, `access`. Every other key (`description`, `author`, `license`, `homepage`, ...) is tolerated
  and ignored: nothing in the app shows it (a marketplace entry has its own `description`). Known
  keys are strict. Unknown keys inside `contributes` and its entries are ignored as well; only
  `services` and `access` reject them.
- Fields per contribution: panel `id`, `title`, `kind`, `icon`, `entry`, `defaultZone`; command
  `id`, `title`, `key`; theme `id`, `file`; skill `id`, `dir`; cli `name`, `summary`, `usage`,
  `stdin`, `stdinDash`; openFile `title`, `whenPicked`. A theme's file is its starting value; host code can
  replace it while the app runs with `ctx.themes.set` (`api` topic). There is no `description` field on a command or a cli entry: a command is one palette
  line (`title`), a cli entry is a `summary` (200 chars) and a `usage` (500 chars).
- `services` (optional, top level; used from the host code in `main`): `provides` and `uses` map a service name
  (`^[a-z][a-z0-9-]{0,63}$`) to its major version (integer 1..9999), at most 32 each. A plugin may
  not provide and use the same name. `collects` (app 0.9.7+) lists used names read from every
  provider with `ctx.services.useAll`; each must also be in `uses`. No other key inside `services`
  (unlike the top level, an unknown one is an error, so an app before 0.9.7 refuses `collects`).
  Only declared names work with `ctx.services` (`api` topic).
- `access` (optional, top level): what the plugin sees beyond its own window, shown on its row in
  Settings > Plugins. Only `"access": { "sessions": "all-windows" }` exists: `ctx.sessions.list` and
  `onChange` with `{ scope: 'all' }` then answer a summary of every window's Claude tabs, and
  `ctx.sessions.machines`, `onMachinesChange` and `focusMachine` the other machines' counts (`api`
  topic); without it they throw. An app before 0.10 ignores the key.
- `openFile` (an object, not a list; needs `main`): the plugin can take over a click on a changed
  file in the Sessions panel, through `ctx.files.onOpen` (`api` topic). `title` (1-100 chars)
  names the choice in Settings > This Project, where a project with several such plugins picks one (or
  the built-in viewer); with one, it gets the clicks unless the project picks the built-in viewer.
  `"whenPicked": true` (an older app ignores it: there the plugin is an ordinary candidate): it is listed in that choice but
  gets the clicks only when the project picked it there. With no pick it is no candidate: it never
  becomes the default and never makes the choice ambiguous, so a second way to open files (the
  bundled editor beside the Reviewer) adds itself without taking the clicks from the opener the
  person has. Alone and unpicked, the built-in viewer opens.
- `tabToggles` (needs `main`): switches the app draws in every Claude tab's menu under your plugin's name (Speak's
  "Read aloud"). Each entry is `id` (`^[a-z][a-z0-9-]{0,31}$`, unique), `title` (1-40 characters of plain text, not blank),
  `kinds` (`["claude"]`, the only kind), optional `replies` (`true`: while the switch is on, the tab's replies reach
  `ctx.sessions.onReply`) and optional `icon` (`speaker` or `dot`, the default: the marker the tab shows while it is on).
  At most 2 per plugin. Only the person flips one, from the tab menu; a new tab starts with all off unless the person
  ticked "Turn on in new tabs" for that switch (their choice, kept by the cockpit; it applies only to Claude tabs the
  person opens on the desktop, so a tab your plugin or Claude opens starts off), a switch stays on
  across a restart while the plugin is installed, and an update that changes a toggle's `replies` or drops it turns the
  switch off for good (the person switches it on again; `api` topic, Tab toggles). Desktop window only: never in a browser view, for a guest or in
  server mode.
- `terminalButtons` (needs `main`): small icon buttons the app draws over each Claude tab's terminal, shown while the
  pointer is over the terminal (Annotate's "Annotate last reply"). Each entry is `id` (`^[a-z][a-z0-9-]{0,31}$`, unique), `title` (1-40 characters of plain text, not blank: the
  tooltip and accessible name), `icon` (`annotate`, `chat` or `dot`: one of the app's own drawings, never a file of
  yours), `kinds` (`["claude"]`, the only kind) and optional `position`, the corner it sits in: `bottom-right` (the
  default: a row above Claude Code's prompt box, wrapping upward) or `top-right` (a row at the pane's top, wrapping
  downward). As many as the plugin needs; in each corner they sit right to left by plugin name, then manifest order. A click reaches `ctx.terminalButtons.onClick`
  (`api` topic, Terminal buttons); a button has no state. Desktop window only: never in a browser view, for a guest or in
  server mode, so offer the same action as a command too.
- `tabs` (needs `main`): page-tab types, tabs in the main tab bar whose content is your page (the
  editor's file tabs). Each entry is `type` (`^[a-z][a-z0-9-]{0,63}$`, unique), `page` (an `.html`
  page) and optional `keys` (up to 32 chords the page takes while it has focus; the app's own
  chords and the person's overrides still win: Cmd/Ctrl/Alt chords of the app's key table typed in
  the page run the app's command and never reach the page, and a declared key the table also holds
  is shown as a clash in Settings › Keybindings). At most 10 types. The app loads the page the
  manifest names for a type, never one the host names. A tab's title is cut to 80 characters, its
  params are plain JSON up to 4 KiB, at most 64 page tabs per plugin per project. Page tabs are
  saved and come back at the next start while the plugin is installed, on in the project and still
  declares the type. A page tab has no terminal: nothing is ever typed into it. Open, list and serve
  them with `ctx.tabs` (`ccc guide api`).
- `skills`: each entry has `id` and `dir` (a plugin-relative folder holding `SKILL.md`), at most
  10 per plugin. The front matter of `SKILL.md` is exactly two lines, `name: <id>` and
  `description: <one line, at most 1024 chars>`; any other key, a multi-line value, a `name`
  other than the id or CRLF line ends refuse the whole plugin. The description and the name (so
  the skill id) must be plain YAML strings: no leading quote, no `: ` or ` #` inside, and not
  something YAML reads as a boolean, null, number or date (`yes`, `null`, `1.5`, `2024-01-01`). At most 50 files, 1 MiB, 50 folders, 1000 directory entries and 8
  folders deep per plugin, all skill dirs together; no symlinks; no `SKILL.md` (any letter case) in a folder below the skill's own; dot-files and dot-folders are skipped (never copied). The copy is private to you: a file is written mode 0600, or 0700 when its owner may execute it (only that bit is kept: `chmod u+x` a helper script the skill runs). Skills load only into new Claude tabs.

## The host side

`main` is a CommonJS module run in the plugin host (a Node process, one per project window):

```js
exports.activate = (ctx) => {
  ctx.commands.register('say-hello', () => ctx.notify('Hello'))
}
exports.deactivate = () => {}
```

`activate(ctx)` has 10 s; its return value is ignored (share an API with `ctx.services`). `ctx` is scoped to one project window. See the `api` topic for every
member. Types: `ccc guide types` prints the SDK types (`PluginContext`; the file is `src/sdk/types.ts` in the cc-cockpit repo); a starting point to copy, with the
types and a build: https://github.com/BronOS/cc-cockpit-plugin-example.

## CLI commands

`contributes.cli` adds top-level `ccc` commands: `ccc hello world` runs the handler registered
with `ctx.cli.register('hello', handler)` in the caller's project window. A plugin with `cli`
needs `main`.

- `name`: `^[a-z][a-z0-9-]{1,31}$`, at most 10 per plugin. Core command names and `app`,
  `config`, `version` are reserved. A name another installed plugin already has is refused at
  install or link, naming the owner.
- `summary` (one line, shown by `ccc help`) and `usage` (shown by `ccc <name> --help`, starts with
  the name). Both are one line of plain text: a line break becomes a space. `ccc <name> --help`
  (as the first word) is answered by the app from these two and never reaches your handler, so
  for several subcommands (`jev usage|balance|ask`) put the synopsis in `usage`, e.g. `jev
  usage|balance|ask [args]; jev help for details`, and handle `help` and `<sub> --help` in the
  handler, which gets those words verbatim.
- `stdin`: `true` to receive the caller's stdin; without it, stdin is never read.
- `stdinDash`: with `stdin`, read it only when an argument is exactly `-` (`… | ccc mytool import -`).
  Use it when only some subcommands take input: the others then never wait on a script's open, silent
  stdin. Apps before 0.10.1 ignore the key and read stdin for every call.

## Walkthrough: a plugin in five files

A complete plugin with a panel, a `ccc` command and a Claude skill, plain JavaScript, no build
step. Make a new folder, write these five files exactly as shown (the word after the language on
each opening fence is the file path; write the lines between the fences), then run `ccc plugin link <folder>` and tell the person to Allow it in the
app window (see the `dev-loop` topic). Then check it: `ccc greet world` prints `hello world`;
`ccc plugin list` shows acme.greeter ok and enabled; `ccc plugin logs acme.greeter` shows
`activated`; ask the person to open the Greeter panel in the left zone (it is not shown by
itself), where it shows `{"echo":{"ping":1}}`; the skill appears only in a new Claude tab. An automated test builds this very plugin from this
topic, so the blocks stay correct.

```json plugin.json
{
  "id": "acme.greeter",
  "name": "Greeter",
  "version": "1.0.0",
  "api": 1,
  "main": "dist/host.js",
  "contributes": {
    "panels": [{ "id": "main", "title": "Greeter", "entry": "panels/main.html", "defaultZone": "left" }],
    "cli": [{ "name": "greet", "summary": "Greet someone", "usage": "greet [name]" }],
    "skills": [{ "id": "greet", "dir": "skills/greet" }]
  }
}
```

```js dist/host.js
'use strict'
exports.activate = (ctx) => {
  ctx.log.info('activated')
  // The panel page posts a message; the host answers it.
  ctx.panels.onMessage('main', (message) => ctx.panels.post('main', { echo: message }))
  // `ccc greet world` runs this and prints stdout.
  ctx.cli.register('greet', (argv) => ({ stdout: `hello ${argv.join(' ') || 'there'}\n` }))
}
exports.deactivate = () => {}
```

```html panels/main.html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Greeter</title>
    <script src="../__sdk/panel.js"></script>
    <script src="main.js"></script>
  </head>
  <body>
    <h1>Greeter</h1>
    <pre id="out">waiting</pre>
  </body>
</html>
```

```js panels/main.js
'use strict'
ccPanel.onMessage((message) => {
  document.getElementById('out').textContent = JSON.stringify(message)
})
ccPanel.post({ ping: 1 })
```

```markdown skills/greet/SKILL.md
---
name: greet
description: Use when the user asks to greet someone through the Greeter plugin of cc-cockpit.
---

Run `ccc greet <name>`; it prints a greeting.
```

New Claude tabs of a project that enables the plugin load the skill; a running session keeps
what it started with.

## Panels

A panel is an html page the app shows in a zone (left, right, bottom). It runs in a sandboxed
frame under a strict CSP: its own files only, no network, no inline script (put the script in a
separate `.js` file). The page talks only to its own plugin through the panel SDK, a classic
script served at `__sdk/panel.js` (a page loads it by a relative URL, `../__sdk/panel.js` from `panels/x.html`).
Pages use URLs relative to themselves, never root-absolute ones: web access serves them under a path prefix, and
`ccc plugin link` warns about the others. See the `panels` topic.

## Guests

The owner can invite guests into one project from a browser or their own cockpit app: a read-only guest watches,
a write guest pairs. A guest sees a plugin only when the owner shows it to guests (Settings > Plugins, app-wide or
per project; hidden by default, built-in plugins included), so a plugin with private data (mail, an inbox, a
chat) stays out of their reach without any code. A plugin the owner shows needs to know who looks:

- Every page line carries its view's access, set by the app, never by the page: `'owner'`, `'read'` or `'write'`.
  Your host reads it as `from.access` in `ctx.panels.onMessage` and `onAction`, `slot.access` and `tab.access` on
  the instances, and `ctx.views.access(view)` (`ccc guide api`). `ccPanel.view.access` in the page is a hint
  for hiding buttons, never a check.
- `"guests": { "aware": true }` at the top level of `plugin.json` says "my host checks `access`". Without it, a
  read-only guest's page gets a one-way line: it receives what your host posts, and what it sends is dropped,
  so a page that asks for its state first (`hello`) shows nothing to them. A write guest's page talks to your
  host like the owner's (a write guest can run commands in the owner's terminals anyway).
- An aware plugin refuses what changes state for `access === 'read'` (save, rename, delete, send), in the host,
  and keeps owner-only data off a guest's view: `post(id, message)` without `{ view }` goes to every view, guests
  included, so post such data per view (`{ view }`, the views from `ctx.views`) instead.
- Tabs your plugin opens or closes for a guest's click are the owner's tabs: a guest who sees only some tabs
  does not see a new one until the owner shares it, and nothing your plugin does widens what a guest sees.
- A plugin that declares `"access": { "sessions": "all-windows" }` and is not aware is never shown to guests
  (its panel could show another project).
- `"overlays": { "perView": true }` at the top level of `plugin.json` gives your html overlays one live copy per
  view (the owner's desktop and browsers, and every guest shown the plugin), each its own page talking to your
  host (`onConnect`, `post(m, { copy })`, `ccc guide api`). Without it an overlay has one page, held by one
  owner view, and a guest sees only "Open on the owner's screen". An overlay another plugin asked yours to show
  (a mail opened in the Reviewer) reaches a guest only when that plugin is shown to guests too (`addSources`).

## Settings, secrets, sign-in

See the `settings-secrets` topic. In short: JSON Schema forms from the manifest, a `secret`
format for tokens, a `multiline` format for a text area, a `sound` format for a notification sound
picker, `ctx.secrets` for stored credentials and
`ctx.oauth` for a PKCE sign-in.

## Built-in plugins

The app ships `cockpit.browser`, `cockpit.reviewer`, `cockpit.editor`, `cockpit.files`, `cockpit.sessions` (the
Sessions panel and the top bar's `sessions-strip` slot; core draws neither) and `cockpit.usage` (the Usage panel and
the top bar's `usage-meter` slot: API-equivalent spend and tokens from Claude Code's transcripts, and the rate
limits). They are on in every project
until switched off: per project under This Project, or for the whole app with "Off in all projects" on
their row in Settings > Plugins. Off in all projects wins over every project's switch (which cannot turn
it on meanwhile) and gives each project its own choice back when undone; only built-in plugins have it.
A built-in plugin has no priority over yours. To replace one, provide the same thing under your own id:
another `editor` or `reviewer` provider appears in "Plugin used for <service>", another `openFile`
plugin in "Plugin used to open files"; with both on, the project picks (until then a service call
fails as ambiguous and a file click opens the built-in viewer). Turn the built-in one off (in the
project or everywhere) and yours is the only provider, used without a pick. For the Sessions view: a
`sessions-strip` provider appears in that slot's pick, and your own Sessions panel replaces the built-in
one once `cockpit.sessions` is off. The same for `usage-meter` and `cockpit.usage`.

`ccc edit <file>[:line[:col]]` (the Editor's command, `<file>` inside the project) opens the file's tab at that
position and never selects it: a new tab opens with the unseen dot, an open one moves its cursor and gets the dot
again, so it cannot take the screen from a terminal being typed in. A missing or binary file is refused (exit 1). The Editor's skill tells Claude to use it to point at code.

### The reviewer service

**Deprecated for documents:** `annotate` and its companions (`prepare`, `cancel`, `fail`, `update`, `companion`,
`originals`) go in a later app release. Draw your own document in your own overlay instead, with `notes: { key }`,
`ccPanel.notes`, `ccPanel.ask` and `handle.onAsk` (`api` and `panels` topics); `open(path)` stays.

The built-in `reviewer` service (v1): `"uses": { "reviewer": 1 }`, then `ctx.services.use('reviewer')`. Both methods
resolve `{ opened: true }` once the overlay is up and reject with `reviewer: <why>` otherwise. Sending to Claude is the
overlay toolbar's Discuss with Claude (main part: a new session; ▾: a Claude tab of the window): `tabId` is the ▾ menu's preselected tab
when it is a Claude tab of the window, else the active one. A file review has the type `file { path }`, so the
editor's Edit (and any plugin's `file` buttons) show on it.

- `open(path, { tabId? })`: a project file's diff against the last commit, with notes and a comment.
- `annotate({ title, text, url?, key?, tabId? })`: a text of yours (a ticket, a mail) in the same overlay, one
  read-only pane; the person adds notes on selections and a comment and sends them to Claude. `title` 1-200
  characters, `text` at most 400 KiB, `url` http(s) only (an "Open in browser" icon at the end of the HTML's first `h1`, else
  at the document's top right, which opens it with the reviewer's `ctx.openExternal`, so one with `user:pass@` is
  refused there; the overlay's title bar shows `title`, the page repeats it nowhere), `key` (one overlay
  and one kept draft per key; default from the title) 1-200 of letters, digits and `._:@#+=~/-`.
- `annotate({ title, html, assets?, url?, key?, tabId? })`: the same with HTML (at most 2 MiB) in place of `text`
  (exactly one of the two). The page sanitizes it against an allow-list: headings, paragraphs, lists, `pre`/`code`,
  blockquote, tables, links (http(s)/mailto; see below), `strong`/`em`/`s`/`u`/`sub`/`sup`, `span`/`div`,
  `details`/`summary`, `figure`/`figcaption`, `dl`/`dt`/`dd`; attributes `class` (an allow-list: `jira-panel`,
  `jira-panel-info`, `-note`, `-warning`, `-error`, `-success`, `mention`, `card`, `card-header`, `meta`, `new`,
  `old`, `status`, `lozenge` and `lozenge-info`/`-success`/`-warning`/`-error`, `attachment-list`, `fields`,
  `muted`; on a `dl` only `facts`, a grid of label/value pairs for key fields; on a `span` only `person`, a name
  chip, and the tones `lozenge-neutral`/`-danger`; one lozenge tone per element, the first named),
  `colspan`/`rowspan`, `alt`, `title`; everything else (script, style, on* and style attributes, iframes, forms) is
  dropped. Images only as `<img src="asset:<id>">` naming one of `assets: [{ id, name?, mime, dataUrl }]` (png, jpeg,
  gif or webp as a base64 data: URL; each at most 1,000,000 characters, 8 MiB and 30 in all); any other src is
  dropped and its alt text shown.
- `aside` (optional, with `text` or `html`): HTML of at most 100,000 characters for a details column at the right
  (about 240 px, scrolling on its own, under the document when the overlay is narrower than 700 px), shown only when
  given and sanitized with the same allow-list (images name the same `assets`). A `dl.facts` there is a vertical list,
  each label above its value: put the key fields (status, assignee, priority) there and the description in the body.
  Notes go on the body only.
- Links in `html` and `aside` open in the system browser on a click (or Enter, or a middle click; a drag-select
  that ends on one does not): http and https only, and only a link present in the `html` or `aside` you sent (the
  host matches the page's href against your strings, entities decoded), through the reviewer's `ctx.openExternal`
  (3 per 10 s; a refusal shows in the overlay's status line). A `mailto:` link is named there, not opened. Each link
  shows its URL as a tooltip unless it has a `title`.
- `start: 'top' | 'end'` (optional, HTML form, app 0.9.4+): where the document opens. `'end'` suits a conversation whose
  newest messages are last (a chat or mail thread): the page opens at the bottom and stays there while pictures load,
  until the person scrolls. An older reviewer ignores it.
- `companion: { title, html, assets?, url?, facts? }` (optional, with `html` only; app 0.9.3+): a second document shown
  beside yours (the Jira issue a mail is about). Checked like the main one: `title` 1-200 characters, `html` at most
  2 MiB sanitized with the same allow-list, `facts` HTML of at most 100,000 characters, `url` http(s). Its `assets`
  share the main document's budget and id namespace (30 and 8 MiB for both together, ids unique across both; an
  `asset:<id>` in either names the same image). The page then shows two columns, yours left and the companion right,
  each scrolling on its own, with a divider the person drags (remembered for the next companion). Above them, one
  header row that stays put while they scroll, its two cells the same height (the taller one's, at most 40% of the
  overlay): each a bar with the column's label and an `Open in <urlLabel> ↗` button (`Open in browser ↗` without a
  `urlLabel`; only with a `url`), then its details block (`aside` in yours, `facts` in the companion's, `dl.facts`
  as a grid). The details column at the right and the icon after the `h1` are not shown then. Under 700 px the
  columns stack, each header above its own document. The companion's links open like yours; notes go on either.
- `label`, `urlLabel`, `companion.label`, `companion.urlLabel` (optional plain text, one line; label 1-60, urlLabel
  1-30 characters): the header bars beside a companion, e.g. `label: 'Mail', urlLabel: 'Gmail'` and
  `companion: { label: 'Jira · PROJ-123', urlLabel: 'Jira', ... }`. A label defaults to the title, cut. Without a
  companion they are checked but not shown.
- `type: { name, data }` (optional, either form; feature `'type'`): the overlay's type, checked as `overlay.start`
  checks it and passed through, so your buttons for it (`ctx.overlay.buttons`) show on the review: a source passes its
  own `inbox-item { source, id }`. An older reviewer ignores it.
- `prepare({ key, title, type?, tabId? })` (feature `'prepare'`): opens the overlay of an annotate still to come at once, with a
  loader, so a click on a mail or an issue shows something while you fetch it. It resolves once the loader is up and
  rejects when the app refuses the overlay (3 open, 10 a minute), so count the open as shown only then. The `annotate` with the same `key`
  then fills that overlay (its title, `type` and `tabId` stay the ones `prepare` gave: set them there) instead of
  starting another. Call
  `cancel({ key })` when no annotate follows (the fetch failed, you show your own page): it closes a loader never
  filled and resolves `{ closed: false }` otherwise, so call it in a `finally`. A loader the person closes makes the
  next annotate of that key resolve `{ opened: false }` with nothing shown; one left unfilled closes after 60 s. An
  older reviewer rejects `prepare` with "has no method": just annotate when ready. The pattern:
  `const p = await reviewer.prepare({ key, title }).then(() => true, () => false)`, fetch, annotate, and
  `finally { if (p) await reviewer.cancel({ key }).catch(() => {}) }`.
- `fail({ key, message, retry? })` (feature `'fail'`, app 0.13.2): when the fetch after a `prepare` fails, show it
  instead of closing the loader: your loader of `key` becomes an error page with `message` (plain text, one line, 300
  characters), Close, and with `retry: true` a **Try again** button, told as the event `action` `{ key, id: 'retry',
  caller }` (check `caller`). The key is released: answer Try again with your normal open (`prepare`, which takes the
  error page back to the loader, then fetch and `annotate` or `fail`). It resolves `{ failed: false }` for a key with no
  loader of yours (filled, never prepared, another plugin's): `cancel` then. The pattern: in the `catch` of the fetch,
  `if (!(await reviewer.fail({ key, message, retry: true }).catch(() => ({}))).failed) await reviewer.cancel({ key })`.
- `kind: 'mail'` (optional, HTML form; feature `'mail'`, app 0.13.0): the main document in the mail reading layout, a
  760 px column of 15 px text, calm links, no other document restyled. It styles the `mail-*` classes (any element, kept
  by the allow-list, styled only in this layout): `mail-msg` per message; `mail-head` with `mail-avatar` (initials),
  `mail-who` (`mail-from` with `mail-name` and `mail-addr`, then `mail-to`) and `mail-when` (with `mail-chip`, e.g.
  Unread); `mail-related` (a related item's card: `mail-badge`, `mail-related-main` with `mail-related-title` and
  `mail-related-meta`, `mail-arrow` and `mail-status-to` for a status change, and an `a.mail-related-open` button);
  `mail-images-bar` (`mail-images-text`); `a.mail-cta` (a link drawn as a button); `details.mail-footer`; `mail-note`;
  and on an image `mail-remote` (an `asset:` the init did not send shows as a dashed chip with its alt text) and
  `mail-minor` (a logo or avatar: hidden until its asset comes).
- Buttons in your document (feature `'actions'`, app 0.13.0): `<span data-action="<id>">Label</span>` (id
  `^[a-z][a-z0-9-]{0,39}$`, in your `html`, `aside` or companion) is drawn as a button labelled with its text. A click
  disables it and emits the service event `action` `{ key, id, caller }` to every consumer of `reviewer`
  (`reviewer.on('action', fn)`): act only when `caller` is your plugin id and the key is yours. An id your strings do
  not have is dropped. `data-part="<name>"` (same shape, on a `div`, `p` or `span`) names a region `update` may hide.
- `update({ key, assets?, hide?, status? })` (feature `'update'`, app 0.13.0): changes your open HTML annotation of that
  key without rendering it again (the notes keep their places): `assets` are added (checked as annotate's, in the same
  30 / 8 MiB budget and id namespace; an image the document names by such an id shows once it comes), `hide` lists
  `data-part` names to hide (at most 20), `status` sets the status line (one line, 200 characters). It re-enables the
  document's buttons, so answer every `action` with one, even only a status. It rejects when no annotation of yours
  with that key is open (closed, or another plugin's).
- `originals: [{ id, html }]` and `view` (optional, HTML form; feature `'original'`, app 0.13.0): your document's parts
  as their sender made them (a designed mail: its layout tables, `<style>` and `style`), each shown in a frame at your
  empty `<div data-original="<id>"></div>`, in place of your `<div data-reader="<id>">` (its allow-list rendering).
  The frame is `<iframe sandbox="allow-popups">` (no script, an opaque origin, no forms or navigation) with the CSP
  `default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'`
  on top of the page's own: nothing in it runs or loads from the network, whatever your sanitizer missed, but clean it
  anyway (drop script, url() and the rest; the reviewer keeps your markup's styling, not its behaviour). Pictures are
  `<img data-asset="<id>">` (or `src="asset:<id>"`) of your assets, a dashed box of their size until the asset comes,
  `data-minor` hiding a logo until then; a `data:` image (png, jpeg, gif, webp) stays. Links keep their look and open
  in the system browser on a click (the app checks them as `ctx.openExternal` does: http(s) only, a few per 10 s), and
  the page's **Links** list opens them too, as your links are opened. A note needs the Reader view
  (a selection in the frame is out of the page's reach). Ids `^[a-z][a-z0-9-]{0,39}$`, unique, at most 50, 2 MiB of
  UTF-8 in all (apart from `html`). `view`: `'original'` (default) or `'reader'`, the view it opens in. The page
  shows an **Original | Reader** switch above the document, and each switch is the service event `view` `{ key,
  view, caller }` (`reviewer.on('view', fn)`; check `caller`), so you can remember the person's choice. An original
  over the page's limits shows its Reader rendering instead. Each frame is as tall as the visible area and scrolls
  on its own (nothing can measure a frame without script).
- The notes of a file in place (feature `'notes'`, still v1: an older reviewer rejects with `has no method "notes"`,
  read it as none), for a plugin that shows a file itself (the editor's gutter): `notes(path)` resolves the line notes
  of that file's review, `[{ id, from, to, text, quote }]` in line order (1-based, inclusive; the working-tree side
  only, never the old side's, a PDF page's or a note with no text), from the open review's own draft while it is
  open, else the stored one. `addNote(path, { from, to?, text, quote? })` adds one to the same stored draft the overlay
  opens with and Discuss sends (`text` 1-4,000 characters, `quote` cut at 500, lines 1 to 10,000,000) and resolves `{ id }`;
  it is refused while that file's review is open (the person adds the note there), when the draft already has 200 notes
  or is too large, for a path outside the project folder (also through a symlink) and for any other bad input.
  `removeNotes(path, [{ id, text }])` (feature `'removeNotes'`) deletes the notes you handed to Claude yourself, as a
  delivered Discuss deletes a review's: only a note whose id and text still match what `notes(path)` gave you goes (one
  edited since stays), the comment for the whole file never; it resolves `{ removed }` and is refused while that file's
  review is open. The
  service event `notesChange` `{ path }` (`reviewer.on('notesChange', fn)`) says a file's notes may have changed:
  call `notes(path)` again.
- `features()` (app 0.9.3+): resolves the optional annotate features this reviewer has, `['companion', 'prepare', 'type',
  'mail', 'actions', 'update', 'original', 'fail', 'notes', 'removeNotes']`. An older
  reviewer ignores an option it does not know (a companion would just not be shown) and has no `features`: the call
  rejects with `service "reviewer" (plugin cockpit.reviewer) has no method "features"`, which means none. Ask before
  relying on one: `const f = await reviewer.features().catch(() => [])`, then `f.includes('companion')`, else fall
  back (e.g. append the second document to `html`).

Claude gets `About <title> (<url>)`, then the comment and the numbered notes: `Lines 2-4:` with the quote for a text,
`On «quote»: note` for HTML. With a companion the head adds `, with <title> (<url>) beside it` and a note on it reads
`In <title>, on «quote»: note`. With no comment and no notes Discuss still sends: the head, a request to discuss it,
then the text itself (your `aside` and `html` as plain text, the companion after; cut to 15,000 characters, the
reviewer's share of Discuss's 20,000), since Claude cannot read your mail or ticket otherwise; a file review asks
Claude to read the file and its diff. Discuss puts its `About: <title>` and type lines before that, and selects the tab it went to. The reviewer README has the details and a Jira example.

## Build and ship

Plugins ship built JavaScript. Plain JS needs no build step. For TypeScript, bundle with esbuild
(CommonJS, node22) into `dist/host.js` and commit the dist; import only types from the SDK so
nothing of the app ends up in the bundle. See the `dev-loop` topic for linking and logs.

## Reference plugin

`plugins/hello` in the cc-cockpit repo uses every contribution point; copy it as a starting
point.

## Before you publish

Read your pages against `ccc guide style`: the app's components (`.cc-btn`, `.cc-row`, `.cc-card`, `.cc-empty`, ...)
instead of home-made buttons and lists, one primary button per pane, empty, loading and error states drawn,
a `title` on every icon-only control.

## Publishing in the Marketplace

Commit the built `main` file, tag the commit, then open a PR on the index repo adding `plugins/<id>.json`
(id, name, description, author, https `repo`, `version`, `tag`, the full 40-character `commit`, `api`, `owners` as
numeric GitHub user ids). CI checks the entry against your repo at the tag; "listed" means well formed and matching,
not reviewed. Users install the pinned commit and the app refuses a tag that has moved, so never move a published
tag: tag a new version and send a PR that changes `version`, `tag` and `commit`. A listed owner's version bump merges
by itself when checks pass. A plugin whose id and commit are in `revoked.json` is disabled in apps where that index is the default one or the one the
plugin was installed from; any other index only produces a warning.

Put `preview.png` at the root of the tagged commit: the card's picture on the Plugins page, shown at
96×60: make it a logo (your icon large on a plain colour or gradient, no text), not a screenshot. A still PNG (no `acTL`),
at most 512 KiB, from 640×400 to 1600×1000 (1280×800 recommended), a regular file, not a symlink. The index CI checks
it: a broken one fails, a missing one is a warning until the date in the index's `preview-policy.json` (`requiredFrom`),
after which a new or changed listing without one is refused. An entry may set `category` (`integrations` for an outside
service or account, `productivity`, `ai`, `developer`, `appearance`, or `other`, the default); the Plugins page
filters by it.
See `marketplace/README.md` in the cc-cockpit repo ("Preview and category" for the rules above).
