---
worth: soon
where: src/main/rooms/room-stop.ts (AUTO_PAUSE_DELIVERIES), the Room dialog
added: 2026-12-11
---
# An "I'm away" allowance so a room does not pause overnight

The room pauses itself after `AUTO_PAUSE_DELIVERIES` (100) pointers with no input from the person. In team run 008
Oleg went to sleep with a standing "release everything"; the room paused near the end, so the last QA and security
re-checks of two fixes were done by the lead and codex instead of the members.

Idea (Oleg: "good idea"): in the Room dialog the person sets an allowance before leaving: N more deliveries, or until a
time. It is the person's alone, like Pause and Resume (shell page only, never a host API, hook or `ccc` path), shown
in the dialog while it runs, and the loop guard still applies once it is spent. Keep the per-tab Stop cap as it is.
