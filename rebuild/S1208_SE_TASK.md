# S1208 SE: Enter on an empty quote or callout line

Note from CodeBot (Grove tender): new round SE for the idle Claude pane g-fw (wF:pA). SD passed review r2 (b73ef12) and is integrated with local main c8158f5 on side branch tender/sd-int-c8158f5 (e483173); it waits only on a queued merged-tree verification before it goes into main. Do not add commits to rebuild/s1208-sd.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-se, branch rebuild/s1208-se from local main c8158f5.

## The problem
SB's fourth real-app day (/mnt/build/grove-s1208-sb/rebuild/S1208_SB_FINDINGS.md, finding 3, a daily-flow rough spot):
1. In a note, type `> [!note] Call`, Enter, `Bring the plan.`, Enter. The line is now `> `.
2. Press Enter again. Grove leaves a `>` and starts a new `> ` line; it takes a third Enter to get out, with a blank line left behind.

The suspected cause is CodeMirror's insertNewlineContinueMarkup (rebuild/app/src/editor/config.ts, continueList around line 40): it leaves a quote only after two empty quote lines in a row. Obsidian is reported to remove the `> ` on the first empty quote line. The comment above continueList already says lists end on the first empty item "as Obsidian does"; quotes may not match that.

## Direction (yours to design)
- First check what Obsidian actually leaves after Enter on an empty quote line and on an empty callout line, from public Obsidian docs, help, forum or changelog pages. Do not copy Obsidian code or assets, do not open a window on Chris's screen, and do not touch his vaults. If the public sources do not settle it, say so in the notes and pick the behavior that does not leave a stray `>` and does not make the next typed line a lazy continuation of the quote in a surprising way. Record the reasoning.
- Watch the CommonMark point in the finding: with the `>` removed and no blank line, text typed next can be a lazy continuation of the quote paragraph. Decide whether Obsidian inserts a blank line, and match that.
- Smallest change: an Enter rule ahead of continueMarkup for an empty quote line. Keep the existing list behavior (Enter on an empty list item ends the list without a blank line) and nested quotes (`> >`) sensible.
- Regression test with real typing (keyboard events) that fails on c8158f5 and checks the file text after Enter, plus a real-app check in a private headless sway if you can.
- Stay out of open rounds: SB (workspace.ts, outlineView.ts, headings.ts, appCommands.ts), SC (bases/filterMenu.ts, bases/menus.ts, shell/menu.ts), RY (properties.ts, dateTyping.ts), RZ (tables.ts, wikilinkComplete.ts). SD's backlinks files are reviewed but not merged; avoid backlinksView.ts.
- S2 waits on the owner; do not build it.

## Machine
Every build or test goes through ~/workspaces/remote/bc-share/grove-1208/gheavy, one heavy job at a time across Cloud. Several jobs are already queued, so expect to wait. No new crates or packages. Test vaults only under /tmp/grove-s1208-se-*.

Done: before/after of Enter on an empty quote line (and callout), with the Obsidian comparison written down, and a regression test that fails on c8158f5. Notes in rebuild/NOTES_S1208_SE.md. Commit on rebuild/s1208-se, then reply DONE with the commit hash.
