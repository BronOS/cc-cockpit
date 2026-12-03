---
worth: yes
where: scripts/build-kit.mjs:38
added: 2026-12-03
---
# `npm run build:kit` gives other bytes in a worktree

esbuild writes a module-path comment above each bundled module (`// ../node_modules/mdurl/index.mjs` in
`kit/dist/cc-kit.js`). In a worktree whose `node_modules` is a symlink to the main checkout's, esbuild follows the
link and the comments become `// ../../../../node_modules/...`, so the committed `kit/dist` and `SHA256SUMS` differ
from a build in the main checkout. Then `test/unit/kit-build.test.ts` fails in every worktree. In run 003 the first
master CI failed on a kit built in a worktree. In team run 006 every dev report re-explained the "known kit-build
failure", and the lead had to rebuild the kit in one checkout before each vendoring.

Fix: make the bytes independent of the checkout, then check that the main checkout and a symlinked worktree give the
same `SHA256SUMS`. Two ways:
- `preserveSymlinks: true` in `build-kit.mjs`;
- drop the per-module path comments (esbuild has no switch for those alone; a post-step that strips
  `^\s*// .*node_modules/` lines is enough).

A kit change would then re-vendor every plugin once, since the bytes change.
