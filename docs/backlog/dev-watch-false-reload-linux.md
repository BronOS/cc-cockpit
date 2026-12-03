---
worth: yes
where: src/main/plugins/dev-watch.ts
added: 2026-12-03
---
# The dev watcher reloads a linked plugin on Linux with nothing changed

In team run 006 (mail window v2) QA and a dev both saw a linked plugin reload about 2 s after `ccc plugin link`, with
no file changed. The reload closed fixture overlays (they looked like a lost type-button answer, U1) and, after it, a
reloaded provider answered `[]` or had forgotten hand-overs it was given before. Seen on Linux only. Find what the
watcher reacts to (an mtime the link itself touches, an editor or `git` write, inotify on the symlink) before changing
it; the "reloaded provider forgets" half may need its own fix in the host (state lost across a dev reload).
