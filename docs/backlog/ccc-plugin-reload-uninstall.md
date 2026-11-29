---
worth: later
where: src/cli/args.ts:456
added: 2026-11-29
---
# `ccc plugin` has no reload and no uninstall

`ccc plugin` offers new, link, unlink, list, config, limits and logs. Two things are missing:
- **Reload.** In team run 004 QA had to reload one plugin (bronos.fm) alone to check that its state survived. It did
  that by touching a file in the linked folder so the dev watcher would reload it. `unlink` + `link` and enabling
  restart the window's whole host.
- **Uninstall.** Trying a local copy over a git or marketplace install means uninstalling in Settings › Plugins first,
  because `link` refuses an installed id.

A `ccc plugin reload <id>` (one plugin's deactivate and activate, as the dev watcher does) would help plugin authors
and Claude tabs. An uninstall from the CLI would need the same confirm dialog as `link`.

The value decision is open. Uninstall drops the plugin's keychain secrets, so it is an action a prompt-injected tab
should not reach without the person: it may belong with the shell-only commands, or stay in the UI only. Settle that
first; reload alone is likely a yes.
