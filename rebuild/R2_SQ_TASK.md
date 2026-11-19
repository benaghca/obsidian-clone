# R2 SQ: search syntax parity + embedded query blocks

Builder: Grok (worktree `~/workspaces/remote/grove-r2-sq`, branch `rebuild/r2-sq-grok`, from `rebuild/integration`). Codex reviews afterwards. Approved by Chris on Nov 18, 2026 (visible piece: match Obsidian's search syntax and its embedded query blocks).

## Goal

Grove's search should understand the same query syntax Obsidian's core Search does, built from observed behavior: `/regex/`, `section:`, `block:`, `task:` / `task-todo:` / `task-done:`, and the other operators Obsidian documents (`file:`, `path:`, `content:`, `tag:`, `line:`, `match-case:` / `ignore-case:`, `[property]` / `[property:value]`, quotes, `OR`, `-` negation, parentheses) wherever Grove doesn't already support them. Also render embedded ```query``` code blocks in notes (Live Preview and Reading view) as live result lists like Obsidian's. Planner notes are in `~/workspaces/remote/grove-r2-plans/` (grove-plan-grok.md and grove-plan-claude.md); treat them as a starting point and design the rest yourself.

## Hard limits

- Keep existing search behavior, layout, shortcuts and look the same; only add the missing operators and the query block rendering.
- Stay responsive on big vaults: no UI-thread stalls; a query block must not re-run a whole-vault search on every keystroke or render.
- A query block is read-only output; it must never edit the note or any file.
- Don't touch the link-index refresh path in `index.rs` (P2b is in flight) beyond what the search parser strictly needs, and keep away from sync-reload / conflict / save code (S1, S2, S3 own it).
- No new crates or packages. No Obsidian code or assets. No network.
- Test vaults only under `/tmp`. Never touch `~/Documents/Programming Learning`, `~/Documents/obsidian-backup-2026-10-19`, `/tmp/grove-playground` or `~/grove-compare-vault`.
- Don't open GUI windows. Don't launch Grove.
- No pushes. Commit to this branch only. Keep scratch inside this worktree or /tmp. Don't delete anything outside your scratch.
- If `rebuild/app/node_modules` is missing, run `npm ci --offline` in `rebuild/app` (don't symlink another worktree's).

## Tests

Parser and matcher tests for each operator (including nesting, negation, quoting, regex flags, bad regex handled gracefully), plus query block rendering. Run `cargo test --offline` in `rebuild/app/src-tauri` if you touch Rust, and the locked npm suite `flock /tmp/grove-npm-test.lock npm test` in `rebuild/app` (known timing flakes under load; rerun once before blaming your change). Restore any tracked screenshots the npm run rewrites (`rebuild/round*-shots`).

## Done when

Tests pass; write `rebuild/NOTES_R2_SQ-grok.md` (design, operators supported, tests); commit locally on `rebuild/r2-sq-grok`, then stop. Do not push.
