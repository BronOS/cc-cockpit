# Annotate

Opens Claude's last reply in a large overlay so you can answer it piece by piece: select a passage and
pick **Note** to attach a note to it ("this part needs this change", "my answer to that question"; the passage
stays highlighted), add a note on the whole reply at the foot of **Notes**, then press **Discuss with Claude**.
Your notes go back to Claude, each quoting the passage it is about.

## How

- The **Annotate last reply** button in a Claude tab's terminal (bottom right, shown while the pointer is
  over the terminal).
- The command **Annotate: Annotate last reply** in the palette, on the window's selected Claude tab.

In the overlay:

- Select a passage for **Ask about this**, **Note** or **Discuss** (on a passage with no note yet, Discuss opens
  the note box first; once the note is added, the send popover opens on the reply's own tab).
- **Notes** and **Ask** in the header open a drawer on the right: your notes (with the field for a note on the
  whole reply) and a side chat about the reply.
- **Discuss with Claude** in the header sends straight to the reply's own tab (queued while Claude is busy; when
  that tab is gone or not ready, it lists the Claude tabs to pick from instead). Its ▾ lists the Claude tabs,
  the reply's tab first, and New Claude session.

Clicking again during the same turn brings its overlay to the front with whatever Claude wrote since; your notes
and the Ask chat stay. Notes are kept per turn across Esc and restarts until Discuss sends them.

## Limits

- The terminal button is on the owner's desktop window only; the command works everywhere (browser views too).
- The reply is read from Claude Code's transcript (`$CLAUDE_CONFIG_DIR`, else `~/.claude`, `projects/*/<session>.jsonl`),
  so the tab needs a session that has written some text. The last 8 MiB are read: a longer turn shows its end.
- "Last reply" is every text Claude wrote since your last prompt (task notifications and hook feedback do not
  start a new one); tool calls are left out, and a block written after one is marked.
- Owner only: a reply is private to the owner. Guests do not see Annotate by default; if you show it to them
  (Settings › Plugins), a guest's run of the command is refused and a guest's copy of the overlay is hidden from it
  when it connects, so it is never sent the reply.
- Notes of the 200 most recently opened replies are kept; older unsent ones are emptied.
