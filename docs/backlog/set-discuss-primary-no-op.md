---
worth: maybe
where: src/sdk/types.ts, src/host/ctx/ui.ts, src/main/overlays/overlay-manager.ts, plugins/reviewer
added: 2026-12-03
---
# `handle.setDiscussPrimary` changes nothing now

Discuss with Claude is always the overlay header's accent button (the mail window's mock-up), so
`setDiscussPrimary(on)` is accepted and ignored: the host still sends it, main still keeps `discuss.primary`, the
renderer no longer reads it. The bundled Reviewer still calls it to say a note exists, a signal that is now lost.

Options: deprecate it in the guide and SDK types with a removal release (as `annotate` went), then drop the host
method, the `overlay.discussPrimary` call, main's field and its tests; and decide whether the Reviewer wants another
way to say "there is something to send" (a pressed toggle, a count on its own button).
