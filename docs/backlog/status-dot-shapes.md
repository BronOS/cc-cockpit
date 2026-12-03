---
worth: yes
where: src/renderer/status/StatusDot.tsx:11
added: 2026-12-03
---
# Status marks by shape, not only colour

Oleg (2026-12-03, tab groups run): status marks should use distinct shapes, as the tab groups mock-up
(`docs/mockups/tab-groups/index.html`) draws them: ● waiting, ◌ working, ▲ needs permission, ○ idle. Today `StatusDot`
is a dot that differs mostly by colour (green; blue with a ring; orange), and Oleg finds near colours hard to tell
apart. One change to the shared `StatusDot` so every surface gets it: the strip, a group's ▾ member list, the close
dialog's member list, the Sessions panel and strip (cockpit.sessions draws its own: check it), Ctrl+Tab.

Kept out of the tab groups run because `StatusDot` is shared core outside that run's files.
