# The plugin host API (version 1)

`activate(ctx)` receives `ctx`, scoped to ONE project window. Nothing in it takes a project id;
ids it does take (a tab, a panel) are looked up inside that project only.

## The host process

All plugins enabled in a project window share one Node process (a utility process of the app),
with full Node access.

- Node: the one built into the app's Electron (Node 24 in this build; `process.versions.node`
  says). The standard globals are there: `fetch`, `Headers`, `Request`, `URL`, `AbortController`,
  `structuredClone`, `TextDecoder`, `WebSocket`, `crypto`, `Blob`, `FormData`. Network access is
  plain Node: the app adds no proxy, allow-list or limit (the panel CSP does not apply here).
- `main` is loaded with Node's own `require`, relative to its folder, so `require('./lib/x')`, a
  `.json` file and a `node_modules` folder in or above the plugin folder all work. One bundled file
  is not required. A git install runs no `npm install`: commit what you `require`. On a dev reload
  every module under the plugin folder is read again; a dependency outside the folder keeps its
  cached copy until the host restarts.
- The host restarts, and with it every plugin of the project (each gets `deactivate()`, then a
  fresh process and `activate()`; in-memory state is gone), when: a plugin is enabled or disabled
  in the project; a plugin the project runs or has enabled is linked, unlinked, installed,
  updated or uninstalled (so `ccc plugin link` of a second plugin re-activates the first); the
  host crashed (with backoff). It does not restart for a settings save, and a dev edit of a
  linked plugin reloads only that plugin. Keep state worth keeping in `ctx.storage`, not in
  memory.

## Identity and settings

- `ctx.api`: the API major (1). `ctx.pluginId`: your manifest id.
- `ctx.serverMode`: `true` when the app runs as a server (`--server`): its windows are never shown and every view is a
  browser, so a sound you play or a window you open lands on the server, not on the person's device. Fixed for the host's
  life. Absent on an older app (treat it as `false`).
- `ctx.projectDir`: the project folder, absolute and its real path (symlinks resolved, read when
  the host started your plugin), the default cwd of `ctx.exec`. No need for `pwd -P`.
- `ctx.settings`: a frozen snapshot `{ project, app }` of the validated values with schema
  defaults applied (`project`: this project's override of each field, else its global value). A save replaces the whole snapshot: read `ctx.settings` again instead of
  keeping `ctx.settings.app` in a variable. A secret field is in it as plaintext when set and
  absent when not (`settings-secrets` topic).
- `ctx.onSettingsChange(listener)`: after a save of this plugin's app or project settings
  (Settings or `ccc plugin config`) that changed this project's values `listener(settings)` is called with the new whole
  `{ project, app }`, both scopes whichever one changed; `ctx.settings` already holds it. It is
  not called at start (read `ctx.settings` in `activate`). Returns a disposer; a listener that
  throws is logged and the others still run.

## Data

- `ctx.storage.get(key)`, `set(key, value)`, `delete(key)`, `keys()`: per plugin per project
  key-value store, JSON values. Limits: a key is a non-empty string of at most 200 characters (any
  characters; keys are never paths); a value at most 1 MiB as JSON text; keys plus values at most
  16 MiB in total per plugin and project. No separate key count: the total caps it. Every call is
  async: a write past a limit rejects (`RangeError`, the limit in its message) and stores nothing.
- `ctx.dataDir`: `<data>/plugin-data/<projectId>/<pluginId>/`, created on first read.
- `ctx.appStorage.get(key)`, `set(key, value)`, `delete(key)`, `keys()`, `increment(key, by = 1)`:
  the same store, but app-wide: every project window sees the same keys. `increment` adds `by`
  (a finite number; absent key counts as 0) and resolves the new value; it rejects when the
  stored value is not a number. Values at most 1 MiB less 8 KiB as JSON, and the key list (as
  `keys()` returns it, as JSON) at most 1 MiB less 8 KiB, since each answer is one message; other
  limits as `ctx.storage` (16 MiB in total per plugin, across all projects).
- `ctx.appDataDir`: `<data>/plugin-data/_app/<pluginId>/`, the same in every project, created on
  first read. Use these two paths; don't derive others from the layout. Leave `storage.json` in
  either folder alone: it is the store's own file.
- Which store: per-project state (a project's board, its last sync) goes in `ctx.storage`;
  state that must add up across windows (a monthly usage cap, a cache all projects share) goes
  in `ctx.appStorage`. Each window runs its own host, so two windows can act at the same time.
  `ctx.storage` has one writer (the project's host). `ctx.appStorage` lives in main, which
  applies calls one at a time: each call is atomic, and `increment` is the safe counter across
  windows. A `get` followed by a `set` is not atomic (another window can write in between);
  there are no locks. Files you write in `ctx.appDataDir` yourself have no such guarantee.
- Both stores and both folders are kept when the plugin is uninstalled (only `ctx.secrets` is
  deleted), and a reinstall finds them again. Forgetting a project keeps its `ctx.storage` too.
- `ctx.secrets.get(key)`, `set(key, value)`, `delete(key)`, `keys()`: encrypted with the OS
  keychain, app-wide per plugin. Keys `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`, values at most 64
  KiB, at most 100 keys. The `setting:` prefix is reserved.
- `ctx.oauth.authorize(spec)` and `ctx.oauth.refresh(spec, refreshToken)`: authorization code +
  PKCE through the system browser and a loopback redirect. `spec` is `{ authUrl, tokenUrl,
  clientId, clientSecret?, scopes }`; both URLs must be https. Called for a browser view of the
  desktop app (web access), `authorize` rejects ("sign in on the desktop"). In server mode it works
  from anywhere, the same call: the provider's page is a link notice in the window's browsers (the
  one that asked, else all of them), the redirect to the server's 127.0.0.1 fails there, and the
  person pastes the address the tab ended on into the notice's box; the cockpit checks it as the
  loopback would and finishes the sign-in, making no request to it. A pasted address that is not
  this sign-in's answer is refused; the fifth refused one ends the sign-in (it rejects, as on a
  timeout, and the notice says the sign-in is over). The plugin code is the same in both modes.

## Work

- `ctx.schedule(seconds, fn)`: run every 1 to 86400 s; no overlap; a run over 60 s is abandoned;
  returns a disposer.
- `ctx.exec(argv, { stdin, cwd, timeoutMs })`: run a program, argv only, never a shell; argv[0]
  is looked up on the login-shell PATH. Resolves `{ code, stdout, stderr }` (a non-zero code
  resolves; output over 10 MiB rejects). The child reaches the person's session bus, so a CLI that
  keeps its sign-in in the system keyring (`gh`, `glab`) works as in a terminal.
- `ctx.processes.spawn(argv, { cwd })`: a long-running child with byte stdio (a language server,
  a tool you talk to over stdin/stdout). argv only, never a shell; the same PATH, env and cwd rule
  as `ctx.exec`. Returns `{ pid, write(bytes), end(), onData(bytes => ...), onStderr(bytes => ...),
  onExit(({ code, signal }) => ...), kill() }` at once; `spawn` throws when argv[0] cannot be run
  or the cwd is no directory. `write` takes a Uint8Array (a Buffer is one), not text; `end()`
  closes stdin; write each message in one call (no backpressure signal, so a header and a body in two calls can be cut). After your plugin stops, no listener is called. Add listeners right after `spawn`: output with no listener is dropped (it is always
  read, so the child never blocks). `onExit` comes once, after the last output. At most 16 running
  per plugin; every one is killed with its process group when your plugin stops or reloads and
  when the host stops, so do not leave cleanup to `deactivate`. This is not a boundary: host code
  can start processes anyway; it gives you the env fixes and the cleanup. Older apps have no
  `ctx.processes`: check `typeof ctx.processes === 'object'`.

## UI

- `ctx.panels.post(panelId, message)` and `ctx.panels.onMessage(panelId, listener)`: JSON
  messages (at most 1 MiB) to and from your own html panels. `panelId` must be declared; a
  `webview` panel throws (it has no page of yours). `onMessage` returns a disposer; its listeners
  stay across panel reloads, so register once in `activate`. `post` returns nothing and is
  fire-and-forget: when the panel has no page connected (never opened, closed, or reloading) the
  message is dropped silently, not queued, and nothing throws; it throws only for a message that
  is not JSON or over 1 MiB. So do not push state at the panel from `activate`: have the page
  send a first message when it loads (`ccPanel.post({ hello: 1 })`) and answer that.
- `ctx.panels.post(panelId, message, { view })` and the listener's second argument `{ view }`: with web access
  a project is shown in several views at once (the desktop window and browsers), and each has its own page of the
  panel. `post` without options goes to the page in every view (right for state); `{ view }`, the `view` the
  listener was given (`'desktop'` or `web:<n>`), answers only the page that asked (search results, a refusal).
  A view that has no page of the panel any more drops the message; a `view` that is not one throws. A
  listener keeps its origin view for the calls it makes (`ctx.sessions.focus` acts in that view) only until it
  returns or its returned promise settles (10 s cap): work started fire-and-forget (timers, unreturned promises)
  gets no view, so `return` or `await` your promise. The same holds for the other clicks a browser makes: a
  command run from its palette, a panel header action (`onAction`), an overlay toolbar button (`onButton`, a
  type button's `run`) and a `ctx.files.onOpen` for a file opened there. The 10 s cap counts from the click,
  waits included: a command that first awaits an answer (`await ctx.overlay.open(spec)`) the person gives
  after 10 s has lost its view by then, and what it opens or focuses afterwards shows on the desktop. Make the
  view-bound call before the wait, or keep the `view` and pass it where the API takes one (`post`).
- `ctx.panels.show(panelId)`: bring one of your own panels into sight (either kind): a hidden
  panel comes back, a closed one opens and its zone expands (a side zone the window auto-hid for a
  narrow terminal shows again too). Use it when a command should make
  the panel visible (`ccc browser open`). Throws for an undeclared id; a refusal is logged.
- `ctx.panels.header(panelId, { meta?, actions? } | null)`: the title bar of one of your own
  panels (either kind): `meta` is muted text after the title (at most 120 characters), `actions`
  up to 3 icon buttons `{ id, icon, title, busy?, disabled? }` before the "…" menu, `icon` a core
  name (`refresh`, `add`, `search`, `filter`, `settings`, `open-external`, `check`, `sort`) or an
  `.svg` path in your folder. Each call replaces the header, `null` clears it; over a limit it
  throws a TypeError. Cleared when the plugin stops or reloads (`ccc guide panels`).
- `ctx.panels.onAction(panelId, (actionId, from) => …)`: a click on one of that panel's header actions
  (never a busy or disabled one), with `from: { view, access }` as for `onMessage`; returns a disposer.
- `ctx.panels.slots(panelId, placements | null)`: place slots (pages another plugin draws) above or
  below one of your own panels: `[{ type, position: 'top' | 'bottom', height, params? }]`, at most
  4; `type` must be in that panel's manifest `slots` (and not an app slot such as
  `sessions-strip` or `usage-meter`), `height` 24-600 px, `params` plain JSON of at most 4 KiB that only the
  provider sees. Each call replaces the set, `null` removes it; a bad placement throws a TypeError
  or Error, a refusal from the app is logged. Cleared when the plugin stops or reloads. Who draws a
  type is the project's pick (`@slot:<type>`); with several providers and no pick, none is drawn.
- `ctx.views.access(view)` (`'owner' | 'read' | 'write'`, undefined once gone) and `ctx.views.onChange(listener)`: the
  views your pages are open in and who is behind each (the owner or a guest); `onMessage` and `onAction` listeners get
  `from: { view, access }` (an older app has no `ctx.views`: check `typeof ctx.views === 'object'`). A view is known
  once one of your pages (a panel, slot, page tab or a per-view overlay's copy) connected there and gone when the last one closed;
  `onChange(({ view, access }) => …)` hears both (`access` undefined when it went) and returns a disposer; a new
  listener first hears every view already open, before `onChange` returns. The
  access is main's word for that view, fixed for its life (a guest switched between read-only and write comes back
  as a new view). An `onAction` click from a browser view none of your pages is open in reads as `'read'` (fail
  safe: the host cannot tell whose it is). See "Guests" in `ccc guide plugins` for what a plugin owes guests.
- `ctx.slots` (the provider side; an older app has none, so check `typeof ctx.slots === 'object'`):
  `onOpen(type, (slot) => …)` hears a frame of a type from your manifest `contributes.slots`
  opening (it throws for another type) and returns a disposer. `slot` is `{ id, type, host, access,
  params, post(message), onMessage(fn), onClose(fn) }`: `post` and `onMessage` talk to the slot's
  page with the panel message rules (JSON, 1 MiB; `ccPanel.post` / `ccPanel.onMessage` on the
  page), `onClose` fires when the frame ends (host panel hidden or reloaded, placement removed,
  provider changed). `available(type)` resolves whether a placement of `type` would draw now.
  Known slot types: `agenda` (today's events, a compact strip a panel places above or below itself) and
  `sessions-strip` (an app slot: the Claude sessions of other windows in one line, drawn in the top bar,
  which a panel may not place; core draws no strip of its own, the bundled `cockpit.sessions` provides it;
  its page reports its width with `ccPanel.slot.setWidth`, `ccc guide panels`) and `usage-meter` (an app
  slot too: the plan's usage from `ctx.sessions.rateLimits`, drawn at the top bar's end before the gear,
  the bar's height, the width its page reports, at most about 320 px; the bundled `cockpit.usage`
  provides it). A type is a name
  `^[a-z][a-z0-9-]{0,63}$`; any plugin defines one by using it. The user picks the provider per type under
  Settings > This Project > Services ("None" turns it off).
- `ctx.tabs` (page tabs: tabs in the main tab bar whose content is your page, the types of your manifest
  `contributes.tabs`, `ccc guide plugins`; every call throws for another type; an older app has none, so check
  `typeof ctx.tabs === 'object'`): `openPage(type, params, { title, icon?, focus? })` opens one in this
  project's window and resolves its id (`params` plain JSON of at most 4 KiB, `title` cut to 80 characters,
  `icon` a glyph name such as `file`; `focus: true` selects it, else it opens with an unseen dot; at most 20
  opens per 10 s and 64 page tabs per plugin per project, rejected past either). `list(type)` resolves your
  open tabs of that type here, `[{ id, type, params, title, icon? }]`, in tab order. `focus(id)` selects one of
  your own page tabs of this project (a file that already has a tab; it shares `openPage`'s budget). `markUnseen(id)`
  gives one of them the unseen dot again without selecting it and resolves `{ marked }` (`false` when the window
  shows that tab now or it has the dot already; `openPage`'s budget; newer, so check it is a function). `close(id)`
  closes one the person's way and resolves `{ closed }`: a tab with unsaved changes in a view asks there first,
  so `closed: false` when they keep it (shares `ctx.sessions.close`'s 10 a minute). `onOpen(type, (tab) => …)`
  hears a tab's frame connect in a view and returns a disposer; `tab` is `{ id, type, params, view, access, post(message),
  onMessage(fn), onClose(fn), setTitle(title, icon?), onDiscuss(fn) }`. A tab shown in the desktop window and in
  a browser has one instance per view (`view` is the browser's opaque id, `undefined` on the desktop); a host
  restart, a browser reconnecting or a slow browser catching up gives the same page a new instance (the old one's
  `onClose` runs first) and never reloads it, so keep per-file state by `tab.id` and let the page re-send what it
  holds (`ccPanel.onConnect`). `access` (`'owner' | 'read' | 'write'`) is who is behind that view, as for a slot's
  `access` and `onMessage`'s `from.access` (`ccc guide plugins`, "Guests"). `post` / `onMessage` follow the panel message rules (JSON, 1 MiB).
  `setTitle(title, icon?)` renames the tab (60 per 10 s). `onDiscuss(() => ({ text }) | null)` answers Ask
  Claude: when the page calls `ccPanel.tab.discuss()` the app draws its question box over the tab, asks THIS
  view's handlers for the context (5 s; the first `{ text }` wins, null passes on, a throw sends nothing) and
  sends `About: <title>`, your text and the person's question to the Claude tab they pick, as their own text
  through the send gate (so it reaches a tab they typed in, where `ctx.sessions.send` is refused). A page tab can
  be a split pane (and a `beside` anchor); alone it fills the whole tab area.
- `ctx.settingsPage` (an older app has none, so check `typeof ctx.settingsPage === 'object'`):
  `onOpen((page) => …)` is the backend of your html settings page (manifest
  `contributes.settings.page`, `ccc guide settings-secrets`); it throws when the manifest declares
  none and returns a disposer. `page` is `{ scope, post(message), onMessage(fn), onClose(fn) }`:
  `scope` is `'app'` (the Plugins page) or `'project'` (This Project), `post` / `onMessage` follow
  the panel message rules, `onClose` fires when the page goes. One page of a plugin is open at a time.
- `ctx.webview`: drives the native web view of one of your `"kind": "webview"` panels (`ccc guide
  webview`). `navigate(panelId, target)` shows an http(s) URL or an absolute file path (a local
  file is served read-only with the files next to it); `back(panelId)`, `forward(panelId)`,
  `reload(panelId)`; `current(panelId)` resolves `{ url, title }`; `onNavigate(panelId, fn)`
  hears every page the view commits and returns a disposer. Any other panel id throws; at most
  60 navigations a minute. In server mode (the app on a server, used only from browsers) a webview
  panel works too: the page runs in an off-screen view on the server and is streamed to the
  browsers that show the panel, with the same `navigate`, `current` and `onNavigate`. A `navigate`
  for a panel no browser shows yet resolves and loads when one first shows it, and one past 4 views
  per project or 12 per app rejects with the reason: catch it, at activation too. Page dialogs are
  silenced, and uploads, downloads and sound do not work there (`ccc guide webview`).
- `ctx.badge(panelId, value)`: a count, `'dot'` or `null` on a panel icon.
- `ctx.overlay.open(spec)`: a `terminal`, `url` or `html` overlay above the window; resolves with
  the result. In server mode a `url` overlay rejects with "not available in server mode" (its page
  would be a native view on the server); use `ctx.openExternal` there. The plugin's overlays close when it stops: its host stops, or the plugin is reloaded
  (a linked folder changed), disabled, updated or uninstalled; `result` resolves as
  `{ kind: 'dismissed' }` in the old copy and the new copy starts with none. At most 3 open and 10 per minute. Every kind takes `size?: 'default' | 'large' | 'full'`:
  a centered dialog at 75 % of the window, about 90 %, or the whole window below the top bar with a
  small margin; the title bar and close button stay, a terminal program is resized to fit. Any other
  value is refused.
- `ctx.overlay.start(spec)`: the same overlay as a handle `{ result, post, onMessage, close, focus }`
  (`open(spec)` is `start(spec).result`), so an `html` page and the plugin talk while it is open.
  `post(message)` sends JSON to the page (`ccPanel.onMessage`), queued until the page has loaded;
  `onMessage(fn)` hears what the page posts without a `result` key and returns a disposer;
  `close()` dismisses it; `focus()` brings it to the front of the window's overlay stack (the others
  stay open under it), e.g. on a second click for the file it already shows. `post`/`onMessage` throw for a terminal or url overlay. A message is at
  most 1,040,384 chars of JSON (1 MiB less 8 KiB for the transport); a larger one throws. Once the
  overlay ended, `post`, `close` and `focus` do nothing and the listeners are dropped. Esc, the close button
  and Cmd+Shift+W resolve `result` as `{ kind: 'dismissed' }` without asking the page, so a page
  that keeps a draft should post it as it goes (each change, or debounced), not only on submit.
  The handle's `onButton(id, fn)` hears a click on one of the spec's `buttons` (any kind of
  overlay; the button shows busy until `fn` settles, at most 30 s), and `setButtons(list)` replaces
  them (same rules: at most 4, ids 1-40 of `A-Z a-z 0-9 . _ -`, labels 1-40 characters). A button may name its place,
  `slot: 'start' | 'icon'` (opener and type buttons alike): `start` sits right after the title, labelled; `icon` at the
  right end, icon only, its label the tooltip and accessible name (needs `icon`; one that fails to draw shows its label);
  no slot, labelled after Discuss. Any other value, or `icon` without an icon, throws. An older app ignores `slot` and
  shows the label in its own order, so send it always; a new core icon name would throw there instead, so an icon that is
  not `refresh`, `add`, `search`, `filter`, `settings`, `open-external`, `check` or `sort` is your own `.svg`.
  `pressed: boolean` makes a button a toggle (`aria-pressed`): `true` draws it pressed (the accent's text on its soft fill,
  e.g. Ask while your page's drawer is open), `false` plain; send the new state with `setButtons` (a type provider: in its
  next answer). Two adjoining `start` toggles draw as one segmented control, the pressed half marked: a switch such as
  "◆ Issue KEY | ✉ The mail", one half the opener's last `start` button and the other the opener's next or a type
  button's first. The state is one per overlay, shared by every view that shows it (desktop, browsers, guests): a toggle
  for something per view, such as your page's drawer, shows what the last view to change it did. A non-boolean throws;
  an older app ignores `pressed`.
  The toolbar's Discuss with Claude shows on an overlay with a `type` or an `onDiscuss` handler
  (`discuss: false` in the spec hides it; `discuss: { tabId }` preselects that Claude tab). It is the
  header's accent button, "→ Discuss with Claude ▾" ("→ Discuss ▾" in a narrow header), a split button: the main part discusses in a new Claude session at once (no picker), or, with `discuss: { tabId, main: 'tab' }` (an overlay about that tab's own work), sends to that tab as picking it in the list would and opens the list instead when the tab is gone or not ready (`main` other than `'tab'` or `'new'`, or `'tab'` without `tabId`, throws; an older app ignores it and starts a new session); the ▾ part lists
  the window's existing Claude tabs (the preselected one first, then waiting, then busy ones, queued
  until free; disabled with none); there is no note field, so a page that wants the person's words first keeps its own and returns them from `onDiscuss`; `onDiscuss(fn)` answers
  `{ text }` (the context, within 5 s) or `null` for none, and a throw shows its error and sends
  nothing. `setDiscussPrimary(on)` is still accepted and changes nothing: Discuss is always the accent button. The app sends `About: <about, else the title>`, the type, your text (20,000 characters at
  most, your text cut first; the person may add a closing prompt in Settings, which comes after your text and is never cut), closes the overlay with `{ kind: 'discussed', tabId, queued }` and
  shows the tab.
- Who acted, on every overlay: `onMessage((message, from) => …)`, `onButton(id, (from) => …)`,
  `onDiscuss((from) => …)` and a type button's `run(info, from)` get `from: { view, access, person? }` (the view
  is `'desktop'` or `web:<n>`, `person` a guest's invite name), set by the app from the connection, never by the
  page; the listener also runs in that view. Answer by it: `ctx.openExternal(url, { view: from.view })`. An
  older app never sends `from`: read it as `from?.view`.
- Per-view copies (manifest `"overlays": { "perView": true }`, `plugins` topic): every view that shows an html
  overlay loads its own copy of the page. `onConnect((from) => …)` hears a copy come up (`from.copy`, an opaque
  id; a reload is a new copy), `onDisconnect((from) => …)` it go; send each copy its starting state from
  `onConnect` with `post(m, { copy: from.copy })`, and later changes to all with `post(m)` (a copy hears
  broadcasts only after your first post to it). `onMessage`'s `from.copy` names the copy that posted.
  `hide({ copy })` hides one copy in its view (a read guest's close; it holds for that guest), while `close()`
  ends the overlay for everyone. A connected copy's view is in `ctx.views`. On an overlay without `perView`,
  `post(m, { copy })` (a defined copy) and `hide` throw; `copy: undefined` is a plain `post`. An `onConnect`
  added later first hears every copy already connected (as `ctx.views.onChange` replays), so registering after
  an await misses none. An older app has none of `onConnect`, `onDisconnect`, `hide` and `addSources`: check
  `typeof handle.onConnect === 'function'`.
- `handle.addSources(pluginIds)`: this overlay now also shows content another plugin asked for, so a guest
  sees it only when those plugins are shown to guests too. Inside a service call the app does this itself for
  `start`, `post` and `setButtons` (the caller chain, `ctx.services.callers()`); for content you show later,
  keep `ctx.services.callers()` from the live call, or a file open's `requestedBy` list (`ctx.files.onOpen`),
  and call `addSources` with it before you post that content.
  A plugin that shows other plugins' content in a window (a viewer service) must do this: a guest of a plugin
  shown to guests would otherwise see what a hidden plugin asked it to show. Data you fetch from another plugin and
  show as your own is not followed. Declare `"overlays": { "perView": true }` in `plugin.json` first (`plugins` topic).
  An older app has no `ctx.services.callers` and sends no `requestedBy`: check `typeof ctx.services.callers ===
  'function'`; and it ignores `{ view }` on `ctx.openExternal`, so a `perView` plugin needs the app version that
  has `perView` anyway.
- Notes (`notes: { key }` in an `html` spec with a `file`): the overlay keeps notes in the app under `key` (1-200
  characters of `A-Z a-z 0-9 . _ : @ # + = ~ / -`, say `jira:PROJ-123`), per project and plugin, shared by every
  view's copy and kept over Esc and restarts. Needs `"overlays": { "perView": true }` (`start` throws otherwise).
  The page gets `ccPanel.notes` and `ccPanel.ask` (`panels` topic), and Discuss with Claude sends the notes as
  their own part, fenced as data, each saying who wrote it. Writes: the owner and write guests; a read guest sees
  them. Caps: 200 notes, 4,000 characters each and for the note for Claude, 400,000 characters of JSON per key,
  1,000 keys; a write past one is refused, never cut. An older app ignores `notes`: check for `ccPanel.notes`.
- `ctx.notes(key)`: your host's view of the same notes, in this project: `{ list(), add({ quote, anchor?, text }),
  change(id, { text }), remove(id), setGlobal(text), onChange(fn) }`. `list()` resolves `{ global, notes, rev }`,
  a note `{ id, quote, anchor, text, rev, author, at? }` (`at`: when the app added it, ms; `author` is the app's word: `{ access: 'owner' | 'write',
  person? }`, or `{ plugin: true }` for a note your host added). `onChange` runs after any write (a page's, another
  view's, Discuss removing the notes it sent): list again. An older app has none: check `typeof ctx.notes`.
- `handle.onAsk((from) => ({ text }) | null)`: Ask (the page's `ccPanel.ask`, on an overlay with `notes`) asks for
  the document the chat is about, within 10 s; the first handler with a text wins, all null, a throw or a timeout
  refuses the question. Text past 100,000 characters is cut, with a note. `from` is the asking copy (view, access,
  person, copy). Ask runs Claude in the app, never in your host: the owner's is a regular `claude -p` session in
  the project folder (the person's settings and tools; anything that would ask permission is denied), a write
  guest's has no tools at all, a read guest has none. It starts on the first question, and a reopened overlay with
  the same key shows the chat again and continues it.
- `handle.announce({ kind, refs })`: say what this overlay shows, for other plugins' `ctx.overlay.onAnnounce`
  (`kind` 1-40 of `a-z 0-9 . -`; `refs` at most 20 strings of at most 200 characters; at most 5 a minute; a new
  one replaces the last). Every listener of the window hears it, so never put the document in it. Announcing is
  your consent to parts beside your page.
- `ctx.overlay.onAnnounce(kind, fn)`: hear announcements of `kind` in this window; `fn({ overlay: { id, opener,
  title, type? }, kind, refs })`, 2 s each (a slow or throwing one is skipped and logged); a later listener first
  hears the live ones. `refs` are the opener's data: check them before acting.
- `ctx.overlay.part(overlayId, { file, title?, ready? })`: draw your own part beside an announced overlay's page: an
  ordinary `perView` html overlay of yours (its own frame, port, copies and handle), in that window, at most 2 parts
  and one per plugin. Throws at the call only for a bad argument or a manifest without `perView`; the app's refusals
  (the overlay is gone, was not announced, is a part, has your part already or has 2) reject `handle.result`.
  `handle.close()` detaches it; it ends with its window. A guest sees it only when it may see both plugins. Check
  `typeof handle.announce`, `ctx.overlay.onAnnounce` and `ctx.overlay.part` first: an older app has none.
- `ctx.overlay.buttons(typeName, provider)`: add buttons to every overlay of that `type` in the
  window, whoever opened it. `provider(info)` gets `{ type: { name, data }, title, opener }` and
  answers up to 4 buttons, each with a `run(info, from)`; it is asked when such an overlay opens, after
  every click on its buttons and when the opener calls `setButtons`, and has 500 ms (a slower or
  throwing one is skipped and logged in your plugin's log, and the overlay is asked once more about 1.5 s later). `data` came from the opener: check it
  (an id is yours, a path resolves inside the project). `opener` is the app's own record of the
  plugin whose request opened the overlay (never taken from the spec or `data`): a button that acts
  on an account checks it too, as a source adds its `inbox-item` buttons only on overlays it or the
  reviewer it handed the item to (`cockpit.reviewer`) opened. A click shows the button busy until `run`
  settles (at most 30 s); `{ close: true }` closes the overlay, and `{ notice: 'Marked unread' }` tells the person who
  clicked: a short toast in that view only (plain text, one line, at most 200 characters, cut beyond). A thrown error's
  message shows there the same way, as an error, so throw what the person should read ("Only the owner can …"); an
  older app ignores `notice` and only logs a throw. A click never reaches the
  overlay's page. Returns a disposer; dropped when the plugin stops. Check
  `typeof ctx.overlay.buttons === 'function'` first: an older app has none.
- Overlay extras, in the spec of any kind: `type: { name, data }` (what the overlay shows: `name` a
  plain noun `^[a-z][a-z0-9-]{0,63}$`, `data` plain JSON of at most 4,096 characters), `buttons` (the
  opener's own, at most 4), `discuss` (`false` or `{ tabId, main? }`, above), `titleStyle: 'source'` (the title names the
  source, "✉ Gmail", not the item: drawn small and subtle, your page shows the item's heading; any other value throws,
  an older app ignores it), `about` (plain text, 1-200 characters: what the overlay is about, which Discuss sends as
  `About: <about>`; absent, the title; send the item's name, a mail's subject, when the title names the source; an older
  app ignores it) and, for `html` only, `ready: 'load' | 'manual'`. Well-known types, so plugins agree on them: `file` `{ path, mime? }`
  (`path` relative to the project folder; the editor adds Edit, the reviewer's file reviews have it) and
  `inbox-item` `{ source, id, closeOnAction? }` (`source` is the providing plugin's id; Discuss names it
  `Item: <source> <id>`; `closeOnAction: false`, set from the Inbox's switch, asks a source's Mark read and Done
  buttons to leave the overlay open, any other value closes it after them; Mark unread never closes). The toolbar reads, left to right: the title, the
  `start` buttons (the opener's, then other plugins' type buttons), a gap, Discuss, the buttons with no slot (the opener's,
  then the type buttons), a divider, the `icon` buttons (the type buttons, then the opener's, so the opener's end the row),
  and the close button where the tab close side setting puts it; type buttons go in plugin-title order. More than 6 buttons
  fold into "..." at the end of the labelled ones: other plugins' labelled buttons first (last first), then their `start`,
  then their `icon` ones; the opener's `start` and `icon` buttons never fold. Plain text, no chords, no
  icons beyond the core names and plugin `.svg` files.
- Loader: an overlay is on screen as soon as it is requested, with a spinner (and "Still loading..."
  after 10 s) until its content is up: an `html` page when it has loaded (`ready: 'load'`, the default),
  or when it calls `ccPanel.ready()` (`ready: 'manual'`); a `url` view at its first load or failed load;
  a terminal at the first output. The close button works throughout.
- Open first, fetch after: for a page that needs data before it can show, open the overlay at once with
  `ready: 'manual'` and the `type`, fetch, `post` the content, and have the page call `ccPanel.ready()`
  when it has drawn it. The person sees the toolbar and the loader instead of nothing, and Discuss and
  the type buttons are there from the start. Close the overlay (`close()`) when the fetch fails and
  tell the person with `ctx.notify`.
- `ctx.themes.set(themeId, { name?, kind, vars?, xterm? })` (an older app has none: feature-test
  `typeof ctx.themes === 'object'`): replace one of your own themes while the app runs, app-wide, in
  every window (a theme that follows the desktop's palette). `themeId` is the un-namespaced id from
  your `contributes.themes`; the app refuses any other id, so no plugin can change another plugin's
  theme or a built-in, and any `id` in the object is ignored. It is a full replacement in the theme
  file format (`plugins` topic): `name` omitted keeps the current one, `vars` and `xterm` omitted are
  empty, and every variable not set comes from the built-in of `kind`. Rejects (`themes.set: ...`)
  for an undeclared id, a theme whose file did not load, a colour or variable name the theme file
  would refuse (`invalid theme: ...`), over 32 KiB as JSON, and past 10 calls per 10 s per plugin and
  window. In memory only: whenever the plugin loads (app start, reload, update) its theme file is the
  starting value again, so set it in `activate` and on every change of your source. Setting what it
  already is changes nothing (every window's host may send the same update); a change repaints the
  windows only when it is the theme they show.

## Sessions

- `ctx.sessions.list()`: the window's Claude tabs with their status. `needs-permission` also
  covers a question or plan-approval dialog (`tool` is `AskUserQuestion` or `ExitPlanMode`).
  `sessionId` is Claude Code's own session id once its SessionStart reported one; `notes` and `steps`
  (`{ done, total }`) are what the tab's Claude posted with `ccc session note` and `ccc session steps`.
  `files` lists what the tab's Claude wrote (Write, Edit, MultiEdit, NotebookEdit): absolute paths
  as Claude gave them, files outside the project included, each once, in the order first written,
  kept for the tab's life and capped at 500 (later files are not added). Only the ones inside
  the project can reach a plugin through a click (see Files); make a path project-relative
  yourself against `ctx.projectDir` when you need one. `title` is the short topic Claude Code
  put in its terminal title (spinner glyph removed), what the Sessions panel and the tab strip
  name the tab; absent until Claude has one. `lastPrompt` is the person's last prompt with Claude
  Code's own markup taken out (a turn of system reminders or task notifications only keeps the
  one before). `gist` is a one-line summary of the session, present only while the app's Session gist
  setting is on and after its first run. `active: true` marks the tab the window shows (selected in its tab pane), the one
  the person is looking at; absent on the others, and on all of them while a shell tab is
  selected. Selection only: the window may be in the background.
  `typed` is `true` once the person typed or pastes into the tab (a key before Enter counts); `false` until then. Terminal
  reports the terminal sends by itself (focus on switching to the tab, mouse clicks, cursor position and device replies) do
  not count; a wheel scroll does (it arrives as arrow keys). It is never cleared while the tab exists (a restart of the same
  tab keeps it), not persisted across an app restart, and reaches `onChange`. An older app has no `typed`: detect support with
  `typeof typed === 'boolean'` on some session (unknown until a Claude tab exists). Once `typed`, `ctx.sessions.send` to the
  tab rejects with "the person is typing in this tab", and texts already queued by plugins for it are dropped at that moment,
  with no event to the plugin; a paste already being delivered is not undone. Discuss with Claude is unaffected.
  `flag` is the person's flag on the tab, `{ color, note? }`, absent when it has none: they marked the tab to come back
  to. `color` is one of `red`, `orange`, `yellow`, `green`, `blue`, `purple` (draw it with the panel token
  `--cc-flag-<color>`, never a colour of your own); `note` an optional reminder, 1 to 80 characters of plain text.
  Read-only: only the person sets or clears it (the tab's right-click menu, the Toggle Tab Flag command); no plugin API
  writes it. Sticky until cleared and kept across an app restart; a change reaches `onChange`. An older app never sends it.
  `costUsd` (what the session has cost so far, USD) and `contextPercent` (how full its context window is, 0-100)
  come from the tab's Claude Code status line while the app setting "Rate limits from the status line" is on
  (Settings > General > Claude sessions, the default); absent before Claude's first status line and once
  the tab's process ended. A change reaches `onChange`. An older app never sends them.
  `room` is the tab's room, `{ title, name, coordinator }` (the room's title, the tab's member name, whether it is a
  coordinator), absent for a tab in no room; `held` is how many room messages wait for that member, absent when none do.
  Never the messages themselves. Both are the app's to set; a change reaches `onChange`. An older app never sends them.
  `toggles` lists your own tab toggles (manifest `tabToggles`) that are on in the tab, by id; absent when none is. Never
  another plugin's. Read-only: only the person switches one (Tab toggles below); a change reaches `onChange`.
- `ctx.sessions.onReply(listener)`: Claude's reply, once a turn ends (Claude Code's Stop hook), in each tab of this window
  where the person switched on one of your toggles with `"replies": true`; one call per such toggle,
  `{ tabId, sessionId?, toggle, text, truncated }`. `text` is Claude Code's last assistant message of the turn, at most
  64 KiB of UTF-8 (`truncated: true` when it was cut, on a character boundary). Nothing from other tabs, nothing while a
  room holds the Stop (it comes once the turn really ends), nothing when the hook input was over 1 MiB or the Claude Code
  sends no `last_assistant_message`, and nothing in server mode. Plugins of a window share one host process, so "no other
  plugin gets it" is the app's promise, not a wall between them. Returns a disposer. An older app has none: check
  `typeof ctx.sessions.onReply === 'function'`.
- `ctx.sessions.onChange(listener)`: the whole list again on every change, a selection change
  included (at most 4 a second).
- `ctx.sessions.rateLimits()`: the person's Claude plan usage, account-wide (the same in every window
  and for every plugin, no declaration needed): `{ fiveHour?, sevenDay?, updatedAt }`, each window
  `{ usedPercent, resetsAt }` (`usedPercent` 0-100, `resetsAt` and `updatedAt` epoch milliseconds), the
  latest any Claude tab's status line reported; a window is absent when Claude Code did not report it (an
  API-key login has none). Resolves `null` before the first report, or with the setting off since the
  app started. A window past its reset is dropped at the next report, not at the reset: compare
  `resetsAt` with the clock and skip an expired one.
  `ctx.sessions.onRateLimits(listener)` hears it again when a window's numbers change (at most once per
  2 s; returns a disposer). An older app has neither: check `typeof ctx.sessions.rateLimits === 'function'`.
- `ctx.sessions.list({ scope: 'all' })` and `onChange(listener, { scope: 'all' })`: every window's
  Claude tabs as summaries `{ tabId, own, project: { name, color? }, status, tool?, title?, name?, flag? }` (`own`: a
  tab of this window; `color` a CSS value, `var(--cc-project-blue)` or `#rrggbb`; `flag` is `{ color }` only, the
  note stays in the tab's own window), never prompts, notes, files, cwd or terminal content. Only with `"access": { "sessions": "all-windows" }` in plugin.json
  (`plugins` topic); without it both throw. An older app ignores the option and answers this window's
  list: check `typeof ctx.sessions.focus === 'function'` first.
- `ctx.sessions.focus(tabId)`: select a Claude tab of any window and raise that window; `false` for an
  id that is no Claude tab. At most 10 in 10 s.
- `ctx.sessions.machines()`: the other machines, one `{ id, name, reachable, waiting?, working?, idle? }`
  per server this app has a remote window open on (empty in server mode and with no remote window). The
  counts are that server's Claude tabs: `waiting` for the person (the prompt or a permission dialog),
  `working` (or starting), `idle` (idle or exited); only counts cross machines, never a tab's text. They
  are absent before the first answer, for a server too old to give them, and when `reachable` is false
  (it did not answer; draw the name dimmed). `name` is the person's own name for the server, or
  `Server 1`, `Server 2`, ... (stable for the run) when they gave it none: never its address; `id` is
  opaque and only good for this run. `ctx.sessions.onMachinesChange(listener)` hears the whole list
  again when it changes (the app asks each server every 5 s; returns a disposer).
  `ctx.sessions.focusMachine(id)` raises that server's most recently focused remote window; `false` for
  an id no longer listed; it shares `focus`'s 10 in 10 s. All three need the same `access` declaration
  as `{ scope: 'all' }` and throw without it. An older app has none: check
  `typeof ctx.sessions.machines === 'function'`.
- `ctx.sessions.close(tabId)`: close a Claude tab of this window the person's way: a running tab asks
  first (the close dialog, unless they turned it off) in this window, raised for it. Resolves
  `{ closed: false }` on Cancel or when the dialog could not be shown (another dialog, an overlay, the
  settings screen up). Rejects for another window's tab. At most 10 a minute.
- `ctx.sessions.openFile(tabId, path)`: open one of the tab's `files` (verbatim) as a click in the
  Sessions panel would: through the plugin picked to open files when it is inside the project, else in
  the built-in viewer. Rejects for another window's tab or a path not in its list. At most 20 in 10 s.
- `ctx.sessions.rename(tabId, name)`: name a Claude tab of this window (`SessionInfo.name`, also in the scope
  `all` summaries); the tab strip and the Sessions panel show it instead of Claude's topic. `name` is 1-60
  characters without control, bidi or invisible format characters (surrounding spaces trimmed), or `null` to go back to Claude's
  title; a bad name rejects with an Error naming the rule. It survives a restart of the app. A tab of
  another window rejects as unknown; at most 30 a minute per plugin. The tab menu's Rename does the same
  for the person. An older app has no `rename`: check `typeof ctx.sessions.rename === 'function'`.
- `ctx.sessions.send(tabId, text)`: typed only while the tab is waiting for input, queued
  otherwise (a just-opened tab takes it about a second after Claude is at its prompt). Refuses text starting with `/`, `!`, `#` or `&`.
  At most 30 texts a minute per plugin by default (`sendsPerMinute`); the person can change it for every plugin or for
  one (Settings > General > Plugin limits, Settings > Plugins > Limits, `ccc plugin limits`, at most 300), and a
  refusal names the cap and its value.
- `ctx.sessions.open({ cwd, prompt, focus, model, effort, env })` -> `{ tabId, placed, env }`: a new Claude tab; the prompt is an argument, never typed.
  `model` (`haiku`, `sonnet`, `opus`, `fable`) and `effort` (`low`, `medium`, `high`, `xhigh`, `max`) start it with
  `--model` / `--effort`; leave them out for the person's default, anything else rejects naming the field.
  `env` adds environment variables to the tab from a fixed list only, each with its allowed values:
  `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1'` (Claude Code's experimental Code Mode). Another name or value, a non-string
  or more than 8 rejects the whole open, naming the variable (a tab can be talked into running your command, so a free
  env could point the session elsewhere or run code). The tab keeps its `env`: a restart, a resume and a restore start
  it with the same variables (a Code Mode session resumes only with Code Mode on). The answer's `env` lists the names
  applied, and is there only when `env` was given: no `env` in the answer means an older app that ignored it.
  The tab opens unselected (the person may be typing in another one); `focus: true` selects it in the
  window, for a click the person made that means "go there" (Discuss in a new session). An older app ignores
  `focus`, `model`, `effort` and `env`, silently: it starts the tab with the default model. At most 5 tabs a minute per
  plugin by default, one budget with `openShell`, `openCommand` and `ctx.rooms.open` (`opensPerMinute`); the person
  can change it for every plugin or for one (Settings > General > Plugin limits, Settings > Plugins > Limits,
  `ccc plugin limits`, at most 60), and a refusal names the cap and its value.
- `ctx.sessions.openShell({ cwd, focus })`: a plain shell tab in this window, the kind the person gets from
  "+" > shell: their login shell, with no command, arguments or environment from the plugin and nothing typed
  into it. `cwd` resolves inside the project folder by its real path (a link out of it is refused; absent means
  the folder itself). Unselected unless `focus: true` (for a click such as "Open terminal here"). It shares the
  5 a minute of `open`. An older app has no `openShell`: check `typeof ctx.sessions.openShell === 'function'`.
- `ctx.sessions.openCommand({ argv, cwd, title, focus })`: a command tab in this window that runs `argv`
  directly, with no shell: `argv[0]` is found on the person's PATH, every element is one argument as is
  (1-64 strings, each 1-4096 characters, no NUL). Putting a file name or other untrusted text into the
  argv is the plugin's job, and it must stay one whole element, never part of a word a shell will read:
  for a pipe pass it as a positional argument, `['sh', '-c', 'glow "$1" | less -R', 'sh', file]`. `cwd`
  resolves inside the project folder like `openShell`'s; `title` is 1-60 characters on one line (default:
  the last path part of `argv[0]`). The tab's tooltip says "Opened by <your plugin's name> (<id>)". It is
  saved and comes back after a restart not started (the person's Restart runs it), and is dropped once
  your plugin is uninstalled or revoked. A clean exit closes the tab under the default `tabExit` setting,
  so output the person should read must wait: `['sh', '-c', '"$@"; read -r _', 'sh', ...argv]`.
  Unselected unless `focus: true`. It shares the 5 a minute of `open` and `openShell`. An older app has
  no `openCommand`: check `typeof ctx.sessions.openCommand === 'function'`.
- `beside` and `side` on all three opens and on `ctx.rooms.open` (`{ ..., beside: tabId, side: 'right' | 'down' }`, right by
  default): the new tab opens as a split pane beside that tab of this window, for a command next to the
  Claude tab that asked for it. Only the new tab is placed: no plugin call moves, closes or ungroups the
  person's panes, and none reads which group a tab is in. A plain anchor becomes a split of the two; the
  anchor stays visible and keeps focus. A tab group's member is no anchor: a plugin never takes a tab out of its
  tab group, so `beside` one opens an ordinary tab (`placed: false`). Panes stack evenly: when the anchor is already in a column and `side` is
  `'down'` (or in a row and `side` is `'right'`), the new pane joins that column right after the anchor and every
  pane in it gets an equal share (a column of 3 is thirds, of 4 quarters); otherwise the anchor's pane is halved.
  So members opened one under the other (`side: 'down'` beside the previous one) stay the same height. Any tab
  of this window may be the anchor, a page tab (`ctx.tabs`) included; an unknown id and another window's tab
  reject the same way, before the open counts against the 5 a minute. The answer is `{ tabId, placed }`:
  `placed: false` means an ordinary tab opened instead, because the anchor closed meanwhile, its group already
  has 4 panes (`panesPerGroup`: default 4, at most 8; the person can change it like the other limits), or a
  pane would get under 20x5 cells (the new one, or any pane the even shares shrink; a page anchor's size is not
  known to the app, so it is not checked there and a small page pane is split anyway). `focus: true` shows the anchor's group in the window the call came from; the
  new pane is never focused, so it cannot catch keys the person types. An older app ignores `beside` and
  answers without `placed`.
- `into` on all three opens and on `ctx.rooms.open` (`{ ..., into: tabId }`, never with `beside` or `side`): the new tab
  joins the tab group of that tab of this window (one strip tab showing one member at a time, the person picks which
  from its ▾), appended as its last member; a plain anchor becomes a tab group of the two. For a team's members
  beside their lead without a strip tab each. The new tab is never shown or selected, `focus: true` included, so it
  never takes the person's screen or keys; nothing else in the group moves. Any tab of this window may be the
  anchor; an unknown id and another window's tab reject the same way, before the open counts against the 5 a minute.
  The answer is `{ tabId, placed }`: `placed: false` means an ordinary tab opened instead (selected when `focus: true`
  asked for it), because the anchor closed meanwhile, is in a split, sits in the Terminal panel, or its group already
  has 16 members. An older app ignores `into` and answers without `placed`.
- `groupName` with `into` (`{ ..., into: tabId, groupName: 'Checkout redesign' }`): the name the tab group gets when
  this open makes it (the anchor was a plain tab). It never renames a group that already exists (the person's name, or
  none, stays) and is ignored when the open stays plain; naming at creation is all a plugin can do to a group. The rule
  is the person's Rename group… (and tab names'): trimmed, 1-60 characters, no control characters, bidi marks or overrides, line or paragraph separators, zero-width space, word joiner, invisible operators or byte order mark (other format characters, such as
  the joiners in emoji, are allowed); a bad name, or
  `groupName` without `into`, rejects before the open counts. An older app ignores it.

## Tab toggles

`ctx.tabToggles` is your side of the switches your manifest's `tabToggles` puts in a Claude tab's menu. You never flip
one: the person does, from the tab menu. The person may also tick "Turn on in new tabs" for a switch: the cockpit then
turns it on in each Claude tab the person opens on the desktop (never in a tab your plugin or Claude opens, which starts
off), so a reply can come from a tab whose switch nobody clicked. While one is on the tab shows its marker. Desktop window only (never in a
browser view, for a guest or in server mode: there `setBusy` and `setUnavailable` do nothing and `toggles` is never set).
An update that changes a toggle's `replies` or drops it turns its switches off for good. An older app has none: check
`typeof ctx.tabToggles === 'object'`.

- `ctx.tabToggles.setBusy(tabId, toggleId, busy)`: the marker pulses while `busy` (reading aloud, say). Ignored unless that
  toggle is on in that tab; a busy marker stops when the switch goes off or your plugin stops.
- `ctx.tabToggles.setUnavailable(toggleId, reason)`: the menu item is greyed with `reason` (plain text, 1-120
  characters: what is missing) and cannot be switched on in this window; `null` clears it. A switch already on stays on
  and can still be switched off (it shows checked and greyed with the reason). Kept until your plugin stops.
- `ctx.tabToggles.onMarkerClick(listener)`: the person clicked your marker on a tab, `{ tabId, toggleId }` (stop what you
  play, say); nothing else is selected. Returns a disposer.

All three throw for a toggle your manifest does not declare. Replies come through `ctx.sessions.onReply` (Sessions).

## Terminal buttons

`ctx.terminalButtons` is your side of the icon buttons your manifest's `terminalButtons` puts over each Claude tab's
terminal (shown while the pointer is over it; several plugins' sit in a row by plugin name). Only the person presses
one; a button has no state, so there is nothing to set, store or restore. Desktop window only (never in a browser view,
for a guest or in server mode): offer the same action as a command too. An older app has none: check
`typeof ctx.terminalButtons === 'object'`.

- `ctx.terminalButtons.onClick(listener)`: the person clicked one of your buttons over a Claude tab, `{ tabId, buttonId }`
  (`buttonId` is the manifest id). Only your own buttons' clicks; it runs as the desktop window's action, so what it
  opens shows there. The app checks the click first: the button is yours and running in this window, the tab a Claude
  tab of it. Returns a disposer.

## Rooms

`ctx.rooms` puts Claude tabs of this window in a room, where they message each other and share docs
through `ccc room` (`ccc guide rooms` has what a member sees). The app sets every identity and enforces
every rule; your plugin only acts on its own rooms of this window: another plugin's room, another window's
and an unknown id all reject the same way, as "no such room". A refusal rejects with an Error naming the
method and the rule. Rooms are kept by the app, not by your plugin: they outlive a host restart, a reload
and an app restart (a room comes back paused then, until the person resumes it). A room ends when your
plugin is switched off in the project (or in all projects), uninstalled or revoked; its docs stay. An older
app has no `rooms`: check `typeof ctx.rooms === 'object'`.

- `ctx.rooms.create({ title })` -> `{ id }`: a new room. The title is 1-60 characters on one line with no
  quote, bracket, control or bidi character; at most 5 rooms not ended per plugin in a project (`roomsPerProject`: default 5, at most 20; the person
  can change it like the send caps), and at most 50 ended ones kept (past that, `create` refuses until you
  `delete` one).
- `ctx.rooms.list()`: your rooms of this window (`RoomInfo`: `id`, `title`, `createdAt`, `endedAt` once
  ended, `paused`, `members` as a count), ended ones included. No messages.
- `ctx.rooms.end(id, { closeTabs? })`: its members leave it (their tabs stay), its invites die; the record and docs stay. `closeTabs: true` also closes, with no dialog, the tabs `rooms.open` made (not a coordinator's, an invited member's or one the person typed into) and resolves `{ closed }`.
  `ctx.rooms.delete(id)` removes an ended room with its docs and log.
- `ctx.rooms.open(id, { name, coordinator, prompt, model, effort, env, cwd, beside, side, into, groupName })` -> `{ tabId, placed, env }`: a new Claude tab
  of this window that is a member from the start. `name` matches `^[a-z][a-z0-9-]{0,30}$`, is unique in
  the room and is not `all`, `plugin`, `person`, `user` or `system`; at most 20 members a room (`membersPerRoom`: default 20, at most 50; the person can change it).
  `prompt`, `model`, `effort`, `env` and `cwd` are `ctx.sessions.open`'s, with its checks (and its answer's `env`), and the open counts against the
  same 5 tabs a minute; the tab opens unselected. `beside`, `side`, `into` and `groupName` are the opens' above, with
  the same checks and the same `placed` (only when one is given): a member can open as a split pane beside its
  coordinator, or `into` the coordinator's tab group (named after the team with `groupName` when the first member
  makes it).
  The room and the name are checked before the tab opens.
  Seed the member's kickoff (`members/<name>/...`) first, and have the prompt tell it to read it.
- `ctx.rooms.invite(id, { name, coordinator })` -> `{ code, expiresAt }`: a one-time invite (10 minutes)
  for an existing tab, which joins by running `ccc room join <code>` itself; hand the code out through your
  own command. A plugin can never pull a tab into a room.
- `ctx.rooms.members(id)`: `RoomMember` per member (`name`, `coordinator`, `tabId` while it has a tab,
  `held`: messages waiting). `ctx.rooms.remove(id, name, { closeTab? })`: the member leaves (its tab stays unless `closeTab: true`, which closes it with no dialog under `end`'s `closeTabs` rule: opened by `rooms.open`, not a coordinator's, not an invited member's, not one the person typed into; resolves `{ closed: 0 | 1 }`), its waiting
  messages are dropped and no coordinator is told (only the person closing a tab tells them); refused on an ended room.
- `ctx.rooms.send(id, to, text)`: a message `from plugin` to a member name or `all`, at most 20000
  characters (more goes in a doc). The answer is a `RoomSendAnswer` per recipient: `delivered`, `held`
  with `why` (`paused`, `no-tab`, `typed`, `capped`: 5 pointers in a row, held until the person steps in, `draft`,
  `not-waiting` (busy), `idle` (at rest; the person must act)), `gone` or `refused` (its queue is full).
  Counts against the room's 60 sends a minute, every sender together (`all` once per recipient). That cap
  (`roomSendsPerRoom`) and a member's own 20 a minute (`roomSendsPerMember`) are defaults the person can change for
  every plugin or for one (Settings > General > Plugin limits, Settings > Plugins > Limits, `ccc plugin limits`, at
  most 600 and 120); a refusal names the cap and its value.
- `ctx.rooms.docs.list(id)`, `ctx.rooms.docs.get(id, path)`, `ctx.rooms.docs.put(id, path, text)`: every
  doc of the room, both areas (`shared/...`, `members/<name>/...`). A doc is UTF-8 text of at most 256 KiB
  with no control, bidi or invisible format character but tab and line breaks; 20 MiB a room. To export
  the docs at the end, read them here and write them where you like (you have Node).
- `ctx.rooms.log(id, { since, limit })` -> `{ entries, more }`: the room's events, oldest first, message
  text included: joins, leaves with why, sends with what happened per recipient, doc reads, writes and
  refusals, pauses, the end. Each entry has `seq` (1 up in the order logged, never reused), `at` and `type`.
  At most `limit` (default and most 1000). With `since` (a `seq`, 0 for the start) the oldest entries after
  it, `more: true` when newer ones remain; without it the newest, `more: true` when older ones were left out.
  There is no event to subscribe to: poll with the last `seq` you got, again at once while `more`. Poll by
  `seq`, not `at`: several events share a millisecond. A jump in `seq` means the log was trimmed (at 20 MiB
  its oldest half is dropped, with a `trimmed` entry).

## Files

- `ctx.files.onOpen(listener)`: take over a click on a changed file in the Sessions panel; returns
  a disposer. Needs `"contributes": { "openFile": { "title": "Review" } }` (`plugins` topic), else
  it throws. `listener({ path, tabId })` gets the file relative to the project folder (`src/a.ts`,
  `/` separators, never outside the project) and the Claude tab whose list was clicked; both come
  from the app. `tabId` is absent when the open did not come from a tab (a `ctx.files.open` call
  without one), so check it before use. `requestedBy` is the list of plugins whose request it is (the app's
  record): the one that called `ctx.files.open` or `ctx.sessions.openFile` last, the service callers it ran in
  before it, outermost first (`['a.mail', 'a.tree']`); absent when no plugin asked (a tab's `ccc`). A click in the
  Sessions panel names that panel's plugin. Pass the whole list to the overlay's `addSources` before showing the
  file: `handle.addSources(requestedBy ?? [])`.
  Opens reach the plugin only when the project uses it to open files: it is the
  only enabled plugin declaring `openFile`, or the one picked in Settings > This Project ("Plugin used
  to open files", where "Built-in viewer" is also a choice); with `whenPicked` only the pick
  counts. The built-in viewer (a diff or the
  file in a pager) opens instead when the plugin is not active, has no listener, or every listener
  throws or rejects within 1 s; a listener still running after 1 s counts as handled, so one that
  awaits an overlay is fine. The app waits at most 2 s for the host. A file outside the project
  (a session can write anywhere: `/tmp`, another repo) always opens in the built-in viewer, so a
  plugin only ever receives project-relative paths. Clicks and `ctx.files.open` calls (below) both
  reach the listener.
- `ctx.files.open(path, { tabId }?)`: open a project file the way a Sessions panel click does, with
  the person's "Plugin used to open files" pick (that plugin's `onOpen` listener; it may be your
  own), else the built-in viewer. Resolves `{ via: 'plugin' | 'builtin' }`. `path` is relative to the
  project folder with `/` separators; it rejects for an absolute path, a `..` segment, a path whose
  real path (symlinks resolved) is outside the project, a missing file or one that is not a regular
  file. `tabId` is passed to the listener when it is a Claude tab of this project, else silently
  dropped. Needs no manifest declaration; at most 20 calls per 10 s per plugin and window. Use it
  instead of calling another plugin's service directly, so the person's pick holds.
- `ctx.files.reveal(path)`: show a project file or folder selected in the system's file manager
  (Finder on macOS, Explorer on Windows, the desktop's file manager on Linux); `''` is the project
  folder, shown in its parent. Label the menu item per system: "Reveal in Finder", "Show in Explorer",
  "Open in file manager" (`process.platform` in the host).
- `ctx.files.openWithSystem(path)`: open a project file with the system's default app for its type,
  as a double click would. It refuses what that would run instead of open: a folder (use `reveal`),
  a file with an exec bit (macOS, Linux), an app bundle (a path segment ending in `.app`) or anything
  inside one, and these extensions in any case: `.command`, `.tool`, `.terminal`, `.workflow`,
  `.action`, `.fileloc`, `.sh`, `.bash`, `.zsh`, `.fish`, `.desktop`, `.AppImage`, `.exe`, `.com`,
  `.bat`, `.cmd`, `.ps1`, `.lnk`, `.url`, `.pif`, `.msi`, `.scr`, `.vbs`, `.vbe`, `.js`, `.jse`,
  `.wsf`, `.hta`, `.cpl`, `.jar`. A symlink is checked by its own name and its target's.
- `ctx.files.trash(path)`: move a project file or folder to the system Trash (the Recycle Bin on
  Windows); recoverable, and there is no permanent delete. The app asks the person first, in this
  window, naming the path relative to the project; a plugin cannot skip the question. It resolves
  once moved and rejects with an Error whose `name` is `AbortError` when they say no (nothing moved:
  show nothing), or when nobody answers within 5 minutes. When the system cannot move it (no Trash on
  the volume, a server with no desktop session) it rejects with an Error saying "was not moved to the
  Trash" and why: show that message. A symlink goes to the Trash as the link, never its target. One
  question at a time per window: a second call while one is open rejects.
- For all three: `path` is relative to the project folder (`/` separators). Main rejects an absolute
  path, a `..` segment, a missing path, and one whose real path (symlinks resolved), or whose folder's
  real path, is outside the project; `openWithSystem` and `trash` also reject the project folder
  itself. The project is always the plugin's own. Limits per plugin and window: `reveal` 3 and
  `openWithSystem` 3 per 10 s, `trash` 10 a minute. The host has no desktop session in its env, so
  `ctx.exec(['open', ...])` or `xdg-open` fail on Linux: use these. Call them on the person's click.
  An older app has none of them: check `typeof ctx.files.reveal === 'function'`.
- `ctx.files.download(path, { includeGitAndNodeModules }?)`: download a project file or folder to the
  device of the web access browser view the person clicked in (a phone, a laptop's browser, the
  desktop's remote window of a server). A file goes as itself, under its own name (a symlink's
  name, with its target's bytes); a folder goes as `<name>.zip` (`''` is the project folder),
  without the `.git` and `node_modules` folders below it unless `includeGitAndNodeModules` is
  `true` (offer that as a second menu item, "Download as .zip with .git and node_modules"); links,
  special files and unreadable entries are left out. Call it from the person's click in a panel,
  slot, overlay or settings page: the click's browser view is where it goes, and only that one. It
  rejects with no such view (a timer, a plugin command, more than 10 s after the click: "a download
  needs a click in a browser view"), from the desktop's own window ("the file is already on this
  computer", or "a download needs a click in a browser view" when a browser view is attached), for a path whose real path is outside the project, a missing one, one that is not a
  file or folder, and a folder past 2 GiB of files or 20,000 entries. It resolves once the browser
  view was handed the download (the browser shows its progress) and rejects with a message to show
  the person (in the panel, not a log). At most 10 per minute per plugin and window. Show the menu
  items only where they work: in a browser view (`ccPanel.view.remote`, a UI hint only) and when
  `typeof ctx.files.download === 'function'` (an older app has none).
- With web access, `reveal` and `openWithSystem` reject when the click came from a browser view: they
  act on the host's screen. A panel, slot, overlay or settings page reads `ccPanel.view.remote`
  (`true` in a browser view, set by the app's shell, `ccc guide panels`) to leave such items out of
  its menus there. A UI hint only: do not rely on it for security; main refuses the call either way.
  In server mode (the app on a server with no display, used only from browsers) both always reject,
  whatever started the call (a click, a timer, a `ccc` command): the server has no screen.
  `trash` works from a browser view: while one is attached (and always in server mode) the question
  is asked on every view of the window, and the first answer counts.

## Commands and misc

- `ctx.commands.register(id, run)`: `id` must be declared in `contributes.commands`. `run(from)` gets
  `from: { view, access }` (who ran it: `'owner'`, or `'write'` for a guest of a plugin shown to guests; set by the
  app from the caller, never by a page), and runs in that view. A command that acts on the owner's things refuses a
  guest by it. An older app passes nothing: read it as `from?.access`.
- `ctx.cli.register(name, handler)`: implements `ccc <name> …`; `name` must be declared in
  `contributes.cli`, one handler per name. `handler(argv, { stdin, cwd, signal })` gets the words
  after the name verbatim, the caller's stdin (only with `"stdin": true`, else `''`; with `"stdinDash": true` too, `''` unless an argument is `-`), the caller's
  cwd (resolve relative paths against it) and an AbortSignal (Ctrl+C, the 30 s limit, deactivate).
  It returns `{ stdout?, stderr?, code? }` (code 0-255, default 0); each output is cut at 256 KiB
  once JSON-encoded. A throw is exit 1 with the message on stderr, 30 s without an answer is exit
  124, and at most 4 calls of one plugin run at once. The call also has `tabId`: the Claude tab that ran
  the command, set by the app from the caller's session token (never from the arguments, so a tab cannot name
  another); absent for a shell tab, a command tab, an overlay terminal, `--project` and on an app older than 0.11.
  Use it to accept a command only from the tab you opened (`ccc myplugin stop` from its own session).
- `ctx.services`: calls between the plugins of one project window, declared in the manifest's
  `services` (`plugins` topic). Only names declared there are accepted, else it throws.
  - `ctx.services.provide(name, impl)`: `impl` is a plain object of functions (no method `on`,
    `then`, `constructor` or starting with `_`); providing again replaces it; withdrawn at
    deactivate.
  - `ctx.services.use(name)` returns a handle: `await handle.method(...args)` calls the provider
    (async always). The provider is resolved on every call, so a handle got in `activate` keeps
    working across provider reloads. A call waits for a provider that is still activating.
  - `ctx.services.emit(name, event, data)`: only the provider the project selected reaches
    `use` consumers (others are dropped, logged once while a `use` consumer exists);
    `handle.on(event, listener)` subscribes and returns the unsubscriber. Listeners run later,
    never inside `emit`. Every provider reaches `useAll` consumers.
  - `ctx.services.useAll(name)` (app 0.9.7+): every provider of `name`, for a plugin that reads
    from all of them (an inbox merging every `inbox-feed`) instead of the one the project picked.
    The name must be in your `services.uses` and in `services.collects` (a list of names; an older
    app refuses a manifest with `collects`). It returns a set:
    - `set.providers()`: `[{ pluginId, handle }]`, every enabled plugin that provides `name` at
      your `uses` major and has called `provide`, read fresh on each call, in plugin order. Each
      `handle` calls that plugin only (it waits while the plugin activates, rejects once it no
      longer provides the name), and its `handle.on` hears that plugin's events only. A provider
      still activating joins when it provides; one whose activate failed is left out.
    - `set.on(event, (data, pluginId) => ...)`: events from every provider, with the sender's id.
    - `set.onChange(listener)`: the provider set may have changed (provided, withdrawn, reloaded,
      enabled, disabled): call `providers()` again. Several changes at once call it once.
    The Plugins page shows no "pick one" for a name only collectors use. Use `use` when one
    answer is wanted (the person's pick holds), `useAll` when every provider's answer is.
  - `ctx.services.callers()`: the whole chain behind `caller()`, outermost first (A calls B, B calls C: C sees
    `[A, B]`); `[]` wherever `caller()` is `undefined`. Provenance for overlays (docs/design-overlay-views.md).
  - `ctx.services.caller()`: in a provider, the id of the plugin whose call it is serving, for
    per-caller usage counts or caps. It holds inside the provided method and in what that method
    awaits or starts (timers, promise callbacks) while the call is still running; with nested calls
    it is the innermost caller (A calls B, B's method calls C: C sees B). `undefined` in `activate`,
    in event listeners, outside any call, and after the call returned (a late timer), and it never
    answers another plugin's call (only calls into your own plugin). The registry takes it from the
    caller's own `ctx`, so it cannot be set or faked through arguments, unlike a `label` argument.
    It is not a security boundary: all plugins of a project share one JS realm, so it guards
    against honest mistakes, not against a hostile plugin.
  - `ctx.services.available(name)`: `true` when a call on `name` would reach a provider now
    (`name` is in your `services.uses`, an enabled plugin provides it at the same major, and with
    several providers the project picked one), else `false`; never throws, an undeclared or
    unknown name is `false`. Asked fresh each time, so call it when you need the answer (e.g. to
    hide an Edit button when no editor is enabled) rather than once in `activate`. A provider
    still activating, or whose activate failed, counts: a call waits for it, or rejects with the
    failure.
  - `ctx.services.provider(name)`: the id of the plugin a call on `name` would reach now (the
    only provider, or the project's pick among several), or `null` when none would (no enabled
    provider, several and no pick, the selected one at another major). Same rule as `available`,
    asked fresh each time. Use it to check an overlay's `opener` against the provider the person
    picked (a replacement reviewer, not a hardcoded `cockpit.reviewer`). It throws for a name not
    in your `services.uses`, and for one in your `services.collects`: the pick does not apply to
    a collector, read `useAll(name).providers()`. An older app has no `provider`: feature-test
    `typeof ctx.services.provider === 'function'` and keep a fallback.
  - No limits: a service call is a plain call inside the host process, it never reaches main, so
    there is no rate, concurrency, argument or result size cap and no timeout. A provider that
    must protect itself counts and caps its own callers (`caller()` says who).
  - Plain data only: arguments, results and event data are copied (structured clone). A function
    or symbol throws `<what> must be plain data (no functions or symbols): ...`; shared memory (a
    SharedArrayBuffer, a typed array or DataView over one, a shared WebAssembly.Memory), nested too,
    throws `<what> must be plain data (no shared memory): ...`, as a clone would share it; a class instance
    arrives as a plain object (prototype and methods gone). `provide` takes a plain object, not a
    class instance (`service "x": the implementation must be a plain object (not a class instance)`).
  - Errors a consumer can get (a call rejects, `use`/`on` throw): `plugin <id> does not declare
    service "x" in services.uses`; `no enabled plugin in this project provides service "x"`;
    `plugins A and B both provide service "x"; pick one in Settings > This Project`; `"x": A uses version
    1, B provides version 2` (major versions differ); `service "x": plugin P failed to activate:
    <reason>`; `P declares service "x" but did not provide it`; `service "x" (plugin P) has no
    method "m"`; and the provider's own throw (a fresh Error with its message only). No timeout:
    race your own.
  - Cycles: plugins that call each other while one is in `activate` would wait forever: two (or
    more) both in `activate`, or A's `activate` calling an active B whose method calls back into A.
    The call closing the cycle fails at once with `A -> B -> A: services called in a cycle during
    activate`. Calls started during `activate` (timers, unawaited calls) count while it runs. Call
    from commands, or after `activate` returned, to avoid it.
  - Events: `emit` only reaches consumers when the caller is the selected provider (with several
    providers, the one picked in Settings > This Project); a consumer whose `uses` major differs gets no
    events; an `emit` with no subscriber is a silent no-op; the event name and data are checked
    even then (plain data, else it throws). A handle from before the consumer's reload (or
    deactivate, or failed `activate`) can no longer call or subscribe (`service "x": this handle
    belongs to a previous copy of plugin C; call ctx.services.use again`); a call already running in
    the provider finishes. Call `use` again in `activate`.
  - Provider pick: when several enabled plugins provide a service, the Plugins page shows "Plugin
    used for <service>" in its Services group, stored per project. A pick naming a plugin that is
    disabled or gone counts as no pick. Each plugin row shows Provides/Uses lines and warnings
    (same texts as above).
  - Example. Provider manifest `"services": { "provides": { "greetings": 1 } }`, host code:
    `ctx.services.provide('greetings', { hello: async (n) => `hi ${n}` }); ctx.services.emit('greetings', 'ready', {})`.
    Consumer manifest `"services": { "uses": { "greetings": 1 } }`, host code:
    `const g = ctx.services.use('greetings'); g.on('ready', () => ctx.log.info('up')); ctx.commands.register('hi', async () => ctx.log.info(await g.hello('Ann')))`.
  - `activate`'s return value is ignored; `ctx.services` is the only way to share an API.
- `ctx.log.info(...)`, `warn`, `error`: lines go to `<data>/logs/<pluginId>.log` (`ccc plugin logs`
  reads it): `<ISO time> <level> [<projectId>] <text>`, at most 4000 chars and 100 lines per 10 s,
  line breaks written as `\n`.
- `ctx.notify(text, options?)`: a system notification; text is cut at 500 characters, at most 10 a
  minute per plugin and window, and only while the project's window is open. Resolves `{ clicked }`.
  Options (unknown keys are ignored; a bad value rejects with a TypeError at the call site):
  - `title`: plain text, 1 to 80 characters. Default `cc-cockpit: <pluginId>`.
  - `sound: true`: a short sound from the project window, the same on every OS (OS notification
    sounds are unreliable, most Linux daemons play none), and the OS notification is then silent.
    It is the sound the person picked (Settings > General > Notifications > Sound: a
    built-in tone or a system sound file). The person can turn every sound off there ("Notification
    sounds"); at most one chime per 5 s per window, however many plugins ask.
  - `sound: "<id>"`: the sound the person picked for this plugin, the value of a `"format": "sound"`
    settings field (see `settings-secrets`), passed on as it is: `""` (the field's "App default")
    is the same as `true`. A plugin never names a file: the app rings the id only when it is one of
    its own sounds now (a built-in, or a system sound file still listed), and otherwise rings the
    app's sound and logs it once. `false` or no `sound`: none. Older apps take a string here as no
    sound (0.9.4 ignores every option).
  - `action: { label }` (1 to 40 characters): the call waits for the person. It resolves
    `{ clicked: true }` on a click on the notification or its button (macOS and Windows show the
    label as a button; on Linux the click on the notification is the action), `{ clicked: false }`
    when it is dismissed, after 10 minutes (it is then closed), or when the plugin deactivates. On
    Linux and Windows it stays on screen until one of those. Without an action the call resolves
    `{ clicked: false }` as soon as it is shown. What a click does is up to the plugin: a meeting
    reminder does `const { clicked } = await ctx.notify('Standup in 2 min', { title: 'Calendar', sound: true, action: { label: 'Join' } }); if (clicked) await ctx.openExternal(meetUrl)`
    (`openExternal` has its own limit, below). Do not await it inside a command or `ccc` handler
    with a time limit; keep the promise and act when it settles.
  - In server mode (the app on a server with no display, used only from browsers) there is no OS
    notification: the notice shows in the page of every browser that has the project open (never
    on the server), as plain text with the same cuts, `title` and `action` as above; the action is a
    button, and the first click or ✕ in any browser ends it there and in the others. `sound` rings in
    those browsers. Main keeps at most 20 notices per window until each is clicked, dismissed or
    timed out (10 minutes, with or without an action), so a browser that opens the project in that
    time still shows them; a newer one past that ends the oldest as dismissed (`{ clicked: false }`),
    one without an action first, and one without an action never ends one with an action (it is
    not shown instead). A background browser tab counts unseen notices in its title. A browser that
    is closed (a phone in a pocket) gets nothing.
- `ctx.openExternal(url, { view }?)`: open a web page in the person's default browser, outside the app.
  `url` is http or https, at most 2048 characters, with no `user:pass@` in it; anything else
  rejects, and so does a call past 3 per 10 s per plugin and window. The app opens the normalized
  URL (`new URL(url).href`) and resolves once it handed it to the system. Use this, not
  `ctx.exec(['xdg-open', url])` or `open`: the host process has no display or desktop session in
  its env, so those fail on Linux. Open a page on the person's click, not unasked. A panel or an
  html overlay page cannot open links itself: post a message to the host and let it call this,
  with a URL the host chose (never one taken from the page as is). Asked from a browser (web
  access), the link opens in a new tab of that browser when the person's click is still recent
  (a few seconds), else it shows there as a notice to click; the host's browser is not opened.
  Without `view`, "from a browser" is where the listener's message or click came from, for at most 10 s; with
  `{ view: from.view }` it is that view alone: `'desktop'` opens the desktop's browser on this window's computer
  (rejected in server mode), a browser view (the owner's or a guest's shown the plugin) gets the link there, and a
  view that is gone, unknown or one the plugin may not reach rejects, never opening anywhere else.

Calls that reach main (`exec`, `overlay`, `notify`, `webview`, `openExternal`, `files`, ...) are limited there and
a rejected promise carries the reason; `ctx.services` calls never reach main, see above.
Types: `PluginContext` in the SDK types; `ccc guide types` prints the file.
