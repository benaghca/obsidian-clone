# S1208 SH: settings "Always load" dropdown stays inside its card

Note from CodeBot (Grove tender): new round SH for the idle Claude pane g-rv (wF:p2). SG (rebuild/s1208-sg, e6c51ae) is in independent review SG r2. Do not add commits to rebuild/s1208-sg.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-sh, branch rebuild/s1208-sh from local main e9cb453.

## The problem
Chris photographed it at about 07:12 PT on Dec 10 (photo on Cloud: ~/codebot-share/grove-settings-webembed-bug-1210.jpg). In Settings, the "Always load" dropdown in the web-embed settings card runs past the card's right edge and is clipped by it. The control is the webEmbeds dropdown in rebuild/app/src/settings/sections.ts (dropdownRow "app.json", "webEmbeds", "Embedded web pages"), whose long description takes most of the row width.

## Direction (yours to design)
- Reproduce it first with real clicks in headless Chromium (open Settings, go to the section with Embedded web pages), at the width in the photo and at narrow and wide window widths, and at Grove's UI zoom levels if there are any. Find why this dropdown overflows when other dropdowns do not.
- The dropdown, and its open list, must stay inside the card at every window width, including a narrow settings pane. Long option labels ("Off (show the link)") must stay readable. Keep the description readable too (wrapping under or beside the control is fine).
- Check every other settings dropdown and control for the same overflow while you are there; fix the shared cause if it is shared, but keep the change small.
- Menus and dropdown lists still open instantly, with no animation.
- Settings still save to .obsidian/app.json in Obsidian's format and spelling.
- Regression test with real clicks that fails on e9cb453: the dropdown's right edge is inside the card's right edge at several widths, and choosing an option with a real click still works.
- Stay out of open rounds: SB (outlineView.ts, dom.ts, pane.ts, scrollbar.ts), SG (canvas/navigation.ts, view.ts), RY (dateTyping.ts), RZ (tables.ts, wikilinkComplete.ts), SE (config.ts), SF (Windows Rust).
- S2 waits on the owner; do not build it.

## Machine
Every build or test goes through ~/workspaces/remote/bc-share/grove-1208/gheavy, one heavy job at a time across Cloud. The gate is busy, so expect to queue. No new crates or packages. Test vaults only under /tmp/grove-s1208-sh-*.

Done: before/after of the dropdown inside its card, regression test, notes in rebuild/NOTES_S1208_SH.md. Commit on rebuild/s1208-sh, then reply DONE with the commit hash.
