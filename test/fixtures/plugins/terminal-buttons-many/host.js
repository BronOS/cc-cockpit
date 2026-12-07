// Fixture plugin for terminal-buttons.spec.ts: 40 terminal buttons, more than one row holds, so the spec can check that
// core draws every one (no cap: the plugin decides how many) and wraps the row upward inside the pane.
exports.activate = (ctx) => {
  ctx.terminalButtons.onClick(() => undefined)
}
