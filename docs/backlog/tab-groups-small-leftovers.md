---
worth: maybe
where: src/renderer/tabs/TabBar.tsx, src/renderer/tabs/TabsPane.tsx
added: 2026-12-03
---
# Tab groups: small leftovers from the run 007 review

Nits the last review look accepted (on branch `tab-groups`; they apply once it is merged):
- A ▾ row's tab menu can stay on screen after its list closes, when the view goes keys-off (a close elsewhere).
- When Split ▸ › New tab is refused at the 16-tab cap in the kind chooser, focus drops to `<body>`.
- Unpinned by tests: the cap re-check when the New tab pick is submitted (a race with another view filling the group),
  and the ▾ list not reopening by itself after a selection change (no e2e path changes the selection without a click).
