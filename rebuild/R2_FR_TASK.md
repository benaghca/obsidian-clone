# R2 FR: file recovery snapshots

Builder: Grok (worktree `~/workspaces/remote/grove-r2-fr`, branch `rebuild/r2-fr-grok`, from `rebuild/integration`). Codex reviews afterwards. Approved by Chris on Nov 18, 2026 (visible piece: a new File recovery core plugin, like Obsidian's).

## Goal

Grove has no note history (Cinder had 30 days of it in `src/history.rs` at the repo root; Grove lost it). Add File recovery like Obsidian's core plugin, built from observed behavior: periodic snapshots of edited notes, a way to browse them, compare with the current text, and restore or copy one. Storage stays bounded.

Planner notes (Claude's plan, section 4, `~/workspaces/remote/grove-r2-plans/grove-plan-claude.md`) suggest: snapshots after a successful save, stored under the app config dir (never inside the vault), at most one per note per interval (Obsidian default 5 min), pruning by age (default 7 days) plus a total size cap, list/read commands, a core-plugin switch with interval/retention/clear-history settings, and a "File recovery: Open saved snapshots" command with list + diff + Restore/Copy, where Restore goes through the normal save path so it can be undone. Treat that as a starting point; design the rest yourself.

## Hard limits

- Data safety first: a snapshot must never block, delay or fail a save (do it after the write, off the save lock); a restore must never lose the current text silently (it goes through the normal, undoable save path). Never write inside the vault.
- Match Obsidian's look and flow for this plugin; no other layout, shortcut, theme or behavior changes.
- Don't touch `index.rs`, `search.rs` or the link-index refresh path (P2b is in flight), and keep away from the sync-reload / conflict code S1 and S2 own beyond the minimal save hook.
- No new crates or packages. No Obsidian code or assets. No network.
- Test vaults and test history dirs only under `/tmp`. Never touch `~/Documents/Programming Learning`, `~/Documents/obsidian-backup-2026-10-19`, `/tmp/grove-playground`, `~/grove-compare-vault`, or Chris's real Grove config/history dir.
- Don't open GUI windows. Don't launch Grove.
- No pushes. Commit to this branch only. Keep scratch inside this worktree or /tmp. Don't delete anything outside your scratch.
- If `rebuild/app/node_modules` is missing, run `npm ci --offline` there (don't symlink another worktree's).

## Tests

Rust: interval throttling, age pruning, size cap, rename and delete, nothing written in the vault, symlinks, a failing snapshot not failing the save. Vitest for the modal/model and restore path. Run `cargo test --offline` in `rebuild/app/src-tauri` and the locked npm suite `flock /tmp/grove-npm-test.lock npm test` in `rebuild/app` (known timing flakes under load; rerun once before blaming your change). Restore any tracked screenshots the npm run rewrites (`rebuild/round*-shots`).

## Done when

Tests pass; write `rebuild/NOTES_R2_FR-grok.md` (design, storage format and bounds, tests); commit locally on `rebuild/r2-fr-grok`, then stop. Do not push.
