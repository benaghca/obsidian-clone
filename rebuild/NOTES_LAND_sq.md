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

## Round 2 fix (commit 2668505): regex scans bounded by work
Review round 1 found that the regex step budget counted `find_at` calls, not work: one call can read to the end of the note, so `/(.*x)?/s` (an empty match at every position) over a long note was O(n²) and could run for minutes.
- The all-matches loops (`scan_regex`, `per_line_spans`) now also stop after 250 ms per note (25 ms per note for query-block snippets, which need only 5 lines). The step budget stays.
- Why time and not bytes: the regex crate does not report how far a call read. Charging the worst case (the text left after `pos`) per call would also stop ordinary scans, for example `/e/` over a 100 KB note would be charged about 5e8 bytes. Finding the next non-empty match in one call needs regex-automata as a direct dependency (a new crate). Non-empty matches can over-read too (`/(w.*x|w)/s`), so charging only empty matches would leave a gap.
- P2 done as well: when a note's budget runs out while counting or building lines, the request keeps what it found and moves to the next note instead of reporting "cancelled". A stop while deciding which notes match still cancels, so match results never depend on the budget.
- Tests: `all_matches_scans_are_bounded_by_time_not_calls` (200 KB note with no `x`; `/(.*x)?/s` and `/(w.*x|w)/s` through query blocks, counts and shown lines, each under 3 s; the next note still gets its lines) and `ordinary_regex_counts_stay_exact_under_the_scan_clock` (`/e/` count of 25,000 on a 90 KB note). With the clock disabled, the first test fails: the query block took 44 s.
- Checks: cargo test 269 passed, 0 failed, 7 ignored; tsc pass; vitest src/parity.test.ts 456 pass. Full npm test skipped: the browser scripts use the TS mock backend, and the Rust result format did not change.

## Round 3 fix (commit 766ba2b): nested region queries memoized
Review round 2 found that nested `section:` queries were combinatorial. Inside a scope, `sections()` returns the scope's own section and every deeper one, so a 32-level query over a note with six heading levels revisited the same (scope, query node) about C(37,5) times, each over the whole scope.
- `Evaluation` (one per note per request) now memoizes:
  - `region_ranges` by (scope, query node, depth). Depth is in the key because of the depth cap.
  - The section/block/task split of a scope by (scope, kind).
  - Word-term answers by (scope, query node).
- `region_cover` (shown lines) and `walk_regex_spans` (regex spans) skip a (region, node, in_line) they already did in the same pass. Every write in `region_cover` is "line i's text", and repeated spans are merged, so skipping changes nothing.
- `matching_ranges` now checks for cancel, so a new keystroke can stop a note mid-evaluation.
- I did not charge the step budget per scope line. With the memo the work is polynomial, and a charge could cancel a legitimate section query over a very large note.
- Tests:
  - `nested_region_queries_are_memoized_and_unchanged`: 37 queries (sections nested 1 to 8 deep around words, phrases, negation, regex, block, task and line) plus 20 at depths 30 to 33 on a two-level note. Notes, lines and query-block results must be identical with the memo on and off.
  - `deeply_nested_sections_over_a_long_note_return_quickly`: a 32-level query over `# a`..`###### f` plus 4,000 body lines gives the right answer in about 80 ms in a debug build. With the memo off it did not finish within 4 minutes.
- Checks: cargo test 271 passed, 0 failed, 7 ignored; tsc pass; vitest src/parity.test.ts 456 pass. No full npm test (per instructions).

## Round 4 fix (commit 5e05222): line building shares the match phase's memo
Review round 3 found that `region_cover` called `region_ranges` at depth 0 at every nesting level, so line building started a new chain of memo keys at each level: about 500 entries per heading on one `#` over many sibling `##` sections.
- `region_cover` and `walk_regex_spans` (regex highlight spans, same pattern) now carry the nesting depth: 0 for a top-level leaf, +1 per section, block or task level. They set `self.depth` around `region_ranges`, so they hit the match phase's entries and honor the same 32-level cap.
- Memo entries are `Rc<[(usize, usize)]>`; a hit is a reference count, not a `Vec` copy.
- Test: `deeply_nested_sections_over_a_long_note_return_quickly` also runs 32 nested sections over `# top` plus 20,000 sibling `## sN foo` sections through `search_notes`, `search_lines`, `search_match` and `search_embedded`. It checks:
  - the results equal `section:(foo)` (count 20,000)
  - the region memo stays at or under 32 entries per section (actual 620,032, the match phase's own entries; line building adds none)
  - all four calls finish in under 45 s
- Measured in the debug test binary: before the fix, 66 s and 2.1 GB peak RSS. After it, about 12 s and 260 MB. Per call about 3 s; `search_match` (match phase only) is 1.1 s with the same memo peak.

## Merge of main 798d294 (commit 84d78e2)
- One conflict, src/editor/blocks.ts: kept main's footnote painting and sq's query block. The ```query check sits before the comment-block fallthrough.
- Auto-merged and checked:
  - lib.rs `generate_handler!` holds every command from both sides; build.rs and the capabilities file list them all.
  - api.ts, mock/backend.ts, main.ts and CONTRACT.md lose nothing from main.
  - package.json test chain: main's 90 scripts, all 88 of sq's in order, no duplicates.

## Checks (round 4)
- npm ci --offline: ok.
- tsc --noEmit: pass.
- cargo test --offline: 310 passed, 0 failed, 7 ignored. 4 dead-code warnings, none in search code.
- vitest: search, query block, blocks, footnotes, parity, fileRecovery and mock: 17 files, 601 tests pass.
- Browser: test-search-commands, test-search-props-edge and test-links-embeds-edge-browser pass. No browser script drives a query block; queryBlock.test.ts covers it.
- Full chain skipped as asked. Tree clean.
