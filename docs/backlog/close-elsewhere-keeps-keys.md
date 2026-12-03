---
worth: ask
where: src/renderer/state/tabs-store.ts (`closed` reducer, plain branch)
added: 2026-12-03
---
# A plain tab closed from another view leaves this view's keys on the neighbour

Raised by codex in the tab groups run (run 007, review 3; pre-existing). When a plain tab this view shows is closed
from another view (another screen, a plugin, an exit nobody typed here), the page slides to the neighbour with the keys
still on, so the person's next keys go to a Claude they did not pick. Groups and splits go keys-off in that case (R12,
D3: "nothing done elsewhere moves a view's keys"). It also catches a guest who sees one member of a group as a plain
tab. Decision for Oleg: should a plain tab's close elsewhere go keys-off too?
