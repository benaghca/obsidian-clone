# Landing notes: sq (search syntax parity and embedded query blocks)

Branch rebuild/land-sq, from rebuild/r2-sq-grok (tip c0a0ab9). Brief: R2_SQ_TASK.md. Branch notes: NOTES_R2_SQ-grok.md.

## Merge
- `git merge main` at main 770e63d. Merge commit b6aecb4.
- Conflicts, resolved by keeping both sides:
  - src-tauri/src/lib.rs: model imports now hold both `EmbeddedHit` (branch) and `LinkChanges` (main); the command list holds both `search_embedded` (branch) and `link_changes` (main), next to `link_index`, `allow_pdf_blob` and `release_pdf_blob`.
  - src/api.ts: kept the branch's `searchEmbedded` and main's delta-based `linkIndex` (`linkReader` over `link_changes`). The branch's old `linkIndex` (a plain `link_index` call) was main's earlier code and was dropped in favor of main's version.
- Auto-merged lists checked: build.rs, capabilities/default.json, permissions, mock/backend.ts all have both `search_embedded` and `link_changes`/PDF blob commands.
- `git diff main HEAD --stat` equals the branch's own diff (34 files), so nothing from main was lost.
- CONTRACT.md has no `search_embedded` entry. The branch never added one, so this is not a merge loss.

## Fix after the merge (commit ae0f3da)
`tsc --noEmit` failed with 20 errors already on the branch tip (15 at first, 5 more in queryBlock.test.ts once those were fixed) (main did not touch these files; same TypeScript 7.0.2). Types only, no runtime change except where noted:
- boundedRegex.ts: `escapeAtom` returns a plain char string inside a class; its type now says so, and the two callers narrow it.
- searchQuery.ts: `Extract<Query, { op: "section" | "block" | "task" }>` dropped the shared line/section/block member, leaving only task. New `Scoped` type covers both; task `kind` reads narrowed by hand. A generator leaf narrowed with a cast. An unused parameter renamed `_matchCase`.
- searchView.ts: `lineHighlights` returns `native.slice()` (a mutable copy) instead of the readonly array.
- queryBlock.test.ts: the fake DOM cast to HTMLElement; `ignoreEvent()` called with no argument.

## Checks
- tsc --noEmit: pass.
- vitest src/shell src/editor src/links src/graph: 47 files, 364 tests pass. src/parity.test.ts (TS side of the parity fixtures): 456 tests pass.
- cargo test --offline: 267 passed, 0 failed, 7 ignored (benches and a live-device test). index::parity::corpus ok. 3 dead-code warnings (file_map.rs ValueWalk/len/values, watch.rs coalesce) that are also on main.
- Full npm test (once): pass, exit 0. vitest 120 files, 1873 tests. Graph feel p95 33.4 ms (known non-enforced gap).
- audit:offline: build passes; audit reports only the 2 known main findings (PDF iframes in embeds.ts and pane.ts). Nothing new.
- Regenerated screenshots restored with git checkout.
