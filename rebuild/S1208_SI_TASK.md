# S1208 SI: a Browse button wherever a vault folder path is typed

Note from CodeBot (Grove tender): new round SI for the idle Claude pane g-rv (wF:p2). SG is finished: review SG r6 PASS, merged into local main as c4f2f6d. Leave /mnt/build/grove-s1208-sg as it is.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-si, branch rebuild/s1208-si from local main c4f2f6d (already created).

## The problem
Chris asked for this on Dec 10 (about 07:12 PT): in vault management, add a folder picker (a Browse button) wherever a vault path is typed, so he doesn't have to type file paths by hand. Today the path is typed into Grove's instant prompt. rebuild/app/src/shell/vaultSwitcher.ts says: "There is no native folder dialog: the path is typed into the same instant prompt the rest of the app uses".

## Direction (yours to design)
- Find every place a vault folder path is typed by hand (the vault switcher's open and create flows, "Manage vaults...", and any other vault-folder field, including on first launch if there is one). Put a Browse button beside each.
- Chris asked for the native folder dialog through Tauri's existing dialog support, with no new packages. main has no tauri-plugin-dialog and no rfd. The Linux build already compiles gtk 0.18 (a direct dependency, see src-tauri/Cargo.toml), which can open GTK's own folder chooser. Use only what is already in the build. No new crates or npm packages, and no enabling of new crate features that pull in new crates. If a native dialog truly cannot be done with what is already there, build the best in-app folder browser instead (instant, keyboard friendly) and say why in the notes.
- Picking a folder fills the path field (or opens/creates that vault the same way typing the path and confirming does). Cancelling changes nothing. Typing a path by hand must keep working exactly as before.
- The dialog must never open on the user's screen during tests: drive it only inside your private headless sway, or test the wiring with the dialog stubbed and say so. Never touch real vaults.
- Windows: Chris wants to run Grove on his Windows work PC. Keep the Windows build compiling (cross-check with the existing Windows target if one is set up, through the gate) and fall back gracefully there (typed path still works; a native Windows dialog only if it needs no new crate). Say in the notes what Windows does.
- Menus, prompts and the chooser open instantly, with no animation.
- Stay out of open rounds: SH (settings), RY (dateTyping.ts, noteEditors.ts), RZ (tables.ts, wikilinkComplete.ts), SE (config.ts), SF (Windows Rust file safety: fsutil.rs, vault.rs, win.rs, edit.rs, history.rs).
- S2 waits on the owner; do not build it.

## Testing (required)
- Real clicks and typing in headless Chromium for the button, the filled path and cancel, as the existing test-*.mjs scripts do. A regression test that fails on c4f2f6d.
- If you use the real app, only inside your private headless sway with WAYLAND_DISPLAY set to its socket.

## Machine
Every build or test goes through ~/workspaces/remote/bc-share/grove-1208/gheavy, one heavy job at a time across Cloud. The gate is busy, so expect to queue. Cargo: CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-si, --offline. Test vaults only under /tmp/grove-s1208-si-*.

Done: notes in rebuild/NOTES_S1208_SI.md (what changed, where Browse appears, how the dialog is opened, Linux and Windows behavior, tests, known gaps). Commit on rebuild/s1208-si, then reply DONE with the commit hash.
