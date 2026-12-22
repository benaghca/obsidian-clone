# S1208 TC notes: UNFINISHED, stopped at a usage limit

Branch `rebuild/s1208-tc` from 90adb415. Findings: `S1208_TC_FINDINGS.md`. Not ready for review or merge.

## How it was run
- `ROUND=tc PORT=1492 bash scripts/rw-day/session.sh up`, then `ROUND=tc BIN=/tmp/grove-s1208-tc-bin/grove-78f ... app`.
- That binary is a scratch copy of SZ's debug build (Rust as in 78f0527b, **without SF's Rust**) with its dev port patched to
  1492; the frontend is this worktree's. Driver: `/tmp/grove-s1208-tc-bin/i 'key ...' -- shot`. The session is stopped.

## Changes
- `editor/properties.ts`, `editor/frontmatter.ts`, `noteEditors.ts`: findings 1, 2, 3, 8.
- `tabs.ts`, `savedLayout.ts`, `workspace.ts`, `vault.ts`: findings 4, 6.
- `editor/findMarks.ts` (new), `editor/editor.ts`, `livePreview.ts`, `blocks.ts`, `appCommands.ts`, `editor.css`: 5, 7.

## Not done
1. Type-check. (One `tsc` was run outside gheavy by mistake; its output was discarded and it is not a result.)
2. Regression tests that fail on 90adb415: `scripts/test-s1208-tc.mjs` and unit tests for tabs, savedLayout, frontmatter.
3. Real-app re-check of findings 3 and 4, Ctrl+W with a draft, the File properties view, Enter in number and date fields,
   and finding 9.
4. This worktree's own binary. The queued build was cancelled before it ran; `/mnt/build/cargo/grove-s1208-tc` may be absent.
   Build with `TAURI_CONFIG='{"build":{"devUrl":"http://localhost:1492"}}'` and `--offline`, through gheavy.
5. The rest of the day: File recovery on SF's Rust, outside edits to an open note, create/duplicate/move/delete with Unicode
   and spaces, link and embed updates on move, more vault search operators, audio and heading embeds, lists and checkboxes.
6. The full `npm test`, then restore rewritten screenshots.
