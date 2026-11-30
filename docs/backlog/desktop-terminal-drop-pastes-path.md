---
worth: yes
where: src/renderer/tabs/terminal-drop.ts:38
added: 2026-11-30
---
# a file dropped on a Claude or shell tab in the desktop window does nothing

Oleg (2026-11-30): "i can not drop file into chat with you, looks like our TTY does not supports it". On the local
desktop window `takesUploads` is false, so a Finder drop on a terminal tab falls to `cancelUnhandledFileDrops` and is
cancelled; design-upload.md left it out on purpose ("Local desktop: remote only"; §12 "Not in this version: … a terminal
drop pasting a local path"). Every terminal app pastes the dropped file's path, and people expect it, above all for
screenshots into Claude.

What it needs, smaller than an upload because nothing is copied: the dropped `File`'s path from Electron
(`webUtils.getPathForFile`, exposed by the preload; the renderer has no path otherwise), escaped as the upload paste
escapes it (design-upload §4.3: backslash before space and shell characters, a path with a control, bidi or invisible
character never pasted), pasted as the person's own input (bracketed when the terminal is in that mode, no Enter), so
it counts like Cmd+V (the tab becomes `typed`; no `waiting` gate, since nothing comes back later, unlike an upload).
Folders paste their path too (a terminal app does), unlike uploads. Plugin command tabs, page tabs and the Terminal
panel's rule stay as uploads have them. Checks: the e2e drop on a desktop Claude tab (Playwright's `dispatchEvent` of
a `DataTransfer` cannot carry a real path: a unit test of the path step plus a hand check with a real Finder drop),
and whether Claude Code attaches an image from the pasted path (it does in Terminal.app).
