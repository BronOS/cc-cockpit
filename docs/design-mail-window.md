# Mail window v2 (Gmail, Jira, the kit, a little core)

Status: implemented (team run 006, 2026-12-03); §7 "As built" overrides the sections before it. Drafted 2026-12-02. The starting point is Oleg's approved mock-up,
`cc-cockpit-gmail/docs/mockups/mail-window/index.html` (made-up data; open it with `ccc browser open`).

## 1. Why

Oleg uses Inbox + Gmail every day. His verdict on the 0.8 mail window (Gmail 0.9.0, app 0.30.1): "super ugly, from
UX perspective it is not possible to use at all", and a Jira mail opening as a split (the mail plus Jira's part
beside it) "also not possible to use". Asked which part: "all of it". On the mock-up: "MUCH better than existing".

What made the old window bad, read from its design (`cc-cockpit-gmail/docs/design.md` "The mail window"): four
layers of chrome around a narrow strip of mail (core's toolbar, Gmail's toolbar with Reader | Original and the
issue chip, the images bar, an always-open side column with Details and Ask, notes under the mail), a layout made
for a ticket you work on rather than a mail you read for ten seconds; and a Jira mail shown as two cramped
documents when the mail is only a pointer to the issue.

## 2. Decisions (Oleg, 2026-12-02)

| # | Decision | His words where he gave them |
|---|---|---|
| D1 | An overlay, as today; not a page tab | "i think overlay works better" |
| D2 | One column, the mail at a readable width; to/cc/labels/date open from the sender line | (mock-up) |
| D3 | Ask and Notes in a drawer, closed until asked for (the Ask button) | (mock-up) |
| D4 | Simple / Original in a ⋯ menu, remembered per sender | "has to remember my choice" |
| D5 | Opening never marks read; ✓ beside ↗ marks read **and closes**; a read mail shows Mark unread there | "Mark as read, has to close the window"; rejected a text button before Discuss: "prev. variant i liked more" |
| D6 | No keyboard shortcuts in the window (no `j`/`k`/`e`/`a`/`d`) and no next / previous | "not sure i need keyboard navigation in my inbox at all"; "If 'j' is opening a new window/overlay it has to close previous" |
| D7 | Selection → Ask about this: the Ask drawer with the quote; Claude gets the whole mail with the part marked | "should open Ask tab with selected text + whole text" |
| D8 | Selection → Note: a box at the selection; the note is tied to that text and highlighted | "how to add note to this specific text?" |
| D9 | Discuss: the button opens a new Claude tab; ▾ lists the open Claude tabs, exactly as the app does today | "list of open claude tabs is already implemented … has to be the same here" |
| D10 | Selection → Discuss: if the selected text is not in a note yet, add it as a note, then Discuss as now | "check before passing - does selected text is added to a note, if not, add automatically" |
| D11 | A Jira mail opens the Jira issue, not the mail; a banner says what the mail was about and points at it | "emails related to jira are opening in split overlay view, also not possible to use" |
| D12 | Issue and mail are one switch in the header; no back link inside the mail | "there is no needs to have a 'Back to the issue' link" |
| D13 | The switch may swap two windows (each shows a button to the other) | Q1: "yes" |
| D14 | The header's order is the mock-up's: Discuss ▾, Ask, then the icons ✓ / ◉, ↗, ⋯, ✕ | Q3: "i like the order on the your mockup" |

## 3. What exists today (checked in code)

Core (`cc-cockpit/src`):
- The overlay header is core's: ✕, title, the opener's `buttons` (at most 4), a divider, other plugins' type
  buttons, Discuss, ✕ (`renderer/overlays/OverlayToolbar.tsx:167-217`). A button has `icon?`
  (`sdk/types.ts:273-283`). The title is fixed at open: no `setTitle` on `OverlayHandle` (`sdk/types.ts:359-440`).
- Discuss is already the split button D9 asks for: the main part starts a new session, ▾ lists this window's
  Claude tabs (`renderer/overlays/DiscussPopover.tsx:127,142,182`, `discuss-tabs.ts:18`). The text starts `About:`
  and carries the opener's `onDiscuss` context and the overlay's notes with their quotes
  (`main/overlays/discuss.ts:229,242`); sent notes are removed after delivery (`overlay-manager.ts:2328,2386`).
- A page can add a note with a quote (`ccPanel.notes.add({ quote, anchor?, text })`, empty `text` allowed:
  `sdk/panel-overlay.ts:38,120-128,321`), ask with a quote (`ccPanel.ask.start({ question, quote })`,
  `panel-overlay.ts:54,150`), and open core's Discuss popover (`ccPanel.overlay.discuss()`, no arguments, Send armed
  after about a second: `panel-overlay.ts:177`, `renderer/overlays/page-discuss-model.ts`).
- Keys: the page gets plain letters once clicked into; Esc always pops the overlay and never reaches the page
  (`HtmlOverlay.tsx:75-77`, `main/overlays/overlay-manager.ts:1241-1247`).
- Limits per plugin: 3 overlays open, 10 started a minute (`main/plugins/host-api.ts:390-392`).
- A type button's `run` may return `{ close: true }` (`sdk/types.ts:300`); `OverlayInfo` carries `type`, `title`
  and the app-set `opener` (`sdk/types.ts:286-297`).

Plugins:
- Inbox opens an item with the provider's `act(id, 'open', { closeOnAction })` (`cc-cockpit-inbox/dist/host.js:851,
  862-866,898-901`) and adds one type button, Done (`host.js:956-966`). No next / previous anywhere.
- Gmail: `showWindow` / `startWindow` (`cc-cockpit-gmail/dist/host.js:860-910`); Mark read / Mark unread are its
  `inbox-item` type buttons, given only when it opened the window (`trustedOpener`, `host.js:1175-1220`); Mark read
  already closes (`CLOSING_ACTIONS`, `host.js:70`); `markReadOnOpen` is off by default. The per-sender view
  (`viewBySender`, `dist/lib/views.js:10`) and the `defaultView` setting exist.
- Gmail finds a Jira mail's key (`jiraIssueOf`) and announces it; Jira draws a part beside the mail
  (`cc-cockpit-jira/dist/host.js:688-753`). This is the split D11 removes.
- Jira's service: `site`, `issue`, `document`, `openIssue(key, { reply })` (`cc-cockpit-jira/dist/host.js:1384-1409`).
  The issue window knows a per-issue seen mark (`lib/seen.js`), not passed to the page today.

## 4. The design

### 4.1 Where each piece of the mock-up lives

The mock-up drew one bar. In the app it is core's header (top) and the page (everything under it):

| Mock-up | In the app | Owner |
|---|---|---|
| ↑ ↓ and "2 of 6" | dropped (4.6) | — |
| Gmail / Issue \| The mail | title; the switch as buttons (4.5) | Gmail, Jira |
| ✓ Mark read / ◉ Mark unread | type buttons, `slot: 'icon'` | Gmail (exists; slot new) |
| order of the right side (D14) | core's header order changes (4.8 item 1) | core |
| → Discuss ▾ | core's Discuss, unchanged | core |
| ✦ Ask · N notes | an opener button that opens the page's drawer | Gmail, Jira |
| ↗ Open in Gmail / Jira | opener button, icon only | Gmail, Jira (exists) |
| ⋯ (view, images, copy link) | the page, top right of the mail | Gmail |
| ✕ | core | core |
| subject, sender line, thread, body | the page | Gmail |
| Ask / Notes drawer | the page, the kit's side tabs as a drawer | kit, Gmail |
| selection menu, note box | the page, the kit's selection menu | kit |

### 4.2 The page (Gmail `panels/thread.*`)

- One column, at most 720 px, centred; reading font for the body. The subject as the page's `h1` (the title in
  core's header stays the row's subject, fixed at open).
- Sender line: avatar, name, address, time, Unread chip; "to you, Tom, +1 cc ▾" opens a popover with From, To, Cc,
  Date, Labels and the message count (today's Details tab, moved).
- A thread opens at its newest message; earlier ones are one line each (avatar, name, snippet, time) and expand in
  place. Quoted history and the sender's footer stay folded as today.
- Remote images: the bar becomes one quiet line under the mail ("4 pictures hidden · Show · Always from this
  sender"); the same rules as today (`docs/design.md` "Remote images").
- ⋯ menu: "Show mail from <address>": As the sender designed it / Simple text (the existing `viewBySender`, D4; a
  toast says it is remembered), Show images, Always show from <address>, Copy link.
- Reader is renamed Simple text, Original "As the sender designed it". The Original frame stays as it is.

### 4.3 The drawer (kit)

The kit's side tabs (`kit/src/side-tabs.mjs`) get a drawer mode: closed by default, 380 px over the right edge when
open, the mail does not reflow under it. Tabs: Ask, Notes (Jira adds Reply). Opened by the Ask button (an opener
button posting to the page) and by Ask about this / Note. The remembered "last used tab" stays; the drawer's
open state is per window, not remembered.

Esc closes the whole window even with the drawer open (core takes Esc before the page: section 3). Accepted, as
for page Discuss; ✕ in the drawer closes it.

### 4.4 Selection (kit)

The kit's selection menu (`kit/src/selection-menu.mjs`) offers three items:
- **Ask about this**: opens the drawer on Ask with the quote shown above the input; Send is
  `ccPanel.ask.start({ question, quote })`, which already gives Claude the document and the quote (D7).
- **Note**: a small box under the selection (quote + field, Enter adds) → `ccPanel.notes.add({ quote, anchor, text
  })`; the noted text is drawn highlighted (CSS custom highlights, no DOM change, so a note may span elements);
  clicking a note in Notes scrolls to it and flashes it (D8).
- **Discuss**: if no note has this quote, `notes.add({ quote, anchor, text: '' })` first, then
  `ccPanel.overlay.discuss()` (D10). That opens core's popover, where the person picks New session or a tab and
  sends (the page may not send by itself: a page's text is `core` origin and reaches typed tabs). One open point:
  the popover preselects the opener's or the active Claude tab, while the header button's main part means "new
  tab"; see 4.8.

Selection works in Simple text only, as today (the Original frame is sealed); the Original hint stays.

### 4.5 A Jira mail (Gmail, Jira)

- Gmail's open of a Jira mail (a key found by `jiraIssueOf`, `jira` available, the issue readable) calls
  `jira.openIssue(key, { from: { source: 'bronos.gmail', id, why, at } })` instead of starting its own window.
  `why` is one line of plain text Gmail makes from the mail ("Anna Kovalenko commented"), `at` the mail's time.
  If `openIssue` fails or is missing (an older Jira), Gmail opens its own mail window as today, without the part.
- Jira's window, opened with `from`: type `inbox-item` `{ source: 'bronos.gmail', id }` (so Inbox's and Gmail's
  type buttons appear), a banner on top: "The mail was about: <why> · <age> · See the comment ↓" (or "See the
  change ↓"); the activity newer than the issue's seen mark is marked New; See … scrolls to the first New entry.
  Everything else is Jira's layout A as released, with its side column turned into the kit drawer (Ask, Reply,
  Notes) like the mail.
- The switch (D12): Jira's window gets Gmail's type button "✉ The mail"; its `run` opens Gmail's mail window for the
  item and returns `{ close: true }`. Gmail's mail window of a Jira mail has an opener button "◆ Issue KEY" that
  closes it and calls `openIssue` again. So the switch swaps windows; each window shows the button to the other.
  The pressed half of a real two-part switch needs a core button state (4.8).
- Gmail trusts its type buttons on Jira's window only when the opener is its picked `jira` provider
  (`ctx.services.provider('jira')`) and the item is one Gmail itself handed to `openIssue` in this run (a set of
  ids it keeps), never on the overlay's data alone. Same shape as the 0.5 reviewer rule.
- Gmail stops announcing parts; Jira's `onAnnounce` for `mail` goes (its `event` kind, Calendar's, stays).

### 4.6 Next / previous: none

No next / previous in the window (Q4: Oleg, "i meant no next / previous at all"); the person closes the window and
clicks the next row in the Inbox. Inbox does not change.

### 4.7 Mark read (Gmail)

Exists: Mark read closes the window, Mark unread does not. Changes: `slot: 'icon'` (✓ and ◉ as core icons, the label in the
tooltip), placed as the mock-up (D14, 4.8 item 1).

### 4.8 Core changes

Small, each its own change with its guide text:
1. Header order (D14). Today: title, opener buttons, divider, type buttons, Discuss, ✕
   (`OverlayToolbar.tsx:167-217`, layout in `overlay-toolbar.ts`). New: one field on a button,
   `OverlayButton.slot?: 'start' | 'icon'` (validated in `shared/overlay-buttons.ts` `parseOverlayButtons`, the one
   validator for opener and type buttons; `'icon'` needs `icon`). Left to right:
   - title, then the `start` buttons (the opener's, then type buttons), labelled;
   - spacer;
   - Discuss ▾;
   - the buttons with no slot, labelled (the opener's, then type buttons);
   - a divider;
   - the `icon` buttons, icon only, the label as tooltip and accessible name (type buttons first, then the
     opener's);
   - ✕ (or ✕ first when the close side is left, as today).
   The "…" fold (more than 6) folds from the labelled no-slot group first. Applies to every overlay; Jira, the
   Reviewer, Calendar and Chat move the same way, check their headers.
2. Page Discuss preselect: `ccPanel.overlay.discuss({ preselect: 'new' })` so the selection's Discuss starts on
   New session like the header button. Optional; without it the popover preselects the opener's or active tab.

No key API and no change to the overlay start rate (`host-api.ts:390-392`): with no shortcuts and no stepping (D6,
4.6) a window opens only from a click on an Inbox row, as today.

Nothing changes in Discuss's text, the tab list or notes: D9 and D10 use what exists.

## 4.9 Interfaces between the tasks

- Core button: `OverlayButton.slot?: 'start' | 'icon'` (4.8 item 1). An older app ignores the key
  (`parseOverlayButtons` copies only the keys it knows, `shared/overlay-buttons.ts:96`), so Gmail and Jira always
  send it; an older app shows the labels in today's order.
- Page Discuss: `ccPanel.overlay.discuss(options?: { preselect?: 'new' }) => Promise<null>`; an older app ignores
  the argument.
- Jira service: `openIssue(key: string, opts?: { reply?: boolean; from?: { source: string; id: string; why: string;
  at: number } }) => Promise<{ opened: true }>`. `source` a plugin id, `id` the feed item id (1-200 chars), `why` one
  line of plain text (at most 120 characters, Jira cuts nothing and refuses more), `at` the mail's time in ms. Jira
  validates `from` and ignores an invalid one (opens as without it). An older Jira ignores `from`.
- A window Jira opens with `from` has type `inbox-item` `{ source: from.source, id: from.id }`. Jira's own item
  buttons do not show on it (the item is Gmail's: `ownItem` stays as is).
- Gmail's buttons. Mail window (opener): `ask` "Ask" (no slot; label "Ask · N notes" when there are notes, via
  `setButtons`), `open-gmail` ↗ (`icon`), `more` ⋯ (`icon`), and on a Jira mail `issue` "Issue KEY" (`start`).
  Type buttons on `inbox-item`: `markRead` ✓ and `markUnread` ◉ (`icon`), and on a Jira window Gmail handed the item
  to, `mail` "The mail" (`start`), whose `run` opens Gmail's mail window for the item and returns `{ close: true }`.
  Jira's window: `ask` "Ask" (no slot), `open-jira` ↗ (`icon`).
- Kit drawer and selection menu API: written by the kit task at spec review into its questions, published in
  `shared/decisions.md` before the build; Gmail and Jira build against it.

## 5. Order of work

1. Kit: drawer mode, selection menu (Ask about this with quote, Note box, Discuss with auto-note), note
   highlights. `npm run build:kit`, kit-demo fixture copy, `kit/VERSION` bump.
2. Core: 4.8 item 1 (and 2 if kept), guide text, tests.
3. Gmail: the page (4.2), icon buttons (4.7), Jira mails through `openIssue` (4.5), no more announce; re-vendor
   the kit.
4. Jira: `openIssue` `from`, the banner and New marks, the drawer, `inbox-item` type on such windows, drop the
   `mail` part; re-vendor the kit.

Chat and Calendar windows pick up the kit's drawer and selection when they re-vendor; not part of this work.

## 6. Open questions

None. Q1-Q3 are D13, D6 and D14; Q4 is 4.6 (no next / previous).

## 7. As built (team run 006, 2026-12-03)

Oleg checked the built app against the mock-up, and the mock-up won wherever this design had kept an old look. What
changed from the sections above:

- **The mock-up is the visual spec.** The Ask tab (transcript filling the tab, input at the bottom with the quote chip,
  "Claude gets: …", model, Continue, Ask; a quiet End chat while a chat runs) and Jira's issue page (key above the
  title, one meta line, flat comments, the amber New entry, the `.why` banner) follow the mock-up, as does every item
  of QA's mock-up diff, except: no previous / next, Done (Inbox) stays in the header, no Copy link, Discuss from a
  selection goes through core's popover, Enter sends in Ask.
- **Core:** Discuss is the filled accent button; buttons take `pressed?: boolean` (drawn pressed, `aria-pressed`), and
  adjoining `start` buttons draw as one segmented control (the Issue | The mail switch); the overlay spec takes
  `titleStyle: 'source'` and `about` (1-200 plain characters, Discuss's `About:`); a type button's `run` may return
  `{ notice }`; a type-button ask is retried once when the host restarts.
- **Swaps are the owner's only:** core refuses an overlay opened under a guest's view, so a guest's press is refused
  with a notice.
- **The drawer pushes the column** (the mail reflows beside it, never covered); Ask's pressed state follows it.
- **Mark read closes the window** in Gmail, Jira and Chat.
- **The Original frame runs one measuring script** so it takes the mail's height and only the window scrolls:
  `sandbox="allow-scripts allow-popups"` (never `allow-same-origin`), the frame's meta CSP and the page's header CSP
  both allow only the exact URL of the kit's `dist/cc-kit-frame.js`; the page accepts `{ type: 'cc-kit.frame-height' }`
  only from that frame's `contentWindow`, as a finite number clamped to 20,000 px, and the height settles (a mail
  cannot make it resize forever; a width change re-measures). Without the script the frame starts at
  `min(70vh, estimate)` and scrolls inside. A bare HTML mail keeps 16px 20px of padding; a designed one is edge to edge.
- **Jira's Reply tab:** the comment field fills the tab; Status and its select sit left of Comment in the foot row.

Known and accepted (backlog): the phone width (✕ off screen), a 15 px strip on some `height:100%` mails after a
resize, a very wide mail's sideways bar at the end of the frame, guests see the owner's items as "You", a script in
the frame could reach WebRTC if both CSP walls ever failed, the dev watcher's false plugin reload on Linux.
