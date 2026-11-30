---
worth: later
added: 2026-11-30
---
# A plugin cannot mark a service use as optional

`services.uses` has no "optional" flag, so the Plugins page shows a yellow "no enabled plugin in this project provides
service 'X'" on every plugin that only *might* use a service: Speak with Autopilot disabled (`autopilot`), Inbox
without Jev (`jev`). Both work fine without the provider, and the warning tells the person something is wrong when
nothing is. Seen in team run 005 (QA round 2). Settles on: whether optional uses are common enough for a manifest
field (`uses: { "jev": { "version": 1, "optional": true } }` or a separate `usesOptional`), or whether the page should
just word a missing provider of an unused service more quietly.
