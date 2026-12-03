---
worth: later
where: kit/src/original.mjs
added: 2026-12-03
---
# If both CSP walls of the Original frame ever failed, a mail script could beacon out over WebRTC

The Original frame runs one kit script (`allow-scripts`, opaque origin) under two CSPs that allow only that file
(0.31.0). Not reachable today. If both walls failed, a mail's script could reach the network over WebRTC, which no CSP
here blocks, and over web access read the `/p/<token>/` path from its own CSP and script `src`. Consider Electron's
WebRTC IP handling policy for plugin frames, or a permission handler that refuses media/RTC in overlays (review R6-6,
team run 006).
