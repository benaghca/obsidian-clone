# R2 SQ: search syntax parity + embedded query blocks

On `rebuild/r2-sq-grok`, from `rebuild/integration` at `fd272a5`. Local commit only. Nothing pushed. Grove was not launched.

The TypeScript parser in `searchQuery.ts` is the spec. `index/query.rs` is the same parse, and both serialize to the tree `fixtures/parity/query.json` checks. The app's search runs in Rust (`index/search.rs`). `searchVault` is the TypeScript reference, and Rust must match `fixtures/parity/search.json`. `index.rs` only gained `mod regions;` between `mod query;` and `mod search;`. Link-index refresh, save, and sync were left alone. No new crates.

## Design

A query is still an and/or/not tree of terms, lines, and properties. New leaves are `section`, `block`, `task`, and `regex`. `match-case:` and `ignore-case:` are not nodes. They set the case of the next word, group, regex, or operator, including after whitespace. A term stores `sensitive` only when that choice differs from the global Match case switch, so older trees stay identical. Tags and property keys stay folded and never store `sensitive`. Omitted `sensitive` means "follow the global switch."

`/pattern/flags` is a regex only when the token starts with `/`, the closing `/` ends at a boundary (end, whitespace, `)`, or `]` inside a property), and the trailing flags are lowercase letters from `dgimsuvy`. An unclosed `/foo`, an uppercase letter, or any other character keeps the token a word, so `path:/Projects/Road` and `https://example.com` stay words. `\/` escapes a slash inside the pattern. `g`, `y`, and `d` are stripped at compile time. `v` or a duplicate flag matches nothing.

`path:/Projects/` has no metacharacter and no flags, so it stays the path word it was (`text` `projects` after the slash strip). `path:/` stays an empty path term and matches every path. `path://` takes that same path rule and is also an empty path term. A top-level `//` is an empty regex and matches nothing. `path:/^a/` has a metacharacter, so it is a regex. `file:/Projects/` is a regex (`source` `Projects`, flags `i`, field `file`).

`file:` and `path:` still scope the terms inside them. They do not re-scope an inner `line:`, `section:`, `block:`, `task:`, or property. An empty `line:`, `section:`, or `block:` is dropped. An empty `task:`, `task-todo:`, or `task-done:` matches every task of that kind. `file:(-tag:#)` and `path:(-path:/)` still parse to nothing, because the empty tag or path term drops out and the negation of nothing is nothing.

Matching stays case-insensitive unless Match case is on or the term is `match-case:`. A sensitive term uses the raw text. An insensitive term uses the folded text. Regex case is baked into the flags: `i` is added when the surrounding term is insensitive and the user did not write `i`.

Sections, blocks, and tasks are split in `searchRegions.ts` and `index/regions.rs` with the same rules. Frontmatter is a `---` fence within 2,000 lines. A section runs from an ATX heading (level 1–6, indent at most 3) or a setext heading through the line before the next heading of the same or higher level, so a parent includes its subsections. Text before the first heading is its own section. A block is a paragraph, one list item (a more-indented continuation stays with the item), one fenced code block, one ATX heading, the frontmatter, or a run of `|` table lines. Blank lines separate blocks and are not blocks. A task is a list item whose first line has a checkbox. `x` / `X` is done. Any other checkbox character is still to do. Inside a fence, headings, lists, and tasks are not detected. These ranges follow that documented shape. This slice did not run Obsidian.

A nested scope whose range is the whole current window unwraps a leading run of the same kind, then tests the remainder once. Different task kinds share the task operator, so they unwrap together. Alternating `section` and `block` do not collapse. The walk stops at depth 32. Parse depth stays 64 for `(`, `-`, and `[property]`. A `not` does not add an evaluation level.

Shown lines for a plain term are unchanged. A section, block, or task shows the lines inside a matching region that hold a positive highlight or a content regex. A query with no positive highlight, such as `task-todo:`, shows the region's first line. File, path, and tag regexes show no content lines. `search_notes` reports a count of 0, without building shown lines, when the query has no highlight and no extra span (`path:/`, `task-todo:`). A plain word such as `meeting` still uses the old word-count path. A content regex or a term whose `sensitive` flag is set merges spans and counts an overlap once.

A line group of only words, including `line:(-foo)`, still uses the candidate-line index, so a negated word that never occurs matches nothing. A line group that contains a regex, a nested scope, or a per-term case override scans the lines in the window. `line:(line:(a))` scans and then fails the inner line test, so it matches nothing.

Graph filters that are only file or path words still resolve locally. `needsIndex` sends `line:`, `section:`, `block:`, `task:`, and any regex that is not `file:` or `path:` through `search_match`. A file or path regex stays local.

## Embedded query blocks

A fenced code block whose language is `query` (any case, backticks or tildes, indent at most 3, a trailing CR stripped per line) is a query block in Live Preview and Reading view. `queryx` and a fence indented 4 spaces stay code. An empty body is a query with nothing to search for. A Bases fence is still a Bases embed.

The widget is read-only. It has no `contenteditable`, it ignores editor events, and a mousedown does not move the caret into it. While the caret is inside the fence and the editor is focused, the source shows instead. The widget does not write the note or any other file.

The list does not call `search_notes`. That command is one scan per window, and a newer request cancels the older one, so a block would cancel the search view. It calls `search_match` (case-insensitive, attachments included, folders omitted) and then `search_lines` for the lines. The first search waits 70 ms. One search runs at a time per distinct query string. Later listeners share the cache. A vault `links` or `files` change refreshes every visible query after 400 ms, again one search at a time. A stale reply is dropped. The list shows at most 50 notes, sorted by note name, and 5 lines each.

A click opens an existing file at that line through `openFile`. A missing path or a directory is left alone. The click does not go through `openLink`, which would create a missing note. Copy is: "Nothing to search for." when the parse is empty, "No matches." when the search returns no paths, and "Could not search." when the call fails (`console.error` keeps the cause).

## Regex

The Rust `regex` crate is linear-time. It rejects JavaScript lookaround and backreferences. The `u` flag turns Unicode mode on. Without `u`, Unicode classes stay off, which is closer to JavaScript's default than the crate's default. Patterns longer than 1,024 bytes, and the 65th distinct pattern in one query, match nothing. Each compiled pattern is capped at 1 MiB for the program and the DFA. A pattern that fails to compile matches nothing and does not throw. The parity fixtures stay in the shared subset: literals, classes, quantifiers, groups, alternation, anchors, and flags `i` / `m` / `s`.

## Operators

Already present and unchanged in shape: `file:`, `path:`, `content:`, `tag:`, `line:`, `[property]` / `[property:value]`, quotes, `OR`, `-`, and parentheses.

Added:

- `/pattern/flags` on a word, or as the argument of `file:`, `path:`, `content:`, `tag:`, `line:`, `section:`, `block:`, or `task:`.
- `section:(…)` and `block:(…)`.
- `task:`, `task-todo:`, and `task-done:`, including an empty argument.
- `match-case:` and `ignore-case:` on the next unary.

Unknown names (`foo:bar`, `https:`) stay one word.

## Corpus

Two old cases recorded the gap this slice closes, so their expected trees changed with the parsers. `/abc/` is a regex (`source` `abc`, flags `i`). `task:x` is a task. `path:/Projects/` and `path:/` are still path terms. Existing Match case cases do not grow a `sensitive` field. New parse cases cover a section group, an empty `task-todo:`, `match-case:Foo`, and `file:/^Page/`. New search cases on a 21-line note plus `alpha.png` cover `task-todo:milk`, an empty `task-todo:`, `section:(Body beta)`, `/milk/`, `file:/^Page/`, `/alpha/`, `match-case:Alpha`, and a bad `/[/`.

## Tests

`cargo test --offline` in `rebuild/app/src-tauri`: `grove_lib` 217 passed, 0 failed, 6 ignored (the benches stay ignored). The binary and doc-tests ran 0 tests. Exit 0.

`flock /tmp/grove-npm-test.lock npm test` in `rebuild/app`: exit 0, including posttest. Vitest: 113 files, 1715 tests passed. The held graph gap printed as before (p95 33.4 ms, max 33.4 ms, 62/182 frames over 20 ms, 0 long tasks). Screenshot trees under `rebuild/round23-shots` through `rebuild/round33-shots` were restored and are not in the commit.

Parser and matcher coverage, in `searchQuery` / `searchSyntax` and `index::query` / `index::search::syntax`, includes nesting, negation, quoting, the path-slash rule, regex flags, a bad pattern, empty `//`, `v`, duplicate flags, section and block ranges, task kinds, the depth cap, and `line:(-absent)` matching nothing. `resultSpans` keeps the old highlight positions for `"star wars"`. Query-block tests cover the fence, the caret hiding the widget, one shared search, sort order, the cache, click-to-open, and the three messages.

## Review round 1

Codex review 1 was a fail. This round fixes all eight findings. The sentences above stay as the record of the first implementation. Where they disagree with this section, this section is the current behavior.

Repeated `match-case:` and `ignore-case:` prefixes are consumed in a loop in `searchQuery.ts` and `index/query.rs`. They are not tree nodes and they do not call the depth guard. The innermost prefix wins, including across whitespace. `sensitive` is still stored only when that flag differs from the global Match case switch. With the switch off, `ignore-case:match-case:Foo` is text `Foo` with `sensitive` true, and `match-case:ignore-case:Foo` is text `foo` with `sensitive` omitted. A chain of 10,000 `match-case:` prefixes serializes the same as one prefix. The depth guard stays on `(`, `-`, and `[property]`, at 64.

Highlight spans are computed in Rust with the `regex` crate and returned as UTF-16 `{from, to}` on each `SearchLine`. The search view and the query block use those spans. They do not call `resultSpans`. An empty `spans` array is omitted, and the search view then falls back to `spansOf`. The search view keeps at most 128 spans. The match count is taken from the full span list before that cap. `resultSpans` remains only on the TypeScript reference path, and the tests do not feed `/(a+)+b|c/` to JavaScript `RegExp`.

`needsIndex` is true for every regex, including `file:/a/` and `path:/^a/`. A file or path word filter still resolves on the graph locally. A file or path regex goes to `search_match`.

A pattern compiles in the requested Unicode mode first, so `\w` without `u` stays ASCII and does not match `é`. Rust `\w` with `u` does match `é`. JavaScript `\w` stays ASCII even with `u`, so that case is not in the shared parity fixture. If a non-Unicode compile fails and the pattern is not unsupported syntax, the same pattern is retried with Unicode mode on, after rewriting top-level `\w` `\W` `\d` `\D` `\s` `\S` to ASCII classes. That is what lets `/foo.*bar/`, `/[^x]/`, and `/\W/` match. `\W` then matches both `-` and `é`. Flags outside `dgimsuvy`, the `v` flag, and a duplicate flag still match nothing, with no notice. `g`, `y`, and `d` are still stripped. `i`, `m`, `s`, and `u` are honored. The 1,024-byte pattern cap, the 64-pattern cap, and the 1 MiB program and DFA caps are unchanged. Lookaround (`(?=`, `(?!`, `(?<=`, `(?<!`), named groups (`(?<`), and backreferences (`\1` through `\9`, and `\k`) match nothing and show "This regular expression uses syntax Grove cannot run." in the search view and in a query block. `(?:` and `(?i)` are ordinary groups and stay silent. An invalid pattern such as `/[` stays a silent empty match.

A content or any-field regex matches the joined text of its scope, with `\n` between lines. `^` and `$` are anchors on that whole text unless `m` is set. `.` crosses a newline only when `s` is set. `line:` stays on one line, including `line:/start\s+end/`. A shown line is any line the match overlaps, and the highlight is the part of the match that sits on that line's text. A regex on the file name, the path, or a tag still shows no content lines. An any-field regex also matches the filename stem, so a note named `N.md` matches `/[^x]/` and `/\w/` through the name `N`.

Query blocks call `search_embedded`. They do not call `search_match` or `search_lines`, and they do not call `search_notes`. The command claims the existing search slot `"embedded"`, copies `search_snap()` under the vault read lock, drops the lock, then scans. A newer request returns `cancelled`. The client treats a message containing `cancelled` as no view, so it is not published and it is not "Could not search." The server sorts by the lowercased note name, then the path, keeps 50 notes, and only then builds snippets: 5 lines, 240 Unicode scalars, 16 spans. The client slices to the same 50 and 5 and does not sort again. `search_lines` for the search view is unchanged and still holds the read lock for the call. Its rows now include spans.

A nested task unwraps only when the inner task has the same kind. `task-todo:(task-done:milk)` does not match a to-do or a done task. `task-todo:(task-todo:milk)` matches a one-line to-do. Alternating section and block still do not collapse. The walk still stops at depth 32.

Inside `line:`, file, path, tag, property, and regex keep their fields. A word still matches that line's text. `line:(file:Project alpha)` matches a line `alpha` in `Project.md` and does not match the text `Project alpha` in another note. `line:(tag:x)` matches every line of a note tagged `x`, and the highlight is still `#x` once. `line:(-absent)` matches every line that does not contain the word, with count 0, because a negated word is not a highlight. The candidate-line index is used only when every branch of the line group is a plain word. A negation, a regex, a sensitive term, or a file, path, tag, or property field scans with the real field test. The parity case `line:(-a)` on the text vault now expects the lines that do not contain `a`, each with count 0: Bare.md line 1; Bom.md lines 1, 4, 5; Crlf.md lines 1, 3, 4; Fence.md lines 1, 2, 4; Line.md lines 2, 3, 4. `line:(tag:x)` expects Line.md count 1, lines 1 through 5. `line:(file:x)` on the obsidian-1.14.4 vault is still empty, because `file:` is compared with the note name and no note there is named `x`. `line:(a OR b)`, `/alpha/`, `/milk/`, and `file:/^Page/` are unchanged.

A vault `links` or `files` change bumps each cached query's revision immediately and sets it to run again. The 400 ms timer still coalesces. A reply is published only when it belongs to the same cache entry, the same revision, and the request that is still in flight. A superseded reply clears `running` only when it still owns that request, and then it enqueues the replacement. Stopping a listener deletes the cache entry.

`cargo test --offline` in `rebuild/app/src-tauri`: `grove_lib` 224 passed, 0 failed, 6 ignored. The binary and doc-tests ran 0 tests. Exit 0. `ValueWalk` in `file_map.rs` is still unused; that warning was already there. `RegexStatus` is `cfg(test)` only.

Vitest, inside the second `npm test`: 113 files, 1723 tests passed. The first `npm test` stopped in `test-friction.mjs` on `enter_list_item` at 17 ms against a 16 ms budget, before Vitest. The second run passed friction and Vitest, then stopped in `test-geometry.mjs` on `Geometry.md` source Ctrl+p (`maxFrame` 28.9 ms, budget 20 ms). Continuing from `test:geometry` passed geometry and every later script through `test-lazy-views.mjs`. `posttest` passed `test-bases-config.mjs` and `test-bases-cards.mjs`, then `test-bases-embed.mjs` failed the cold-open budget (281.4 ms, then 159.5 ms alone, budget 100 ms). The rest of `posttest`, from `test-bases-search.mjs` through `test-bases-edge.mjs`, passed on its own, including `test-bases-kanban-move.mjs`. Load average was about 20 while `scenarios-4e4d9` used three cores. The three misses are frame and open-time budgets. The search, parser, and query-block tests passed. Screenshot trees under `rebuild/round23-shots` through `rebuild/round33-shots` were restored and are not in the commit. Nothing was pushed.
