---
worth: yes
where: test/unit/terminal-mirror.test.ts:1395
added: 2026-12-03
---
# terminal-mirror unit test flakes on macos-15 in the release run

`ViewTerminals > forgets a closed tab, leaves and rejoins, and sends nothing once disposed` failed in the v0.32.0
release run (GitHub run 47211240613, macos-15) with `TypeError: Cannot read properties of undefined (reading
'snapshots')`, though the same commit passed `ci` on macos-15 minutes before and the whole unit suite passes on Linux.
The test reads a mirror's snapshot state that is not there yet on a slower runner: a timing assumption. Make it wait
for the state it reads (or await the worker step) instead of assuming it is there. The release run was re-run once.
