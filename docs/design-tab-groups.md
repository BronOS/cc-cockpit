# Tab groups: one strip tab per group or split

Status: implemented (team run 007, 2026-12-03); §11 "As built" overrides the sections before it where they differ, and
§12 (a split as a member of a tab group, decided after trying the build the same day) overrides G4, G8 and everything
before it where they differ.
Designed with Oleg on 2026-12-03. It replaced the backlog item `docs/backlog/one-tab-groups.md` (deleted when this was built)
(2026-11-27), whose "one grouping concept" Oleg dropped in favour of the two kinds below. The visual spec is the
approved mock-up `docs/mockups/tab-groups/index.html` (open it with `ccc browser open`); §9 lists where this design
departs from it.

## 1. Why

A team run or a split of several tabs fills the strip with tabs nobody clicks. Today a split takes a bracketed segment
with one strip tab per member (`renderer/tabs/strip-groups.ts` `stripRuns`, `TabBar.tsx:676-725`). Oleg: "one tab of
whole group with dropdown icon with tabs in group, this will save tons of space".

## 2. Decisions (Oleg, 2026-12-03)

| # | Decision |
|---|---|
| G1 | A new kind, the **tab group** (internally a *stack*): one strip tab whose body shows **one member** at a time. Picking a member from its ▾ list or with Ctrl+Tab **replaces** the shown member. A group is never shown side by side; ten members side by side is unreadable, and whoever wants a split makes one. |
| G2 | **Split** stays as it is (panes, dividers, zoom, drag-to-edge), but it too takes **one strip tab** with a ▾ list. Picking a member there only moves the focus to its pane. |
| G3 | Ctrl+Tab lists every member of either kind as a normal entry. |
| G4 | A plain tab's menu gets **Group ▸**: the other plain tabs (a new group of the two) and the existing groups (join). Splits are not listed: a split is joined with Split ▸. *Reversed (§12): Group ▸ lists splits, and a whole split joins as one member.* |
| G5 | A member's menu gets **Ungroup** (it replaces today's "Move out of group"): the tab becomes a plain tab, placed right after its old group or split. |
| G6 | Closing a group or split tab closes **every member**, after one confirmation that lists them. |
| G7 | "Show beside ▸", "Split right" and "Split down" merge into one **Split ▸** submenu: New tab → right / below, then each other tab → right / below. |
| G8 | A tab is in a group, in a split or plain, never two at once. Split ▸ on a group member takes it out of the group first. *Reversed (§12): it stays in the group as a split member.* |
| G9 | A plugin may open a **new** tab into a group (new SDK option, §7); it never moves an open tab or changes what a group shows. bronos.team then opens its members into the lead's group instead of a split (its own repo, after this). |
| G10 | Which member a group shows is **per view**, like a split's focus today. |
| G11 | Cmd/Ctrl+1…9 count strip tabs: a group or split is one. |
| G12 | Plugins' `beside` still makes a split; `panesPerGroup` and the size check apply to splits only. A group holds at most 16 members. |
| G13 | A browser view streams only the member a group shows, not every member as for a split. |
| G14 | The group-level items are **Rename group…**, **Ungroup all** (today's handle "Ungroup", which dissolves) and **Close all**. Splits keep **Equalize** too. |

## 3. What the person sees

**The strip.** Each strip tab is a plain tab, a group or a split:

- Group: `❐ ● Lead ▾ 3 ✕`. The ❐ glyph marks a group. The dot is the shown member's status. The name is the group's name,
  plus ` · dev-1` when the shown member is not the first. `▾ 3` opens the member list.
- Split: `◫ editor + shell ▾ 2 ✕`. The ◫ glyph marks a split. The label is the person's name for the split, else its
  members' names joined with ` + `, cut with an ellipsis past the tab's width.
- An alert mark `!` on `▾ n` when a member the view does not show needs permission, and only then (Oleg: waiting for
  input does not count, as settled at spec review in §9; unsaved files, unseen edits and held room messages show on the
  member's ▾ row, not as `!`). The tab
  itself carries the shown member's own marks as a plain tab does. It is a
  shape, never only a colour (role 6 of today's handle; Oleg finds near shades hard to tell apart). A split shows it
  for any member while the split is not the active strip tab. The tab's accessible description names each such member
  in words, as `handleWords` does today.
- The ✕ closes the whole group or split (G6).

**The ▾ list** (a menu anchored to the strip tab): a header (`❐ Group "Lead"` or `◫ Split`), then one row per member:
status mark, name, status in words, the person's flag colour if any, `· shown` (group) or `· focused` (split) on the
current one, and a ✕ that closes that member alone (the usual one-tab confirm). Below: Ungroup <current member>,
Rename group… (both kinds), Equalize (split), Ungroup all, Close all (n tabs)….

**Right-click on a group or split tab** opens the shown or focused member's own tab menu (Rename, Split ▸, Move to
Terminal panel, rooms, plugin toggles, Share, Flag, Close, as for a plain tab, with Ungroup in place of Group ▸),
followed by a "Group" section with the same group items as the ▾ list. The per-tab items must stay reachable now that
a member has no strip tab of its own (§9).

**The body.** A group draws the shown member alone, at the full area, with no pane header: exactly a plain tab. A
split draws as today.

**Ctrl+Tab** (MRU, `tab-switcher.ts`): every member is its own entry, with a quiet hint `❐ in group "Lead"` or
`◫ in split`. Picking a group member shows it in its group; picking a split member focuses its pane.

**Closing confirm** (G6): `Close the group "Lead" and its 3 tabs?` with the member list and their statuses, a warning
when any is busy, and a button that says `Close 3 tabs`. It is today's group close (`closeGroup`,
`close-confirm.ts` `closeGroupQuestion` and `groupCloseTargets`) reworded, and unsaved page members still ask.

## 4. Data model

- `TabGroup` gains `kind?: 'stack'` (`shared/tab-groups.ts`). Absent means split, so every saved record and every
  `groups.changed` from an older page reads as today: no migration.
- A stack's `root` is a one-level `row` of leaves in member order. Its `sizes` are kept equal and ignored. This keeps
  the "root is a split, at least two leaves" invariant and every walk (`leavesOf`, `groupOf`, `contiguousOrder`,
  `restoreGroups`) unchanged. `canonGroup` (`shared/tab-groups.ts:529`) and `projectGroups` (`:868`) copy `kind`.
  Canonicalising a stack flattens any nesting a hand-edited record carries and drops it past 16 leaves.
- `GROUP_CAPS` gains `maxStack: 16`. `maxPanes` 8 and `maxDepth` stay the split caps.
- Membership is shared and saved (`ProjectRecord.tabGroups`, through `TabRestorer` as today). The shown member is per
  view and never saved (G10, as zoom, D13). A view shows its `lastFocus` member of the group (TabsPane already keeps
  `lastFocus` per group, `TabsPane.tsx:809`), else the first.

## 5. Main

- `TabGroups` (`main/tabs/tab-groups.ts`) gains `stack(projectId, intent)`. The intent is `{ tabId, with }` (a new group `[tabId, with]` where
  `tabId` stood, unnamed: its label is its first member's title until the person renames it) or `{ tabId, into }` (join a group). Refusals: either tab unknown or in
  another project (one `unknown-tab` answer, as `place`), a tab not a pane kind or docked, `tabId` already grouped or split,
  `into` not a stack, the stack full. It publishes one snapshot as every op does.
- `remove` (Ungroup), `dissolve` (Ungroup all), `rename` and `reorder` with `block` work on both kinds. A member's plain
  `reorder` no longer happens from the strip (it has no member tab), so it only matters for a `ccc`/plugin caller.
- The person's `place` and `createBeside` (Split ▸, New tab → right/below and its chords) given a stack member, as `tabId`
  or as the anchor, take it out of its stack in the same step (G8). A plugin's naming a stack member is refused
  (`in-stack`, `placed: false`). `resize` refuses a stack.
- `tabClosed` / `removeLeaf`: a stack left with one member dissolves as a split does.
- `panesFit` and the geometry checks skip stacks. `joinOrder` returns `[tabId]` for a stack member (G13). When the shown
  member closes or leaves, the next member is selected and reported like a plain tab's successor (not keys-off, as a
  split's), so a browser view joins it.
- Every group normalizes with its own cap: `maxStack` for a stack, `maxPanes` for a split (today all use `maxPanes`).
- New invoke channel `groups.stack`: `REMOTE_CLASS` `yes` (a browser may rearrange, as every `groups.*`), `GUEST_CLASS`
  `no` (as `groups.place`), in the same change.

## 6. Renderer

- `stripRuns` makes one entry per group. TabBar draws a group's entry as one tab element carrying the shown or focused
  member's `data-tab-id`, so drop hit-testing (`othersOf`), the flag hint and reveal keep working on it. The bracketed
  segment, the handle and `leftSegment` (dragging a member out) go: Ungroup replaces dragging out.
- Dragging a group or split tab moves the whole block (`tabs.reorder` with `block`, the handle's drag today). Dragging it
  below the strip into pane mode is not offered, and a tab dragged into pane mode gets no drop zones over a stack's
  body (Group ▸ and Split ▸ are the ways in).
- Drag positions in the strip are strip-entry positions, mapped to tab-order positions by one pure helper before
  `tabs.reorder` (today they count `[data-tab-id]` elements, one per member).
- `paneView` (`renderer/state/groups-state.ts:151`) reports a stack in its own field, never as `group` (SplitArea and the
  pane commands would tile it), with `visible: [member]`: the active tab when it is a
  member, else the view's last shown one. `frameBoxes` and `PageTabArea` already draw one visible page pane at the full
  area. The `selected` reducer's unzoom (`tabs-store.ts:376`) does not apply to stacks.
- Overflow list ("all tabs"): one row per strip tab, members indented under it.
- Cmd/Ctrl+1…9 (`panel-keys.ts:57`, `TabsPane.tsx:1718`) index strip entries. A group or split entry selects its
  last-focused member.
- The Split ▸ submenu (G7) replaces the three items at `TabBar.tsx:~900-935`. Its tab list leaves out group members (G8).
- Group ▸ (G4): `groups.stack`. Ungroup: `groups.remove`. Ungroup all: `groups.dissolve`. Close all: today's
  `closeGroup` with the reworded question.

## 7. Plugins

- `OpenBeside` (`sdk/types.ts:741`) gains `into?: string`: a tab of this window. The new tab joins that tab's group, or
  makes a new group of the two when the anchor is plain. It is never shown and never focused, `focus: true` included: the group keeps showing what it showed in every view
  (G9). `ctx.rooms.open` takes `into` as well (bronos.team opens members through it). `into` and `beside` are exclusive (both given: refused before the open budget is
  spent, as an unknown `beside`). `placed: false` when the anchor closed meanwhile, is in a split, or its group has 16
  members. `HostApi.placement` (`host-api.ts:2005`) checks the anchor as for `beside`. An older app ignores `into` and
  answers without `placed`, which is the plugin's signal to fall back.
- `beside` keeps making splits, with `panesPerGroup` and the size check (G12). A `beside` naming a group member as
  anchor answers `placed: false`, a plain tab.
- The guide (`src/cli/guide/*.md`) and `examples/plugin/sdk/types.ts` get `into` in the same change (drift tests). The
  public example repo needs the types push before a release.
- bronos.team: open members with `into: lead` instead of `beside`, and let the Team panel's member click focus the member
  (which shows it in the group). That is a separate change in `cc-cockpit-team`, after this ships.

## 8. Web, guests and restore

- Browser views: G13, through `joinOrder`. A group's ▾ and strip tab are the same React code in a browser view.
- Guests: a stack is a group. `projectGroups` already drops members a guest may not see, and a stack left with one
  visible member is drawn as a plain tab for that guest. Group ▸, Ungroup, Ungroup all and Close all are refused to
  guests (`groups.*` writes are `no` today, and the close of a tab is the owner's). A write guest's tab menu shows none of
  them.
- Restore: `kind` round-trips through `restoreGroups`. The desktop shows the first member of each group after a
  restart, since the shown member is not saved (G10).

## 9. Departures from the mock-up

- Right-click on a group or split tab opens the shown member's own tab menu plus the group items (§3). The mock-up shows
  only the member list there, which would leave Flag, Rename, rooms, toggles and Share out of reach for members.
- The ▾ list rows carry a ✕ (close that member) and the person's flag colour. The mock-up has neither.
- Group-level items read Ungroup all and Close all (G14). The mock-up has no Ungroup all.
- The mock-up's Split ▸ stands alone beside the old items. Per G7 it replaces Split right, Split down and Show beside.

Settled at spec review (2026-12-03):

- Marks: a group or split tab carries its current member's own marks as a plain tab does; the others' marks are on
  their ▾ rows. A split's tab has no status dot (as the mock-up); a tab group's has the shown member's.
- The `!` on ▾ is raised only by a member this view does not show that **needs permission** (Oleg: waiting does not
  count): a tab group's hidden members, every member of a split that is not the active strip tab, and a zoomed split's
  hidden panes even while it is.
- Split ▸ › <other tab> › right / below brings that tab beside the right-clicked one, which stays (Oleg).
- The plain tab menu keeps its other items; Split ▸ is followed by Group ▸ on a plain tab or Ungroup on a member.
- Words: the ▾ list's header `❐ Group "<label>"` / `◫ Split` (with its name when named); the current row says
  `· shown` in a tab group and `· focused` in a split; a split's rename is **Rename split…**; the close item is
  **Close all (n tabs)…**.
- A zoomed split shows ⤢ on its tab ("zoomed, n hidden" in its description), where the old handle said
  "zoomed (n hidden)".

## 10. Tests (sketch; what was written is in §11)

- Unit: `canonGroup`/`restoreGroups` keep `kind` and flatten a stack; `TabGroups.stack` refusals and caps; `place` takes a
  member out of its stack; `joinOrder` and `panesFit` for stacks; `paneView` for a stack; `stripRuns` one entry per
  group; the alert mark's words; Cmd+N over strip entries; `HostApi.placement` with `into`; `GUEST_CLASS` and
  `REMOTE_CLASS` rows (typecheck).
- e2e: Group ▸ makes a group and the strip loses a tab; ▾ and Ctrl+Tab switch the shown member; Ungroup; Close all with
  its confirm; a split drawn as one tab whose ▾ moves focus; a browser view joins only the shown member; a plugin's
  `into` opens hidden and unfocused.

## 11. As built

- **Model** (`shared/tab-groups.ts`): `TabGroup.kind?: 'stack'`, `isStack`, `stackWith`, `stackJoin`, `stackSuccessor`;
  refusals `grouped`, `not-a-stack`, `stack-full`, `in-stack`. `place` takes a stack member out of its stack before
  placing it for the person and refuses a plugin's (`in-stack`).
- **Main** (`main/tabs/tab-groups.ts`): `stack` (the `groups.stack` channel: REMOTE_CLASS `yes`, GUEST_CLASS `no`),
  `createInto` (a plugin's `into`), `joinOrder` of a member is the member alone, `departedPanes` of a member is its
  successor. Every snapshot change hands `groupsChanged` the candidates of each tab that left a stack, decided by the
  snapshots' shape (the stack still there, or the tab gone: closed or moved to the Terminal panel → the other members
  still open, next then previous, nearest first; the stack gone with the tab open in the main area → none), and
  `WebConnection` joins, for a browser view that had that tab selected, the first candidate that view may see (a
  guest walks past the members hidden from it, as its page does). A selected tab that closes with no successor (the
  last of a group closed by Close all) moves the view to the page's pick instead, since a page left keys off reports
  no selection: a split's pane that took its space (`paneCloseOf`, read before the close; `tookItsSpace` now lives in
  `shared/tab-groups.ts`), else the neighbour; never while the window closes. `index.ts` runs the groups' close before
  the views' for this. A guest's candidates and pane are worked out over the `projectGroups` its page gets, and an
  exit's focus takes a member's candidates in order (the first the view sees). The dock path tells `remove` the tab
  is on its way to the panel, so it counts as gone before `setDock`.
  Test hook `__ccTest.viewFollows` lists what each browser view selected and streams.
- **Renderer**: one strip tab per group (`stripRuns`, `stripTabWords`), the ▾ list (`member-list.ts`), the tab menu's
  Split ▸ and Group ▸ / Ungroup (`tab-menu.ts`), the group close question (`close-confirm.ts`), the switcher's hints,
  a stack drawn as one full-area pane (`paneView`), `selectionAfterSnapshot` with the same shape rule as main. The
  commands were renamed: Ungroup (was Move Pane Out of Group), Ungroup All (was Ungroup Panes), New … in Split (was
  New … in Group).
- **Plugins**: `into` on `ctx.sessions.open`, `openShell`, `openCommand` and `ctx.rooms.open` (`OpenBeside.into`,
  `besideOf`, `HostApi.placement`); `placed: false` when the anchor is gone, in a split, in the Terminal panel or its
  group has 16 members; a placed `into` is never selected (`pluginFocus`). `no-plugin-group-edits.test.ts` forbids
  `groups.stack` on the plugin side and pins the one `createInto` call.
- **Behaviour worth knowing**: while a view's keys are off the strip marks no tab as selected (the existing rule), so a
  tab kept after a change elsewhere shows in the area but not outlined in the strip. A browser view keeps streaming
  every tab it once joined until it goes (`ViewTerminals` never leaves a tab on a selection change); "only the shown
  member" means a member it never showed is never joined.
- **Tests**: unit tests beside each part (`tab-groups.test.ts`, `tab-groups-service.test.ts`, `host-api.test.ts`,
  `host-sessions-into.test.ts`, `exit-focus.test.ts`, `web-protocol.test.ts`, the renderer's `strip-groups`,
  `member-list`, `tab-menu`, `tabs-store-groups` tests); e2e `test/e2e/tab-groups.spec.ts` (Group ▸, ▾ and Ctrl+Tab,
  Ungroup, Close all, a split's ▾, the `!`, a drag past a group, a plugin's `into` through the fixture plugin
  `test/fixtures/plugins/group-into`, and a browser view's join, successor and kept tab), and the split specs moved
  to the one-tab strip. The e2e ran on Linux only.

## 12. A split as a member of a tab group

Oleg, 2026-12-03, after trying the build: a split can be a member of a tab group. The brief had this as a non-goal; it
reverses G4 (splits not listed in Group ▸) and G8 (Split ▸ takes a member out).

**Model** (`shared/tab-groups.ts`)
- A tab group's row children are its members: a tab (a leaf) or a *split member*, a pane subtree drawn with the split
  rules when shown. The split stops being its own `TabGroup`; there is no new `kind`. A tab is still in one
  `TabGroup`, so `groupOf` keeps one answer and `leavesOf` still lists every tab (contiguity, restore, projection).
- Helpers: `membersOf`, `memberOf`, `isSplitMember`, `memberTab` (a member's first pane in reading order: the tab that
  stands for it, so the page and main agree without the page's memory), `groupDepth`.
- Canon (`canonStack`): a child split is a split member, canonicalised with the split rules from its own root (depth
  counted from there). There is no nested tab group: a nested node in a tab group's row is always a split member. A
  split member left with one pane is that tab. A tab group left with one member is that tab, plain, or that split as
  its own split group (a fresh group id; the tab group's name goes). A split member keeps its node id while it stays a
  split, a lifted lone child included: the page keys a member's zoom and remembered pane by it.
- Caps: 16 **tabs** per tab group, each pane counting one (`maxStack` counts tabs; counting members would let one group
  stream 128 tabs), 8 panes per split member, `maxDepth` per member. The `▾ n` count is members; the cap, Close all and
  the close question count tabs.
- Saved tab groups of tabs only read as before. An older app reads a tab group holding a split as a nested split,
  clamped at 8 panes.

**Ops**
- Group ▸ on a split: `groups.stack` takes `{ group, with }` (a new tab group of the split and a plain tab) and
  `{ group, into }` (the split appended to a tab group), `stackSplit`. The split's own group goes in the same snapshot,
  its root (and id) becomes the member, its block moves as one, its name is dropped. Two splits in one group are fine.
  Refused: `grouped` for a tab group named as the split or a tab already in a group (a pane of a split member too),
  `not-a-stack` for `into` a split, `stack-full` past 16 tabs.
- Split ▸ on a member (the person's `place`, `createBeside` and drops): the member stays in the group. A tab member
  becomes a split member of the two in place; a pane of a split member gets the tab beside it inside that member. The
  placed tab leaves wherever it was first; a sibling member of the same group becomes part of the split member (no new
  tab, so it is allowed at the cap). Refused past 16 tabs (`stack-full`), 8 panes (`full`) or the depth (`too-deep`). A
  plugin's is still refused (`in-stack`).
- Ungroup on a pane of a split member (`groups.remove { tabId }`): the tab leaves the whole group, a plain tab right
  after the block; its member keeps the rest or becomes a tab member. **Ungroup split** (`groups.remove { member }`, a
  split member's node id, `removeMember`; no new channel): the split leaves as its own split group right after the
  block, with the same id. Ungroup all (`dissolve`): tab members become plain tabs, split members splits. Close all
  closes every tab after one question.
- `groups.resize` moves dividers inside a split member and refuses the group's own row.

**Views and successors** (`main/tabs/tab-groups.ts`, `web/connection.ts`)
- A view's selection stays a tab id; the shown member is the one holding it. Showing a split member draws its tree with
  the split rules (focus, zoom, dividers, drop zones into that member).
- `joinOrder`: a pane of a split member joins every pane of that member, the selected one first; a tab member joins
  alone (G13).
- `stackSuccessor` and `successorsOf` walk members, next then previous, each named by its first pane still open (for a
  guest, the first it may see, through `projectGroups`). A pane leaving a split member that stays in the group follows
  the split rule instead: closed, the view shows the pane that took its space inside that member (`paneCloseOf`), and
  an exit's focus picks among that member's panes by the view's most recent use; Ungrouped elsewhere, the tab stays
  shown. A member collapsing to one pane keeps that pane shown. The whole split member leaving (Ungroup split) moves a
  view on it to the next member; the tab group dissolving around it keeps the split shown. Keys follow the usual rule:
  off when done elsewhere.

**Plugins**: `into` naming a pane of a split member appends a tab member to that group (`placed: false` past 16 tabs);
`beside` on any member of a tab group, a split member's pane included, opens plain. `no-plugin-group-edits.test.ts` is
unchanged: plugins still only add new tabs.

**The page**: a split member's ▾ row reads `◫ A + B` (its panes' titles) with its panes' marks; picking it shows the
split at the pane last focused there in this view, else its first. Its row menu has Split ▸, Equalize, Ungroup split and
Close split… (n tabs). Group ▸ on a plain tab lists splits too; a plain split's pane menu has **Group split ▸**, which
moves the whole split. Members are not reordered inside a group, and nothing moves between groups.

**Tests**: `tab-groups.test.ts` (canon, caps, the ops, kept ids, the seeded op runs with the split forms),
`tab-groups-service.test.ts`, `ipc-router.test.ts` (the intent shapes), `web-protocol.test.ts` (a browser view with the
real `TabGroups`), `host-api.test.ts` (`into` a pane of a split member), e2e `tab-groups.spec.ts` ("a split as a member
of a tab group").

## 13. Additions after the try-out (Oleg, 2026-12-03)

- **▾ rows for a split member** (R44): a `◫ Split` heading row (`data-member-split=<node id>`: click shows the split at
  its remembered pane; right-click is the split's menu; its ✕ and Delete are Close split…, owner only) and one indented
  row per pane (`data-member-row=<tabId>`: an ordinary member row; click shows the split focused on that pane;
  right-click is that tab's menu, the list stays). This replaces §12's single `◫ A + B` row.
- **No visible `· shown` / `· focused`** on any ▾ row (R48): the current row is marked by weight and background; the
  words stay in the accessible names (`focused` only while the pane has the view's keys, else `shown`). The shown
  split's heading is bold.
- **Pane header drag** (R45, `SplitArea.tsx` `useHeaderDrag`, `groups-state.ts` `headerDropAllowed`): a drag of a
  pane's header bar past the threshold moves it to another pane's edge zone **in the same tiling** (its split or split
  member), through the person's `groups.place`; same zones and preview as the strip's pane mode. A release without a
  move is the click (picks the pane and focuses it); the press itself takes nothing, so the keys stay where they were
  and a drop selects the moved pane only if it had them. Cancelled by Esc (captured), a lost pointer capture, the pane
  leaving what is shown, or the area unmounting. Owner only (`allows.arrange`); no drag from an interactive element;
  the header is not selectable or natively draggable.
- **`groupName` on `into`** (R47): a plugin's open may name the tab group **its own open creates** (a plain anchor),
  checked like a tab name (1-60 characters, no control characters) in the host and again in HostApi before the open
  budget; applied in the same `TabGroups` op; never renames an existing group; nothing when not placed. bronos.team's
  default "Tab group" layout passes the team's name.
