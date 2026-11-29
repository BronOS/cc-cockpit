---
worth: yes
where: src/host/services.ts:453
added: 2026-11-29
---
# a collector's onChange runs after its own spec is gone, and its providers() throws

`deactivateAll` and `unload` (`src/host/loader.ts:451`, `:461`) remove every plugin's spec before any plugin's
`deactivate` runs. Each `removeSpec` queues an `onChange` (`notifyChange`, a microtask), and a collector whose
listener is still live runs it in that gap. Its `set.providers()` then reaches `checkCollector`, which finds no spec
for the collector itself and throws `plugin <id> does not declare service "<name>" in services.uses`. It is logged at
every host restart and window close (seen in team run 004 with Inbox collecting `inbox-annotate` and FM providing
it), and a plugin that reads the throw as "no providers" drops its whole set. Inbox did exactly that until it was
fixed on its own side (cc-cockpit-inbox 994eb31: a failed read keeps the set). Any other collector written from the
guide would hit it too.

Fix in core, either: `notifyChange` skips a subscriber whose consumer has no spec any more, or `removeSpec` ends
that consumer's change (and event) subscriptions. Test: setSpec two plugins, `useAll` + `onChange` in one, remove
both specs, expect no listener call that throws. The guide's collector text could then drop any advice to catch it.
