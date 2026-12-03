---
worth: later
where: src/host/overlay-buttons.ts:121
added: 2026-12-03
---
# A withdrawn type button can still run, and a click is not tied to the label shown

Two old behaviours found by review round 4 in team run 006 (both the same at 0.30.1):
- The disposer of `ctx.overlay.buttons` removes the registration but not its stored runs, so until the next ask a
  click can run a provider the plugin withdrew. Fix: drop that registration's runs and re-ask.
- When main's ask times out (2 s), main keeps the older answer while the host stored the newer call's runs; a
  provider that reuses a button id for another action then runs the new action under the old label. No first-party
  provider reuses ids this way. Fix: carry an answer generation with the click and refuse a mismatch.
The plugin's own code is involved either way, so no trust line is crossed.
