# R2 FN: footnotes rendered in Live Preview and Reading view

Builder: Grok (worktree `~/workspaces/remote/grove-r2-fn`, branch `rebuild/r2-fn-grok`, from `rebuild/integration`). Codex reviews afterwards. Approved by Chris on Nov 18, 2026 (visible piece: render Markdown footnotes the way Obsidian does).

## Goal

Grove should render footnotes like Obsidian, built from observed behavior: `[^1]` / `[^name]` references with their `[^1]: text` definitions, and inline footnotes `^[text]`, in both Reading view and Live Preview (where the raw syntax shows when the cursor is on it, like other Live Preview markup). Reading view gets the numbered references and a footnotes section at the end with back-links; work out sensible hover/click behavior that matches Obsidian. Planner notes are in `~/workspaces/remote/grove-r2-plans/` (grove-plan-grok.md and grove-plan-claude.md); treat them as a starting point and design the rest yourself.

## Hard limits

- Keep existing rendering, layout, shortcuts, theme and editing behavior the same apart from footnotes. Never change the note's text: rendering only.
- Stay responsive on long notes: no UI-thread stalls or per-keystroke whole-document rescans that add lag.
- Keep away from sync-reload / conflict / save code (S1, S2, S3 own it), the link-index refresh in `index.rs` (P2b), search (SQ) and media viewers (M).
- No new crates or packages. No Obsidian code or assets. No network.
- Test vaults only under `/tmp`. Never touch `~/Documents/Programming Learning`, `~/Documents/obsidian-backup-2026-10-19`, `/tmp/grove-playground` or `~/grove-compare-vault`.
- Don't open GUI windows. Don't launch Grove.
- No pushes. Commit to this branch only. Keep scratch inside this worktree or /tmp. Don't delete anything outside your scratch.
- If `rebuild/app/node_modules` is missing, run `npm ci --offline` in `rebuild/app` (don't symlink another worktree's).

## Tests

Tests for parsing and rendering (numbered and named refs, inline footnotes, missing or duplicate definitions, footnotes inside lists/quotes/tables, code blocks left alone) in both views. Run `cargo test --offline` in `rebuild/app/src-tauri` if you touch Rust, and the locked npm suite `flock /tmp/grove-npm-test.lock npm test` in `rebuild/app` (known timing flakes under load; rerun once before blaming your change). Restore any tracked screenshots the npm run rewrites (`rebuild/round*-shots`).

## Done when

Tests pass; write `rebuild/NOTES_R2_FN-grok.md` (design, what renders where, tests); commit locally on `rebuild/r2-fn-grok`, then stop. Do not push.
