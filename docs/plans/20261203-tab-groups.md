# Tab groups: one strip tab per group or split

External review: auto

## Overview
- Implement `docs/design-tab-groups.md` (decisions G1-G14, the source of truth) with the approved mock-up
  `docs/mockups/tab-groups/index.html` as the visual spec (design §9 lists the departures).
- A new kind of group, the **tab group** (internally a *stack*): one strip tab, its body shows one member at a time,
  picking a member from its ▾ list or with Ctrl+Tab replaces the shown one. Never side by side.
- Today's **split** keeps its panes, dividers and zoom but is drawn as one strip tab with a ▾ list too; picking a member
  there moves the focus to its pane.
- Menus: Group ▸ on plain tabs, Ungroup on members, Rename group… / Ungroup all / Close all on groups, and one Split ▸
  submenu replacing Split right, Split down and Show beside ▸. Closing a group or split tab closes every member after
  one confirmation.
- Plugins get `into` on `ctx.sessions.open*` (a new tab joins a group, hidden and unfocused); `beside` keeps making
  splits. bronos.team switches to `into` in its own repo after this ships.
- Saved splits load unchanged: `kind` absent means split, so no migration.

## Context (from discovery)
- Model: `src/shared/tab-groups.ts` (`TabGroup` :52, `GROUP_CAPS` :88, `canonGroup` :~520 copies fields explicitly,
  `restoreGroups` :598, `removeLeaf` :832, `projectGroups` :868).
- Main: `src/main/tabs/tab-groups.ts` (`TabGroups`: `joinOrder` :203, `place` :215, `remove` :245, `dissolve` :254,
  `rename` :270, `reorder` :288, `createBeside` :336, `panesFit` :~397, `tabClosed` :554, `restore` :617); channels in
  `src/shared/ipc.ts` (lists :2644-2671, `REMOTE_CLASS` :2761, groups rows :3160-3170); `src/shared/guest-class.ts`
  (`groups.get` :200, groups writes `no` :398-403); the router's `groups.*` handlers.
- Renderer: `src/renderer/state/groups-state.ts` (`paneView` :151), `src/renderer/state/tabs-store.ts` (`selected`
  :370-386, zoom :414), `src/renderer/tabs/strip-groups.ts` (`stripRuns`, `handleWords`, `leftSegment`),
  `src/renderer/tabs/TabBar.tsx` (segments :676-725, tab menu :851+, Split right/down and Show beside :~900-940,
  handle menu :1160-1170, overflow list :728+), `src/renderer/tabs/TabsPane.tsx` (`pickTab` :623, `lastFocus` :809,
  `closeGroup` :854, `detach` :~845, switcher list :1479, Cmd+N :1718), `src/renderer/tabs/panel-keys.ts` :57,
  `src/renderer/tabs/tab-switcher.ts`, `src/renderer/tabs/close-confirm.ts` (`closeGroupQuestion` :46,
  `groupCloseTargets` :157), `src/renderer/tabs/pane-layout.ts` (`frameBoxes` :255).
- Plugins: `src/sdk/types.ts` (`OpenBeside` :741, `OpenedTab`), `src/main/plugins/host-api.ts` (`placement` :2005,
  callers :1923 and :1972), `src/main/index.ts` :1477 (`createBeside` with `plugin`), `src/shared/plugin-limits.ts`.
- Web: `src/main/web/view-terminals.ts` `selectGroup` :138 (fed by `joinOrder`, wired at `main/web/connection.ts:710`).
- Tests: `test/unit/tab-groups.test.ts`, `tab-groups-service.test.ts`, `tabs-store-groups.test.ts`,
  `tab-switcher.test.ts`, `close-confirm.test.ts`, `host-api.test.ts`, `view-terminals-groups.test.ts`,
  `no-plugin-group-edits.test.ts`; e2e `test/e2e/split-*.spec.ts`, `editor-split*.spec.ts`, `split-fixtures.ts`.

## Development Approach
- **testing approach**: Regular (code first, then tests in the same task)
- complete each task fully before moving to the next; small, focused changes
- **CRITICAL: every task MUST include new/updated tests** for code changes in that task (success and error cases)
- **CRITICAL: all tests must pass before starting next task** - no exceptions
- **CRITICAL: update this plan file when scope changes during implementation**
- run `npm test`, `npm run typecheck` and `npm run lint` after each task
- backward compatibility: a saved record or snapshot without `kind` is a split, behaving exactly as today

## Testing Strategy
- **unit tests** (vitest): every task.
- **e2e** (Playwright on Electron, `npm run test:e2e`): the strip and menus change the selectors existing split specs use
  (the bracketed segment and handle go), so Task 9 updates them and adds `tab-groups.spec.ts`. UI tasks keep the
  existing e2e passing as far as they touch it; the full run is Task 10.

## Progress Tracking
- mark completed items with `[x]` immediately when done
- add newly discovered tasks with ➕ prefix; blockers with ⚠️ prefix
- update plan if implementation deviates from original scope

## Solution Overview
- A stack is a `TabGroup` with `kind: 'stack'` whose `root` is a flat `row` of leaves (equal, ignored sizes): every walk
  (`leavesOf`, `groupOf`, `contiguousOrder`, restore) keeps working. Everything that draws, sizes or commands panes
  (SplitArea, pane commands, geometry checks) sees a stack member as a plain tab: `paneView` reports a stack in its own
  `stack` field, never as `group` (review finding 2).
- Main stays the one writer: a new intent `groups.stack` (`{ tabId, with }` or `{ tabId, into }`), the existing
  `remove` / `dissolve` / `rename` / `reorder` for both kinds; `resize` refuses a stack; the person's `place` and
  `createBeside` take a stack member out first (G8), a plugin's never moves one.
- What a stack shows is per view and page-side, like zoom: `paneView` returns the active tab when it is a member, else
  the view's `lastFocus` member. A browser view joins only the member it shows (`joinOrder` → `[tabId]`), and a successor
  shown after the shown member closes or leaves is selected and reported like a plain tab's successor, so the view joins it.
- The strip draws one element per strip entry. Drag indexes are strip positions, mapped to tab-order positions by one
  pure helper before `tabs.reorder` (review finding 1).

## Technical Details
- `TabGroup.kind?: 'stack'`; `GROUP_CAPS.maxStack = 16`. `canonGroup` keeps `kind` only when it is exactly `'stack'`,
  flattens a stack's nested splits into one row in reading order, caps it at `maxStack` and evens `sizes`.
  `normalizeWith` (`shared/tab-groups.ts:624`, `:471`) gives a stack `maxStack` leaves and a split `maxPanes`;
  `sanitizeCaps` (`:560-570`) keeps `maxStack`. `TabGroups.sync` normalizes on every tab change, so a 9-16 member stack
  must survive it.
- `groups.stack` request: `{ tabId: string; with: string } | { tabId: string; into: string }` (`into` is a group id).
  `with`: the new stack's members are `[tabId, with]` in that order, and the block sits where `tabId` was. `into`: appended last. Reply: the `GroupsReply` shape `place` uses; new `GroupRefusalReason`s
  (`shared/tab-groups.ts:121`) `grouped` (tabId already in a group or split), `not-a-stack`, `full`, `in-stack`, each with
  its `refusalText`; `unknown-tab`, `not-a-pane`, `docked` as today. No auto-name: an unnamed stack's label is its first
  member's title. `REMOTE_CLASS` `yes`, `GUEST_CLASS` `no`; wired at `main/index.ts:4081-4085` like `groups.place`.
- The person's `place` with a stack member as `tabId`, and the person's `createBeside` (`tabs.create` `beside`, New tab →
  right/below and its chords, `index.ts:4003`) with a stack member as `at`: the member leaves its stack and the placement
  happens in the same `atomic` step, one snapshot. A plugin's `place` or `beside` naming a stack member: `in-stack`,
  `placed: false`. Geometry bookkeeping (`moved`, `placeIn`, `Seen`, `main/tabs/tab-groups.ts:482-503`, `:791`) ignores
  stacks, and an ex-member's entry is cleared when it leaves.
- Pane-mode drag (a tab dragged below the strip) over a stack's body offers no drop zones: Group ▸ and Split ▸ are the
  ways in.
- `OpenBeside` gains `into?: string` (a tab id of this window). `into` + `beside` together → error before the open
  budget. Placement: anchor plain → new stack `[anchor, new]`; anchor in a stack → appended; anchor in a split, stack
  full or anchor gone → `placed: false`. A placed `into` selects nothing in any view, `focus: true` included
  (`announcePluginTab`/`pluginFocus`, `main/index.ts:1483-1499`, `tab-groups.ts:534-545`): what a group shows never
  changes for a plugin (G9). It reaches main through `besideOf` (`host/ctx/sessions.ts:439`; callers `:362`, `:391`,
  `:409`, `host/ctx/rooms.ts:111`), `openClaude` (`host-api.ts:1890`), `roomsOpen` (`:3572`) and every `placement`
  caller (`:1923`, `:1972`, `:2210`), so `ctx.rooms.open` takes it too (bronos.team opens members that way).
- Strip label: group `name ?? first member's title`, plus ` · <shown>` when the shown member is not the first; split
  `name ?? members' titles joined ' + '`.
- Marks: a group or split tab carries the shown (or focused) member's own marks exactly as a plain tab does (dirty dot,
  unseen dot, flag stripe and edge hint, room badge and marker, toggle markers, presence). Hidden members' marks show on
  their rows in the ▾ list. The alert `!` on `▾ n` is raised only by a member the view does not show (for a split: any
  member while the split is not the active strip tab) whose status is `waiting` or `needs-permission` (owner,
  2026-12-03); its words go in the accessible description as `handleWords` does.
- Closing a group or split always asks, and the question has no "don't ask again" (`TabsPane.tsx:862-866,875`).

## What Goes Where
- **Implementation Steps**: code, tests and docs in this repo.
- **Post-Completion**: bronos.team's switch to `into`, the public example repo push, hand checks.

## Implementation Steps

### Task 1: Stack kind in the shared model [model: sonnet]

**Files:**
- Modify: `src/shared/tab-groups.ts`
- Modify: `test/unit/tab-groups.test.ts`

- [ ] add `kind?: 'stack'` to `TabGroup`, `maxStack: 16` to `GroupCaps`/`GROUP_CAPS` (kept by `sanitizeCaps`), and an
      `isStack(group)` helper
- [ ] `canonGroup`: keep `kind` only when `'stack'`; for a stack flatten to one `row` of leaves in reading order, cap at
      `maxStack`, even the sizes; `normalizeWith` passes `maxStack` as a stack's leaf limit and `maxPanes` for a split
- [ ] `projectGroups` and `rename` keep `kind`; a stack a guest sees with one member left is dropped as for a split
- [ ] pure helpers for main: `stackWith(groups, tabId, other)` and `stackJoin(groups, tabId, groupId)` returning the new
      groups or a refusal; new `GroupRefusalReason`s `grouped`, `not-a-stack`, `full`, `in-stack`; `removeLeaf` on a
      stack keeps it flat and dissolves at one member
- [ ] tests: `kind` round-trips through `canonGroup`, `normalizeGroups` and `restoreGroups`; absent and unknown `kind`
      read as split; a nested stack flattens; 9, 16 and 17 members (17 clamps to 16, 9-16 survive normalize and
      restore); `projectGroups` keeps `kind`; `stackWith`/`stackJoin` success, member order and every refusal; closing
      down to one member dissolves
- [ ] run tests - must pass before next task

### Task 2: Main: `groups.stack`, place, createBeside, resize and joinOrder for stacks [model: opus]

**Files:**
- Modify: `src/main/tabs/tab-groups.ts`
- Modify: `src/main/index.ts` (the `groups.*` wiring at :4081-4085)
- Modify: `src/shared/ipc.ts`, `src/shared/guest-class.ts`
- Modify: the router's `groups.*` handlers and `refusalText`
- Modify: `test/unit/tab-groups-service.test.ts`, `test/unit/view-terminals-groups.test.ts`, `test/unit/ipc-router.test.ts`

- [ ] `TabGroups.stack(projectId, intent)`: ids looked up in the project (unknown and foreign one refusal), pane kind and
      docked checks, one snapshot, the order rewritten through `contiguousOrder` like `place`
- [ ] the person's `place` and `createBeside` with a stack member take it out of its stack in the same `atomic` step;
      with `plugin` they refuse `in-stack`; `resize` refuses a stack
- [ ] geometry checks and their bookkeeping (`panesFit`, `moved`, `placeIn`, `Seen`) skip stacks and clear an
      ex-member's entry; `joinOrder` returns `[tabId]` for a stack member
- [ ] channel `groups.stack` in `ipc.ts` with `REMOTE_CLASS` `yes` and `GUEST_CLASS` `no` (typecheck enforces the rows),
      its router handler and wiring like `groups.place`
- [ ] tests: `stack` with and into, member order, every refusal (unknown, foreign project, docked, already grouped, into
      a split, full); a 12-member stack survives `sync`; the person's `place`/`createBeside` out of a stack vs a plugin's
      `in-stack`; `resize` of a stack refused; `joinOrder` for a stack; a guest's and the router's `groups.stack`;
      restore round-trips a stack
- [ ] run tests - must pass before next task

### Task 3: Renderer state and pane code: what a stack shows [model: opus]

**Files:**
- Modify: `src/renderer/state/groups-state.ts`, `src/renderer/state/tabs-store.ts`
- Modify: `src/renderer/tabs/TabsPane.tsx`, `src/renderer/tabs/SplitArea.tsx`, `src/renderer/tabs/pane-commands.ts`
- Modify: `src/renderer/tabs/tab-switcher.ts`, `src/renderer/tabs/TabSwitcher.tsx`, `src/renderer/tabs/panel-keys.ts`
- Modify: `test/unit/tabs-store-groups.test.ts`, `test/unit/tab-switcher.test.ts`, `test/unit/pane-commands.test.ts`

- [ ] `paneView` for a stack: no `group`, a separate `stack` field, `visible: [shown]` (the active tab when a member,
      else `lastFocus`, else the first); so SplitArea draws it full-size with no header and `pane.zoom`, `pane.equalize`,
      `pane.focus*` and `tab.inGroup.*` treat it as a plain tab
- [ ] the shown member closing or leaving: its successor is selected and reported (`tabs.selected`) like a plain tab's,
      not keys-off as a split's, so a browser view joins it; the `selected` reducer's unzoom skips stacks
- [ ] `pickTab`/`takeOnSelect` size only the shown member; `splitFits`/`paneSize` treat a stack member as plain; pane-mode
      drag offers no drop zones over a stack's body
- [ ] Ctrl+Tab entries carry a group hint (`❐ in group "<name>"`, `◫ in split`); Cmd/Ctrl+1…9 index strip entries (a
      group or split is one, selecting its `lastFocus` member)
- [ ] tests: `paneView` for a stack (active member, `lastFocus`, after a member closes); the successor selected and not
      keys-off; pane commands on a stack member act as on a plain tab; switcher hints; Cmd+N over strip entries; a
      split's behaviour unchanged
- [ ] run tests - must pass before next task

### Task 4: Strip model and drawing: one tab per group or split [model: opus]

**Files:**
- Modify: `src/renderer/tabs/strip-groups.ts`, `src/renderer/tabs/tab-drag.ts`
- Modify: `src/renderer/tabs/TabBar.tsx` (and its stylesheet)
- Create or modify: `test/unit/strip-groups.test.ts`, `test/unit/tab-drag.test.ts`

- [ ] `stripRuns` gives one entry per group; `stripTabWords` (replacing `handleWords`) builds glyph, label, count, the
      alert mark (waiting / needs-permission only) and accessible description for both kinds
- [ ] a pure `orderIndexOf(stripIndex, entries)` (beside `fullIndexOf`) maps a strip drop position to the tab-order index
      `tabs.reorder` takes; `dropIndex`, `dropMarker`, `from` and `onMoveGroup`'s `first` use it
- [ ] TabBar draws a group or split as one tab element carrying the current member's `data-tab-id` and its marks (as
      Technical Details): ❐/◫ glyph, status dot, label, `▾ n` button with `!`, ✕; the bracketed segment, the handle and
      `leftSegment`'s drag-out go
- [ ] tests: `stripRuns` and `stripTabWords` for stacks and splits (label with ` · shown`, the ` + ` join, alert rules
      and words); `orderIndexOf` with groups before, after and between plain tabs (the `[G(a,b,c), X, Y, Z]` case)
- [ ] run tests - must pass before next task

### Task 5: Strip: the ▾ list, block drag and overflow [model: opus]

**Files:**
- Modify: `src/renderer/tabs/TabBar.tsx`, `src/renderer/tabs/TabsPane.tsx`, `src/renderer/tabs/tab-overflow.ts`
- Modify: unit tests for any pure part (create `test/unit/member-list.test.ts` for the rows' model)

- [ ] the ▾ list: header, one row per member (status mark, name, status in words, its marks: flag, dirty, unseen, held
      room badge; `· shown` / `· focused`; a ✕ closing that member with the usual one-tab confirm), then the group items
      (wired in Task 6)
- [ ] dragging a group or split tab moves the block (`tabs.reorder` with `block`, through `orderIndexOf`); no pane-mode
      drag for it
- [ ] the overflow "all tabs" list shows strip entries with members indented; reveal of a hidden member reveals its
      group's tab
- [ ] tests: the rows' model (marks, current member, statuses); overflow entries with members indented; block drag index
- [ ] run tests - must pass before next task

### Task 6: Menus: Group ▸, Ungroup, group items and Split ▸ [model: opus]

**Files:**
- Modify: `src/renderer/tabs/TabBar.tsx`, `src/renderer/tabs/TabsPane.tsx`
- Create: `test/unit/tab-menu.test.ts` (a pure items builder the menu renders from)

- [ ] right-click on a group or split tab opens the shown or focused member's own tab menu (Ungroup in place of
      Group ▸), followed by a Group section: Rename group…, Equalize (split), Ungroup all, Close all (n tabs)…
- [ ] Group ▸ on a plain pane-kind tab: "Add to group" lists stacks, "New group with" lists other plain tabs; calls
      `groups.stack`. Not shown to guests
- [ ] Ungroup on a member calls `groups.remove` (replaces "Move out of group"); Ungroup all calls `groups.dissolve`
- [ ] one Split ▸ submenu: New tab → right / below, then each other tab (stack members left out) → right / below;
      replaces Split right, Split down and Show beside ▸ (their chords and palette commands stay; on a stack member they
      take it out of its group, Task 2)
- [ ] tests: the items for a plain tab, a stack member, a split member, a read and a write guest; Split ▸'s list leaves
      stack members out
- [ ] run tests - must pass before next task

### Task 7: Close confirm for a whole group [model: sonnet]

**Files:**
- Modify: `src/renderer/tabs/close-confirm.ts`, `src/renderer/tabs/CloseTabDialog.tsx`
- Modify: `src/renderer/tabs/TabsPane.tsx` (`closeGroup`, :862-866 and :875, where "ask only when running" lives)
- Modify: `test/unit/close-confirm.test.ts`

- [ ] a group or split close always asks, with no "don't ask again": title `Close the group "<name>" and its n tabs?` /
      `Close the split and its n tabs?`, every member with its status, a warning naming busy members, button
      `Close n tabs`; unsaved page members still ask as today
- [ ] the strip tab's ✕ and Close all both go through it (`closeGroup`)
- [ ] tests: wording for both kinds, the busy warning, no "don't ask again", an unsaved page member,
      `groupCloseTargets` unchanged
- [ ] run tests - must pass before next task

### Task 8: Plugins: `into` on `ctx.sessions.open*` and `ctx.rooms.open` [model: opus]

**Files:**
- Modify: `src/sdk/types.ts`, `examples/plugin/sdk/types.ts` (copy)
- Modify: `src/host/ctx/sessions.ts` (`besideOf` and its callers), `src/host/ctx/rooms.ts`
- Modify: `src/main/plugins/host-api.ts` (`openClaude`, `roomsOpen`, `placement` and its three callers)
- Modify: `src/main/index.ts` (the open handler and `announcePluginTab`), `src/main/tabs/tab-groups.ts` (`createInto`)
- Modify: `src/cli/guide/api.md` (:501, :557)
- Modify: `test/unit/host-api.test.ts`, `test/unit/tab-groups-service.test.ts`, `test/unit/no-plugin-group-edits.test.ts`,
  the host ctx tests for `besideOf`

- [ ] `OpenBeside.into?: string` with its doc comment (G9 wording); `besideOf` (renamed if useful) validates and forwards
      `into`, refusing `into` with `beside` or `side` before the open budget
- [ ] `openClaude`, `roomsOpen` and every `placement` caller carry `into`; `placement` checks the anchor as for `beside`
- [ ] `TabGroups.createInto(..., { plugin: true })`: anchor plain → new stack; in a stack → appended; in a split, full
      or gone → `placed: false`; a placed `into` selects nothing in any view, `focus: true` included
- [ ] `beside` with a stack member as anchor → `placed: false`
- [ ] guide text for `into` (drift tests), `cp src/sdk/types.ts examples/plugin/sdk/types.ts`, `npm run build:example`
- [ ] tests: `besideOf` with `into`; placement checks; every `placed: false` case; `focus: true` with `into` selects
      nothing; `rooms.open` with `into`; `no-plugin-group-edits`: `stack` added to `FORBIDDEN` (:26) and `createInto`
      pinned to `{ plugin: true }` (:53-55)
- [ ] run tests - must pass before next task

### Task 9: e2e: tab groups, and the existing specs on the new strip [model: sonnet]

**Files:**
- Create: `test/e2e/tab-groups.spec.ts`
- Modify: `test/e2e/split-fixtures.ts`, `test/e2e/SELECTORS.md` (:35-46, :161)
- Modify: the split and editor-split specs, `split-restore`, `split-resize`, `qa-guest-control`, `reviewer-annotate`,
  `web-upload`, `web-access-plugins`, `qa-terminal-panel` where they use the segment, handle or old menu items

- [ ] update the helpers, SELECTORS.md and the specs above to the one-tab strip, the ▾ list and Split ▸
- [ ] new spec: Group ▸ makes a group (the strip loses a tab); ▾ and Ctrl+Tab switch the shown member; Ungroup puts it
      right after; Close all asks once and closes every member; a split is one strip tab whose ▾ moves focus; the `!`
      for a hidden member needing permission; dragging a plain tab between two others past a group lands where dropped
- [ ] a browser view (`openBrowser`) joins only a stack's shown member, and joins the successor when the shown member
      closes; a plugin's `into` opens hidden and unfocused, `focus: true` included
- [ ] run `npm run test:e2e` for these specs - must pass before next task

### Task 10: Verify acceptance criteria [model: sonnet]
- [ ] check every decision G1-G14 against the running dev app
- [ ] screenshots of the strip, the ▾ list, the menus and the close dialog compared side by side with
      `docs/mockups/tab-groups/index.html`; each difference is either a design §9 departure or fixed
- [ ] edge cases: a group of one after closes, restore with stacks, a guest seeing one member of a stack, 16 members
- [ ] run full test suite: `npm test`, `npm run test:plugins`, `npm run typecheck`, `npm run lint`
- [ ] run e2e tests: `npm run test:e2e`
- [ ] coverage of the new code with `npm run test:coverage`

### Task 11: [Final] Update documentation [model: sonnet]
- [ ] `docs/features.md`: the Split view section (one strip tab, ▾, Split ▸, Ungroup), a new Tab groups entry, the
      plugin `into` option
- [ ] `docs/design.md` §3 "Split groups": point at `design-tab-groups.md` for the strip and stacks; mark the design doc
      "implemented" with an as-built note for what moved (the review's changes: no auto-name, the successor rule, no
      drop zones over a stack)
- [ ] CLAUDE.md state line for tab groups; delete `docs/backlog/one-tab-groups.md` (superseded)
- [ ] move this plan to `docs/plans/completed/`

## Post-Completion
*Items requiring manual intervention or external systems - no checkboxes, informational only*

**Manual verification**:
- the strip and ▾ list against the mock-up on the desktop and in a browser view; macOS and Linux
- a team run with bronos.team after its switch to `into`

**External system updates**:
- bronos.team (`../cc-cockpit-team`, `lib/commands.js:137-153`, :270): open members with `into: lead` (through
  `ctx.rooms.open`) instead of `beside`, fall back to `beside` when `placed` is absent (older app); the Team panel's
  member click focuses the member
- push `examples/plugin/sdk/types.ts` to the public repo `BronOS/cc-cockpit-plugin-example` before the release
