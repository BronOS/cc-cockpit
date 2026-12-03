---
worth: yes
where: src/main/web/connection.ts (no dock handler), src/renderer/state/tabs-store.ts (docked reducer)
added: 2026-12-03
---
# A plain tab or split pane moved to the Terminal panel from another view blanks a browser view

Found by the tab groups run's review (run 007, round 2, outside its range; pre-existing). A browser view shows plain tab
`d`; the desktop moves `d` to the Terminal panel. The browser's page picks its neighbour (`nearestIn`, keys off) and
reports nothing, while main keeps the view's selection on `d` and never joins the neighbour, so the pane is blank until
the person clicks. Same family as the run's F4 (Close all elsewhere), which `WebConnection.terminalClosed` fixed for
closes: a dock from elsewhere needs the same walk (right neighbour, else left, main area, visible to the view).

The same holds for a split pane docked from another view: main's successor walk covers stacks only, so it stays on
the docked tab (`connection.ts`, run 007 review 3).
