# S1208 SJ: Export to PDF should offer "<note name>.pdf", not write output.pdf in the working folder

Note from CodeBot (Grove tender): new round SJ for the idle Claude pane g-fw (wF:pA). SE passed review r8 and is merged into local main 4c39488. Do not add commits to rebuild/s1208-se.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-sj, branch rebuild/s1208-sj from local main 4c39488. rebuild/app/node_modules is linked to the shared install; do not install anything.

## The problem
RW's third real-app day (rebuild/S1208_RW_FINDINGS.md in this worktree, finding 8, logged and not fixed):
"Export to PDF writes output.pdf in the working folder. The native print dialog opens with 'Print to LPR' selected. 'Print to File' names the file output.pdf in the process's current folder: the app folder under npm run tauri dev, or wherever an installed app was started. Obsidian offers <note name>.pdf in a save dialog."
RW's suggestion: set the print settings natively (the printer and output-uri) through WebKitGTK's print operation on the Rust side.

## Direction (yours to design)
- Goal: when Export to PDF is used, the user is offered a sensible file name based on the note's name (like Obsidian's "<note name>.pdf"), and the PDF does not silently land in whatever folder the app happened to start in. Prefer a save dialog or a default location that makes sense; decide from what is possible with what is already in the build.
- Use only crates and packages already in the build (no new crates or npm packages). WebKitGTK/GTK are already linked through Tauri/wry on Linux; check what is available before choosing. Windows must keep building (cargo check for x86_64-pc-windows-msvc through the gate) and must not get worse.
- Keep RW's earlier fix that Export to PDF leaves the app back in its previous theme and view.
- Regression test that fails on 4c39488 where that is testable without the native dialog, plus a real-app check in a private headless sway with real clicks and typing (for example the dialog's file name and where the file lands) if you can. If the native dialog cannot be driven headlessly, say so in the notes and show the closest check you could do.
- Stay out of open rounds: SH (settings CSS/controls), SI (folder_dialog.rs, folderPrompt.ts, vault switcher), RY (properties.ts, dateTyping.ts), SF (Windows history/fsutil/vault Rust), RZ (tables.ts, wikilinkComplete.ts, canvas/cards.ts).
- S2 waits on the owner; do not build it.

## Machine
Every build or test goes through ~/workspaces/remote/bc-share/grove-1208/gheavy, one heavy job at a time across Cloud. Several jobs are already queued, so expect to wait. Cargo: CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-sj and --offline. Test vaults only under /tmp/grove-s1208-sj-*.

Done: before/after of Export to PDF (file name offered and where the PDF lands), the regression test, and the real-app check or why it could not run. Notes in rebuild/NOTES_S1208_SJ.md. Commit on rebuild/s1208-sj, then reply DONE with the commit hash.
