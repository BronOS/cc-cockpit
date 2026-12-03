---
worth: later
where: kit/src/original-frame.mjs
added: 2026-12-03
---
# The measured Original frame: a 15 px strip and a sideways bar at the far end

Two rough edges of the kit's measured Original frame (0.31.0, team run 006 QA, accepted):
- A mail whose layout uses `height: 100%` can leave a ~15 px strip below it after the window is narrowed and widened
  again (the measure includes a scrollbar's height that later goes).
- A wide long mail (wider than the column) gets its sideways scrollbar at the very end of the frame, so it is out of
  sight until the person scrolls to the bottom.
Also from review (nits): toggling the drawer faster than once a second can leave white under the mail for a moment;
`MAX_HEIGHTS_PER_LOAD`'s name and comment are stale.
