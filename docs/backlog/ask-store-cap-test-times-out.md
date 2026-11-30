---
worth: yes
where: test/unit/ask-store.test.ts:60
added: 2026-11-29
---
# ask-store's cap test times out on macOS

`AskStore > caps: the oldest turns go first; past the key cap the least recently used key goes` fails with "Test
timed out in 5000ms" on master (97e22fc9), alone and in the full suite, on an M2 Max (seen in team run 005, where it
was first reported as failing "on master too"). The loop puts `ASK_STORE_MAX_KEYS + 1` keys through a real store, and
each `put` writes the file, so the test's time grows with the cap and the disk. Either the store writes once per put
where it could debounce, or the test needs a smaller cap injected or a longer timeout; find out which before changing it.
