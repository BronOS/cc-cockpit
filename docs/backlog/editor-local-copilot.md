---
worth: later
added: 2026-11-29
---
# editor: a free local copilot (ghost-text completion) in the file tab

Oleg's idea (2026-11-29): inline code suggestions in the editor's file tab from a model that runs on the Mac,
so they cost nothing. Parked after one test; he may come back to it.

**Apple's on-device model is not it.** macOS 27.2's Foundation Models (`/usr/bin/fm`, AFM 3 Core, 8,192-token
context, the same model `fm serve` exposes as Chat Completions) was tried on 2026-11-29 on an M2 Max:

- fill-in-the-middle (code before and after `<CURSOR>`): 3 of 3 wrong (ignored `fallback` and invented a
  -100..100 clamp, answered `undefined` inside a `.filter(...)`, nonsense Python);
- whole functions from a signature and doc comment: 1 of 3 wrong outright (`pickIdleTab` returned a boolean),
  the other two loose (`clampPort` accepts 1.5, `parse_duration` uses `re.match` so `"30sx"` passes), and it
  wraps answers in markdown fences against the instructions;
- 0.7 to 1.1 s to the first byte through the CLI, too slow for ghost text on every pause.

It is good at text (one-line mail summaries in about 1.2 s, schema-guided extraction), which is where it goes
instead (an Inbox row description, separate idea).

**What would settle it:** whether a fill-in-the-middle code model is fast and good enough here. Ollama and
LM Studio are installed but hold no code model; the Mac has 96 GB, so Qwen2.5-Coder 7B (a 4 to 5 GB pull) or
larger fits. Run the same three cases through its FIM template and time the first token:
`clampPort(value: unknown, fallback: number): number` (an integer 1..65535 from a number or a numeric
string, else `fallback`), `pickIdleTab(tabs)` (the most recently active tab with `typed` false, the cursor
inside `.filter(...)` before a `.sort` by `lastActive`), and Python `parse_duration("30s" | "5m" | "2h")`
to seconds, `ValueError` otherwise. If most land and the first token comes
well under half a second, the copilot is worth designing.

**Shape if it goes ahead** (not designed): the editor host makes the request (it already owns the processes
and is the only LSP client, design-editor), the page shows the suggestion as CodeMirror ghost text, each
keystroke cancels the pending request, Tab accepts. The backend is a setting (an Ollama or llama.cpp URL; the
Apple model could be one choice and would lose). Only the code around the cursor is sent, and it stays on the
machine.
