---
worth: later
where: src/renderer/overlays/OverlayToolbar.tsx
added: 2026-12-03
---
# The overlay header pushes ✕ off screen at phone width

At a phone's width (a browser view, ~390 px) the mail window's header (title, the Issue | The mail switch, Discuss ▾,
Ask, icons) is wider than the screen and ✕ is cut off; Esc still closes it. Seen in team run 006 QA. Fold more
into ⋯ below a width, or let the header wrap, keeping ✕ always visible.
