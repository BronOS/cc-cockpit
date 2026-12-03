---
worth: maybe
where: src/main/web/guests.ts:678, src/renderer/web/main.tsx:249
added: 2026-12-03
---
# A guest's narrowing reconnect gives the keys to the first tab

Raised by codex in the tab groups run (run 007, review 3; pre-existing, D-30's reconnect path). When the owner docks
the tab a guest shows, the guest's reconnect remounts its page and the first tab of the fresh list (maybe a Claude
tab) takes the keys with no pick by the guest. It should come back keys-off on a neighbour.
