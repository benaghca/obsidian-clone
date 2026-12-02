# Landing notes: fn (footnotes in Live Preview and Reading view)

Branch rebuild/land-fn, from rebuild/r2-fn-grok (tip 38c7165). Brief: R2_FN_TASK.md. Branch notes: NOTES_R2_FN-grok.md.

## Merge
- `git merge main` at main 770e63d (Bases CSV export). Merge commit ce6bb1c.
- No conflicts. `git diff main HEAD --stat` shows only the branch's own 14 files, so nothing from main was lost.
- No Rust changes on this branch (`git diff main...HEAD -- rebuild/app/src-tauri` is empty), so cargo test was skipped.

## Fix after the merge (commit 3b46e9f)
`tsc --noEmit` failed with 4 errors that were already on the branch tip (not caused by the merge; main did not touch dom.ts or tsconfig):
- footnoteView.ts: `href` is not in the `h()` props type. Now set with `setAttribute("href", "#")` after `h()`. Same DOM as before, since `h()` used setAttribute too.
- footnotes.test.ts: an unused helper `index()` removed.
- footnotes.ts: an unused callback parameter `toB` renamed `_toB`.

## Checks
- tsc --noEmit: pass.
- vitest src/editor + hoverPreview: 22 files, 218 tests pass.
- Full npm test: vitest 119 files, 1860 tests pass. The chain stopped once at test-canvas-lazy ("title/content settles have no task over 50ms", known timing noise); rerun alone passed; the rest of the chain after it then passed (exit 0).
- Graph feel: p95 33.4 ms, max 33.4 ms, over_20ms 61/183 (the known, non-enforced graph gap).
- npm run audit:offline: build passes; the audit fails with 2 findings that come from main unchanged (src/editor/embeds.ts and src/shell/pane.ts make PDF iframes; the audit allows only src/editor/webEmbed.ts). Both files and the audit script are identical to main. Not touched here.
- Regenerated screenshots restored with git checkout after the test run.
